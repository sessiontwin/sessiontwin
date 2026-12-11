-- THE NINE SECURITY DEFINER GUARDS, ASKED OF A REAL CLUSTER (prod ADV-SEC-2).
--
-- Run by supabase/test/no-browser-role-can-call-a-guard-on-a-real-cluster.test.mjs
-- on the cluster `npm run check:migrations` leaves behind. That gate now
-- reproduces the hosted default function grant (anon, authenticated and
-- service_role get EXECUTE on every new function in public), so the state
-- before 20260930160000 is the state the Supabase advisor read on the live
-- project: all nine executable by both browser roles.
--
-- Three questions, each with its own ok line:
--   definer_guards_grants     no browser role holds EXECUTE; service_role does
--   definer_guards_anon_call  a direct call as anon / authenticated is refused
--                             for want of EXECUTE (42501), not merely because
--                             the function returns `trigger` (0A000)
--   definer_guards_still_fire every guard still refuses, fired by a role that
--                             holds EXECUTE on none of them
-- Everything that writes runs in a transaction that is rolled back.

\set ON_ERROR_STOP 1

create temporary table definer_guard_names (name text primary key) on commit preserve rows;
insert into definer_guard_names values
  ('founder_rulings_append_only'), ('founder_rulings_guard'), ('mission_outcomes_guard'),
  ('model_lane_calls_guard'), ('money_ledger_guard'), ('session_learnings_guard'),
  ('skill_carries_append_only'), ('twin_snapshots_guard'), ('workspace_deletions_guard');

-- 1. THE GRANTS.
do $$
declare
  fn record;
  seen integer := 0;
  missing text;
begin
  select string_agg(g.name, ', ') into missing
    from definer_guard_names g
   where not exists (select 1 from pg_proc p
                      where p.pronamespace = 'public'::regnamespace and p.proname = g.name
                        and p.prosecdef and p.prorettype = 'trigger'::regtype);
  if missing is not null then
    raise exception 'HARNESS: no security definer trigger function named % — the sweep below would ask nothing about it', missing;
  end if;
  for fn in
    select p.oid::regprocedure as sig
      from pg_proc p join definer_guard_names g on g.name = p.proname
     where p.pronamespace = 'public'::regnamespace
  loop
    seen := seen + 1;
    if has_function_privilege('anon', fn.sig, 'execute') then
      raise exception 'anon can execute %', fn.sig;
    end if;
    if has_function_privilege('authenticated', fn.sig, 'execute') then
      raise exception 'authenticated can execute %', fn.sig;
    end if;
    if not has_function_privilege('service_role', fn.sig, 'execute') then
      raise exception 'service_role lost EXECUTE on %', fn.sig;
    end if;
  end loop;
  if seen <> 9 then
    raise exception 'HARNESS: % guard functions asked about, not nine', seen;
  end if;
  raise notice 'matrix(definer_guards_grants): ok - neither browser role can execute any of the nine guards; service_role can execute each';
end $$;

-- 2. A DIRECT CALL, AS EACH BROWSER ROLE. The sqlstate is the point: before
-- 20260930160000 the call reached the function and PostgreSQL refused it as a
-- trigger function called directly (0A000); now it never gets that far (42501).
create function pg_temp.call_every_guard_as(p_role text) returns integer
language plpgsql as $$
declare
  names text[];
  g text;
  refused integer := 0;
begin
  -- Read as postgres, before the role changes: the browser roles cannot read
  -- this session's temp table, and must not need to.
  select array_agg(name order by name) into names from definer_guard_names;
  -- A browser role without USAGE on public would also be refused with 42501,
  -- by the schema and not by the function — a green this matrix must not give.
  if not has_schema_privilege(p_role, 'public', 'usage') then
    raise exception 'HARNESS: % has no USAGE on schema public, so a 42501 below would be the schema refusing, not the function', p_role;
  end if;
  foreach g in array names loop
    execute format('set local role %I', p_role);
    begin
      execute format('select public.%I()', g);
      reset role;
      raise exception '% called public.%() and it returned', p_role, g;
    exception
      when insufficient_privilege then
        if sqlerrm not like 'permission denied for function%' then
          reset role;
          raise exception '% was refused public.%() by something other than its EXECUTE grant: %', p_role, g, sqlerrm;
        end if;
        refused := refused + 1;
      when feature_not_supported then
        reset role;
        raise exception '% can still EXECUTE public.%(): the call reached the function and was refused only because it returns trigger (%)', p_role, g, sqlerrm;
    end;
    reset role;
  end loop;
  return refused;
end $$;

begin;
do $$
declare n integer;
begin
  n := pg_temp.call_every_guard_as('anon');
  if n <> 9 then raise exception 'anon: % of 9 calls refused for want of EXECUTE', n; end if;
  n := pg_temp.call_every_guard_as('authenticated');
  if n <> 9 then raise exception 'authenticated: % of 9 calls refused for want of EXECUTE', n; end if;
  raise notice 'matrix(definer_guards_anon_call): ok - all nine refused to anon and to authenticated with insufficient_privilege (42501)';
end $$;
rollback;

