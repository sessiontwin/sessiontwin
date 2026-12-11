-- THE CLOCK HISTORY KEEPS FOURTEEN DAYS (prod CRON-1).
--
-- pg_cron writes one row to cron.job_run_details for every run of every job,
-- and never deletes one. The two five-minute clocks (sessiontwin-advance,
-- sessiontwin-advance-all) add 576 rows a day between them; on 2026-09-29 the
-- live table held 12,917 rows going back to 2026-08-21, with no purge (read-only
-- measurement). The history is how the health read and the runbook's verify
-- query tell whether the clock is alive, so it is kept — for fourteen days,
-- which covers every question the runbook asks of it (the last day, the last
-- week) with a week to spare.
--
-- This is the platform's own bookkeeping, not customer data: job_run_details
-- holds the job id, the command text, a status and pg_cron's return message.
-- The customer-data retention periods remain the founder's decision
-- (20260927150000, every period NULL) and nothing here touches them.
--
-- WHAT IS DELETED: rows whose run ended — or, for a row that never recorded an
-- end, started — more than p_keep ago. A row with neither time is kept. A
-- p_keep under one day is refused, so a mistyped call cannot erase the only
-- evidence the clock is ticking.
--
-- The function is SECURITY INVOKER: the job runs as postgres, which may delete
-- from cron.job_run_details (has_table_privilege, live, 2026-09-29: true). No
-- browser role can execute it.
--
-- WRITTEN, NOT APPLIED — it reaches the hosted project only with
-- `supabase db push`. TO DISARM: select cron.unschedule('sessiontwin-cron-history');

create or replace function public.purge_cron_run_details(p_keep interval default interval '14 days')
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  n bigint;
begin
  if p_keep is null or p_keep < interval '1 day' then
    raise exception 'purge_cron_run_details keeps at least one day of clock history, got %', p_keep
      using errcode = '22023';
  end if;
  if pg_catalog.to_regclass('cron.job_run_details') is null then
    raise exception 'purge_cron_run_details: cron.job_run_details does not exist — pg_cron is not installed here'
      using errcode = '42P01';
  end if;
  delete from cron.job_run_details
   where coalesce(end_time, start_time) < pg_catalog.now() - p_keep;
  get diagnostics n = row_count;
  return n;
end;
$$;

comment on function public.purge_cron_run_details(interval) is
  'Deletes cron.job_run_details rows whose run ended (or, with no end, started) more than p_keep ago — default 14 days, never less than one day. Returns the number deleted. Scheduled daily by pg_cron when available (sessiontwin-cron-history).';

revoke all on function public.purge_cron_run_details(interval) from public;
revoke all on function public.purge_cron_run_details(interval) from anon, authenticated;

-- ── THE SCHEDULE — only where pg_cron exists (the guard of 20260927150000) ──
-- SQL inside the database, no pg_net. 03:47 UTC daily: off the hour, and half
-- an hour after sessiontwin-retention (03:17), so the two never overlap.
do $$
declare
  has_cron boolean;
begin
  select exists (select 1 from pg_available_extensions where name = 'pg_cron') into has_cron;
  if not has_cron then
    raise notice 'purge_cron_run_details: NOT SCHEDULED — pg_cron available: %.', has_cron;
    return;
  end if;
  execute 'create extension if not exists pg_cron';
  if exists (select 1 from cron.job where jobname = 'sessiontwin-cron-history') then
    perform cron.unschedule('sessiontwin-cron-history');
  end if;
  perform cron.schedule(
    'sessiontwin-cron-history',
    '47 3 * * *',
    'select public.purge_cron_run_details()'
  );
  raise notice 'purge_cron_run_details: SCHEDULED as sessiontwin-cron-history (daily 03:47 UTC, keeps 14 days).';
end;
$$;
