-- Founder-authored constraints. Ask-more-only kinds. Never a permission.
-- Edge uses service_role (bypasses RLS). PostgREST is fail-closed.

create table if not exists public.policies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  schema text not null default 'sessiontwin.policy.v1',
  kind text not null
    check (kind in (
      'ask_before_department',
      'ask_before_repo',
      'cap_attempts',
      'require_target'
    )),
  params jsonb not null default '{}'::jsonb,
  note text,
  status text not null default 'active'
    check (status in ('active', 'retired')),
  created_by text,
  owner_email text,
  workspace_member_emails text[] not null default '{}',
  acl_epoch integer not null default 0,
  retired_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists policies_workspace_active_idx
  on public.policies (workspace_id, created_at desc)
  where status = 'active';

alter table public.policies enable row level security;

drop policy if exists policies_anon_deny on public.policies;
drop policy if exists policies_authenticated_deny on public.policies;
create policy policies_anon_deny on public.policies for all to anon using (false) with check (false);
create policy policies_authenticated_deny on public.policies for all to authenticated using (false) with check (false);
