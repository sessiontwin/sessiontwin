-- NO BROWSER ROLE CAN CALL A GUARD (prod ADV-SEC-2).
--
-- The Supabase security advisor (lints 0028 and 0029, read 2026-09-29 on the
-- live project) reported nine SECURITY DEFINER functions in `public`
-- that anon and authenticated can execute, each published by PostgREST as
-- /rest/v1/rpc/<name>. All nine are the append-only / write-once guards the
-- evidence tables are protected by, and all nine return `trigger`, so a direct
-- call is refused by PostgreSQL itself ("trigger functions can only be called
-- as triggers"). The exposure is therefore a surface, not a hole — but a
-- SECURITY DEFINER function a browser can name is one `returns trigger` edit
-- away from being one.
--
-- WHY `revoke ... from public` WAS NOT ENOUGH. Every one of these files
-- already revoked from public. The hosted project's pg_default_acl, for role
-- postgres in schema public, grants EXECUTE on every new function to anon,
-- authenticated and service_role EXPLICITLY (measured, read-only, 2026-09-29:
-- `{postgres=X,anon=X,authenticated=X,service_role=X}`). An explicit grant to
-- anon is not a grant to public, so the revoke left it standing. The live ACL
-- of each of the nine read `{postgres=X,anon=X,authenticated=X,service_role=X}`.
--
-- THE TRIGGERS KEEP FIRING. PostgreSQL checks EXECUTE on a trigger function
-- only at CREATE TRIGGER, never when the trigger fires, so revoking it from
-- the roles that write these tables changes nothing about what the guards
-- refuse. supabase/test/db-matrices/definer-guards.sql proves that on a real
-- cluster, as a role that holds no EXECUTE on any of the nine.
--
-- service_role keeps EXECUTE (the Edge's role; the grant is restated so this
-- file says so rather than relying on the platform default). The functions'
-- bodies, owners and triggers are untouched: this file changes grants only.
--
-- scripts/migrations-apply-check.sh now reproduces the platform's default
-- grant and refuses any SECURITY DEFINER function in public that anon or
-- authenticated can execute, enumerated from pg_proc — so the tenth is refused
-- the day it lands, not the day the advisor is next read.

revoke execute on function public.founder_rulings_append_only() from public, anon, authenticated;
revoke execute on function public.founder_rulings_guard()       from public, anon, authenticated;
revoke execute on function public.mission_outcomes_guard()      from public, anon, authenticated;
revoke execute on function public.model_lane_calls_guard()      from public, anon, authenticated;
revoke execute on function public.money_ledger_guard()          from public, anon, authenticated;
revoke execute on function public.session_learnings_guard()     from public, anon, authenticated;
revoke execute on function public.skill_carries_append_only()   from public, anon, authenticated;
revoke execute on function public.twin_snapshots_guard()        from public, anon, authenticated;
revoke execute on function public.workspace_deletions_guard()   from public, anon, authenticated;

grant execute on function public.founder_rulings_append_only() to service_role;
grant execute on function public.founder_rulings_guard()       to service_role;
grant execute on function public.mission_outcomes_guard()      to service_role;
grant execute on function public.model_lane_calls_guard()      to service_role;
grant execute on function public.money_ledger_guard()          to service_role;
grant execute on function public.session_learnings_guard()     to service_role;
grant execute on function public.skill_carries_append_only()   to service_role;
grant execute on function public.twin_snapshots_guard()        to service_role;
grant execute on function public.workspace_deletions_guard()   to service_role;
