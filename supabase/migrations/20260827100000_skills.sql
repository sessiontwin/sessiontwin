-- A skill is a durable instruction an employee carries into every mission.
-- Edge uses service_role (bypasses RLS). PostgREST is fail-closed.
--
-- The transport already existed and was never fed: morning's
-- `materializeEmployee` writes SKILL.md from the claim response, but the
-- Supabase claim never returned an `employee` field, so every live mission
-- resolved `no_employee` and wrote nothing. Measured 2026-08-27.

create table if not exists public.skills (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  schema text not null default 'sessiontwin.skill.v1',
  slug text not null
    check (slug ~ '^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$'),
  title text not null
    check (char_length(title) between 1 and 120),
  -- When this skill applies. Prose, not a matcher: the employee reads it.
  trigger text not null
    check (char_length(trigger) between 1 and 400),
  -- The instruction itself, rendered verbatim into SKILL.md.
  body text not null
    check (char_length(body) between 1 and 8000),
  status text not null default 'active'
    check (status in ('active', 'retired')),
  created_by text,
  owner_email text,
  workspace_member_emails text[] not null default '{}',
  acl_epoch integer not null default 0,
  retired_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint skills_workspace_slug_uidx unique (workspace_id, slug)
);

create index if not exists skills_workspace_active_idx
  on public.skills (workspace_id, created_at desc)
  where status = 'active';

-- Which employee carries which skill. A skill with no binding reaches nobody,
-- which is the honest default: hiring an employee does not grant capability.
create table if not exists public.employee_skills (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  agent_id uuid not null references public.agents (id) on delete cascade,
  skill_id uuid not null references public.skills (id) on delete cascade,
  granted_by text,
  created_at timestamptz not null default now(),
  constraint employee_skills_agent_skill_uidx unique (agent_id, skill_id)
);

create index if not exists employee_skills_agent_idx
  on public.employee_skills (agent_id);

alter table public.skills enable row level security;
alter table public.employee_skills enable row level security;

drop policy if exists skills_anon_deny on public.skills;
drop policy if exists skills_authenticated_deny on public.skills;
create policy skills_anon_deny on public.skills for all to anon using (false) with check (false);
create policy skills_authenticated_deny on public.skills for all to authenticated using (false) with check (false);

drop policy if exists employee_skills_anon_deny on public.employee_skills;
drop policy if exists employee_skills_authenticated_deny on public.employee_skills;
create policy employee_skills_anon_deny on public.employee_skills for all to anon using (false) with check (false);
create policy employee_skills_authenticated_deny on public.employee_skills for all to authenticated using (false) with check (false);
