-- Phase 3 slice: objectives for Chat + OS (outcome rows, not missions).

create table if not exists public.objectives (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  statement text not null check (char_length(statement) between 1 and 4000),
  target text,
  horizon text,
  department_id text,
  owner_agent_id uuid references public.agents (id) on delete set null,
  status text not null default 'open'
    check (status in ('open', 'planning', 'executing', 'blocked', 'completed', 'failed', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists objectives_workspace_idx
  on public.objectives (workspace_id, created_at desc);

alter table public.objectives enable row level security;

-- Hire saga fields used by MVP hire_agent (optional columns).
alter table public.agents
  add column if not exists role_title text,
  add column if not exists hire_phase text default 'ready',
  add column if not exists primary_mission_goal text;
