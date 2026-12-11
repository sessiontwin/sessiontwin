-- NO BROWSER ROLE CAN REACH net.*, ASKED OF A REAL CLUSTER (prod NET-REVOKE).
--
-- Run by supabase/test/no-browser-role-can-reach-net-on-a-real-cluster.test.mjs
-- on the cluster `npm run check:migrations` leaves behind, with
--   -v MIG=<a copy of migration 20260930170000, at a path with no spaces>
-- Stock PostgreSQL has no pg_net, so the gate applied that migration as a
-- no-op; this file stands up net-stand-in.sql (the live grants, owned by
-- supabase_admin) and applies the migration AGAIN, twice, each time inside a
-- transaction that is rolled back:
--
--   A. by a runner that owns net (the bootstrap superuser): the revoke must
--      take, and the four real clocks must still post when run the way
--      pg_cron runs them;
--   B. by a runner shaped like the hosted `postgres` (not a superuser, not the
--      owner, no grant option): nothing can be revoked, and the migration must
--      say NOT APPLIED rather than end in silence.
--
-- THE ROLE CRON USES. Every live cron.job row runs as `postgres`, which on the
-- hosted project is not a superuser. Here `postgres` IS the superuser, and a
-- superuser passes every privilege check, so calling a clock as `postgres`
-- would prove nothing. `hosted_postgres` stands in for it: a member of
-- postgres (so it holds exactly the privileges granted to postgres) without
-- the superuser attribute (which membership never passes on). The four clocks
-- are re-owned to it for the length of the transaction, so their SECURITY
-- DEFINER bodies reach net.* on postgres's grants alone.
--
-- Each block ends with `raise notice 'matrix(<name>): ok - …'` only on the
-- path where every assertion above it held.

\set ON_ERROR_STOP 1

do $$
begin
  if pg_catalog.to_regnamespace('net') is not null then
    raise exception 'HARNESS: this cluster already has a net schema — the stand-in would shadow nothing and prove something else';
  end if;
end $$;

-- ═════════════════════════════════════════════════════════════════════════
-- A. THE RUNNER OWNS net
-- ═════════════════════════════════════════════════════════════════════════
begin;
\ir net-stand-in.sql

-- The stand-in starts where live is, or nothing below means anything.
do $$
declare sig constant text := 'net.http_post(text,jsonb,jsonb,jsonb,integer)';
begin
  if not has_schema_privilege('anon', 'net', 'USAGE')
     or not has_schema_privilege('authenticated', 'net', 'USAGE')
     or not has_function_privilege('anon', sig, 'EXECUTE')
     or not has_function_privilege('authenticated', sig, 'EXECUTE') then
    raise exception 'HARNESS: the stand-in does not reproduce the live grants — both browser roles must start able to call net.http_post';
  end if;
  raise notice 'matrix(net_baseline_is_live): ok - before the migration anon and authenticated hold USAGE on net and EXECUTE on net.http_post, as live does';
end $$;
set role anon;
select net.http_post(url := 'http://matrix.invalid/baseline-anon') is not null as anon_posted_before;
reset role;

\i :MIG

do $$
declare
  r record;
  who text;
