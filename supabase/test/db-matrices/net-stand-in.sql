-- A STAND-IN FOR pg_net's `net` SCHEMA, AS THE LIVE PROJECT GRANTS IT.
--
-- Included (\ir) by net-revoke.sql, inside a transaction that is rolled back.
-- Stock PostgreSQL has no pg_net, so this builds only what the grants question
-- needs, in the shape read (select-only) from the live project on 2026-09-30,
-- pg_net 0.20.4:
--
--   * the schema and every object in it owned by supabase_admin, NOT by the
--     role that applies migrations;
--   * routines with a NULL proacl (EXECUTE for PUBLIC), SECURITY INVOKER, with
--     the real argument lists of http_get / http_post / http_delete;
--   * nspacl {supabase_admin=UC, =U, supabase_functions_admin=U, postgres=U,
--     anon=U, authenticated=U, service_role=U};
--   * http_request_queue, _http_response and the queue's sequence granted ALL
--     to PUBLIC.
--
-- http_post / http_get / http_delete queue a row and return its id, as pg_net
-- does; nothing is ever sent (no worker exists here).

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'supabase_functions_admin') then
    create role supabase_functions_admin nologin;
  end if;
end $$;

create schema net authorization supabase_admin;
set role supabase_admin;

create table net.http_request_queue (
  id bigserial primary key,
  method text not null,
  url text not null,
  headers jsonb,
  body jsonb,
  timeout_milliseconds integer not null
);
create table net._http_response (
  id bigint,
  status_code integer,
  content text,
  created timestamptz not null default now()
);

create function net.http_post(
  url text,
  body jsonb default '{}'::jsonb,
  params jsonb default '{}'::jsonb,
  headers jsonb default '{"Content-Type": "application/json"}'::jsonb,
  timeout_milliseconds integer default 5000
) returns bigint language sql as $f$
  insert into net.http_request_queue (method, url, headers, body, timeout_milliseconds)
  values ('POST', url, headers, body, timeout_milliseconds)
  returning id;
$f$;

create function net.http_get(
  url text,
  params jsonb default '{}'::jsonb,
  headers jsonb default '{}'::jsonb,
  timeout_milliseconds integer default 5000
) returns bigint language sql as $f$
  insert into net.http_request_queue (method, url, headers, timeout_milliseconds)
  values ('GET', url, headers, timeout_milliseconds)
  returning id;
$f$;

create function net.http_delete(
  url text,
  params jsonb default '{}'::jsonb,
  headers jsonb default '{}'::jsonb,
  timeout_milliseconds integer default 5000,
  body jsonb default null
) returns bigint language sql as $f$
  insert into net.http_request_queue (method, url, headers, body, timeout_milliseconds)
  values ('DELETE', url, headers, body, timeout_milliseconds)
  returning id;
$f$;

create function net._urlencode_string(string character varying) returns text
language sql immutable as $f$ select replace(string::text, ' ', '%20') $f$;

create function net.wake() returns void language sql as $f$ select $f$;

grant usage on schema net to public;
grant usage on schema net to supabase_functions_admin, postgres, anon, authenticated, service_role;
grant all on table net.http_request_queue, net._http_response to public;
grant all on sequence net.http_request_queue_id_seq to public;

reset role;
