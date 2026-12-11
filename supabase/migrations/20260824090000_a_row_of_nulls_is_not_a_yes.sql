-- A ROW OF NULLS IS NOT A YES — the other five functions.
--
-- MEASURED LIVE 2026-08-17 and written down in
-- 20260817040000_claim_knows_the_fleet_kind.sql: a plpgsql function declared
-- `returns public.<table>` whose `returning … into` matches NO ROW leaves the
-- record as a COMPOSITE OF NULLS, not NULL. PostgREST hands that back as an
-- object, and an object is truthy — so `if (error || !data)` on the Edge reads
-- "nothing happened" as "it worked".
--
-- That day the fix was applied to the two functions the incident named,
-- `claim_mission_first` and `claim_mission_heartbeat`. Five more functions in
-- this schema have the identical shape and none of them were guarded:
--
--   · reserve_mission_run   — THE FREE-PLAN CAP. Its WHERE is
--       `plan = 'founder' or runs_limit is null or runs_used < runs_limit`.
--     A `free` workspace (every non-admin signup: `plan: "free"`,
--     `runs_limit: 3`, workspace/index.ts) that has used its three runs matches
--     nothing — so the UPDATE does not increment, the function returns a row of
--     nulls, `!reserved` is false, and the 402 never fires. The cap did not cap.
--     The symptom was already in the response: that mission's 200 reports
--     `plan: null, usage: { used: null, limit: null }`, read straight off the
--     empty composite.
--   · close_mission         — a worker whose lease expired, or was taken by
--     another machine, is told `ok: true` for a close that touched no row.
--   · release_mission_lease — same, answering `released: true`.
--   · release_mission_run   — its callers ignore the result today; guarded so
--     the next caller that does not cannot inherit the trap.
--   · redeem_device_pair    — the Edge caller here was ALREADY correct: it
--     compares `won.cli_token_hash` to the hash it minted, so a row of nulls
--     fails. Guarded anyway, because that call site is one edit from becoming
--     `if (!won)` and the answer must not depend on the caller being careful.
--
-- This is R11 in its purest form: not a check that failed, a check that stopped
-- being a check because its input made it vacuous. The guard is one statement
-- and it belongs on every function of this shape, so that a caller reading
-- truthiness is merely redundant rather than wrong. The Edge halves are fixed
-- in the same change; both layers, as on 2026-08-17.
--
-- Bodies are copied verbatim from 20260812193000_harden_cas.sql and
-- 20260816013000_redeem_device_pair.sql — only the guard is added. Parameter
-- names, defaults and return types are unchanged, which is what `create or
-- replace` requires (42P13).

create or replace function public.reserve_mission_run(p_workspace_id uuid)
returns public.workspaces
language plpgsql
security definer
set search_path = public
as $$
declare
  ws public.workspaces;
begin
  update public.workspaces
  set
    runs_used = runs_used + 1,
    updated_at = now()
  where id = p_workspace_id
    and (
      plan = 'founder'
      or runs_limit is null
      or runs_used < runs_limit
    )
  returning * into ws;

  -- No row means the cap refused the run. Answer NULL so the refusal survives
  -- the trip through PostgREST.
  if ws.id is null then
    return null;
  end if;

  return ws;
end;
$$;

create or replace function public.release_mission_run(p_workspace_id uuid)
returns public.workspaces
language plpgsql
security definer
set search_path = public
as $$
declare
  ws public.workspaces;
begin
  update public.workspaces
  set
    runs_used = greatest(runs_used - 1, 0),
    updated_at = now()
  where id = p_workspace_id
  returning * into ws;

  if ws.id is null then
    return null;
  end if;

  return ws;
end;
$$;

create or replace function public.close_mission(
  p_mission_id uuid,
  p_workspace_id uuid,
  p_lease_digest text,
  p_status text,
  p_summary text default null
)
returns public.missions
language plpgsql
security definer
set search_path = public
as $$
declare
  m public.missions;
begin
  if p_status not in ('completed', 'failed', 'refused') then
    raise exception 'invalid close status';
  end if;

  update public.missions
  set
    status = p_status,
    lease_holder = null,
    leased_at = null,
    updated_at = now(),
    summary = coalesce(p_summary, summary, p_status)
  where id = p_mission_id
    and workspace_id = p_workspace_id
    and lease_holder = p_lease_digest
    and status = 'running'
  returning * into m;

  -- The lease is gone, or the mission already closed. Either way this close
  -- changed nothing and must not be reported as one.
  if m.id is null then
    return null;
  end if;

  return m;
end;
$$;

create or replace function public.release_mission_lease(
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
  update public.missions
  set
    lease_holder = null,
    leased_at = null,
    updated_at = now(),
    summary = coalesce(summary, 'Released — returned to queue')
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

create or replace function public.redeem_device_pair(
  p_workspace_id uuid,
  p_pair_id text,
  p_secret_hash text,
  p_token_hash text,
  p_token_prefix text
)
returns public.workspaces
language plpgsql
as $$
declare
  ws public.workspaces;
begin
  update public.workspaces
  set
    cli_token_hash = p_token_hash,
    cli_token_prefix = p_token_prefix,
    device_pair_status = 'consumed',
    device_pair_secret_hash = null,
    device_pair_id = null,
    device_pair_expires_at = null,
    updated_at = now()
  where id = p_workspace_id
    and device_pair_id = p_pair_id
    and device_pair_secret_hash = p_secret_hash
    and device_pair_status = 'pending'
    and device_pair_expires_at is not null
    and device_pair_expires_at > now()
  returning * into ws;

  -- A pair that was already consumed, expired, or never matched.
  if ws.id is null then
    return null;
  end if;

  return ws;
end;
$$;

-- The grants are re-asserted because `create or replace` on a function whose
-- privileges were narrowed keeps them, and saying so here is cheaper than
-- remembering it. Same set as 20260812193000 / 20260816020000.
revoke all on function public.reserve_mission_run(uuid) from public, anon, authenticated;
revoke all on function public.release_mission_run(uuid) from public, anon, authenticated;
revoke all on function public.close_mission(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.release_mission_lease(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.redeem_device_pair(uuid, text, text, text, text) from public, anon, authenticated;

grant execute on function public.reserve_mission_run(uuid) to service_role;
grant execute on function public.release_mission_run(uuid) to service_role;
grant execute on function public.close_mission(uuid, uuid, text, text, text) to service_role;
grant execute on function public.release_mission_lease(uuid, uuid, text) to service_role;
grant execute on function public.redeem_device_pair(uuid, text, text, text, text) to service_role;
