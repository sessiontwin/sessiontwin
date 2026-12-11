-- Four hand-run matrices, made repeatable. Every one of them was executed
-- once, by hand, against a throwaway cluster built by
-- scripts/migrations-apply-check.sh with ST_KEEP_CLUSTER, and the matrix
-- lived only in a scratchpad. This file is that matrix, run by this suite
-- instead of by hand, against the SAME cluster (this file is handed the
-- connection ST_KEEP_CLUSTER already proved has every migration applied — it
-- does not build one, and it does not repeat that gate's own assertions).
--
-- Every block ends with `raise notice 'matrix(<name>): ok - ...'` ONLY on the
-- success path — a matrix that silently asserted nothing would leave no such
-- line, and the caller (db-cluster-matrices.test.mjs) requires all four names
-- to appear before calling this a pass. `set client_min_messages = notice;`
-- pins that these are visible regardless of the caller's default.
--
-- Fixtures below use dedicated UUID prefixes (a1/b1/c1/d1) so this file can
-- run after migrations-apply-check.sh's own fixture inserts (workspace
-- 111...1, missions 222...2 / 333...3) without colliding with them.

set client_min_messages = notice;

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. VERDICTS — the closed four-word vocabulary and its three guards
-- ═══════════════════════════════════════════════════════════════════════════

insert into public.workspaces (id, name, owner_email)
values ('a1a1a1a1-0000-0000-0000-000000000001', 'matrix-verdicts', 'v@example.com');
insert into public.missions (id, workspace_id, source, kind, status, title, goal)
values ('a1a1a1a1-0000-0000-0000-000000000002', 'a1a1a1a1-0000-0000-0000-000000000001',
        'cli', 'machine_queue', 'running', 'v', 'v');

do $$
declare
  ws  uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  mid uuid := 'a1a1a1a1-0000-0000-0000-000000000002';
  n   int;
begin
  -- (a) the four words, storable and distinguishable.
  insert into public.verdicts (workspace_id, mission_id, attempt, passed, verdict, evidence)
  values (ws, mid, 1, true,  'PASS',         '[{"id":"p1","status":"PASS"}]'::jsonb),
         (ws, mid, 2, false, 'FAIL',         '[{"id":"p1","status":"FAIL"}]'::jsonb),
         (ws, mid, 3, false, 'INCONCLUSIVE', '[]'::jsonb),
         (ws, mid, 4, false, 'ABANDONED',    '[]'::jsonb);

  select count(distinct verdict) into n from public.verdicts where mission_id = mid;
  if n <> 4 then
    raise exception 'matrix(verdicts): expected 4 distinct verdict words stored, got %', n;
  end if;

  -- (b) passed=true + explicit verdict=FAIL is refused by
  --     verdicts_passed_agrees_with_verdict.
  begin
    insert into public.verdicts (workspace_id, mission_id, attempt, passed, verdict, evidence)
    values (ws, mid, 5, true, 'FAIL', '[{"id":"p1","status":"FAIL"}]'::jsonb);
    raise exception 'matrix(verdicts): passed=true + verdict=FAIL was ACCEPTED';
  exception when check_violation then null;
  end;

  -- (c) a PASS or a FAIL citing [] is refused by
  --     verdicts_a_measured_verdict_cites_evidence.
  begin
    insert into public.verdicts (workspace_id, mission_id, attempt, passed, verdict, evidence)
    values (ws, mid, 6, true, 'PASS', '[]'::jsonb);
    raise exception 'matrix(verdicts): a PASS citing [] was ACCEPTED';
  exception when check_violation then null;
  end;
  begin
    insert into public.verdicts (workspace_id, mission_id, attempt, passed, verdict, evidence)
    values (ws, mid, 7, false, 'FAIL', '[]'::jsonb);
    raise exception 'matrix(verdicts): a FAIL citing [] was ACCEPTED';
  exception when check_violation then null;
  end;

  -- (d) INCONCLUSIVE with [] is accepted — pin the direction that matters:
  --     a guard that refuses everything is not a guard. (Already inserted at
  --     attempt 3 above without raising; re-asserted explicitly here.)
  insert into public.verdicts (workspace_id, mission_id, attempt, passed, verdict, evidence)
  values (ws, mid, 8, false, 'INCONCLUSIVE', '[]'::jsonb);

  -- (e) confidence outside [0,1] is refused by
  --     verdicts_confidence_is_a_unit_interval.
  begin
    insert into public.verdicts (workspace_id, mission_id, attempt, passed, verdict, evidence, confidence)
    values (ws, mid, 9, false, 'INCONCLUSIVE', '[]'::jsonb, 1.5);
    raise exception 'matrix(verdicts): confidence 1.5 was ACCEPTED';
  exception when check_violation then null;
  end;

  raise notice 'matrix(verdicts): ok - four words distinguishable, passed/verdict agreement enforced, empty-evidence PASS/FAIL refused, empty-evidence INCONCLUSIVE accepted, confidence bounded to [0,1]';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. MISSION_OUTCOMES — append-only against UPDATE, DELETE, TRUNCATE and a
