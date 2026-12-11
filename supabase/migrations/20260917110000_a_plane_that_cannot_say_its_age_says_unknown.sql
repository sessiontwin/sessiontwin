-- 2026-09-17 · A plane that cannot say its age says UNKNOWN.
--
-- `/health` answered exactly two things: "the database returned one row" and
-- "which build is running". It could not say whether the clock has ticked in
-- the last hour, whether a mission has been sitting unclaimed since
-- yesterday, whether a worker died holding a lease, or — since
-- 20260917100000 — whether a customer's cancellation arrived that this plane
-- could not apply. An operator reading a green /health over a plane whose
-- clock stopped at 03:00 was reading a fiction.
--
-- ── ONE FUNCTION, FOUR SIGNALS, EACH NULL ON ITS OWN ────────────────────────
--
-- `public.health_signals()` returns one jsonb:
--
--   tick_age_s                       now() − max(workspaces.last_tick_at)
--   oldest_queued_mission_age_s      now() − min(missions.created_at) over
--                                    rows that are running and unclaimed
--                                    (lease_holder null) — the only "queued"
--                                    this plane has; see workspace/index.ts
--                                    near "there is no queued row to count"
--   stale_running_missions           count of running rows whose lease is
--                                    held and older than 15 minutes —
--                                    MACHINE_CLAIM_TTL_MS in _shared/claim.ts,
--                                    pinned by a test so the two cannot drift
--   unresolved_subscription_events   count of stripe_events rows with
--                                    resolution = 'unresolved'
--   absent_because                   { <signal>: why } for every NULL above
--
-- Each signal is computed in its OWN exception block. A read that fails
-- yields NULL for that signal and `read_failed` beside it, and the other
-- three still answer. NULL is never 0: a count of zero is a measurement
-- ("no stale mission"), a NULL is an absence ("could not read", or "nothing
-- has ever ticked", each named). That is the whole §38 point of this file.
--
-- WHY A FUNCTION AND NOT FOUR QUERIES FROM THE EDGE. `/health` has no caller
-- tenant and answers strangers. Every table here but `workspaces` carries a
-- `workspace_id`, and the tenant-boundary scan rightly refuses an Edge chain
-- on such a table with no tenant predicate. A SECURITY DEFINER function
-- that returns four numbers and nothing per-tenant is the honest shape: no
-- row leaves the database, and no exemption is written into the scanner.
-- `search_path` is pinned empty and every name qualified, as
-- scripts/migrations-apply-check.sh requires of every definer.
--
-- Not a call surface for browsers: revoked from public/anon/authenticated,
-- granted to service_role, which is what the Edge holds.
--
-- STATUS: written, not applied. It reaches the live project only when the
-- founder runs `supabase db push`; until then the Edge's rpc fails, and
-- /health reports `signals: null` with `signals_absent_because:
-- "health_signals_unavailable"` — which is true.

create or replace function public.health_signals()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_num    numeric;
  v_cnt    bigint;
  signals  jsonb := '{}'::jsonb;
  absent   jsonb := '{}'::jsonb;
begin
  -- tick_age_s
  begin
    select extract(epoch from (pg_catalog.now() - max(w.last_tick_at)))
      into v_num
      from public.workspaces w
     where w.last_tick_at is not null;
    if v_num is null then
      signals := signals || jsonb_build_object('tick_age_s', null);
      absent  := absent  || jsonb_build_object('tick_age_s', 'no_workspace_has_ticked');
    else
      signals := signals || jsonb_build_object('tick_age_s', round(v_num));
    end if;
  exception when others then
    signals := signals || jsonb_build_object('tick_age_s', null);
    absent  := absent  || jsonb_build_object('tick_age_s', 'read_failed');
  end;

  -- oldest_queued_mission_age_s
  begin
    select extract(epoch from (pg_catalog.now() - min(m.created_at)))
      into v_num
      from public.missions m
     where m.status = 'running'
       and m.lease_holder is null;
    if v_num is null then
      signals := signals || jsonb_build_object('oldest_queued_mission_age_s', null);
      absent  := absent  || jsonb_build_object('oldest_queued_mission_age_s', 'no_queued_mission');
    else
      signals := signals || jsonb_build_object('oldest_queued_mission_age_s', round(v_num));
    end if;
  exception when others then
    signals := signals || jsonb_build_object('oldest_queued_mission_age_s', null);
    absent  := absent  || jsonb_build_object('oldest_queued_mission_age_s', 'read_failed');
  end;

  -- stale_running_missions (MACHINE_CLAIM_TTL_MS = 15 minutes)
  begin
    select count(*)
      into v_cnt
      from public.missions m
     where m.status = 'running'
       and m.lease_holder is not null
       and m.leased_at < pg_catalog.now() - interval '15 minutes';
    signals := signals || jsonb_build_object('stale_running_missions', v_cnt);
  exception when others then
    signals := signals || jsonb_build_object('stale_running_missions', null);
    absent  := absent  || jsonb_build_object('stale_running_missions', 'read_failed');
  end;

  -- unresolved_subscription_events
  begin
    select count(*)
      into v_cnt
      from public.stripe_events e
     where e.resolution = 'unresolved';
    signals := signals || jsonb_build_object('unresolved_subscription_events', v_cnt);
  exception when others then
    signals := signals || jsonb_build_object('unresolved_subscription_events', null);
    absent  := absent  || jsonb_build_object('unresolved_subscription_events', 'read_failed');
  end;

  return signals || jsonb_build_object('absent_because', absent);
end;
$$;

revoke all on function public.health_signals() from public, anon, authenticated;
grant execute on function public.health_signals() to service_role;

comment on function public.health_signals() is
  'Four operability signals for /health, each computed in its own exception block so a read that fails yields NULL for that signal (named in absent_because) and never 0, while the others still answer. tick_age_s = seconds since any workspace last ticked (NULL: no_workspace_has_ticked); oldest_queued_mission_age_s = seconds the oldest running-and-unclaimed mission has waited (NULL: no_queued_mission); stale_running_missions = running rows whose lease is held and older than 15 minutes (MACHINE_CLAIM_TTL_MS); unresolved_subscription_events = stripe_events rows whose workspace this plane could not resolve. SECURITY DEFINER with search_path pinned empty; returns four numbers and nothing per-tenant, which is why /health calls this rather than four tenant-table chains it could not scope.';
