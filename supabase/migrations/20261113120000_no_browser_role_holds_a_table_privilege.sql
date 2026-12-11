-- NO BROWSER ROLE HOLDS A TABLE PRIVILEGE (security audit 2026-11-13, SEC-29).
--
-- The design: a browser session (`anon`, `authenticated`) reads and writes
-- NOTHING in `public` directly. Every policy on every table is
-- `using (false) with check (false)` for both roles
-- (20260813023000_rls_fail_closed.sql and every table after it); all real
-- access goes through the Edge Functions as `service_role`. So the browser
-- roles need no table privilege at all.
--
-- What they held anyway: Supabase's platform default
--   alter default privileges for role postgres in schema public
--     grant all on tables to anon, authenticated, service_role
-- gave both roles SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER on
-- every table a migration created (48 of 53 in the audit's local cluster; only
-- device_pairings, device_pairing_misses, github_oauth_states,
-- retention_policies and retention_runs revoked them). RLS was the only
-- barrier, and RLS does not govern TRUNCATE: as `anon`, TRUNCATE succeeded on
-- 24 tables (agents, approvals, missions, objectives, verdicts,
-- customer_cases CASCADE, ...). Not reachable through PostgREST or pg_graphql
-- (neither issues TRUNCATE) — it needs a raw-SQL foothold as a browser role —
-- and a FUTURE table that forgets `enable row level security` would be open to
-- anon the moment it was created, because the privileges were already there.
--
-- This file takes every table and sequence privilege in `public` from both
-- browser roles, and changes the default so a table created later starts with
-- none. The deny-all policies stay as the second layer. `service_role` is not
-- touched. Function EXECUTE grants are not touched here (each guard function
-- revokes its own; supabase/test/db-matrices/definer-guards.sql).
--
-- HOSTED CAVEAT (NOT_MEASURED from this lane): `alter default privileges for
-- role postgres` changes only the defaults for objects `postgres` creates.
-- Tables created by `supabase_admin` (platform schemas, not ours) keep theirs.
-- Whether the hosted project's current ACLs hold TRUNCATE for anon was not read
-- (that needs a catalog query on the live project); after `supabase db push`,
-- check with
--   select count(*) from information_schema.role_table_grants
--    where table_schema = 'public' and grantee in ('anon','authenticated');
-- which must answer 0.
--
-- Verified 2026-11-13 by applying every migration to a throwaway local
-- PostgreSQL 16 with the hosted default privileges stubbed in
-- (scripts/migrations-apply-check.sh, which now asserts this): before this
-- file `set role anon; truncate public.missions` succeeded; after it, it is
-- `permission denied for table missions`.

revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

alter default privileges for role postgres in schema public
  revoke all on tables    from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
