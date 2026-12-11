-- Tenant deletion, asked of a real database. Run by
-- a-tenant-deletion-is-total-on-a-real-cluster.test.mjs against the cluster
-- scripts/migrations-apply-check.sh hands on (ST_KEEP_CLUSTER); this file
-- builds no cluster and repeats none of that gate's own assertions.
--
-- Fixtures use the d2 prefix so this file can run after the gate's own
-- fixtures (111…1, 222…2, 333…3) and after the a1/b1/c1/d1 matrices.
--
-- Each block ends with `raise notice 'matrix(<name>): ok - …'` ONLY on the
-- success path; the caller requires both names to appear.

set client_min_messages = notice;

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. THE CASCADE IS TOTAL — one statement on the root row walks every table
--    that carries a workspace_id, THROUGH the append-only guards.
-- ═══════════════════════════════════════════════════════════════════════════

insert into public.workspaces (id, name, owner_email)
values ('d2d2d2d2-0000-0000-0000-000000000001', 'matrix-deletion', 'd@example.com');
-- The company that must not lose a row.
insert into public.workspaces (id, name, owner_email)
values ('d2d2d2d2-0000-0000-0000-000000000002', 'matrix-deletion-other', 'o@example.com');

do $$
declare
  ws    uuid := 'd2d2d2d2-0000-0000-0000-000000000001';
  other uuid := 'd2d2d2d2-0000-0000-0000-000000000002';
  mid   uuid := 'd2d2d2d2-0000-0000-0000-000000000011';
  omid  uuid := 'd2d2d2d2-0000-0000-0000-000000000012';
  aid   uuid := 'd2d2d2d2-0000-0000-0000-000000000021';
  t     record;
  n     bigint;
  seeded_tables int := 0;
  survivors text := '';
begin
  -- Rows across the guarded and the ordinary tables, for both companies.
  insert into public.agents (id, workspace_id, display_name, status)
  values (aid, ws, 'Ada', 'active');
  insert into public.missions (id, workspace_id, source, kind, status, title, goal, agent_id)
  values (mid, ws, 'cli', 'machine_queue', 'completed', 'done', 'done', aid),
         (omid, other, 'cli', 'machine_queue', 'running', 'theirs', 'theirs', null);
  insert into public.mission_steps (workspace_id, mission_id, seq, kind, title)
  values (ws, mid, 1, 'note', 'a step'), (other, omid, 1, 'note', 'their step');
  insert into public.objectives (workspace_id, statement, status)
  values (ws, 'ship', 'open'), (other, 'theirs', 'open');
  insert into public.approvals (workspace_id, question, kind, risk)
  values (ws, 'go?', 'judgment', 'medium'),
         (other, 'theirs?', 'judgment', 'medium');
  -- The two append-only tables whose guards permit a delete ONLY when the
  -- parent is gone. A direct delete of these rows is refused; the cascade
  -- must still take them.
  insert into public.mission_outcomes (workspace_id, mission_id, employee_id, verdict)
  values (ws, mid, aid, 'PASS');
  insert into public.twin_snapshots (workspace_id, seq, digest, fold_version, state)
  values (ws, 1, repeat('a', 64), 'v1', '{}'::jsonb),
         (other, 1, repeat('b', 64), 'v1', '{}'::jsonb);

  -- Control: the guard refuses a direct delete while the parent stands.
  begin
    delete from public.twin_snapshots where workspace_id = ws;
    raise exception 'twin_snapshots accepted a direct delete — the guard is gone and this matrix proves nothing';
  exception when restrict_violation then null;
  end;

  -- How many tables actually hold a row for ws before the delete: the loop
  -- below must find them all empty afterwards, and "all" must not be zero.
  for t in
    select c.table_name
      from information_schema.columns c
     where c.table_schema = 'public' and c.column_name = 'workspace_id'
  loop
    execute format('select count(*) from public.%I where workspace_id = $1', t.table_name) into n using ws;
    if n > 0 then seeded_tables := seeded_tables + 1; end if;
  end loop;
  if seeded_tables < 6 then
    raise exception 'only % tables held a row for the company under deletion — the fixture is too thin to prove a cascade', seeded_tables;
  end if;

  -- THE ONE STATEMENT.
  delete from public.workspaces where id = ws;

  -- Every table with a workspace_id column, derived from the catalog — the
  -- same derivation tenant-boundary-scan.mjs makes from the migration text.
  for t in
    select c.table_name
      from information_schema.columns c
     where c.table_schema = 'public' and c.column_name = 'workspace_id'
  loop
    execute format('select count(*) from public.%I where workspace_id = $1', t.table_name) into n using ws;
    if n > 0 then survivors := survivors || t.table_name || '=' || n || ' '; end if;
  end loop;
  if survivors <> '' then
    raise exception 'the cascade was NOT total — rows of the deleted company remain in: %', survivors;
  end if;
  if exists (select 1 from public.workspaces where id = ws) then
    raise exception 'the root row survived its own delete';
  end if;

  -- The other company kept everything.
  select count(*) into n from public.missions where workspace_id = other;
  if n <> 1 then raise exception 'the other company lost its mission (% left)', n; end if;
  select count(*) into n from public.twin_snapshots where workspace_id = other;
  if n <> 1 then raise exception 'the other company lost its snapshot (% left)', n; end if;
  select count(*) into n from public.mission_steps where workspace_id = other;
  if n <> 1 then raise exception 'the other company lost its step (% left)', n; end if;

  raise notice 'matrix(workspace_cascade): ok - % tables held rows, all empty after one delete on the root, other company intact', seeded_tables;
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. THE AUDIT ROW SURVIVES EVERYTHING — no UPDATE, no DELETE, no TRUNCATE,
--    no browser read.
-- ═══════════════════════════════════════════════════════════════════════════

