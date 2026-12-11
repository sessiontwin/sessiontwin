-- NO BROWSER ROLE CAN REACH net.* (prod NET-REVOKE).
--
-- ═════════════════════════════════════════════════
-- WHAT WAS MEASURED (read-only select on the live project, 2026-09-30)
-- ═════════════════════════════════════════════════
--
--   * pg_net 0.20.4. Every routine in schema net — http_get, http_post,
--     http_delete, _await_response, _urlencode_string, … twelve in all — has a
--     NULL proacl, i.e. EXECUTE for PUBLIC, and none is SECURITY DEFINER.
--   * nspacl of net: {supabase_admin=UC, =U, supabase_functions_admin=U,
--     postgres=U, anon=U, authenticated=U, service_role=U}. USAGE for PUBLIC
--     AND explicitly for both browser roles.
--   * net.http_request_queue and net._http_response grant ALL to PUBLIC, so a
--     role with USAGE on net can queue a request without calling a function,
--     and read every response the clocks ever received.
--   * The only callers of net.* outside net are the four clocks —
--     sessiontwin_advance_clock, sessiontwin_advance_all_clock,
--     sessiontwin_schedules_clock, sessiontwin_social_publish_clock — each
--     SECURITY DEFINER, owned by postgres, search_path ''. Every cron.job row
--     runs as username postgres. postgres is NOT a superuser on the hosted
--     project, so the clocks reach net.* only through grants: explicit USAGE on
--     the schema, and EXECUTE through PUBLIC.
--
-- ═════════════════════════════════════════════════
-- WHAT THIS DOES
-- ═════════════════════════════════════════════════
--
-- Grants first, so no statement boundary ever leaves the clocks without
-- access: USAGE on net and EXECUTE on every routine in net to postgres and
-- service_role (and to supabase_functions_admin where that role exists — the
-- platform's database-webhook path). Then it revokes EXECUTE on every routine
-- in net, and USAGE on the schema, from PUBLIC, anon and authenticated.
-- PUBLIC has to go too: a browser role holds everything PUBLIC holds, so a
-- revoke from anon alone would leave both grants standing through PUBLIC.
--
-- The table grants to PUBLIC on net.http_request_queue / net._http_response
-- are left as they are: postgres writes the queue through them, and without
-- USAGE on the schema no browser role can name either table.
--
-- Then it ASKS the catalogue whether that worked, and says which of three
-- things happened — never a silent green:
--   * postgres or service_role lost access  → EXCEPTION; the whole block rolls
--     back, because a clock that cannot post is worse than the exposure.
--   * a browser role can still reach net    → WARNING "NOT APPLIED" (below).
--   * otherwise                             → NOTICE  "APPLIED".
--
-- ═════════════════════════════════════════════════
-- WHAT THIS DOES NOT DO — READ BEFORE PUSHING
-- ═════════════════════════════════════════════════
--
-- On the hosted project net and every routine in it are owned by
-- supabase_admin, and postgres — the role `supabase db push` runs as — is not
-- a superuser, not a member of supabase_admin, and holds no grant option on
-- any of them (has_function_privilege / has_schema_privilege ... WITH GRANT
-- OPTION, live, 2026-09-30: false for postgres, service_role and
-- supabase_functions_admin). PostgreSQL lets a role revoke only what it
-- granted; for everything else REVOKE is a WARNING ("no privileges could be
-- revoked") and changes nothing. PREDICTED, NOT MEASURED on the live plane:
-- pushed there, this file changes nothing and ends in the NOT APPLIED warning.
-- It takes effect where the runner owns net (a superuser, supabase_admin) —
-- the fix on the hosted project is Supabase's to apply, or the founder's to
-- request. supabase/test/db-matrices/net-revoke.sql proves both outcomes.
--
-- A later CREATE/ALTER EXTENSION pg_net fires the platform's event trigger
-- extensions.grant_pg_net_access(), which grants USAGE on net to anon and
-- authenticated again. Re-run this block after any pg_net upgrade.
--
-- Where there is no net schema (stock PostgreSQL, a stack without pg_net) this
-- is a NOTICE and nothing else — the guard of 20260821093000.

do $$
declare
  r record;
  extra text := '';
  leaked text[] := '{}';
  who text;
  fn_sig constant text := 'net.http_post(text,jsonb,jsonb,jsonb,integer)';
begin
  if pg_catalog.to_regnamespace('net') is null then
    raise notice 'net_revoke: NOT APPLIED — there is no net schema here (pg_net absent); nothing to revoke.';
    return;
  end if;

  if exists (select 1 from pg_catalog.pg_roles where rolname = 'supabase_functions_admin') then
    extra := ', supabase_functions_admin';
  end if;

  -- 1. Grants first.
  execute 'grant usage on schema net to postgres, service_role' || extra;
  for r in
    select p.oid::regprocedure as sig
      from pg_catalog.pg_proc p
     where p.pronamespace = 'net'::regnamespace
  loop
    execute format('grant execute on routine %s to postgres, service_role%s', r.sig, extra);
  end loop;

  -- 2. Then the revokes.
  for r in
    select p.oid::regprocedure as sig
      from pg_catalog.pg_proc p
     where p.pronamespace = 'net'::regnamespace
  loop
    execute format('revoke execute on routine %s from public, anon, authenticated', r.sig);
  end loop;
  execute 'revoke usage on schema net from public, anon, authenticated';

  -- 3. Ask the catalogue. The clocks first: losing them rolls everything back.
  foreach who in array array['postgres', 'service_role'] loop
    if not pg_catalog.has_schema_privilege(who, 'net', 'USAGE') then
      raise exception 'net_revoke: % lost USAGE on schema net — the clocks would stop posting; rolled back', who;
    end if;
    if to_regprocedure(fn_sig) is not null
       and not pg_catalog.has_function_privilege(who, fn_sig, 'EXECUTE') then
      raise exception 'net_revoke: % lost EXECUTE on % — the clocks would stop posting; rolled back', who, fn_sig;
    end if;
  end loop;

  foreach who in array array['anon', 'authenticated'] loop
    if pg_catalog.has_schema_privilege(who, 'net', 'USAGE') then
      leaked := leaked || (who || ' USAGE on schema net');
    end if;
    for r in
      select p.oid::regprocedure as sig
        from pg_catalog.pg_proc p
       where p.pronamespace = 'net'::regnamespace
         and pg_catalog.has_function_privilege(who, p.oid, 'EXECUTE')
    loop
      leaked := leaked || (who || ' EXECUTE on ' || r.sig::text);
    end loop;
  end loop;

  if cardinality(leaked) > 0 then
    raise warning 'net_revoke: NOT APPLIED — % grant(s) still reach a browser role, e.g. %. The runner (%) does not own net (owner: %) and holds no grant option, so PostgreSQL revoked nothing it did not grant. The fix must be applied by the owner of net.',
      cardinality(leaked), leaked[1], current_user,
      (select pg_catalog.pg_get_userbyid(nspowner) from pg_catalog.pg_namespace where nspname = 'net');
    return;
  end if;

  raise notice 'net_revoke: APPLIED — neither anon nor authenticated holds USAGE on net or EXECUTE on any routine in it; postgres and service_role keep both.';
end;
$$;
