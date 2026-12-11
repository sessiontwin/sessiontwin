-- Fail-closed RLS for approvals (Phase 3) — Edge uses service_role.

drop policy if exists approvals_anon_deny on public.approvals;
drop policy if exists approvals_authenticated_deny on public.approvals;
create policy approvals_anon_deny on public.approvals for all to anon using (false) with check (false);
create policy approvals_authenticated_deny on public.approvals for all to authenticated using (false) with check (false);