begin
  foreach who in array array['anon', 'authenticated'] loop
    if has_schema_privilege(who, 'net', 'USAGE') then
      raise exception '% still holds USAGE on schema net', who;
    end if;
    for r in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'net'::regnamespace loop
      if has_function_privilege(who, r.sig, 'EXECUTE') then
        raise exception '% can still EXECUTE %', who, r.sig;
      end if;
    end loop;
  end loop;
  -- PUBLIC by name: a revoke from anon that left PUBLIC standing is the defect.
  if exists (
    select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     where p.pronamespace = 'net'::regnamespace and a.grantee = 0 and a.privilege_type = 'EXECUTE'
  ) then
    raise exception 'PUBLIC still holds EXECUTE on a routine in net';
  end if;
  if exists (
    select 1 from pg_namespace n, aclexplode(n.nspacl) a
     where n.nspname = 'net' and a.grantee = 0 and a.privilege_type = 'USAGE'
  ) then
    raise exception 'PUBLIC still holds USAGE on schema net';
  end if;
  foreach who in array array['postgres', 'service_role', 'supabase_functions_admin'] loop
    if not exists (
      select 1 from pg_namespace n, aclexplode(n.nspacl) a
       where n.nspname = 'net' and a.grantee = who::regrole::oid and a.privilege_type = 'USAGE'
    ) then
      raise exception '% holds no explicit USAGE on schema net', who;
    end if;
    for r in select p.oid::regprocedure as sig, p.proacl from pg_proc p where p.pronamespace = 'net'::regnamespace loop
      if not exists (select 1 from aclexplode(r.proacl) a where a.grantee = who::regrole::oid and a.privilege_type = 'EXECUTE') then
        raise exception '% holds no explicit EXECUTE on %', who, r.sig;
      end if;
    end loop;
  end loop;
  raise notice 'matrix(net_grants): ok - no USAGE on net and no EXECUTE on any of its routines for anon, authenticated or PUBLIC; postgres, service_role and supabase_functions_admin hold both explicitly';
end $$;

set role anon;
do $$
begin
  perform net.http_post(url := 'http://matrix.invalid/anon');
  raise exception 'anon called net.http_post after the migration';
exception when insufficient_privilege then
  raise notice 'matrix(net_anon_refused): ok - anon calling net.http_post is refused (42501)';
end $$;
do $$
begin
  perform 1 from net._http_response;
  raise exception 'anon read net._http_response after the migration';
exception when insufficient_privilege then
  raise notice 'matrix(net_anon_cannot_read_responses): ok - anon reading net._http_response is refused (42501)';
end $$;
do $$
begin
  insert into net.http_request_queue (method, url, timeout_milliseconds) values ('POST', 'http://matrix.invalid/anon-direct', 1);
  raise exception 'anon queued a request directly after the migration';
exception when insufficient_privilege then
  raise notice 'matrix(net_anon_cannot_queue_directly): ok - anon inserting into net.http_request_queue is refused (42501)';
end $$;
reset role;

set role authenticated;
do $$
begin
  perform net.http_post(url := 'http://matrix.invalid/authenticated');
  raise exception 'authenticated called net.http_post after the migration';
exception when insufficient_privilege then
  raise notice 'matrix(net_authenticated_refused): ok - authenticated calling net.http_post is refused (42501)';
end $$;
reset role;

set role service_role;
do $$
declare id bigint;
begin
  id := net.http_post(url := 'http://matrix.invalid/service-role', body := '{"k":1}'::jsonb);
  if id is null then raise exception 'service_role called net.http_post and queued nothing'; end if;
  raise notice 'matrix(net_service_role_posts): ok - service_role called net.http_post and queued request %', id;
end $$;
reset role;

-- The four real clocks, owned by and run as the stand-in for the hosted postgres.
create role hosted_postgres nologin nosuperuser inherit;
grant postgres to hosted_postgres;
alter function public.sessiontwin_advance_clock()        owner to hosted_postgres;
alter function public.sessiontwin_advance_all_clock()    owner to hosted_postgres;
alter function public.sessiontwin_schedules_clock()      owner to hosted_postgres;
alter function public.sessiontwin_social_publish_clock() owner to hosted_postgres;
create table vault.decrypted_secrets (name text, decrypted_secret text);
insert into vault.decrypted_secrets values
  ('sessiontwin_advance_token',   'stsa_matrix_advance'),
  ('sessiontwin_schedules_token', 'stsa_matrix_schedules'),
  ('sessiontwin_social_token',    'stsa_matrix_social');
insert into public.workspaces (id, name, owner_email)
values ('9e700000-0000-0000-0000-000000000001', 'net matrix', 'net@example.com');
insert into public.objectives (workspace_id, statement, status)
values ('9e700000-0000-0000-0000-000000000001', 'an open objective', 'open');

