-- 2026-10-24 · The clocks read their project from the vault.
--
-- ═════════════════════════════════════════════════
-- WHAT WAS WRONG
-- ═════════════════════════════════════════════════
--
-- The four pg_cron posters — sessiontwin_advance_clock,
-- sessiontwin_schedules_clock, sessiontwin_social_publish_clock and
-- sessiontwin_advance_all_clock — called a functions URL written into their
-- migrations: the hosted product's own Supabase project. A copy of this
-- repository applying its migrations to its own project would have armed
-- clocks that post to somebody else's plane. The repository is being released
-- as open source (maintainer decision, 2026-10-24), so the project became
-- configuration.
--
-- ═════════════════════════════════════════════════
-- WHAT THIS DOES
-- ═════════════════════════════════════════════════
--
-- public.sessiontwin_functions_url() reads the vault secret
-- `sessiontwin_project_url` (the project's origin, https://<ref>.supabase.co)
-- at CALL time and answers '<origin>/functions/v1', or NULL when the secret is
-- missing or is not an https origin. Each of the four clocks asks it first and,
-- on NULL, raises a WARNING naming the secret and sends nothing — the same
-- discipline the token checks already keep. The four bodies below are exactly
-- the ones in the migrations that last defined them (edited the same day, so a
-- fresh project applying the chain gets the same functions); this file exists
-- so a project that ALREADY applied those migrations — the hosted product —
-- converges on them at its next `supabase db push`.
--
-- ═════════════════════════════════════════════════
-- WHAT THE OPERATOR SETS — BEFORE pushing this migration
-- ═════════════════════════════════════════════════
--
--   select vault.create_secret('https://<project-ref>.supabase.co', 'sessiontwin_project_url');
--
-- Pushed without it, every clock disarms itself: each run leaves the WARNING
-- in cron.job_run_details.return_message, no request is sent, and the uptime
-- workflow's tick_age_s check goes red within fifteen minutes. Setting the
-- secret re-arms them on the next run; nothing needs re-scheduling.
--
-- NOT VERIFIED against a hosted project: no agent connects to one. The chain
-- is applied to a throwaway cluster by scripts/migrations-apply-check.sh, and
-- supabase/test/db-matrices/net-revoke.sql runs the four clocks there with and
-- without the secret.

create or replace function public.sessiontwin_functions_url()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  base text;
begin
  select decrypted_secret into base
    from vault.decrypted_secrets
   where name = 'sessiontwin_project_url'
   limit 1;
  base := rtrim(btrim(coalesce(base, '')), '/');
  if base !~ '^https://[^/[:space:]]+$' then
    return null;
  end if;
  return base || '/functions/v1';
end;
$$;

revoke all on function public.sessiontwin_functions_url() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.sessiontwin_functions_url() from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.sessiontwin_functions_url() from authenticated;
  end if;
end;
$$;

-- sessiontwin_advance_clock: body identical to its definition in 20260821093000_pg_cron_advance_clock.sql
-- (graded by supabase/test/the-clocks-call-the-project-the-vault-names.test.mjs).
create or replace function public.sessiontwin_advance_clock()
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
    raise warning 'sessiontwin_advance_clock: vault secret sessiontwin_project_url missing or malformed — clock is DISARMED, no request sent';
    return null;
  end if;
  select decrypted_secret into tok
    from vault.decrypted_secrets
   where name = 'sessiontwin_advance_token'
   limit 1;

  if tok is null then
    -- Never fire unauthenticated: a 401 every five minutes forever is the
    -- decoy-clock failure mode again, just relocated. A WARNING lands in
    -- cron.job_run_details' return_message where the verify query reads it.
    raise warning 'sessiontwin_advance_clock: vault secret sessiontwin_advance_token missing — clock is DISARMED, no request sent';
    return null;
  end if;

  -- The contract, verbatim from supabase/functions/workspace/index.ts
  -- (action === "advance"): POST, bearer auth, {"action":"advance"}.
  -- The function is deployed --no-verify-jwt; the bearer is resolved by
  -- resolveAuth inside it. Async: the answer lands in net._http_response.
  select net.http_post(
    url     := fn_url || '/workspace',
    headers := jsonb_build_object(
                 'Content-Type',  'application/json',
                 'Authorization', 'Bearer ' || tok
               ),
    body    := '{"action":"advance"}'::jsonb,
    timeout_milliseconds := 30000
  ) into req;

  return req;
end;
$$;
-- sessiontwin_schedules_clock: body identical to its definition in 20260829171000_pg_cron_schedules_clock.sql
-- (graded by supabase/test/the-clocks-call-the-project-the-vault-names.test.mjs).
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
-- sessiontwin_social_publish_clock: body identical to its definition in 20260929121500_the_social_clock_publishes_for_every_company_with_a_due_post.sql
-- (graded by supabase/test/the-clocks-call-the-project-the-vault-names.test.mjs).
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
  own_ws uuid;
  ws record;
  clock_tok text;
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

  select s.workspace_id into own_ws
    from public.service_tokens s
   where s.token_hash = encode(sha256(convert_to('sessiontwin-service-account-v1:' || tok, 'UTF8')), 'hex')
   limit 1;

  delete from public.service_tokens
   where token_prefix = 'stsa_clock_'
     and expires_at < now();

  for ws in
    select p.workspace_id, min(p.scheduled_at) as first_due
      from public.social_post p
     where ((p.status = 'scheduled' and p.scheduled_at <= now())
            or p.status = 'publishing')
       and p.workspace_id is distinct from own_ws
     group by p.workspace_id
     order by first_due nulls first
     limit 200
  loop
    clock_tok := 'stsa_clock_'
      || replace(gen_random_uuid()::text, '-', '')
      || replace(gen_random_uuid()::text, '-', '');
    insert into public.service_tokens (workspace_id, token_prefix, token_hash, scopes, expires_at)
    values (
      ws.workspace_id,
      'stsa_clock_',
      encode(sha256(convert_to('sessiontwin-service-account-v1:' || clock_tok, 'UTF8')), 'hex'),
      array['integration:use'],
      now() + interval '10 minutes'
    );
    perform net.http_post(
      url     := fn_url || '/workspace',
      headers := jsonb_build_object(
                   'Content-Type',  'application/json',
                   'Authorization', 'Bearer ' || clock_tok
                 ),
      body    := '{"action":"social_publish_due"}'::jsonb,
      timeout_milliseconds := 30000
    );
  end loop;

  return req;
end;
$$;
-- sessiontwin_advance_all_clock: body identical to its definition in 20260924100000_the_clock_ticks_for_every_company_with_open_work.sql
-- (graded by supabase/test/the-clocks-call-the-project-the-vault-names.test.mjs).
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

do $$
declare
  has_vault boolean;
  named     boolean := false;
begin
  select exists (select 1 from pg_available_extensions where name = 'supabase_vault') into has_vault;
  if has_vault and exists (select 1 from pg_namespace where nspname = 'vault') then
    execute $q$ select exists (select 1 from vault.secrets where name = 'sessiontwin_project_url') $q$ into named;
  end if;
  if named then
    raise notice 'clocks_read_their_project_from_the_vault: sessiontwin_project_url is set — the clocks call the project it names.';
  else
    raise notice 'clocks_read_their_project_from_the_vault: sessiontwin_project_url is NOT in the vault — every clock is DISARMED until '
                 'select vault.create_secret(''https://<project-ref>.supabase.co'', ''sessiontwin_project_url'');';
  end if;
end;
$$;
