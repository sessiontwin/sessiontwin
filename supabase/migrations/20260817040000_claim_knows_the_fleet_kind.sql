-- A lease that was never taken must not answer "claimed".
--
-- MEASURED LIVE 2026-08-17, on the founder's own machine, by enqueuing a real
-- fleet and letting the real `morning watch` claim it:
--
--     POST /report {action: claim, fleet: true, …}
--       → 200  { ok: true, mission_id: null, goal: null, repo: null, streams: [2] }
--       → missions.lease_holder: NULL          (the row was never touched)
--
-- `claim_mission_first` filters `and kind = 'machine_queue'`. The fleet kind
-- (`fleet_queue`, added the same day one layer up) matched nothing, so the
-- UPDATE affected zero rows — and a plpgsql function declared
-- `returns public.missions` returns a COMPOSITE OF NULLS rather than NULL when
-- its `returning … into` finds nothing. The Edge guard `if (claimErr || !claimed)`
-- reads that all-null record as truthy, so the API reported a successful claim
-- for a lease that does not exist. Two workers could each be told they hold it.
--
-- That is the exact shape this project keeps finding: not a check that failed,
-- a check that STOPPED BEING A CHECK because its input made it vacuous (R11).
-- The Edge guard is fixed in the same change (report/index.ts now requires
-- `claimed.id`), because the row-of-nulls must be refused even by a future
-- function that forgets a kind again. This migration is the other half: the
-- claim path has to know that a fleet is claimable at all.
--
-- The kinds are listed, not widened to "any kind": `machine_queue` and
-- `fleet_queue` are the two QUEUE kinds a linked machine may take a lease on.
-- An objective, a case, or anything else added later must be named here
-- deliberately rather than inherit a lease path by default.

create or replace function public.claim_mission_first(
  p_mission_id uuid,
  p_workspace_id uuid,
  p_lease_digest text,
  -- The default is carried over verbatim: Postgres refuses `create or replace`
  -- that removes an existing parameter default (42P13), and re-declaring the
  -- ttl here would be a second copy of a number the original already owns.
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
    updated_at = now(),
    summary = 'Claimed — linked machine starting local runtime'
  where id = p_mission_id
    and workspace_id = p_workspace_id
    and source = 'cli'
    and kind in ('machine_queue', 'fleet_queue')
    and status = 'running'
    and (
      lease_holder is null
      or leased_at is null
      or leased_at < now() - make_interval(secs => greatest(p_lease_ttl_seconds, 1))
    )
  returning * into m;

  -- Say nothing rather than say nothing loudly. `m.id is null` means the UPDATE
  -- matched no row — the caller asked for a lease and did not get one, and the
  -- honest answer to that is NULL, not a record shaped like a mission with no
  -- mission in it. Returning the empty composite is what let the Edge report a
  -- claim it never made.
  if m.id is null then
    return null;
  end if;

  return m;
end;
$$;

-- The heartbeat carries the identical flaw, and it is the more dangerous half.
--
-- `claim_mission_heartbeat` also declares `returns public.missions` and also
-- has no null check, so a heartbeat whose `lease_holder = p_lease_digest`
-- no longer matches — a lease that EXPIRED, or one another machine has since
-- taken — returns the same empty composite. `if (hbErr || !hb)` reads it as
-- truthy, and the worker that just lost its lease is told it still holds it,
-- while the machine that actually holds it works on the same repository.
--
-- Nothing measured this one live; it was found by reading for the same shape
-- after the claim defect was proven. It is fixed here rather than filed,
-- because a second copy of a defect you have just been burned by is not a
-- follow-up, and the Edge guard for it is tightened in the same change.
create or replace function public.claim_mission_heartbeat(
  p_mission_id uuid,
  p_workspace_id uuid,
  p_lease_digest text
)
returns public.missions
language plpgsql
security definer
set search_path = public
as $$
declare
  m public.missions;
begin
  if p_lease_digest is null or p_lease_digest not like 'claimdig:%' then
    raise exception 'invalid lease digest';
  end if;

  update public.missions
  set
    leased_at = now(),
    updated_at = now(),
    summary = 'Claimed — linked machine heartbeat'
  where id = p_mission_id
    and workspace_id = p_workspace_id
    and lease_holder = p_lease_digest
    and status = 'running'
  returning * into m;

  if m.id is null then
    return null;
  end if;

  return m;
end;
$$;
