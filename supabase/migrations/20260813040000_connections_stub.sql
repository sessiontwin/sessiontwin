-- Phase 3 deferred track: honest connection stubs (no OAuth tokens).
-- Providers exist as rows so list_connections returns not_configured, not empty fiction.

create table if not exists public.connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  provider text not null
    check (provider in ('github', 'gmail', 'stripe')),
  status text not null default 'not_configured'
    check (status in ('not_configured', 'connected', 'revoked', 'error')),
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, provider)
);

create index if not exists connections_workspace_idx
  on public.connections (workspace_id);

alter table public.connections enable row level security;

drop policy if exists connections_anon_deny on public.connections;
drop policy if exists connections_authenticated_deny on public.connections;
create policy connections_anon_deny on public.connections
  for all to anon using (false) with check (false);
create policy connections_authenticated_deny on public.connections
  for all to authenticated using (false) with check (false);
