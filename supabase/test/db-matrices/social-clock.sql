-- THE SOCIAL CLOCK, ASKED OF A REAL CLUSTER.
--
-- Run by supabase/test/the-social-clock-publishes-for-every-company-on-a-real-cluster.test.mjs
-- against the cluster `scripts/migrations-apply-check.sh` leaves behind
-- (ST_KEEP_CLUSTER). pg_net and supabase_vault are not available there, so
-- this file stands in for exactly the two things the clock reads from them:
-- `net.http_post` records each request instead of sending it, and
-- `vault.decrypted_secrets` holds the founder's token and, since 2026-10-24,
-- the project the clock calls (`sessiontwin_project_url`). Everything else —
-- which companies are called, with which credential, and what that
-- credential resolves to in service_tokens — is the live function body.
--
-- Each block ends with `raise notice 'matrix(<name>): ok - …'` ONLY on the
-- path where every assertion above it held; any failure raises instead.

create schema if not exists net;
create table net.matrix_requests (url text, headers jsonb, body jsonb);
create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer)
returns bigint language sql as $$
  insert into net.matrix_requests values (url, headers, body);
  select count(*) from net.matrix_requests;
$$;
create table vault.decrypted_secrets (name text, decrypted_secret text);

do $$
declare
  a uuid := '81111111-1111-1111-1111-111111111111';  -- holds the vault token
  b uuid := '82222222-2222-2222-2222-222222222222';  -- a second tenant, due post
  c uuid := '83333333-3333-3333-3333-333333333333';  -- a post not yet due
  d uuid := '84444444-4444-4444-4444-444444444444';  -- a post stranded in publishing
  e uuid := '85555555-5555-5555-5555-555555555555';  -- nothing scheduled
  tok_a text := 'stsa_matrix_founder_social_token';
  bearer text;
  st public.service_tokens;
  n integer;
begin
  insert into public.workspaces (id, name, owner_email) values
    (a, 'social matrix a', 'a@example.com'),
    (b, 'social matrix b', 'b@example.com'),
    (c, 'social matrix c', 'c@example.com'),
    (d, 'social matrix d', 'd@example.com'),
    (e, 'social matrix e', 'e@example.com');
  insert into public.service_tokens (workspace_id, token_prefix, token_hash, scopes)
  values (a, 'stsa_', encode(sha256(convert_to('sessiontwin-service-account-v1:' || tok_a, 'UTF8')), 'hex'),
          array['integration:use']);
  insert into vault.decrypted_secrets values ('sessiontwin_social_token', tok_a);
  insert into vault.decrypted_secrets values ('sessiontwin_project_url', 'https://social-matrix.invalid');

  insert into public.social_post (workspace_id, body, scheduled_at, status) values
    (a, 'a is due', now() - interval '1 minute', 'scheduled'),
    (b, 'b is due', now() - interval '1 minute', 'scheduled'),
    (c, 'c is tomorrow', now() + interval '1 day', 'scheduled'),
    (d, 'd went out and never came back', now() - interval '1 hour', 'publishing');

  perform public.sessiontwin_social_publish_clock();

  select count(*) into n from net.matrix_requests;
  if n <> 3 then
    raise exception 'expected one call for a (vault token) and one each for b and d, got % requests: %',
      n, (select jsonb_agg(headers->>'Authorization') from net.matrix_requests);
  end if;
  select count(*) into n from net.matrix_requests where url <> 'https://social-matrix.invalid/functions/v1/workspace';
  if n <> 0 then raise exception 'a clock request went somewhere other than the project the vault names'; end if;
  select count(*) into n from net.matrix_requests where body->>'action' <> 'social_publish_due';
  if n <> 0 then raise exception 'a clock request asked for something other than social_publish_due'; end if;
  select count(*) into n from net.matrix_requests where headers->>'Authorization' = 'Bearer ' || tok_a;
  if n <> 1 then raise exception 'the vault token was sent % times, not once', n; end if;

  -- Every other request's bearer must resolve, by the hash resolveAuth uses,
  -- to exactly one short-lived integration:use token of a company with work.
  for bearer in
    select substr(headers->>'Authorization', 8) from net.matrix_requests
     where headers->>'Authorization' <> 'Bearer ' || tok_a
  loop
    select * into st from public.service_tokens
     where token_hash = encode(sha256(convert_to('sessiontwin-service-account-v1:' || bearer, 'UTF8')), 'hex');
    if st.id is null then raise exception 'a clock bearer resolves to no service token: %', bearer; end if;
    if st.workspace_id not in (b, d) then
      raise exception 'a clock token was minted for a company with nothing due: %', st.workspace_id;
    end if;
    if st.scopes <> array['integration:use'] then
      raise exception 'a clock token carries more than the social clock''s grant: %', st.scopes;
    end if;
    if st.expires_at is null or st.expires_at > now() + interval '10 minutes' then
      raise exception 'a clock token is not short-lived: %', st.expires_at;
    end if;
  end loop;
  select count(distinct workspace_id) into n from public.service_tokens
   where workspace_id in (b, d) and token_prefix = 'stsa_clock_';
  if n <> 2 then raise exception 'b and d were not both given a clock token: %', n; end if;
  raise notice 'matrix(social_clock_every_company): ok - the vault company once, every other company with a due or stranded post once, nobody else';