-- 3. THE TRIGGERS STILL FIRE. `st_guard_prober` holds table privileges and
-- bypasses row level security, and holds EXECUTE on none of the nine: if firing
-- a trigger checked EXECUTE, every write below would fail with 42501 instead of
-- the guard's own refusal, and the valid ruling would not be written at all.
begin;
create role st_guard_prober nologin bypassrls;
grant usage on schema public to st_guard_prober;
grant select, insert, update, delete, truncate on all tables in schema public to st_guard_prober;
-- The names list is this session's temp table; the prober reads it to enumerate.
grant select on definer_guard_names to st_guard_prober;

do $$
declare n integer;
begin
  select count(*) into n
    from pg_proc p join definer_guard_names g on g.name = p.proname
   where p.pronamespace = 'public'::regnamespace
     and has_function_privilege('st_guard_prober', p.oid, 'execute');
  if n <> 0 then raise exception 'HARNESS: the prober can execute % of the guards, so it proves nothing about firing without EXECUTE', n; end if;
end $$;

insert into auth.users (id, email) values ('d5d5d5d5-0000-0000-0000-0000000000a1', 'guard-owner@example.com');
insert into public.workspaces (id, name, owner_email)
values ('d5d5d5d5-0000-0000-0000-000000000001', 'definer guard matrix', 'guard-owner@example.com');

set local role st_guard_prober;

-- Row level: founder_rulings_guard, on INSERT and on UPDATE.
do $$
declare n integer;
begin
  -- A valid ruling is written: the guard ran, as its definer, and read
  -- auth.users — a table the prober has no privilege on at all.
  insert into public.founder_rulings (workspace_id, ruled_by, subject_kind, subject_path, subject_digest, ruling, reason)
  values ('d5d5d5d5-0000-0000-0000-000000000001', 'd5d5d5d5-0000-0000-0000-0000000000a1',
          'document', 'matrix/definer-guards.md', repeat('d', 64),
          'accepted', 'definer guard matrix fixture ruling');
  select count(*) into n from public.founder_rulings where subject_path = 'matrix/definer-guards.md';
  if n <> 1 then raise exception 'a valid ruling written by a role without EXECUTE on the guard was not stored (% rows)', n; end if;

  begin
    insert into public.founder_rulings (workspace_id, ruled_by, subject_kind, subject_path, subject_digest, ruling, reason)
    values ('d5d5d5d5-0000-0000-0000-000000000001', 'd5d5d5d5-0000-0000-0000-0000000000ff',
            'document', 'matrix/stranger.md', repeat('e', 64),
            'accepted', 'a stranger may not rule on this company');
    raise exception 'founder_rulings_guard did not fire: a stranger''s ruling was stored';
  exception when insufficient_privilege then
    if sqlerrm not like 'founder_rulings.ruled_by must be a human account%' then
      raise exception 'the stranger''s ruling was refused, but not by founder_rulings_guard: %', sqlerrm;
    end if;
  end;

  begin
    update public.founder_rulings set reason = 'rewritten after the fact by a prober'
     where subject_path = 'matrix/definer-guards.md';
    raise exception 'founder_rulings_guard did not fire: a ruling was edited';
  exception when restrict_violation then null;
  end;
end $$;

-- Statement level: every TRUNCATE trigger whose function is one of the nine,
-- enumerated from pg_trigger rather than a list of tables.
do $$
declare
  t record;
  fired integer := 0;
  funcs text[] := array[]::text[];
begin
  for t in
    select distinct c.oid::regclass as rel, c.relname, p.proname
      from pg_trigger tg
      join pg_class c on c.oid = tg.tgrelid
      join pg_proc p on p.oid = tg.tgfoid
      join definer_guard_names g on g.name = p.proname
     where not tg.tgisinternal
       and (tg.tgtype & 32) <> 0          -- TRIGGER_TYPE_TRUNCATE
     order by 1
  loop
    -- CASCADE, because some of these tables are referenced by a foreign key
    -- and PostgreSQL refuses a plain TRUNCATE of those before any trigger
    -- runs. The explicitly named table's triggers fire first, and each guard
    -- names its own table, so the refusal is attributed by its message.
    begin
      execute format('truncate table %s cascade', t.rel);
      raise exception 'the TRUNCATE guard on % (public.%) did not fire — the table was emptied', t.rel, t.proname;
    exception when restrict_violation then
      if sqlerrm not like t.relname || ' cannot be truncated%' then
        raise exception 'TRUNCATE of % was refused, but not by its own guard: %', t.rel, sqlerrm;
      end if;
      fired := fired + 1;
      if not (t.proname = any(funcs)) then funcs := funcs || t.proname::text; end if;
    end;
  end loop;
  -- Ten tables carry a truncate guard (money_ledger_guard covers three); every
  -- guard but founder_rulings_guard, which is row level only, is one of them.
  if fired < 10 then raise exception 'HARNESS: only % truncate guards fired — expected at least ten', fired; end if;
  if cardinality(funcs) <> 8 then
    raise exception 'HARNESS: truncate guards fired from % distinct functions, not eight: %', cardinality(funcs), funcs;
  end if;
  raise notice 'matrix(definer_guards_still_fire): ok - founder_rulings_guard admitted a valid ruling and refused a stranger and an edit; % TRUNCATE guards across % functions refused, all fired by a role holding EXECUTE on none of them', fired, cardinality(funcs);
end $$;
rollback;
