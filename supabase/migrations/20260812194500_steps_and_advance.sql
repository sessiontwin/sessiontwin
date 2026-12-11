-- Mission steps for report action "steps"
create table if not exists public.mission_steps (
  id uuid primary key default gen_random_uuid(),
  mission_id uuid not null references public.missions (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  seq integer not null,
  kind text not null default 'note',
  title text,
  detail text,
  payload jsonb default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (mission_id, seq)
);

create index if not exists mission_steps_mission_idx on public.mission_steps (mission_id, seq);

alter table public.mission_steps enable row level security;

-- management heartbeat stamp on workspaces
alter table public.workspaces
  add column if not exists last_tick_at timestamptz,
  add column if not exists management_state text default 'idle';
