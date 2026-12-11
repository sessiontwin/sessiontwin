-- Wave 0 S0c: explicit fail-closed RLS for direct PostgREST access.
-- Edge Functions use service_role (bypasses RLS). anon/authenticated denied.
-- Tables already have ENABLE ROW LEVEL SECURITY from earlier migrations;
-- without policies Postgres denies non-owner access — these make it explicit.

drop policy if exists workspaces_anon_deny on public.workspaces;
drop policy if exists workspaces_authenticated_deny on public.workspaces;
create policy workspaces_anon_deny on public.workspaces for all to anon using (false) with check (false);
create policy workspaces_authenticated_deny on public.workspaces for all to authenticated using (false) with check (false);

drop policy if exists missions_anon_deny on public.missions;
drop policy if exists missions_authenticated_deny on public.missions;
create policy missions_anon_deny on public.missions for all to anon using (false) with check (false);
create policy missions_authenticated_deny on public.missions for all to authenticated using (false) with check (false);

drop policy if exists agents_anon_deny on public.agents;
drop policy if exists agents_authenticated_deny on public.agents;
create policy agents_anon_deny on public.agents for all to anon using (false) with check (false);
create policy agents_authenticated_deny on public.agents for all to authenticated using (false) with check (false);

drop policy if exists employee_chat_anon_deny on public.employee_chat_messages;
drop policy if exists employee_chat_authenticated_deny on public.employee_chat_messages;
create policy employee_chat_anon_deny on public.employee_chat_messages for all to anon using (false) with check (false);
create policy employee_chat_authenticated_deny on public.employee_chat_messages for all to authenticated using (false) with check (false);

drop policy if exists objectives_anon_deny on public.objectives;
drop policy if exists objectives_authenticated_deny on public.objectives;
create policy objectives_anon_deny on public.objectives for all to anon using (false) with check (false);
create policy objectives_authenticated_deny on public.objectives for all to authenticated using (false) with check (false);

drop policy if exists service_tokens_anon_deny on public.service_tokens;
drop policy if exists service_tokens_authenticated_deny on public.service_tokens;
create policy service_tokens_anon_deny on public.service_tokens for all to anon using (false) with check (false);
create policy service_tokens_authenticated_deny on public.service_tokens for all to authenticated using (false) with check (false);

drop policy if exists environments_anon_deny on public.environments;
drop policy if exists environments_authenticated_deny on public.environments;
create policy environments_anon_deny on public.environments for all to anon using (false) with check (false);
create policy environments_authenticated_deny on public.environments for all to authenticated using (false) with check (false);

drop policy if exists repositories_anon_deny on public.repositories;
drop policy if exists repositories_authenticated_deny on public.repositories;
create policy repositories_anon_deny on public.repositories for all to anon using (false) with check (false);
create policy repositories_authenticated_deny on public.repositories for all to authenticated using (false) with check (false);

drop policy if exists mission_steps_anon_deny on public.mission_steps;
drop policy if exists mission_steps_authenticated_deny on public.mission_steps;
create policy mission_steps_anon_deny on public.mission_steps for all to anon using (false) with check (false);
create policy mission_steps_authenticated_deny on public.mission_steps for all to authenticated using (false) with check (false);

drop policy if exists idempotency_keys_anon_deny on public.idempotency_keys;
drop policy if exists idempotency_keys_authenticated_deny on public.idempotency_keys;
create policy idempotency_keys_anon_deny on public.idempotency_keys for all to anon using (false) with check (false);
create policy idempotency_keys_authenticated_deny on public.idempotency_keys for all to authenticated using (false) with check (false);
