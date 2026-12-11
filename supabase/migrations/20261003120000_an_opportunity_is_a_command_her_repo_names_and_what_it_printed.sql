-- An opportunity is a command their repository names, and what it printed.
--
-- Criterion 3 of docs/ACCEPTANCE-23.md: "opportunity rows each carry a
-- runnable command + observed output". Observing output means running a
-- repository's own build and test tooling, which was packet line P8. The
-- ruling taken on it (2026-10-03, option b): only for a repository the founder
-- registered themselves in their workspace, only through the governed worker on
-- their machine (morning/lib/scan-opportunities.js), never in the cloud.
--
-- So this table is filled by exactly one door — `scan_result` in
-- report/index.ts, behind the claim token and the live lease of a scan mission
-- — and each row binds to a REGISTERED repositories row of the same workspace
-- (`repository_id` is not null; the handler resolves it with the same
-- `registeredRowNaming` the map uses, and refuses an unregistered repo before
-- anything is written). Nothing in the cloud executes a command to fill it.
--
-- WHAT A ROW MAY CARRY is checked at the door (_shared/opportunities.ts
-- checkOpportunities) and, for the parts a database can say, here too:
--   · the manifest is one of three, and the command is the one this product
--     runs for that manifest entry — never a free-form string. The same table
--     is written three times on purpose (morning, the handler, this CHECK),
--     because the property is the whole point of the row;
--   · the commit is a full sha, the exit code an integer, the wall time >= 0;
--   · the output tail is a JSON array of at most 8 entries. Its per-line bound
--     (200 chars — the scan's own MAX_STRING_IN_AREA, past which a string is
--     long enough to be file contents) is enforced at the door, where the map's
--     same rule already lives.
-- A command that never reached an exit code is not a row: "observed output"
-- with nothing observed is the fiction §38 forbids, so `exit_code` is NOT NULL.
--
-- APPEND PER SCAN. A scan mission adds its rows; a re-delivered upload is a
-- no-op through the unique key below. "The current opportunities of a repo"
-- are the rows of its newest scan (`observed_at desc`); older scans' rows stay
-- as the record of what was observed then, like company_maps.
--
-- RLS exactly as company_maps: on, deny-all to anon and authenticated. The
-- Edge functions hold the service role, so the `.eq("workspace_id", …)` and the
-- `workspace_id` in every written row are the tenant boundary
-- (supabase/test/lib/tenant-boundary-scan.mjs).

create table if not exists public.opportunities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  repository_id uuid not null references public.repositories (id) on delete cascade,
  -- The scan mission that observed it; set null survives mission pruning.
  mission_id uuid references public.missions (id) on delete set null,
  manifest text not null,
  entry text not null,
  command text not null,
  commit_sha text not null,
  exit_code integer not null,
  duration_ms integer not null,
  output_tail jsonb not null,
  observed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),

  constraint opportunities_command_is_the_manifest_entry check (
    (manifest = 'package.json' and entry = 'test' and command = 'npm test')
    or (manifest = 'package.json' and entry in ('build', 'lint', 'typecheck', 'check')
        and command = 'npm run ' || entry)
    or (manifest = 'Makefile' and entry in ('test', 'build', 'lint', 'typecheck', 'check')
        and command = 'make ' || entry)
    or (manifest = 'pyproject.toml' and entry = 'tool.pytest' and command = 'python3 -m pytest -q')
  ),
  constraint opportunities_commit_is_a_sha check (commit_sha ~ '^[0-9a-f]{40}$'),
  constraint opportunities_duration_is_a_duration check (duration_ms >= 0),
  constraint opportunities_tail_is_a_bounded_list check (
    jsonb_typeof(output_tail) = 'array' and jsonb_array_length(output_tail) <= 8
  ),
  -- One row per (repository, scan, manifest entry): a re-delivered upload is
  -- a conflict the handler ignores, never a second row.
  constraint opportunities_one_per_scan_entry unique (repository_id, mission_id, manifest, entry)
);

comment on table public.opportunities is
  'Criterion 3: a check command the repository''s own manifest names, run on their machine by the governed worker, with its exit code and a bounded output tail. Filled only by report scan_result for a registered repository.';

-- The read shape ("the newest scan's commands for this repository"), and the
-- index the workspace cascade uses (workspace_id leading).
create index if not exists opportunities_repo_recency_idx
  on public.opportunities (workspace_id, repository_id, observed_at desc);

alter table public.opportunities enable row level security;

drop policy if exists opportunities_anon_deny on public.opportunities;
drop policy if exists opportunities_authenticated_deny on public.opportunities;
create policy opportunities_anon_deny on public.opportunities
  for all to anon using (false) with check (false);
create policy opportunities_authenticated_deny on public.opportunities
  for all to authenticated using (false) with check (false);