end;
$$;

do $$
declare n integer;
begin
  delete from net.matrix_requests;
  delete from vault.decrypted_secrets;

  perform public.sessiontwin_social_publish_clock();

  select count(*) into n from net.matrix_requests;
  if n <> 0 then raise exception 'the disarmed clock still sent % requests', n; end if;
  raise notice 'matrix(social_clock_disarmed): ok - no vault token, no request for any company';
end;
$$;

-- The token is there and the project is not: still nothing, for anybody. The
-- token check alone cannot make this pass — it would let the clock post.
do $$
declare n integer;
begin
  delete from net.matrix_requests;
  delete from vault.decrypted_secrets;
  insert into vault.decrypted_secrets values ('sessiontwin_social_token', 'stsa_matrix_founder_social_token');

  if public.sessiontwin_social_publish_clock() is not null then
    raise exception 'the clock answered a request id with no project named';
  end if;

  select count(*) into n from net.matrix_requests;
  if n <> 0 then raise exception 'with no sessiontwin_project_url the clock still sent % requests', n; end if;
  raise notice 'matrix(social_clock_needs_a_project): ok - a token and no project, no request for any company';
end;
$$;

do $$
begin
  if has_function_privilege('anon', 'public.sessiontwin_social_publish_clock()', 'execute')
     or has_function_privilege('authenticated', 'public.sessiontwin_social_publish_clock()', 'execute') then
    raise exception 'a browser role can execute the social clock';
  end if;
  raise notice 'matrix(social_clock_grants): ok - neither browser role can execute it';
end;
$$;

-- THE CLOCK'S READ HAS AN INDEX TO SERVE IT (TECH-DEBT M8). Every tick reads,
-- across EVERY company, the posts that are due or stranded in `publishing`:
--
--     where ((p.status = 'scheduled' and p.scheduled_at <= now())
--            or p.status = 'publishing')
--
-- The only status-scoped index was `social_post_due_idx (workspace_id,
-- scheduled_at) where status = 'scheduled'`, led by the company — no use to a
-- read that names none — and nothing covered `publishing`. So each tick read
-- every post ever made, and published posts are the set that only grows.
--
-- The query is taken from the LIVE function's own definition
-- (pg_get_functiondef), not copied here, so a rewrite of the clock's read is
-- what gets planned. The table is loaded the way it ages — thousands of posts
-- that went out, a handful due — and analysed; the plan must not read the
-- whole table. It is a question about which plan is AVAILABLE and chosen at
-- that shape, not a timing, and the transaction is rolled back.
begin;
do $$
declare
  def text;
  q text;
  plan text := '';
  r record;
begin
  insert into public.workspaces (id, name, owner_email)
  select ('a' || lpad(g::text, 7, '0') || '-0000-0000-0000-000000000000')::uuid,
         'clock index ' || g, 'idx' || g || '@example.com'
    from generate_series(1, 40) g;
  insert into public.social_post (workspace_id, body, scheduled_at, status, permalink, external_post_id)
  select ('a' || lpad((1 + g % 40)::text, 7, '0') || '-0000-0000-0000-000000000000')::uuid,
         'went out', now() - (g || ' minutes')::interval, 'live', 'https://example.com/p/' || g, 'x' || g
    from generate_series(1, 5000) g;
  insert into public.social_post (workspace_id, body, scheduled_at, status) values
    ('a0000001-0000-0000-0000-000000000000', 'due',      now() - interval '1 minute', 'scheduled'),
    ('a0000002-0000-0000-0000-000000000000', 'stranded', now() - interval '1 hour',   'publishing'),
    ('a0000003-0000-0000-0000-000000000000', 'tomorrow', now() + interval '1 day',    'scheduled');
  analyze public.social_post;

  def := pg_get_functiondef('public.sessiontwin_social_publish_clock()'::regprocedure);
  q := substr(def, strpos(def, 'for ws in') + length('for ws in'));
  q := substr(q, 1, strpos(q, E'\n  loop') - 1);
  if strpos(def, 'for ws in') = 0 or q !~* 'from public\.social_post' or q !~ 'publishing' then
    raise exception 'HARNESS: could not find the clock''s fan-out read in its definition: %', q;
  end if;
  q := replace(q, 'own_ws', 'null::uuid');
  for r in execute 'explain ' || q loop
    plan := plan || r."QUERY PLAN" || E'\n';
  end loop;
  if plan !~ 'social_post' then
    raise exception 'HARNESS: the plan never names social_post: %', plan;
  end if;
  if plan ~ 'Seq Scan on social_post' then
    raise exception 'the clock''s due-or-publishing read scans every post on the plane: %', plan;
  end if;
  raise notice 'matrix(social_clock_serving_index): ok - the live clock read is planned without a sequential scan of social_post';
end;
$$;
rollback;
