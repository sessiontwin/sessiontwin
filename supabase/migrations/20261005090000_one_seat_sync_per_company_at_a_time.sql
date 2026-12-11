-- ONE SEAT SYNC PER COMPANY AT A TIME.
--
-- Per-employee billing (2026-10-04, dark until STRIPE_EMPLOYEE_PRICE_ID and
-- SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES arm it) reads the team, puts the seat
-- on the Stripe subscription, then writes the employee. Two hires at N could
-- both read N, and the code converged only by re-syncing afterwards: if that
-- re-sync failed, the second hire stayed live and unbilled.
--
-- The edge functions reach Postgres through PostgREST, where each RPC is its
-- own transaction, so an advisory lock would not survive from one call to the
-- next. This is a lease instead — the compare-and-set shape the mission claim
-- already uses: a row per company, taken only when absent, expired, or already
-- held by the same caller; released only by its holder. A crashed holder is
-- never a wedge: the lease simply expires.
--
-- Service role only. Neither browser role can see, take or drop a lease.

create table if not exists public.seat_sync_leases (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  holder text not null check (length(holder) between 1 and 200),
  until timestamptz not null,
  updated_at timestamptz not null default pg_catalog.now(),
  primary key (workspace_id)
);

alter table public.seat_sync_leases enable row level security;

drop policy if exists seat_sync_leases_anon_deny on public.seat_sync_leases;
drop policy if exists seat_sync_leases_authenticated_deny on public.seat_sync_leases;
create policy seat_sync_leases_anon_deny on public.seat_sync_leases
  for all to anon using (false) with check (false);
create policy seat_sync_leases_authenticated_deny on public.seat_sync_leases
  for all to authenticated using (false) with check (false);

-- Take the lease. True only when this call now holds it. The TTL is clamped:
-- under 5 s a slow Stripe round trip would lose it mid-sync, over 60 s a
-- crashed hire would block the company's next hire for too long.
create or replace function public.seat_sync_lease_acquire(p_workspace uuid, p_holder text, p_ttl_seconds int)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  ttl int := least(greatest(coalesce(p_ttl_seconds, 30), 5), 60);
  took uuid;
begin
  if p_workspace is null or p_holder is null or length(p_holder) = 0 or length(p_holder) > 200 then
    return false;
  end if;
  insert into public.seat_sync_leases as l (workspace_id, holder, until, updated_at)
  values (p_workspace, p_holder, pg_catalog.now() + pg_catalog.make_interval(secs => ttl), pg_catalog.now())
  on conflict (workspace_id) do update
    set holder = excluded.holder, until = excluded.until, updated_at = excluded.updated_at
    where l.until < pg_catalog.now() or l.holder = excluded.holder
  returning l.workspace_id into took;
  return took is not null;
end;
$$;

-- Drop the lease. True only when this caller held it.
create or replace function public.seat_sync_lease_release(p_workspace uuid, p_holder text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  gone uuid;
begin
  delete from public.seat_sync_leases
   where workspace_id = p_workspace and holder = p_holder
  returning workspace_id into gone;
  return gone is not null;
end;
$$;

revoke all on function public.seat_sync_lease_acquire(uuid, text, int) from public;
revoke all on function public.seat_sync_lease_release(uuid, text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.seat_sync_lease_acquire(uuid, text, int) from anon;
    revoke all on function public.seat_sync_lease_release(uuid, text) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.seat_sync_lease_acquire(uuid, text, int) from authenticated;
    revoke all on function public.seat_sync_lease_release(uuid, text) from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.seat_sync_lease_acquire(uuid, text, int) to service_role;
    grant execute on function public.seat_sync_lease_release(uuid, text) to service_role;
  end if;
end;
$$;
