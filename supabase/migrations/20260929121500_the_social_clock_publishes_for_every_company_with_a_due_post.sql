-- 2026-09-29 · The social clock publishes for every company with a due post.
--
-- ═════════════════════════════════════════════════
-- WHAT WAS WRONG (audit F42)
-- ═════════════════════════════════════════════════
--
-- `sessiontwin_social_publish_clock()` (20260822120000) posts
-- {"action":"social_publish_due"} every five minutes with ONE service token
-- held in the vault — the founder's. resolveAuth binds a service token to its
-- own workspace and `social_publish_due` reads only that workspace's posts, so
-- the clock published exactly one company. Every other company's calendar
-- accepted the post, showed the account Connected, and then showed it overdue
-- for ever, with nothing saying why. The same defect 20260924100000 fixed for
-- `advance`.
--
-- ═════════════════════════════════════════════════
-- WHAT THIS DOES — the same answer as 20260924100000, no new secret
-- ═════════════════════════════════════════════════
--
-- The vault call is unchanged. After it, for each OTHER company holding a post
-- that is due (`scheduled`, at or before now) or stranded in `publishing` (the
-- handler's reaper answers those, and it runs only inside that company's call),
-- this mints a service token that lives ten minutes, scoped exactly as
-- `social_publish_due` requires (integration:use and nothing else), and calls
-- the same door. The token is generated and hashed here, the way
-- _shared/service-token.ts hashes one, so no long-lived credential exists
-- anywhere. Expired clock tokens are deleted each run.
--
-- "Other" means: not the workspace the vault token itself resolves to, found
-- by the same hash — so the founder's company is called once, not twice, and
-- no other company is skipped because it happens to hold a token of its own.
--
-- ═════════════════════════════════════════════════
-- WHAT THIS DOES NOT CHANGE
-- ═════════════════════════════════════════════════
--
-- Arming. The fan-out lives inside the same function, after the same vault
-- check, on the same job: with no `sessiontwin_social_token` in the vault it
-- returns before minting or sending anything, for every company. Social going
-- out is still separately disarmable with one statement —
-- select cron.unschedule('sessiontwin-social-publish');
-- and still disarmed by default. No job is scheduled here.
--
-- Policy. What may be published — a human-scheduled post, a stored
-- credential, a permalink before Live — is still the handler's and the CHECK
-- constraints'. A clock is a trigger, never a policy.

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
