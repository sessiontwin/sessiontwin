-- Employee Chat persistence on Supabase (append-only threads).
-- Mirrors Base44 EmployeeChatMessage trust model; service-role Edge mutates.

create table if not exists public.employee_chat_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  agent_id uuid not null references public.agents (id) on delete cascade,
  owner_email text not null,
  member_emails text[] not null default '{}',
  role text not null check (role in ('founder', 'employee', 'system')),
  text text not null check (char_length(text) between 1 and 8000),
  cite text not null default '' check (char_length(cite) <= 500),
  status text not null default 'recorded'
    check (status in ('recorded', 'queued', 'applied', 'refused')),
  effect jsonb,
  acl_epoch integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists employee_chat_thread_idx
  on public.employee_chat_messages (workspace_id, agent_id, created_at desc);

alter table public.employee_chat_messages enable row level security;
-- Mutations via Edge service_role only (same pattern as missions).