--    nested (non-cascade) DELETE, with the employee cascade permitted
-- ═══════════════════════════════════════════════════════════════════════════

insert into public.workspaces (id, name, owner_email)
values ('b1b1b1b1-0000-0000-0000-000000000001', 'matrix-outcomes', 'o@example.com');
insert into public.agents (id, workspace_id, display_name)
values ('b1b1b1b1-0000-0000-0000-000000000003', 'b1b1b1b1-0000-0000-0000-000000000001', 'matrix-employee');
insert into public.missions (id, workspace_id, source, kind, status, title, goal)
values ('b1b1b1b1-0000-0000-0000-000000000002', 'b1b1b1b1-0000-0000-0000-000000000001',
        'cli', 'machine_queue', 'running', 'o', 'o');
insert into public.mission_outcomes (workspace_id, mission_id, employee_id, verdict)
values ('b1b1b1b1-0000-0000-0000-000000000001', 'b1b1b1b1-0000-0000-0000-000000000002',
        'b1b1b1b1-0000-0000-0000-000000000003', 'PASS');

do $$
declare
  mid uuid := 'b1b1b1b1-0000-0000-0000-000000000002';
begin
  -- (a) UPDATE refused.
  begin
    update public.mission_outcomes set verdict = 'FAIL' where mission_id = mid;
    raise exception 'matrix(mission_outcomes): a direct UPDATE was ACCEPTED';
  exception when restrict_violation then null;
  end;

  -- (b) direct DELETE refused.
  begin
    delete from public.mission_outcomes where mission_id = mid;
    raise exception 'matrix(mission_outcomes): a direct DELETE was ACCEPTED';
  exception when restrict_violation then null;
  end;

  -- (c) TRUNCATE refused.
  begin
    truncate public.mission_outcomes;
    raise exception 'matrix(mission_outcomes): TRUNCATE was ACCEPTED';
  exception when restrict_violation then null;
  end;
end $$;

