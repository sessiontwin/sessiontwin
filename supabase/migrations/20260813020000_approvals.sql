-- Phase 3 MVP: Needs You / Approvals (CAS via answered=false update).

create table if not exists public.approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  mission_id uuid references public.missions (id) on delete set null,
  objective_id uuid references public.objectives (id) on delete set null,
  question text not null check (char_length(question) between 1 and 1000),
  options text[] not null default array['approve', 'deny']::text[],
  risk text not null default 'medium'
    check (risk in ('low', 'medium', 'high')),
  kind text not null default 'operational'
    check (kind in ('operational', 'payment', 'judgment')),
  pattern text,
  raised_by text,
  answered boolean not null default false,
  answer text,
  answered_by text check (answered_by is null or answered_by in ('human', 'twin', 'policy')),
  answered_by_email text,
  answered_at timestamptz,
  owner_email text,
  workspace_member_emails text[] not null default '{}',
  acl_epoch integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists approvals_workspace_open_idx
  on public.approvals (workspace_id, created_at desc)
  where answered = false;

create index if not exists approvals_mission_idx
  on public.approvals (mission_id);

alter table public.approvals enable row level security;

-- Fail-closed for PostgREST (Edge uses service_role, which bypasses RLS).
drop policy if exists approvals_anon_deny on public.approvals;
drop policy if exists approvals_authenticated_deny on public.approvals;
create policy approvals_anon_deny on public.approvals for all to anon using (false) with check (false);
create policy approvals_authenticated_deny on public.approvals for all to authenticated using (false) with check (false);

-- Link machine missions spawned from an objective (advance cold-start).
alter table public.missions
  add column if not exists objective_id uuid references public.objectives (id) on delete set null;

create index if not exists missions_objective_idx
  on public.missions (objective_id)
  where objective_id is not null;
