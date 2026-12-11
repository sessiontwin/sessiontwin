-- Connected accounts and the per-network publish record.
-- docs/SOCIAL-SUPER-AGENT.md §7 · §8 · §10 (S2).
--
-- The rule this schema exists to make true: NO TOKEN, NO PUBLISH. `social.publish`
-- is allowed only when a `connected` row for that network exists, so a workspace
-- that never finished OAuth cannot have a post go out, and cannot be shown as
-- Connected either — there is nowhere to record that claim except a real row.
create table if not exists public.social_account (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  network text not null
    check (network in ('linkedin', 'instagram', 'facebook', 'x', 'tiktok', 'youtube')),
  external_id text,
  display_name text,
  status text not null default 'disconnected'
    check (status in ('connected', 'needs_reconnect', 'disconnected')),
  -- Encrypted at rest by the edge before it ever reaches this column. Never
  -- selected into a browser payload — `publicSocialAccount` decides what the
  -- founder sees, and it is never this.
  token_ciphertext text,
  token_expires_at timestamptz,
  adapter text not null default 'none',
  connected_at timestamptz,
  disconnected_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- One row per network per workspace: Connect twice is a re-connect, not a
  -- second account whose token silently loses the race.
  unique (workspace_id, network),

  -- Connected is a claim about a credential. Without one the row must say so.
  constraint social_account_connected_needs_a_token
    check (status <> 'connected' or token_ciphertext is not null)
);

create index if not exists social_account_workspace_idx
  on public.social_account (workspace_id, network);

-- Refresh worker's read: what is about to die.
create index if not exists social_account_expiry_idx
  on public.social_account (token_expires_at)
  where status = 'connected';

-- §7 — the honest history. One row per network per attempt, kept even when it
-- failed: "the platform refused this" is a fact the founder is owed, and a
-- table that only records successes cannot tell them.
create table if not exists public.social_publish_attempt (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  post_id uuid not null references public.social_post (id) on delete cascade,
  network text not null,
  status text not null check (status in ('live', 'failed', 'unknown')),
  external_post_id text,
  permalink text,
  error text,
  attempted_at timestamptz not null default now(),

  -- The same invariant as `social_post`, at the row that actually witnesses it:
  -- an attempt may only be called live if the platform handed back both facts.
  constraint social_publish_attempt_live_needs_permalink
    check (status <> 'live' or (permalink is not null and external_post_id is not null))
);

create index if not exists social_publish_attempt_post_idx
  on public.social_publish_attempt (post_id, attempted_at desc);

alter table public.social_account enable row level security;
alter table public.social_publish_attempt enable row level security;

drop policy if exists social_account_anon_deny on public.social_account;
drop policy if exists social_account_authenticated_deny on public.social_account;
create policy social_account_anon_deny on public.social_account
  for all to anon using (false) with check (false);
create policy social_account_authenticated_deny on public.social_account
  for all to authenticated using (false) with check (false);

drop policy if exists social_publish_attempt_anon_deny on public.social_publish_attempt;
drop policy if exists social_publish_attempt_authenticated_deny on public.social_publish_attempt;
create policy social_publish_attempt_anon_deny on public.social_publish_attempt
  for all to anon using (false) with check (false);
create policy social_publish_attempt_authenticated_deny on public.social_publish_attempt
  for all to authenticated using (false) with check (false);
