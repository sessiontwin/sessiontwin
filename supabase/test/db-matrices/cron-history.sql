-- THE CLOCK HISTORY KEEPS FOURTEEN DAYS, ASKED OF A REAL CLUSTER (prod CRON-1).
--
-- Run by supabase/test/the-clock-history-keeps-fourteen-days-on-a-real-cluster.test.mjs
-- on the cluster `npm run check:migrations` leaves behind. Stock PostgreSQL
-- has no pg_cron, so this matrix stands up cron.job_run_details with pg_cron
-- 1.6's own columns inside a transaction that is rolled back. What it can
-- prove here is the purge function; that pg_cron runs it on schedule is
-- NOT_MEASURED until the migration is pushed and cron.job is read.

\set ON_ERROR_STOP 1

begin;

do $$
begin
  if pg_catalog.to_regclass('cron.job_run_details') is not null then
    raise exception 'HARNESS: this cluster already has cron.job_run_details — the stand-in below would shadow nothing and prove something else';
  end if;
end $$;

create schema cron;
create table cron.job_run_details (
  jobid          bigint,
  runid          bigint primary key,
  job_pid        integer,
  database       text,
  username       text,
  command        text,
  status         text,
  return_message text,
  start_time     timestamptz,
  end_time       timestamptz
);

insert into cron.job_run_details (jobid, runid, command, status, return_message, start_time, end_time) values
  (1, 1, 'select public.sessiontwin_advance_clock()', 'succeeded', '1 row', now() - interval '30 days',             now() - interval '30 days' + interval '1 second'),
  (1, 2, 'select public.sessiontwin_advance_clock()', 'succeeded', '1 row', now() - interval '15 days',             now() - interval '15 days' + interval '1 second'),
  (1, 3, 'select public.sessiontwin_advance_clock()', 'failed',    'boom',  now() - interval '20 days',             null),
  (1, 4, 'select public.sessiontwin_advance_clock()', 'succeeded', '1 row', now() - interval '13 days 23 hours',    now() - interval '13 days 23 hours' + interval '1 second'),
  (1, 5, 'select public.sessiontwin_advance_clock()', 'succeeded', '1 row', now() - interval '1 hour',              now() - interval '1 hour' + interval '1 second'),
  (3, 6, 'select public.enforce_retention()',        'running',   null,    now() - interval '1 minute',            null),
  (3, 7, 'select public.enforce_retention()',        'starting',  null,    null,                                   null);

do $$
declare
  n bigint;
  kept bigint[];
begin
  -- A keep under one day is refused, and deletes nothing.
  begin
    perform public.purge_cron_run_details(interval '1 hour');
    raise exception 'a one-hour keep was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.purge_cron_run_details(null);
    raise exception 'a NULL keep was accepted';
  exception when invalid_parameter_value then null;
  end;
  select count(*) into n from cron.job_run_details;
  if n <> 7 then raise exception 'a refused call deleted % rows', 7 - n; end if;

  -- The default is fourteen days: runs 1 and 2 (ended 30 and 15 days ago) and
  -- run 3 (no end, started 20 days ago) go; everything younger stays, and so
  -- does the row with neither time.
  n := public.purge_cron_run_details();
  if n <> 3 then raise exception 'the fourteen-day purge deleted % rows, not 3', n; end if;
  select array_agg(runid order by runid) into kept from cron.job_run_details;
  if kept is distinct from array[4, 5, 6, 7]::bigint[] then
    raise exception 'after the purge the kept runs are %, not {4,5,6,7}', kept;
  end if;

  -- Idempotent: a second run the same day deletes nothing.
  n := public.purge_cron_run_details();
  if n <> 0 then raise exception 'a second purge deleted % rows', n; end if;

  -- An explicit, longer keep is honoured.
  n := public.purge_cron_run_details(interval '30 days');
  if n <> 0 then raise exception 'a thirty-day purge deleted % rows younger than thirty days', n; end if;

  raise notice 'matrix(cron_history_purge): ok - 3 rows older than 14 days deleted, 4 kept (13d23h, 1h, running, never-started); keeps under a day and NULL refused; a second run deletes 0';
end $$;

rollback;

-- NO BROWSER ROLE CAN RUN IT. Its search path is pinned (the gate checks every
-- function for that); this asks the grants.
do $$
declare sig regprocedure := 'public.purge_cron_run_details(interval)';
begin
  if has_function_privilege('anon', sig, 'execute') then raise exception 'anon can execute %', sig; end if;
  if has_function_privilege('authenticated', sig, 'execute') then raise exception 'authenticated can execute %', sig; end if;
  if (select prosecdef from pg_proc where oid = sig) then
    raise exception '% is SECURITY DEFINER — it must run with the caller''s (the cron job owner''s) privileges', sig;
  end if;
  raise notice 'matrix(cron_history_grants): ok - neither browser role can execute purge_cron_run_details; it is SECURITY INVOKER';
end $$;

-- AND WITHOUT pg_cron IT SAYS SO rather than deleting from nowhere.
do $$
begin
  perform public.purge_cron_run_details();
  raise exception 'the purge returned on a cluster with no cron.job_run_details';
exception when undefined_table then
  raise notice 'matrix(cron_history_no_cron): ok - with no cron.job_run_details the purge refuses (42P01)';
end $$;
