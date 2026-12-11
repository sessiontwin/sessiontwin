-- ═══════════════════════════════════════════════════════════════════════════
-- THE SCHEDULES CLOCK. Written 2026-08-29. DISARMED BY DEFAULT.
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Third sibling of 20260821093000_pg_cron_advance_clock.sql and
-- 20260822120000_pg_cron_social_publish.sql — same guards, same refusal to
-- fire without a credential, same NOTICE-not-ERROR discipline so an accidental
-- `db push` cannot half-arm anything. Read the advance clock's header first;
-- everything it says about verifying a firing applies here unchanged.
--
-- WHY ITS OWN JOB rather than riding `advance`: a failing schedule sweep must
-- not take the company tick down, and the founder must be able to stop
-- standing instructions from enqueuing without stopping the company from
-- thinking. Same separation Social earned, for the same reason.
--
-- DIFFERENT CREDENTIAL, deliberately: the token in
-- `sessiontwin_schedules_token` must carry `mission:enqueue` — the handler
-- refuses without it. The social token's `integration:use` will NOT enqueue
-- missions, and this token will not publish. One token, one power.
--
-- TO ARM (founder, SQL editor of the live project, AFTER db push):
--   0. sessiontwin_project_url in the vault (20260821093000, step 0)
--   1. mint an stsa_ token with the `mission:enqueue` scope
--   2. select vault.create_secret('<stsa_ token>', 'sessiontwin_schedules_token');
--   3. re-run this DO block (idempotent — replaces the job, never stacks one)
--
-- TO DISARM: select cron.unschedule('sessiontwin-schedules');
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function public.sessiontwin_schedules_clock()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  fn_url text;
  tok text;
  req bigint;
begin
  -- The project to call: the vault secret sessiontwin_project_url. None, no request.
  fn_url := public.sessiontwin_functions_url();
  if fn_url is null then
    raise warning 'sessiontwin_schedules_clock: vault secret sessiontwin_project_url missing or malformed — clock is DISARMED, no request sent';
    return null;
  end if;
  select decrypted_secret into tok
    from vault.decrypted_secrets
   where name = 'sessiontwin_schedules_token'
   limit 1;

  if tok is null then
    raise warning 'sessiontwin_schedules_clock: vault secret sessiontwin_schedules_token missing — schedules clock is DISARMED, no request sent';
    return null;
  end if;

  select net.http_post(
    url     := fn_url || '/workspace',
    headers := jsonb_build_object(
                 'Content-Type',  'application/json',
                 'Authorization', 'Bearer ' || tok
               ),
    body    := '{"action":"schedules_due"}'::jsonb,
    timeout_milliseconds := 30000
  ) into req;

  return req;
end;
$$;

-- Executing this function enqueues work on the founder's machine. Cron only.
revoke all on function public.sessiontwin_schedules_clock() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.sessiontwin_schedules_clock() from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.sessiontwin_schedules_clock() from authenticated;
  end if;
end;
$$;

do $$
declare
  has_cron  boolean;
  has_net   boolean;
  has_vault boolean;
  armed     boolean := false;
begin
  select exists (select 1 from pg_available_extensions where name = 'pg_cron')        into has_cron;
  select exists (select 1 from pg_available_extensions where name = 'pg_net')         into has_net;
  select exists (select 1 from pg_available_extensions where name = 'supabase_vault') into has_vault;

  if not has_cron or not has_net then
    raise notice 'pg_cron_schedules: NOT SCHEDULED — pg_cron available: %, pg_net available: %. '
                 'Standing instructions will stay rows until a clock exists.', has_cron, has_net;
    return;
  end if;

  execute 'create extension if not exists pg_cron';
  execute 'create extension if not exists pg_net';

  if not has_vault then
    raise notice 'pg_cron_schedules: NOT SCHEDULED — supabase_vault unavailable, nowhere safe to hold the token.';
    return;
  end if;
  execute 'create extension if not exists supabase_vault';

  execute $q$ select exists (select 1 from vault.secrets where name = 'sessiontwin_schedules_token') $q$
    into armed;
  if not armed then
    raise notice 'pg_cron_schedules: NOT SCHEDULED — vault secret sessiontwin_schedules_token not found. '
                 'Arm it: select vault.create_secret(''<stsa_ token with mission:enqueue>'', ''sessiontwin_schedules_token''); '
                 'then re-run this DO block. Until then standing instructions stay rows — which is honest, not broken.';
    return;
  end if;

  if exists (select 1 from cron.job where jobname = 'sessiontwin-schedules') then
    perform cron.unschedule('sessiontwin-schedules');
  end if;
  perform cron.schedule(
    'sessiontwin-schedules',
    '*/5 * * * *',
    'select public.sessiontwin_schedules_clock()'
  );
  raise notice 'pg_cron_schedules: SCHEDULED as sessiontwin-schedules (*/5).';
end;
$$;
