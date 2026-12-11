-- Phase 0/1 control plane — claim CAS foundations
-- See docs/MIGRATE-TO-SUPABASE.md

create extension if not exists "pgcrypto";

-- ── workspaces ──────────────────────────────────────────────────────────────
create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text,
  owner_email text not null,
  member_emails text[] not null default '{}',
  acl_epoch integer not null default 0,
  plan text not null default 'founder',
  runs_used integer not null default 0,
  runs_limit integer, -- null = unlimited (founder)
  cli_token_hash text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists workspaces_owner_email_idx on public.workspaces (owner_email);

-- ── environments ────────────────────────────────────────────────────────────
create table if not exists public.environments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  machine_fingerprint text not null,
  label text,
  tools text[] default '{}',
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, machine_fingerprint)
);

-- ── agents ──────────────────────────────────────────────────────────────────
create table if not exists public.agents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  display_name text not null,
  department_id text,
  repo text,
  environment_id uuid references public.environments (id) on delete set null,
  executor_uri text default 'cli://claude-code',
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists agents_workspace_idx on public.agents (workspace_id);

-- ── repositories (registered for routing) ───────────────────────────────────
create table if not exists public.repositories (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  full_name text not null,
  default_branch text default 'main',
  status text not null default 'active',
  created_at timestamptz not null default now(),
  unique (workspace_id, full_name)
);

-- ── missions (machine queue) ────────────────────────────────────────────────
create table if not exists public.missions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  agent_id uuid references public.agents (id) on delete set null,
  environment_id uuid references public.environments (id) on delete set null,
  source text not null default 'cli',
  kind text, -- machine_queue etc.
  status text not null default 'running',
  title text,
  goal text not null,
  repo text,
  executor text,
  lease_holder text, -- digest of claim token
  leased_at timestamptz,
  dedupe_key text,
  summary text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists missions_queue_idx
  on public.missions (workspace_id, source, status, created_at);

create unique index if not exists missions_dedupe_uq
  on public.missions (workspace_id, dedupe_key)
  where dedupe_key is not null;

-- ── idempotency ─────────────────────────────────────────────────────────────
create table if not exists public.idempotency_keys (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  key text not null,
  mission_id uuid references public.missions (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, key)
);

-- ── service tokens (stsa_…) ─────────────────────────────────────────────────
create table if not exists public.service_tokens (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  token_prefix text not null,
  token_hash text not null unique,
  scopes text[] not null default '{}',
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

-- ── Atomic free/founder run reserve ─────────────────────────────────────────
-- Returns the workspace row if reserved; no row if capped (non-founder with limit).
create or replace function public.reserve_mission_run(p_workspace_id uuid)
returns public.workspaces
language plpgsql
as $$
declare
  ws public.workspaces;
begin
  update public.workspaces
  set
    runs_used = runs_used + 1,
    updated_at = now()
  where id = p_workspace_id
    and (
      plan = 'founder'
      or runs_limit is null
      or runs_used < runs_limit
    )
  returning * into ws;

  return ws;
end;
$$;

-- ── Hard CAS claim (D4.6) ───────────────────────────────────────────────────
-- p_lease_ttl_seconds: treat older leases as expired (default 300).
create or replace function public.claim_mission(
  p_mission_id uuid,
  p_lease_digest text,
  p_lease_ttl_seconds integer default 300
)
returns public.missions
language plpgsql
as $$
declare
  m public.missions;
begin
  update public.missions
  set
    lease_holder = p_lease_digest,
    leased_at = now(),
    updated_at = now(),
    summary = coalesce(summary, 'Claimed — linked machine')
  where id = p_mission_id
    and source = 'cli'
    and status = 'running'
    and (
      lease_holder is null
      or leased_at is null
      or leased_at < now() - make_interval(secs => p_lease_ttl_seconds)
    )
  returning * into m;

  return m;
end;
$$;

-- RLS stubs (tighten in Phase 1 with auth.uid() / JWT claims)
alter table public.workspaces enable row level security;
alter table public.missions enable row level security;
alter table public.agents enable row level security;
alter table public.environments enable row level security;
alter table public.repositories enable row level security;
alter table public.service_tokens enable row level security;
alter table public.idempotency_keys enable row level security;

-- Service role / Edge bypasses RLS; founder policies come in a later migration.
