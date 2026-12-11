-- ═══════════════════════════════════════════════════════════════════════════
-- THE SOCIAL CLOCK. Written 2026-08-22. NOT APPLIED. DISARMED BY DEFAULT.
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Sibling of 20260821093000_pg_cron_advance_clock.sql — same guards, same
-- refusal to fire without a credential, same NOTICE-not-ERROR discipline so an
-- accidental `db push` cannot half-arm anything. Read that file's header first;
-- everything it says about pg_cron availability, cost, and how to VERIFY a
-- firing (job_run_details alone lies — check net._http_response too) applies
-- here unchanged.
--
-- WHAT IS DIFFERENT, and why it gets its own job rather than riding `advance`:
--
--   * DIFFERENT EFFECT CLASS. `advance` enqueues work inside the tenant.
--     This one puts text on a public timeline under the customer's own brand.
--     An outward-facing effect that cannot be recalled should be separately
--     schedulable and separately DISARMABLE: the founder must be able to stop
--     Social going out without stopping the company from thinking.
--
--   * DIFFERENT CREDENTIAL. The token in `sessiontwin_social_token` must carry
--     the `integration:use` scope; the workspace handler refuses without it.
--     The advance token's `mission:enqueue` will NOT publish, deliberately —
--     one token, one power.
--
--   * DIFFERENT CADENCE. Every 5 minutes, matching the finest granularity the
--     compose sheet offers. A post scheduled for 09:00 goes out by 09:05; the
--     card says the time the user chose and the permalink says when it landed, and
--     the product does not claim those are the same instant.
--
-- WHAT IT WILL NOT DO, even when armed: publish a post nobody scheduled
-- (`created_by` is checked), publish on a network with no stored credential,
-- or mark anything Live without a post id AND a permalink. Those are enforced
-- in the handler and again in CHECK constraints, not here — a clock is a
-- trigger, never a policy.
--
-- TO ARM (founder, SQL editor of the live project, AFTER db push):
--
--   0. sessiontwin_project_url in the vault (20260821093000, step 0)
--   1. mint an stsa_ token with the `integration:use` scope
--   2. select vault.create_secret('<stsa_ token>', 'sessiontwin_social_token');
--   3. re-run this DO block (idempotent — replaces the job, never stacks one)
--
-- TO DISARM: select cron.unschedule('sessiontwin-social-publish');
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function public.sessiontwin_social_publish_clock()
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
    raise warning 'sessiontwin_social_publish_clock: vault secret sessiontwin_project_url missing or malformed — clock is DISARMED, no request sent';
    return null;
  end if;
  select decrypted_secret into tok
    from vault.decrypted_secrets
   where name = 'sessiontwin_social_token'
   limit 1;

  if tok is null then
    raise warning 'sessiontwin_social_publish_clock: vault secret sessiontwin_social_token missing — social clock is DISARMED, no request sent';
    return null;
  end if;

  select net.http_post(
    url     := fn_url || '/workspace',
    headers := jsonb_build_object(
                 'Content-Type',  'application/json',
                 'Authorization', 'Bearer ' || tok
               ),
    body    := '{"action":"social_publish_due"}'::jsonb,
    timeout_milliseconds := 30000
  ) into req;

  return req;
end;
$$;

-- Executing this function IS publishing to the world. Owner and cron only.
revoke all on function public.sessiontwin_social_publish_clock() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.sessiontwin_social_publish_clock() from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.sessiontwin_social_publish_clock() from authenticated;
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
    raise notice 'pg_cron_social_publish: NOT SCHEDULED — pg_cron available: %, pg_net available: %. '
                 'Scheduled posts will stay Scheduled until a clock exists.', has_cron, has_net;
    return;
  end if;

  execute 'create extension if not exists pg_cron';
  execute 'create extension if not exists pg_net';

  if not has_vault then
    raise notice 'pg_cron_social_publish: NOT SCHEDULED — supabase_vault unavailable, nowhere safe to hold the token.';
    return;
  end if;
  execute 'create extension if not exists supabase_vault';

  execute $q$ select exists (select 1 from vault.secrets where name = 'sessiontwin_social_token') $q$
    into armed;
  if not armed then
    raise notice 'pg_cron_social_publish: NOT SCHEDULED — vault secret sessiontwin_social_token not found. '
                 'Arm it: select vault.create_secret(''<stsa_ token with integration:use>'', ''sessiontwin_social_token''); '
                 'then re-run this DO block. Until then scheduled posts stay Scheduled — which is honest, not broken.';
    return;
  end if;

  if exists (select 1 from cron.job where jobname = 'sessiontwin-social-publish') then
    perform cron.unschedule('sessiontwin-social-publish');
  end if;
  perform cron.schedule(
    'sessiontwin-social-publish',
    '*/5 * * * *',
    'select public.sessiontwin_social_publish_clock()'
  );
  raise notice 'pg_cron_social_publish: SCHEDULED as sessiontwin-social-publish (*/5).';
end;
$$;
