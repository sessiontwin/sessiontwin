-- 2026-10-29 · The clocks are scheduled whatever the vault holds at push. (K1, PROD-GATES-2026-10-28 B8)
--
-- ═════════════════════════════════════════════════
-- WHAT WAS WRONG
-- ═════════════════════════════════════════════════
--
-- sessiontwin-advance (20260821093000), sessiontwin-social-publish
-- (20260822120000) and sessiontwin-schedules (20260829171000) were scheduled
-- only if the clock's token was ALREADY in the vault when `supabase db push`
-- ran. A deploy that set the secrets afterwards ended with those three clocks
-- absent from cron.job, a NOTICE in the push log, exit 0, and nothing red —
-- and setting the secret later armed nothing, because nothing ran the DO
-- block again. The gate decided at push time a question that is only true
-- at run time.
--
-- ═════════════════════════════════════════════════
-- WHAT THIS DOES
-- ═════════════════════════════════════════════════
--
-- Schedules the three jobs whenever pg_cron and pg_net are installed, and
-- asks nothing of the vault. Each clock already refuses at RUN time, by name:
-- with its token missing it raises
--   WARNING  <clock>: vault secret <token> missing — … DISARMED, no request sent
-- into cron.job_run_details.return_message and sends nothing — the discipline
-- `sessiontwin_project_url` has kept since 20261024120000 and
-- sessiontwin-advance-all since 20260924100000. Setting a token now arms its
-- clock on the next five-minute run; nothing needs re-scheduling.
--
-- Idempotent: an existing job of the same name is replaced, never stacked.
-- This file also converges a project that already applied the three gated
-- migrations without the tokens (the hosted product), at its next push.
--
-- Choosing ONE clock (docs/CLOCK-RUNBOOK.md, "Pick ONE clock") is still
-- decided by where the advance token lives: path A keeps it out of the vault,
-- so sessiontwin-advance runs disarmed and sends nothing.
--
-- NOT VERIFIED against a hosted project: no agent connects to one.
-- supabase/test/db-matrices/clock-schedule.sql applies this file to a
-- throwaway cluster with pg_cron, pg_net and the vault stood in for.

create or replace function public.sessiontwin_schedule_token_clocks()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  jobs text[][] := array[
    array['sessiontwin-advance',        'select public.sessiontwin_advance_clock()',        'sessiontwin_advance_token'],
    array['sessiontwin-schedules',      'select public.sessiontwin_schedules_clock()',      'sessiontwin_schedules_token'],
    array['sessiontwin-social-publish', 'select public.sessiontwin_social_publish_clock()', 'sessiontwin_social_token']
  ];
  i integer;
  has_token boolean;
begin
  if pg_catalog.to_regclass('cron.job') is null or pg_catalog.to_regnamespace('net') is null then
    raise notice 'schedule_token_clocks: NOT SCHEDULED — pg_cron installed: %, pg_net installed: %. '
                 'This stack cannot host the in-database clocks; use .github/workflows/advance-live.yml '
                 'instead (docs/CLOCK-RUNBOOK.md).',
                 pg_catalog.to_regclass('cron.job') is not null, pg_catalog.to_regnamespace('net') is not null;
    return 0;
  end if;

  for i in 1 .. array_length(jobs, 1) loop
    -- Replace, never stack. Two jobs with one name is two clocks.
    if exists (select 1 from cron.job where jobname = jobs[i][1]) then
      perform cron.unschedule(jobs[i][1]);
    end if;
    perform cron.schedule(jobs[i][1], '*/5 * * * *', jobs[i][2]);

    -- Information only: the schedule above does not depend on it.
    has_token := false;
    if pg_catalog.to_regclass('vault.secrets') is not null then
      execute 'select exists (select 1 from vault.secrets where name = $1)' into has_token using jobs[i][3];
    end if;
    if has_token then
      raise notice 'schedule_token_clocks: SCHEDULED % (*/5) — vault secret % is set, the clock is armed.', jobs[i][1], jobs[i][3];
    else
      raise notice 'schedule_token_clocks: SCHEDULED % (*/5) — vault secret % is NOT set: each run raises a WARNING naming it and sends nothing until '
                   'select vault.create_secret(''<stsa_ token>'', ''%'');', jobs[i][1], jobs[i][3], jobs[i][3];
    end if;
  end loop;
  return array_length(jobs, 1);
end;
$$;

revoke all on function public.sessiontwin_schedule_token_clocks() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.sessiontwin_schedule_token_clocks() from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.sessiontwin_schedule_token_clocks() from authenticated;
  end if;
end;
$$;

select public.sessiontwin_schedule_token_clocks();
