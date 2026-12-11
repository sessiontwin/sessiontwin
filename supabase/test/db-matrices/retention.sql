-- Nothing is deleted for age until a period is named — asked of a real
-- database. Run by a-retention-period-nobody-set-deletes-nothing.test.mjs
-- against the cluster scripts/migrations-apply-check.sh hands on
-- (ST_KEEP_CLUSTER), the same way account-deletion.sql does. This file builds
-- no cluster and repeats none of that gate's own assertions.
--
-- Fixtures use the e5 prefix. The block ends with
-- `raise notice 'matrix(retention): ok - …'` ONLY on the success path; the
-- caller requires that name to appear.
--
-- WHAT ONLY POSTGRES CAN SHOW: that a NULL period really deletes nothing, that
-- a set period deletes only older rows of its own table, that the per-run
-- batch cap holds, that every call writes exactly one audit row, and that the
-- browser roles can neither read the policies nor call the job while
-- service_role can change a period and nothing else.

set client_min_messages = notice;

-- ── FIXTURES ────────────────────────────────────────────────────────────────
insert into public.workspaces (id, name, owner_email)
values ('e5e5e5e5-0000-0000-0000-000000000001', 'matrix-retention', 'e5@example.com');

-- device_pairing_misses: five rows forty days old, two from today.
insert into public.device_pairing_misses (actor, window_start, misses)
select 'e5-old-' || g, now() - interval '40 days' - (g || ' minutes')::interval, 1
  from generate_series(1, 5) g;
insert into public.device_pairing_misses (actor, window_start, misses)
values ('e5-new-1', now(), 1), ('e5-new-2', now() - interval '1 hour', 1);

-- idempotency_keys: old rows in a category whose period stays NULL.
insert into public.idempotency_keys (workspace_id, key, created_at)
select 'e5e5e5e5-0000-0000-0000-000000000001', 'e5-key-' || g, now() - interval '400 days'
  from generate_series(1, 3) g;

-- mission_steps: an old step of a RUNNING mission, and an old and a new step
-- of a COMPLETED one.
insert into public.missions (id, workspace_id, source, kind, status, title, goal)
values
  ('e5e5e5e5-0000-0000-0000-0000000000a1', 'e5e5e5e5-0000-0000-0000-000000000001', 'cli', 'machine_queue', 'running', 'e5 live', 'e5 live'),
  ('e5e5e5e5-0000-0000-0000-0000000000a2', 'e5e5e5e5-0000-0000-0000-000000000001', 'cli', 'machine_queue', 'completed', 'e5 done', 'e5 done');
insert into public.mission_steps (mission_id, workspace_id, seq, kind, title, created_at)
values
  ('e5e5e5e5-0000-0000-0000-0000000000a1', 'e5e5e5e5-0000-0000-0000-000000000001', 1, 'note', 'e5 live old', now() - interval '400 days'),
  ('e5e5e5e5-0000-0000-0000-0000000000a2', 'e5e5e5e5-0000-0000-0000-000000000001', 1, 'note', 'e5 done old', now() - interval '400 days'),
  ('e5e5e5e5-0000-0000-0000-0000000000a2', 'e5e5e5e5-0000-0000-0000-000000000001', 2, 'note', 'e5 done new', now());

-- A snapshot of every table in public, to prove "nothing else" by count.
create temp table e5_before as
select c.relname::text as t, 0::bigint as n
  from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
 where ns.nspname = 'public' and c.relkind = 'r';
do $$
declare r record; k bigint;
begin
  for r in select t from e5_before loop
    execute format('select count(*) from public.%I', r.t) into k;
    update e5_before set n = k where t = r.t;
  end loop;
end $$;

-- ── 1. SEEDED NULL, AND A NULL RUN DELETES NOTHING ──────────────────────────
do $$
declare
  n_rows int; n_set int; runs_before bigint; runs_after bigint; r jsonb; run record;
  k bigint; bad text := '';
  e record;
begin
  select count(*), count(period) into n_rows, n_set from public.retention_policies;
  if n_rows < 1 then raise exception 'no retention category was seeded'; end if;
  if n_set <> 0 then raise exception '% categories arrived with a period set — the migration chose a period', n_set; end if;
  if n_rows <> (select count(*) from public.retention_targets()) then
    raise exception 'seeded % categories but the fixed map names %', n_rows, (select count(*) from public.retention_targets());
  end if;

  select count(*) into runs_before from public.retention_runs;
  r := public.enforce_retention();
  select count(*) into runs_after from public.retention_runs;
  if runs_after <> runs_before + 1 then
    raise exception 'a NULL run wrote % audit rows, not 1', runs_after - runs_before;
  end if;
  select * into run from public.retention_runs order by id desc limit 1;
  if run.outcome <> 'ran' or run.deleted_total <> 0 or run.categories_set <> 0
     or run.categories_not_set <> n_rows then
    raise exception 'the NULL run''s audit row is wrong: outcome %, deleted %, set %, not_set % (of %)',
      run.outcome, run.deleted_total, run.categories_set, run.categories_not_set, n_rows;
  end if;
  if jsonb_array_length(run.results) <> n_rows
     or exists (select 1 from jsonb_array_elements(run.results) x where x->>'outcome' <> 'not_set') then
    raise exception 'a NULL run recorded something other than not_set: %', run.results;
  end if;

  for e in select t, n from e5_before loop
    continue when e.t = 'retention_runs';
    execute format('select count(*) from public.%I', e.t) into k;
    if k <> e.n then bad := bad || format('%s %s->%s ', e.t, e.n, k); end if;
  end loop;
  if bad <> '' then raise exception 'a run with every period NULL changed row counts: %', bad; end if;
