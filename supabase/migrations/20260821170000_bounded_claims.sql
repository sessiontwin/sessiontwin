-- 2026-08-21 · Bounded claims: an abandoned mission must become honestly
-- terminal, not stay re-claimable forever.
--
-- OBSERVED LIVE 2026-08-21: mission 6dbda619 was claimed 3 consecutive times
-- by the on-shift worker and abandoned on launch-cap each time. The missions
-- table carries lease_holder/leased_at/dedupe_key but NO attempt counter, so
-- nothing remembered the first two abandonments — every 15-minute lease expiry
-- re-offered the same mission as if it were fresh, burning real model spend on
-- work that could not finish. That unbounded churn is why the worker had to be
-- parked. Two pieces:
--
--   · claim_count integer not null default 0 — how many machine leases this
--     mission has ever been granted. Every existing row starts at 0: history
--     before the counter existed is UNKNOWN, and the honest reading of
--     UNKNOWN here is "give it its three chances", not "assume the worst".
--   · claim_mission_first increments the counter IN THE SAME UPDATE that
--     grants the lease, and its WHERE refuses a machine_queue mission already
--     at the cap. One statement, so two racing machines cannot read-modify-
--     write past each other: the row lock serializes them and the loser's
--     UPDATE matches nothing.
--
-- The cap is 3 — the literal below mirrors MACHINE_CLAIM_CAP in
-- functions/_shared/claim.ts, and 3 is the measured churn on 6dbda619: the
-- count at which "retry" stopped being recovery and became a loop.
--
-- The cap names machine_queue deliberately and leaves fleet_queue alone: the
-- fleet claimability answer lives in _shared/fleet-streams.ts and bounding it
-- is that seam's decision to make, not a default inherited from this one. A
-- fleet's claims are still COUNTED — the evidence costs nothing and a later
-- bound will want it.
--
-- Nothing here transitions a capped mission by itself. The report Edge does
-- that (status 'failed', reason in `summary` — the column every mission
-- failure reason already uses, see close_mission), guarded by a conditional
-- UPDATE so the transition happens exactly once under racing workers.

alter table public.missions
  add column if not exists claim_count integer not null default 0;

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
    and kind in ('machine_queue', 'fleet_queue')
    and status = 'running'
    -- Bounded claims: the third lease is the last one a machine_queue mission
    -- gets. 3 = MACHINE_CLAIM_CAP (functions/_shared/claim.ts).
    and (kind <> 'machine_queue' or claim_count < 3)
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
