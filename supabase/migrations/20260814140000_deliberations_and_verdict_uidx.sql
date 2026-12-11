-- Brain records order. This table is the durable record.
-- It does not create missions, close objectives, or mint PASS.
-- OS/brief already reads deliberations; missing table was PGRST205.

create table if not exists public.deliberations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  objective_id uuid references public.objectives (id) on delete set null,
  decision text not null,
  why text,
  options jsonb not null default '[]'::jsonb,
  order_ids jsonb not null default '[]'::jsonb,
  citations jsonb not null default '[]'::jsonb,
  schema text not null default 'sessiontwin.brain.v1',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists deliberations_workspace_idx
  on public.deliberations (workspace_id, created_at desc);

create index if not exists deliberations_objective_idx
  on public.deliberations (objective_id, created_at desc);

alter table public.deliberations enable row level security;

drop policy if exists deliberations_anon_deny on public.deliberations;
drop policy if exists deliberations_authenticated_deny on public.deliberations;
create policy deliberations_anon_deny on public.deliberations
  for all to anon using (false) with check (false);
create policy deliberations_authenticated_deny on public.deliberations
  for all to authenticated using (false) with check (false);

-- One Verdict attempt per mission. Concurrent verify must not duplicate.
create unique index if not exists verdicts_mission_attempt_uidx
  on public.verdicts (mission_id, attempt)
  where mission_id is not null;