end $$;

-- ── 2. THE PERIOD'S OWN GUARDS ──────────────────────────────────────────────
do $$
begin
  begin
    update public.retention_policies set period = interval '90 days' where category = 'device_pairing_misses';
    raise exception 'a period was accepted with nobody named in updated_by';
  exception when check_violation then null;
  end;
  begin
    update public.retention_policies set period = '30', updated_by = 'matrix' where category = 'device_pairing_misses';
    raise exception 'a period of ''30'' (thirty seconds) was accepted — the one-day floor is gone';
  exception when check_violation then null;
  end;
  begin
    update public.retention_policies set target_table = 'founder_rulings' where category = 'device_pairing_misses';
    raise exception 'a category''s target table was changed — targets are fixed by migration';
  exception when restrict_violation then null;
  end;
end $$;

-- ── 3. A SET PERIOD DELETES ONLY OLDER ROWS OF ITS OWN TABLE, IN BOUNDED BATCHES
update public.retention_policies
   set period = interval '30 days', updated_by = 'matrix', batch_size = 2, max_batches = 2
 where category = 'device_pairing_misses';

do $$
declare
  r jsonb; run record; x jsonb; k bigint; bad text := ''; e record;
  runs_before bigint;
begin
  select count(*) into runs_before from public.retention_runs;
  r := public.enforce_retention();
  select * into run from public.retention_runs order by id desc limit 1;
  if (select count(*) from public.retention_runs) <> runs_before + 1 then
    raise exception 'a run wrote more or fewer than one audit row';
  end if;
  select v into x from jsonb_array_elements(run.results) v where v->>'category' = 'device_pairing_misses';
  -- Five old rows, batches of two, at most two batches: exactly four go.
  if (x->>'outcome') <> 'enforced' or (x->>'deleted')::int <> 4 or (x->>'batches')::int <> 2
     or (x->>'capped')::boolean is not true then
    raise exception 'the batch bound did not hold: %', x;
  end if;
  if run.deleted_total <> 4 or run.categories_set <> 1 then
    raise exception 'audit row totals are wrong: deleted % set %', run.deleted_total, run.categories_set;
  end if;
  select count(*) into k from public.device_pairing_misses where actor like 'e5-old-%';
  if k <> 1 then raise exception 'expected 1 old row left after the capped run, found %', k; end if;
  select count(*) into k from public.device_pairing_misses where actor like 'e5-new-%';
  if k <> 2 then raise exception 'a row younger than the period was deleted (% of 2 left)', k; end if;

  -- Nothing else moved: every other table has the count it had at the start.
  for e in select t, n from e5_before loop
    continue when e.t in ('retention_runs', 'device_pairing_misses');
    execute format('select count(*) from public.%I', e.t) into k;
    if k <> e.n then bad := bad || format('%s %s->%s ', e.t, e.n, k); end if;
  end loop;
  if bad <> '' then raise exception 'a period on one category changed other tables: %', bad; end if;

  -- The next run takes the last old row and reports it is no longer capped.
  r := public.enforce_retention();
  select * into run from public.retention_runs order by id desc limit 1;
  select v into x from jsonb_array_elements(run.results) v where v->>'category' = 'device_pairing_misses';
  if (x->>'deleted')::int <> 1 or (x->>'capped')::boolean is not false then
    raise exception 'the second run did not finish the category: %', x;
  end if;
  select count(*) into k from public.device_pairing_misses where actor like 'e5-%';
  if k <> 2 then raise exception 'after two runs expected the 2 young rows, found %', k; end if;
  select count(*) into k from public.idempotency_keys where key like 'e5-key-%';
  if k <> 3 then raise exception 'a NULL category (idempotency_keys) lost rows: % of 3', k; end if;
end $$;

-- ── 4. A CATEGORY'S FIXED SCOPE: a live mission's steps are never removed ───
update public.retention_policies
   set period = interval '30 days', updated_by = 'matrix'
 where category = 'mission_steps';