-- Every token is present, but no project is named (sessiontwin_project_url,
-- 20261024120000): each clock must send nothing and say so. Without this the
-- check below could pass with the clocks posting to a URL nobody configured.
set role hosted_postgres;
do $$
declare
  before bigint;
  after bigint;
begin
  select count(*) into before from net.http_request_queue;
  if public.sessiontwin_advance_clock() is not null then raise exception 'sessiontwin_advance_clock posted with no project named'; end if;
  if public.sessiontwin_schedules_clock() is not null then raise exception 'sessiontwin_schedules_clock posted with no project named'; end if;
  if public.sessiontwin_social_publish_clock() is not null then raise exception 'sessiontwin_social_publish_clock posted with no project named'; end if;
  if public.sessiontwin_advance_all_clock() <> 0 then raise exception 'sessiontwin_advance_all_clock fired with no project named'; end if;
  select count(*) into after from net.http_request_queue;
  if after <> before then raise exception 'the clocks queued % requests with no project named', after - before; end if;
  raise notice 'matrix(net_clocks_need_a_project): ok - with every token present and no sessiontwin_project_url, the four clocks queued nothing';
end $$;
reset role;
insert into vault.decrypted_secrets values ('sessiontwin_project_url', 'https://net-matrix.invalid');

set role hosted_postgres;
do $$
declare
  before bigint;
  after bigint;
  fired integer;
  last_id bigint;
begin
  if (select rolsuper from pg_roles where rolname = current_user) then
    raise exception 'HARNESS: the clock stand-in is a superuser — this would prove nothing';
  end if;
  select count(*), coalesce(max(id), 0) into before, last_id from net.http_request_queue;
  if public.sessiontwin_advance_clock() is null then raise exception 'sessiontwin_advance_clock queued nothing'; end if;
  if public.sessiontwin_schedules_clock() is null then raise exception 'sessiontwin_schedules_clock queued nothing'; end if;
  if public.sessiontwin_social_publish_clock() is null then raise exception 'sessiontwin_social_publish_clock queued nothing'; end if;
  fired := public.sessiontwin_advance_all_clock();
  if fired <> 1 then raise exception 'sessiontwin_advance_all_clock fired % times, not once', fired; end if;
  select count(*) into after from net.http_request_queue;
  if after - before <> 4 then raise exception 'the four clocks queued % requests, not 4', after - before; end if;
  if exists (select 1 from net.http_request_queue where id > last_id and url <> 'https://net-matrix.invalid/functions/v1/workspace') then
    raise exception 'a clock posted somewhere other than the project the vault names';
  end if;
  raise notice 'matrix(net_clocks_still_post): ok - advance, advance_all, schedules and social_publish each queued a net.http_post as a non-superuser owner holding only postgres''s grants';
end $$;
reset role;
rollback;

-- ═════════════════════════════════════════════════════════════════════════
-- B. THE RUNNER IS SHAPED LIKE THE HOSTED postgres — NOT THE OWNER
-- ═════════════════════════════════════════════════════════════════════════
begin;
\ir net-stand-in.sql
create role hosted_postgres nologin nosuperuser inherit;
grant postgres to hosted_postgres;
set role hosted_postgres;
\i :MIG
reset role;
do $$
declare sig constant text := 'net.http_post(text,jsonb,jsonb,jsonb,integer)';
begin
  if not has_function_privilege('anon', sig, 'EXECUTE') or not has_schema_privilege('anon', 'net', 'USAGE') then
    raise exception 'HARNESS: a runner that neither owns net nor holds a grant option revoked something — the stand-in does not model the hosted project';
  end if;
  if not has_function_privilege('postgres', sig, 'EXECUTE') or not has_schema_privilege('service_role', 'net', 'USAGE')
     or not has_function_privilege('service_role', sig, 'EXECUTE') then
    raise exception 'the non-owner run took access away from postgres or service_role';
  end if;
  raise notice 'matrix(net_non_owner_runner_changes_nothing): ok - applied by a non-owner, the migration revoked nothing and broke nothing (the hosted case)';
end $$;
rollback;
