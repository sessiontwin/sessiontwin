-- 2026-09-24 · The clock ticks for every company with open work.
--
-- ═════════════════════════════════════════════════
-- WHAT WAS WRONG
-- ═════════════════════════════════════════════════
--
-- `sessiontwin_advance_clock()` (20260821093000) posts {"action":"advance"}
-- every five minutes with ONE service token held in the vault — the founder's.
-- `advance` runs for the token's workspace, so the cloud clock advanced exactly
-- one company. A stranger's company advanced only while their own Mac was awake
-- and between missions (morning's driveManagementTick). Measured by reading the
-- code, 2026-09-23.
--
-- ═════════════════════════════════════════════════
-- WHAT THIS DOES — and why no new secret
-- ═════════════════════════════════════════════════
--
-- Every five minutes, for each company that has an OPEN objective and has not
-- ticked in the last four minutes, this mints a service token that lives ten
-- minutes, scoped exactly as `advance` requires of a service token
-- (iam.ts SERVICE_TOKEN_OWNER_ACTIONS: advance → mission:enqueue), and calls
-- the same `advance` the founder's clock calls. The token is generated and
-- hashed here, in the database, the way _shared/service-token.ts hashes one
-- (SHA-256 over "sessiontwin-service-account-v1:" || token, lowercase hex), so
-- no long-lived credential exists anywhere: not in the vault, not in a job's
-- command text, not in a backup. Expired clock tokens are deleted each run.
--
-- The founder's own job is left as it is, and their workspace is skipped here: a
-- company holding its own long-lived enqueue token keeps its own clock.
--
-- Founder's ruling 2026-09-23: "yes, only companies with an open objective".
-- A company with nothing open costs nothing: it is never selected.
--
-- ═════════════════════════════════════════════════
-- WHAT THIS DOES NOT DO
-- ═════════════════════════════════════════════════
--
-- It does not make a stranger's work RUN while their Mac sleeps — the work runs
-- on their Mac. It makes their company's management advance: objectives move,
-- missions are enqueued and stalls are seen, so the Mac finds them waiting.

create or replace function public.sessiontwin_advance_all_clock()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  fn_url text;
  ws record;
  tok text;
  fired integer := 0;
begin
  -- The project to call: the vault secret sessiontwin_project_url. None, no request.
  fn_url := public.sessiontwin_functions_url();
  if fn_url is null then
    raise warning 'sessiontwin_advance_all_clock: vault secret sessiontwin_project_url missing or malformed — clock is DISARMED, no request sent';
    return 0;
  end if;
  delete from public.service_tokens
   where token_prefix = 'stsa_clock_'
     and expires_at < now();

  for ws in
    select w.id
      from public.workspaces w
     where exists (
             select 1 from public.objectives o
              where o.workspace_id = w.id
                and o.status in ('open', 'planning', 'executing', 'blocked')
           )
       and (w.last_tick_at is null or w.last_tick_at < now() - interval '4 minutes')
       -- A company that already holds its own long-lived clock token (the
       -- founder's, in the vault, for sessiontwin_advance_clock) keeps that
       -- clock. Both jobs fire in the same minute and last_tick_at is written
       -- only when advance answers, so the four-minute guard alone would let
       -- this one tick their twice.
       and not exists (
             select 1 from public.service_tokens s
              where s.workspace_id = w.id
                and s.token_prefix <> 'stsa_clock_'
                and 'mission:enqueue' = any (s.scopes)
                and (s.expires_at is null or s.expires_at > now())
           )
     order by w.last_tick_at nulls first
     limit 200
  loop
    tok := 'stsa_clock_'
      || replace(gen_random_uuid()::text, '-', '')
      || replace(gen_random_uuid()::text, '-', '');
    insert into public.service_tokens (workspace_id, token_prefix, token_hash, scopes, expires_at)
    values (
      ws.id,
      'stsa_clock_',
      encode(sha256(convert_to('sessiontwin-service-account-v1:' || tok, 'UTF8')), 'hex'),
      array['workspace:read', 'mission:read', 'mission:enqueue'],
      now() + interval '10 minutes'
    );
    perform net.http_post(
      url     := fn_url || '/workspace',
      headers := jsonb_build_object(
                   'Content-Type',  'application/json',
                   'Authorization', 'Bearer ' || tok
                 ),
      body    := '{"action":"advance"}'::jsonb,
      timeout_milliseconds := 30000
    );
    fired := fired + 1;
  end loop;
  return fired;
end;
$$;

revoke all on function public.sessiontwin_advance_all_clock() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.sessiontwin_advance_all_clock() from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.sessiontwin_advance_all_clock() from authenticated;
  end if;
end;
$$;

do $$
declare
  has_cron boolean;
  has_net  boolean;
begin
  select exists (select 1 from pg_available_extensions where name = 'pg_cron') into has_cron;
  select exists (select 1 from pg_available_extensions where name = 'pg_net')  into has_net;
  if not has_cron or not has_net then
    raise notice 'advance_all_clock: NOT SCHEDULED — pg_cron available: %, pg_net available: %.', has_cron, has_net;
    return;
  end if;
  execute 'create extension if not exists pg_cron';
  execute 'create extension if not exists pg_net';
  if exists (select 1 from cron.job where jobname = 'sessiontwin-advance-all') then
    perform cron.unschedule('sessiontwin-advance-all');
  end if;
  perform cron.schedule(
    'sessiontwin-advance-all',
    '*/5 * * * *',
    'select public.sessiontwin_advance_all_clock()'
  );
  raise notice 'advance_all_clock: SCHEDULED as sessiontwin-advance-all (*/5).';
end;
$$;