do $$
declare
  n bigint;
begin
  insert into public.workspace_deletions
    (deleted_workspace_id, workspace_name, owner_email_hash, deleted_by, counts, remaining, tables_counted)
  values ('d2d2d2d2-0000-0000-0000-000000000001', 'matrix-deletion', repeat('c', 64), null,
          '{"missions": 1, "twin_snapshots": 1}'::jsonb, '{}'::jsonb, 2);

  -- Its own constraints refuse an address-shaped hash and a non-object count.
  begin
    insert into public.workspace_deletions
      (deleted_workspace_id, workspace_name, owner_email_hash, counts, tables_counted)
    values ('d2d2d2d2-0000-0000-0000-000000000003', 'x', 'd@example.com', '{}'::jsonb, 0);
    raise exception 'workspace_deletions accepted an email address where a digest belongs';
  exception when check_violation then null;
  end;
  begin
    insert into public.workspace_deletions
      (deleted_workspace_id, workspace_name, owner_email_hash, counts, tables_counted)
    values ('d2d2d2d2-0000-0000-0000-000000000003', 'x', repeat('c', 64), '[]'::jsonb, 0);
    raise exception 'workspace_deletions accepted a non-object counts value';
  exception when check_violation then null;
  end;

  begin
    update public.workspace_deletions set tables_counted = 99
     where deleted_workspace_id = 'd2d2d2d2-0000-0000-0000-000000000001';
    raise exception 'workspace_deletions accepted an UPDATE';
  exception when restrict_violation then null;
  end;
  begin
    delete from public.workspace_deletions
     where deleted_workspace_id = 'd2d2d2d2-0000-0000-0000-000000000001';
    raise exception 'workspace_deletions accepted a DELETE';
  exception when restrict_violation then null;
  end;
  begin
    truncate public.workspace_deletions;
    raise exception 'workspace_deletions accepted a TRUNCATE';
  exception when restrict_violation then null;
  end;

  select count(*) into n from public.workspace_deletions
   where deleted_workspace_id = 'd2d2d2d2-0000-0000-0000-000000000001';
  if n <> 1 then raise exception 'the audit row did not survive (% left)', n; end if;

  raise notice 'matrix(workspace_deletions): ok - one row written; digest and shape checks hold; UPDATE, DELETE and TRUNCATE all refused; the row is still there';
end $$;

-- A browser role reads nothing from it.
set role authenticated;
do $$
declare n bigint;
begin
  select count(*) into n from public.workspace_deletions;
  if n <> 0 then raise exception 'authenticated read % workspace_deletions rows', n; end if;
end $$;
reset role;
