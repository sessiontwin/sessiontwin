-- THE FREE PLAN'S ONE SEAT, ASKED OF A REAL DATABASE.
--
-- `agents_free_plan_one_live` (a trigger on public.agents) is the only thing
-- that stands behind the free plan's one-employee limit when two hires arrive
-- together: the handlers' own read is a fast refusal, not a guarantee. Until
-- this file, no test executed that trigger. The suites that named it read its
-- migration TEXT (a regex) or drove a JS copy of it (supabase-fake.js), so a
-- later migration that replaced its body with `return new;` left every suite
-- green (measured 2026-10-10: 28/28 pass with that scratch migration applied).
--
-- Run by a-live-cluster-proves-what-source-shape-cannot.test.mjs against the
-- cluster scripts/migrations-apply-check.sh handed over with ST_KEEP_CLUSTER,
-- so every migration on disk is applied, the latest definition included.
-- The two-session race (case e) needs two connections and lives in that test
-- file, not here.
--
-- Every block raises `matrix(<name>): ok - ...` ONLY on its success path; the
-- caller requires each name. A refusal is accepted only if it is the trigger's
-- own words (`free_agent_cap`), so an unrelated error cannot pass for the cap.
--
-- Fixture ids use the f7 prefix (audit F7) so they collide with nothing the
-- gate script or the other matrix in this cluster inserts.

set client_min_messages = notice;

-- ═══════════════════════════════════════════════════════════════════════════
-- 0. The trigger is attached, enabled, and on the columns that make a row live
-- ═══════════════════════════════════════════════════════════════════════════

do $$
declare
  n int;
begin
  select count(*) into n
  from pg_trigger t
  join pg_class c on c.oid = t.tgrelid
  join pg_namespace s on s.oid = c.relnamespace
  join pg_proc p on p.oid = t.tgfoid
  where s.nspname = 'public'
    and c.relname = 'agents'
    and t.tgname = 'agents_free_plan_one_live'
    and p.proname = 'agents_free_plan_one_live'
    and t.tgenabled = 'O'
    and not t.tgisinternal;
  if n <> 1 then
    raise exception 'matrix(free_plan_attached): agents_free_plan_one_live is not an enabled trigger on public.agents (found %)', n;
  end if;
  raise notice 'matrix(free_plan_attached): ok - agents_free_plan_one_live is attached to public.agents and enabled';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- a. plan='free': the first employee is hired, the second is refused
-- ═══════════════════════════════════════════════════════════════════════════

insert into public.workspaces (id, name, owner_email, plan)
values ('f7f7f7f7-0000-0000-0000-00000000000a', 'matrix-free-a', 'fa@example.com', 'free');

do $$
declare
  ws uuid := 'f7f7f7f7-0000-0000-0000-00000000000a';
  n  int;
begin
  insert into public.agents (id, workspace_id, display_name)
  values ('f7f7f7f7-0000-0000-0000-0000000000a1', ws, 'first');

  begin
    insert into public.agents (id, workspace_id, display_name)
    values ('f7f7f7f7-0000-0000-0000-0000000000a2', ws, 'second');
    raise exception 'matrix(free_plan_second_hire): a second live employee on a free plan was ACCEPTED';
  exception when raise_exception then
    if sqlerrm <> 'free_agent_cap' then raise; end if;
  end;

  select count(*) into n from public.agents where workspace_id = ws;
  if n <> 1 then
    raise exception 'matrix(free_plan_second_hire): expected 1 employee after the refusal, found %', n;
  end if;
  raise notice 'matrix(free_plan_second_hire): ok - first hire accepted, second refused with free_agent_cap, one row stands';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- b. restoring an archived employee while another is live is refused
-- ═══════════════════════════════════════════════════════════════════════════

insert into public.workspaces (id, name, owner_email, plan)
values ('f7f7f7f7-0000-0000-0000-00000000000b', 'matrix-free-b', 'fb@example.com', 'free');

do $$
declare
  ws uuid := 'f7f7f7f7-0000-0000-0000-00000000000b';
  s  text;
begin
  insert into public.agents (id, workspace_id, display_name)
  values ('f7f7f7f7-0000-0000-0000-0000000000b1', ws, 'live');
  -- An archived row holds no seat, so it may sit beside the live one.
  insert into public.agents (id, workspace_id, display_name, status)
  values ('f7f7f7f7-0000-0000-0000-0000000000b2', ws, 'retired', 'archived');

  begin
    update public.agents set status = 'active'
    where id = 'f7f7f7f7-0000-0000-0000-0000000000b2';
    raise exception 'matrix(free_plan_restore): restoring an archived employee beside a live one was ACCEPTED';
  exception when raise_exception then
    if sqlerrm <> 'free_agent_cap' then raise; end if;
  end;

  select status into s from public.agents where id = 'f7f7f7f7-0000-0000-0000-0000000000b2';
  if s is distinct from 'archived' then
    raise exception 'matrix(free_plan_restore): the refused restore left status %', s;
  end if;
  raise notice 'matrix(free_plan_restore): ok - an archived row holds no seat; restoring it beside a live one is refused with free_agent_cap';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- c. a hire_phase='failed' row does not hold the seat
-- ═══════════════════════════════════════════════════════════════════════════

insert into public.workspaces (id, name, owner_email, plan)
values ('f7f7f7f7-0000-0000-0000-00000000000c', 'matrix-free-c', 'fc@example.com', 'free');

do $$
declare
  ws uuid := 'f7f7f7f7-0000-0000-0000-00000000000c';
begin
  insert into public.agents (id, workspace_id, display_name, hire_phase)
  values ('f7f7f7f7-0000-0000-0000-0000000000c1', ws, 'failed hire', 'failed');
  -- The seat is still free: this must be accepted. A guard that refuses
  -- everything is not a guard.
  insert into public.agents (id, workspace_id, display_name)
  values ('f7f7f7f7-0000-0000-0000-0000000000c2', ws, 'the one employee');

  -- And the failed row cannot come back to life beside the live one.
  begin
    update public.agents set hire_phase = 'ready'
    where id = 'f7f7f7f7-0000-0000-0000-0000000000c1';
    raise exception 'matrix(free_plan_failed_hire): a failed hire flipped to ready beside a live employee was ACCEPTED';
  exception when raise_exception then
    if sqlerrm <> 'free_agent_cap' then raise; end if;
  end;
  raise notice 'matrix(free_plan_failed_hire): ok - a failed hire holds no seat; flipping it to ready beside a live one is refused with free_agent_cap';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- d. the cap is the free plan's: plan='pro' admits two
-- ═══════════════════════════════════════════════════════════════════════════

insert into public.workspaces (id, name, owner_email, plan)
values ('f7f7f7f7-0000-0000-0000-00000000000d', 'matrix-pro-d', 'pd@example.com', 'pro');

do $$
declare
  ws uuid := 'f7f7f7f7-0000-0000-0000-00000000000d';
  n  int;
begin
  insert into public.agents (id, workspace_id, display_name)
  values ('f7f7f7f7-0000-0000-0000-0000000000d1', ws, 'one'),
         ('f7f7f7f7-0000-0000-0000-0000000000d2', ws, 'two');
  select count(*) into n from public.agents
  where workspace_id = ws and coalesce(status, 'active') <> 'archived';
  if n <> 2 then
    raise exception 'matrix(pro_plan_two): expected 2 live employees on pro, found %', n;
  end if;
  raise notice 'matrix(pro_plan_two): ok - a pro company hires two';
end $$;
