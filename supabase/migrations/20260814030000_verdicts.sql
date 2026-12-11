-- Independent Verdict rows. Empty is honest. Nothing here writes PASS.
-- Edge os/brief loads this collection when present. PostgREST is fail-closed.

create table if not exists public.verdicts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  mission_id uuid references public.missions (id) on delete set null,
  attempt integer not null default 1,
  passed boolean not null,
  unbound boolean not null default false,
  binding text,
  ledger_unbound boolean,
  created_at timestamptz not null default now()
);

create index if not exists verdicts_workspace_idx
  on public.verdicts (workspace_id, created_at desc);

create index if not exists verdicts_mission_idx
  on public.verdicts (mission_id, attempt);

alter table public.verdicts enable row level security;

drop policy if exists verdicts_anon_deny on public.verdicts;
drop policy if exists verdicts_authenticated_deny on public.verdicts;
create policy verdicts_anon_deny on public.verdicts for all to anon using (false) with check (false);
create policy verdicts_authenticated_deny on public.verdicts for all to authenticated using (false) with check (false);
