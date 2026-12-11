-- A company map is derived on their machine, and only the map comes up.
--
-- Measured 2026-08-29: "scan the repo" on this plane was repo-observe-edge.ts —
-- three GitHub API calls returning six fields. A business card, not a map. The
-- real map (directory areas, activity, tests, CI) needs the working tree and
-- git history, which live on the founder's machine, where the clone already
-- must be for machine missions to run at all.
--
-- So the scan is a MISSION KIND, claimed and executed by morning like any
-- machine mission — but with a deterministic executor (graphify + git), no
-- Claude and no tokens. Two consequences carried here:
--
--   · `claim_mission_first` learns the kind. Kinds are LISTED, never widened
--     (20260817040000's rule): an older worker cannot see a scan mission at
--     all. A scan IS claim-capped like machine_queue — a scanner that dies
--     three times is broken, and the fourth lease would be a loop, not a
--     recovery.
--   · The result lands in its own table, company_maps — not a jsonb column on
--     repositories, for the reason fleet_streams gives (20260817030000): a
--     whole-blob column loses updates, wants its own RLS, and would bloat
--     every existing repositories read. repositories.understanding stays the
--     shallow GitHub postcard; the map is the deep artifact.
--
-- What a map row may NOT contain is enforced in the handler
-- (_shared/repo-scan.ts checkCompanyMap): file contents never leave the
-- machine — paths, counts and digests only. A scan produces an artifact,
-- never a Verdict: nothing on this path writes `verdicts`.

create table if not exists public.company_maps (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  repository_id uuid not null references public.repositories (id) on delete cascade,
  -- The scan mission that produced it. set null survives mission pruning:
  -- a map outlives the run that drew it.
  mission_id uuid references public.missions (id) on delete set null,
  schema text not null default 'sessiontwin.company_map.v1'
    check (schema = 'sessiontwin.company_map.v1'),
  map jsonb not null,
  scanned_at timestamptz not null default now(),
  created_at timestamptz not null default now(),

  -- One map per (repository, mission): a re-delivered scan_result is a
  -- conflict the handler answers idempotently, never a second row.
  constraint company_maps_repo_mission_uidx unique (repository_id, mission_id)
);

comment on column public.company_maps.map is
  'sessiontwin.company_map.v1 — areas[{path, counts, flags}], derived facts only. File contents are refused at the door (checkCompanyMap).';

-- The read shape: "the newest map for this repository".
create index if not exists company_maps_repo_recency_idx
  on public.company_maps (workspace_id, repository_id, scanned_at desc);

alter table public.company_maps enable row level security;

drop policy if exists company_maps_anon_deny on public.company_maps;
drop policy if exists company_maps_authenticated_deny on public.company_maps;
create policy company_maps_anon_deny on public.company_maps
  for all to anon using (false) with check (false);
create policy company_maps_authenticated_deny on public.company_maps
  for all to authenticated using (false) with check (false);

-- ── the claim RPC learns the kind ────────────────────────────────────────────

create or replace function public.claim_mission_first(
  p_mission_id uuid,
  p_workspace_id uuid,
  p_lease_digest text,
  -- Default carried over verbatim: Postgres refuses `create or replace` that
  -- removes an existing parameter default (42P13).
  p_lease_ttl_seconds integer default 900
)
returns public.missions
language plpgsql
security definer
set search_path = public
as $$
declare
  m public.missions;
begin
  if p_lease_digest is null or length(p_lease_digest) < 20
     or p_lease_digest not like 'claimdig:%' then
    raise exception 'invalid lease digest';
  end if;

  update public.missions
  set
    lease_holder = p_lease_digest,
    leased_at = now(),
    -- The count rides the lease grant itself. A separate counter write would
    -- reopen the read-modify-write gap this function exists to close.
    claim_count = claim_count + 1,
    updated_at = now(),
    summary = 'Claimed — linked machine starting local runtime'
  where id = p_mission_id
    and workspace_id = p_workspace_id
    and source = 'cli'
    and kind in ('machine_queue', 'fleet_queue', 'scan_queue')
    and status = 'running'
    -- Bounded claims: the third lease is the last one a machine_queue OR
    -- scan_queue mission gets. 3 = MACHINE_CLAIM_CAP (functions/_shared/claim.ts).
    -- A scanner that died three times is broken; the fourth lease is a loop,
    -- not a recovery.
    and (kind = 'fleet_queue' or claim_count < 3)
    and (
      lease_holder is null
      or leased_at is null
      or leased_at < now() - make_interval(secs => greatest(p_lease_ttl_seconds, 1))
    )
  returning * into m;

  -- Same rule as 20260817040000: a lease that was never taken answers NULL,
  -- never a composite of nulls the Edge could mistake for a mission.
  if m.id is null then
    return null;
  end if;

  return m;
end;
$$;