do $$
declare k bigint;
begin
  perform public.enforce_retention();
  if not exists (select 1 from public.mission_steps where title = 'e5 live old') then
    raise exception 'an old step of a RUNNING mission was deleted';
  end if;
  if exists (select 1 from public.mission_steps where title = 'e5 done old') then
    raise exception 'an old step of a completed mission survived a set period';
  end if;
  if not exists (select 1 from public.mission_steps where title = 'e5 done new') then
    raise exception 'a young step of a completed mission was deleted';
  end if;
  select count(*) into k from public.missions where id in
    ('e5e5e5e5-0000-0000-0000-0000000000a1', 'e5e5e5e5-0000-0000-0000-0000000000a2');
  if k <> 2 then raise exception 'a mission row went with its steps'; end if;
end $$;

-- ── 5. A ROW THE FIXED MAP DOES NOT KNOW DELETES NOTHING ────────────────────
-- Only the owner can do this at all (service_role may not insert or move a
-- target). The trigger is bypassed deliberately to plant the tamper.
alter table public.retention_policies disable trigger retention_policies_touch_trg;
update public.retention_policies set target_table = 'idempotency_keys', date_column = 'created_at'
 where category = 'device_pairing_misses';
alter table public.retention_policies enable trigger retention_policies_touch_trg;
insert into public.retention_policies (category, target_table, date_column, holds, period, updated_by)
values ('e5_unknown', 'idempotency_keys', 'created_at', 'planted', interval '1 day', 'matrix');

do $$
declare run record; x jsonb; y jsonb; k bigint;
begin
  perform public.enforce_retention();
  select * into run from public.retention_runs order by id desc limit 1;
  select v into x from jsonb_array_elements(run.results) v where v->>'category' = 'device_pairing_misses';
  select v into y from jsonb_array_elements(run.results) v where v->>'category' = 'e5_unknown';
  if (x->>'outcome') <> 'refused' or (y->>'outcome') <> 'refused' then
    raise exception 'a tampered or unknown category was not refused: % / %', x, y;
  end if;
  if run.categories_refused < 2 then
    raise exception 'audit row counts % refused, expected at least 2', run.categories_refused;
  end if;
  select count(*) into k from public.idempotency_keys where key like 'e5-key-%';
  if k <> 3 then raise exception 'a planted row reached idempotency_keys: % of 3 left', k; end if;
end $$;

delete from public.retention_policies where category = 'e5_unknown';
alter table public.retention_policies disable trigger retention_policies_touch_trg;
update public.retention_policies set target_table = 'device_pairing_misses', date_column = 'window_start'
 where category = 'device_pairing_misses';
alter table public.retention_policies enable trigger retention_policies_touch_trg;

-- ── 6. THE BROWSER ROLES SEE NOTHING AND CALL NOTHING ───────────────────────
do $$
declare who text; k bigint;
begin
  foreach who in array array['anon', 'authenticated'] loop
    execute format('set local role %I', who);
    select count(*) into k from public.retention_policies;
    if k <> 0 then reset role; raise exception '% read % retention_policies rows', who, k; end if;
    select count(*) into k from public.retention_runs;
    if k <> 0 then reset role; raise exception '% read % retention_runs rows', who, k; end if;
    update public.retention_policies set period = interval '1 day', updated_by = who;
    get diagnostics k = row_count;
    if k <> 0 then reset role; raise exception '% updated % retention_policies rows', who, k; end if;
    begin
      insert into public.retention_policies (category, target_table, date_column, holds)
      values ('e5_browser', 'idempotency_keys', 'created_at', 'x');
      reset role;
      raise exception '% inserted a retention category', who;
    exception when insufficient_privilege then null;
    end;
    begin
      perform public.enforce_retention();
      reset role;
      raise exception '% called enforce_retention()', who;
    exception when insufficient_privilege then null;
    end;
    reset role;
  end loop;
end $$;

-- ── 7. service_role CHANGES A PERIOD AND NOTHING ELSE ───────────────────────
do $$
declare k bigint;
begin
  set local role service_role;
  update public.retention_policies set period = interval '2 days', updated_by = 'service'
   where category = 'social_publish_attempt';
  get diagnostics k = row_count;
  if k <> 1 then reset role; raise exception 'service_role could not set a period (% rows)', k; end if;
  begin
    update public.retention_policies set target_table = 'founder_rulings' where category = 'social_publish_attempt';
    reset role; raise exception 'service_role moved a category''s target';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.retention_policies set max_batches = 1000 where category = 'social_publish_attempt';
    reset role; raise exception 'service_role changed the batch bound';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.retention_policies (category, target_table, date_column, holds)
    values ('e5_service', 'idempotency_keys', 'created_at', 'x');
    reset role; raise exception 'service_role inserted a category';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.retention_policies where category = 'social_publish_attempt';
    reset role; raise exception 'service_role deleted a category';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.retention_runs;
    reset role; raise exception 'service_role deleted the retention audit';
  exception when insufficient_privilege then null;
  end;
  perform public.enforce_retention();
  select count(*) into k from public.retention_runs;
  if k < 1 then reset role; raise exception 'service_role cannot read the audit'; end if;
  reset role;
end $$;

do $$ begin raise notice 'matrix(retention): ok - NULL deletes nothing, set period deletes only older rows of its own table, batch cap holds, one audit row per run, tamper refused, browser roles shut out'; end $$;