-- (d) a nested DELETE at trigger depth >= 2 that is NOT a referential cascade
-- is still refused. `pg_trigger_depth() > 1` alone would have let this through
-- (20260901113000's hole 2); the guard now recognises a cascade only by the
-- parent row being gone, which this scenario does not satisfy.
create or replace function pg_temp.st_probe_nested_delete() returns trigger
language plpgsql as $$
begin
  delete from public.mission_outcomes where mission_id = 'b1b1b1b1-0000-0000-0000-000000000002';
  return new;
end $$;
create table pg_temp.st_probe_trigger_src (x int);
create trigger st_probe_nested_trg after insert on pg_temp.st_probe_trigger_src
  for each row execute function pg_temp.st_probe_nested_delete();

do $$
begin
  begin
    insert into pg_temp.st_probe_trigger_src values (1);
    raise exception 'matrix(mission_outcomes): a nested DELETE at trigger depth >= 2 (not a cascade) was ACCEPTED';
  exception when restrict_violation then null;
  end;
end $$;

-- (e) employee_id -> NULL cascade is PERMITTED: an outcome row must survive
-- the employee it names being fired. Pin the direction that matters most —
-- this is the real bug found today (20260901113000, hole 4): the guard used
-- to make firing an employee impossible.
delete from public.agents where id = 'b1b1b1b1-0000-0000-0000-000000000003';

do $$
declare
  eid uuid;
begin
  select employee_id into eid from public.mission_outcomes
  where mission_id = 'b1b1b1b1-0000-0000-0000-000000000002';
  if not found then
    raise exception 'matrix(mission_outcomes): the outcome row disappeared when its employee was deleted';
  end if;
  if eid is not null then
    raise exception 'matrix(mission_outcomes): employee_id did not cascade to NULL, got %', eid;
  end if;
  raise notice 'matrix(mission_outcomes): ok - UPDATE, direct DELETE, TRUNCATE and a nested non-cascade DELETE all refused; the agents ON DELETE SET NULL cascade is permitted and the outcome row survives its employee';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. EMPLOYEE_DEFINITIONS — the composite tenancy tie
-- ═══════════════════════════════════════════════════════════════════════════

insert into public.workspaces (id, name, owner_email)
values ('c1c1c1c1-0000-0000-0000-000000000001', 'matrix-def-a', 'a@example.com'),
       ('c1c1c1c1-0000-0000-0000-000000000002', 'matrix-def-b', 'b@example.com');
insert into public.agents (id, workspace_id, display_name)
values ('c1c1c1c1-0000-0000-0000-000000000003', 'c1c1c1c1-0000-0000-0000-000000000002', 'company-b-agent'),
       ('c1c1c1c1-0000-0000-0000-000000000004', 'c1c1c1c1-0000-0000-0000-000000000001', 'company-a-agent');

do $$
begin
  -- Cross-tenant: workspace A claims workspace B's agent. Refused by
  -- employee_definitions_agent_in_same_workspace.
  begin
    insert into public.employee_definitions (workspace_id, agent_id, definition)
    values ('c1c1c1c1-0000-0000-0000-000000000001', 'c1c1c1c1-0000-0000-0000-000000000003', '{}'::jsonb);
    raise exception 'matrix(employee_definitions): a cross-tenant agent_id was ACCEPTED';
  exception when foreign_key_violation then null;
  end;

  -- Same-tenant: pin the direction that matters — the honest case still works.
  insert into public.employee_definitions (workspace_id, agent_id, definition)
  values ('c1c1c1c1-0000-0000-0000-000000000001', 'c1c1c1c1-0000-0000-0000-000000000004', '{}'::jsonb);

  raise notice 'matrix(employee_definitions): ok - a cross-tenant agent_id is refused by the composite FK, and a same-tenant definition still inserts';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. CLOSE_MISSION — the four close words, lease/double-close semantics, the
--    two case-sensitive refusals, and the named, deliberately-unfixed NULL hole
-- ═══════════════════════════════════════════════════════════════════════════

insert into public.workspaces (id, name, owner_email)
values ('d1d1d1d1-0000-0000-0000-000000000001', 'matrix-close', 'c@example.com');

do $$
declare
  ws        uuid := 'd1d1d1d1-0000-0000-0000-000000000001';
  statuses  text[] := array['completed', 'failed', 'refused', 'inconclusive'];
  s         text;
  mid       uuid;
  lease     text;
  r         public.missions;
  i         int := 0;
begin
  foreach s in array statuses loop
    i := i + 1;
    mid := ('d1d1d1d1-0000-0001-0000-00000000000' || i)::uuid;
    lease := 'claimdig:' || repeat('a', 40) || i::text;
    insert into public.missions
      (id, workspace_id, source, kind, status, title, goal, lease_holder, leased_at)
    values (mid, ws, 'cli', 'machine_queue', 'running', s, s, lease, now());

    r := public.close_mission(mid, ws, lease, s);
    if r.id is null then
      raise exception 'matrix(close_mission): status % failed to close a leased running mission', s;
    end if;
    if r.status <> s then
      raise exception 'matrix(close_mission): status % did not persist, got %', s, r.status;
    end if;
    if r.lease_holder is not null or r.leased_at is not null then
      raise exception 'matrix(close_mission): status % did not release the lease', s;
    end if;

    -- double-close: the SAME call again must change no row (returns NULL),
    -- identically for every one of the four words.
    r := public.close_mission(mid, ws, lease, s);
    if r.id is not null then
      raise exception 'matrix(close_mission): status % closed TWICE — the second close changed a row', s;
    end if;
  end loop;

  raise notice 'matrix(close_mission): ok(1/3) - completed/failed/refused/inconclusive each close a leased running mission, release the lease, and refuse to close a second time';
end $$;

-- Case-sensitivity: 'INCONCLUSIVE' (verdict-shaped, uppercase) and 'banana'
-- both raise the exact, load-bearing message report/index.ts matches by name,
-- and both leave the mission untouched — still running, lease held.
do $$
declare
  ws    uuid := 'd1d1d1d1-0000-0000-0000-000000000001';
  bad   text;
  mid   uuid;
  lease text;
  r     public.missions;
  raised boolean;
begin
  foreach bad in array array['INCONCLUSIVE', 'banana'] loop
    mid := gen_random_uuid();
    lease := 'claimdig:' || md5(bad) || repeat('b', 20);
    insert into public.missions
      (id, workspace_id, source, kind, status, title, goal, lease_holder, leased_at)
    values (mid, ws, 'cli', 'machine_queue', 'running', 'x', 'x', lease, now());

    raised := false;
    begin
      r := public.close_mission(mid, ws, lease, bad);
    exception when others then
      if sqlstate = 'P0001' and sqlerrm = 'invalid close status' then
        raised := true;
      else
        raise;
      end if;
    end;
    if not raised then
      raise exception 'matrix(close_mission): % was accepted as a close status', bad;
    end if;

    select * into r from public.missions where id = mid;
    if r.status <> 'running' or r.lease_holder is distinct from lease then
      raise exception 'matrix(close_mission): a refused close (%) still mutated the mission', bad;
    end if;
  end loop;

  raise notice 'matrix(close_mission): ok(2/3) - uppercase INCONCLUSIVE and banana both raise "invalid close status" verbatim and leave the mission running with its lease held';
end $$;

-- The named, deliberately-unfixed hole: p_status => NULL never reaches the
-- raise (`null not in (...)` is NULL, not true), so the UPDATE runs and dies
-- on missions.status's NOT NULL instead — still fails closed, with a
-- DIFFERENT message report/index.ts does not recognise. Pinned so a future
-- change to this behaviour is visible rather than silently absorbed.
do $$
declare
  ws     uuid := 'd1d1d1d1-0000-0000-0000-000000000001';
  mid    uuid := gen_random_uuid();
  lease  text := 'claimdig:' || repeat('c', 40);
  r      public.missions;
  caught text;
begin
  insert into public.missions
    (id, workspace_id, source, kind, status, title, goal, lease_holder, leased_at)
  values (mid, ws, 'cli', 'machine_queue', 'running', 'x', 'x', lease, now());

  begin
    r := public.close_mission(mid, ws, lease, null);
    caught := 'no_exception';
  exception
    when not_null_violation then caught := 'not_null_violation';
    when others then caught := sqlstate;
  end;

  if caught <> 'not_null_violation' then
    raise exception 'matrix(close_mission): NULL status behaviour CHANGED — expected not_null_violation (the documented, deliberately-unfixed hole), got %. If this was a deliberate fix, this pin is the place to update, together with report/index.ts''s recognition of the new message.', caught;
  end if;

  select * into r from public.missions where id = mid;
  if r.status <> 'running' or r.lease_holder is distinct from lease then
    raise exception 'matrix(close_mission): a NULL status still fails closed on a DIFFERENT statement, but must still change no row — it changed one';
  end if;

  raise notice 'matrix(close_mission): ok(3/3) - p_status => NULL still fails closed today (not_null_violation on missions.status, not "invalid close status"); pinned as a known, currently-unreachable gap, not fixed here';
end $$;
