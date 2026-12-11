-- THE CLOCKS ARE SCHEDULED WHATEVER THE VAULT HOLDS AT PUSH, ASKED OF A REAL CLUSTER (K1).
--
-- Run by supabase/test/the-clocks-are-scheduled-whatever-the-vault-holds-at-push.test.mjs
-- on the cluster `npm run check:migrations` leaves behind (ST_KEEP_CLUSTER).
-- Stock PostgreSQL has no pg_cron and no pg_net, so inside a transaction that
-- is rolled back this file stands in for exactly what the migration and the
-- clocks touch: cron.job / cron.schedule / cron.unschedule (a duplicate name
-- STACKS here, so a migration that forgets to replace is caught), net.http_post
-- (records instead of sending) and vault.decrypted_secrets.
--
-- Then it applies the real migration file, twice, with NO clock token in the
-- vault — the deploy that sets its secrets after `db push` — and asks:
--   1. are sessiontwin-advance, -schedules and -social-publish each in cron.job once?
--   2. does each job's own command send nothing while its token is missing?
--   3. once the tokens are set, with nothing re-scheduled, does each job's
--      command call the plane with its own token?
-- Each block ends with `raise notice 'matrix(<name>): ok - …'` only on the path
-- where every assertion above it held; any failure raises instead.

\set ON_ERROR_STOP 1

begin;

do $$
begin
  if pg_catalog.to_regclass('cron.job') is not null then
    raise exception 'HARNESS: this cluster already has cron.job — the stand-in below would shadow nothing and prove something else';
  end if;
end $$;

create schema cron;
create table cron.job (jobid bigserial primary key, schedule text, command text, jobname text);
create function cron.schedule(job_name text, schedule text, command text) returns bigint
language sql as $$
  insert into cron.job (schedule, command, jobname) values (schedule, command, job_name) returning jobid;
$$;
create function cron.unschedule(job_name text) returns boolean
language plpgsql as $$
begin
  delete from cron.job where jobname = job_name;
  return found;
end $$;

create schema if not exists net;
create table net.matrix_requests (url text, headers jsonb, body jsonb);
create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer)
returns bigint language sql as $$
  insert into net.matrix_requests values (url, headers, body);
  select count(*) from net.matrix_requests;
$$;
create table vault.decrypted_secrets (name text, decrypted_secret text);
-- The project is named; NO clock token is in the vault at push time.
insert into vault.decrypted_secrets values ('sessiontwin_project_url', 'https://clock-schedule-matrix.invalid');

-- `db push`, then a second push of the same file: idempotent, never stacked.
\ir ../../migrations/20261029120000_the_clocks_are_scheduled_whatever_the_vault_holds_at_push.sql
\ir ../../migrations/20261029120000_the_clocks_are_scheduled_whatever_the_vault_holds_at_push.sql

do $$
declare
  want text[][] := array[
    array['sessiontwin-advance',        'select public.sessiontwin_advance_clock()'],
    array['sessiontwin-schedules',      'select public.sessiontwin_schedules_clock()'],
    array['sessiontwin-social-publish', 'select public.sessiontwin_social_publish_clock()']
  ];
  n integer;
  j cron.job;
  i integer;
begin
  for i in 1 .. array_length(want, 1) loop
    select count(*) into n from cron.job where jobname = want[i][1];
    if n <> 1 then
      raise exception '% is in cron.job % times after two pushes with no token in the vault (want exactly 1): %',
        want[i][1], n, (select jsonb_agg(to_jsonb(c)) from cron.job c);
    end if;
    select * into j from cron.job where jobname = want[i][1];
    if j.schedule <> '*/5 * * * *' or j.command <> want[i][2] then
      raise exception '% is scheduled as (%, %), want (*/5 * * * *, %)', want[i][1], j.schedule, j.command, want[i][2];
    end if;
  end loop;
  raise notice 'matrix(clocks_scheduled_without_tokens): ok - the three clocks are in cron.job once each, every five minutes';
end;
$$;

-- Each job's own command, as pg_cron would run it, with its token missing.
-- The WARNING naming the missing secret goes to stderr; the runner reads it.
do $$
declare
  j record;
  n integer;
begin
  for j in select jobname, command from cron.job
            where jobname in ('sessiontwin-advance', 'sessiontwin-schedules', 'sessiontwin-social-publish')
            order by jobname loop
    execute j.command;
  end loop;
  select count(*) into n from net.matrix_requests;
  if n <> 0 then
    raise exception 'a clock with no token sent % request(s): %', n, (select jsonb_agg(to_jsonb(r)) from net.matrix_requests r);
  end if;
  raise notice 'matrix(clocks_refuse_without_tokens): ok - every job ran and sent nothing while its token is missing';
end;
$$;

-- The tokens arrive AFTER the push. Nothing is re-scheduled; the same jobs run.
insert into vault.decrypted_secrets values
  ('sessiontwin_advance_token',   'stsa_matrix_clock_schedule_advance'),
  ('sessiontwin_schedules_token', 'stsa_matrix_clock_schedule_schedules'),
  ('sessiontwin_social_token',    'stsa_matrix_clock_schedule_social');

do $$
declare
  j record;
  want text[][] := array[
    array['stsa_matrix_clock_schedule_advance',   '{"action": "advance"}'],
    array['stsa_matrix_clock_schedule_schedules', '{"action": "schedules_due"}'],
    array['stsa_matrix_clock_schedule_social',    '{"action": "social_publish_due"}']
  ];
  n integer;
  i integer;
begin
  for j in select jobname, command from cron.job
            where jobname in ('sessiontwin-advance', 'sessiontwin-schedules', 'sessiontwin-social-publish')
            order by jobname loop
    execute j.command;
  end loop;
  for i in 1 .. array_length(want, 1) loop
    select count(*) into n from net.matrix_requests
     where headers->>'Authorization' = 'Bearer ' || want[i][1]
       and url = 'https://clock-schedule-matrix.invalid/functions/v1/workspace'
       and body = want[i][2]::jsonb;
    if n <> 1 then
      raise exception 'after its token was set, the job holding % made % matching request(s), want 1: %',
        want[i][1], n, (select jsonb_agg(to_jsonb(r)) from net.matrix_requests r);
    end if;
  end loop;
  raise notice 'matrix(clocks_arm_when_tokens_set_after_push): ok - each job called the plane with its own token, nothing re-scheduled';
end;
$$;

rollback;
