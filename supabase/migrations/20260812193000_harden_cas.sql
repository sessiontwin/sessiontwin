-- Harden control-plane CAS + lock down RPC execute
-- Fixes gaps found in Phase 0 audit (kind filter, TTL 15m, heartbeat, release, close)

alter table public.missions
  add column if not exists path text;

-- Drop loose Phase-0 claim; replace with first-claim + heartbeat + release + close
drop function if exists public.claim_mission(uuid, text, integer);

create or replace function public.claim_mission_first(
  p_mission_id uuid,
  p_workspace_id uuid,
  p_lease_digest text,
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
    and kind = 'machine_queue'
    and status = 'running'
    and (
      lease_holder is null
      or leased_at is null
      or leased_at < now() - make_interval(secs => greatest(p_lease_ttl_seconds, 1))
    )
  returning * into m;

  return m;
end;
$$;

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

  return m;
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

  return m;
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
  return ws;
end;
$$;

-- Recreate reserve with security definer + search_path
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
  return ws;
end;
$$;

-- Lock down: only service_role (Edge) may call these
revoke all on function public.claim_mission_first(uuid, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.claim_mission_heartbeat(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.release_mission_lease(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.close_mission(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.reserve_mission_run(uuid) from public, anon, authenticated;
revoke all on function public.release_mission_run(uuid) from public, anon, authenticated;

grant execute on function public.claim_mission_first(uuid, uuid, text, integer) to service_role;
grant execute on function public.claim_mission_heartbeat(uuid, uuid, text) to service_role;
grant execute on function public.release_mission_lease(uuid, uuid, text) to service_role;
grant execute on function public.close_mission(uuid, uuid, text, text, text) to service_role;
grant execute on function public.reserve_mission_run(uuid) to service_role;
grant execute on function public.release_mission_run(uuid) to service_role;

-- Drop old claim_mission if still present under any signature
do $$
begin
  execute 'drop function if exists public.claim_mission(uuid, text, integer)';
exception when others then null;
end $$;
