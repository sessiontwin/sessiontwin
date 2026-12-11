-- The calendar the founder schedules against. docs/SOCIAL-SUPER-AGENT.md §7.
--
-- Two things are enforced HERE rather than only in the handler, because both
-- are claims the product makes to the founder and a second writer (the clock,
-- a repair script, a future adapter) must not be able to make them falsely:
--
--   1. `live` requires a permalink. §4: "published ⇔ adapter returned post_id
--      AND permalink." A row that says Live with nothing to open is exactly the
--      "beautiful lie" §21 forbids, and the cheapest place to make it
--      impossible is a CHECK constraint.
--   2. A post with no `scheduled_at` cannot be scheduled. §7: a draft without a
--      time is `blocked` and does not enter the clock.
--
-- `permalink` and `external_post_id` sit on the post as the head of the winning
-- attempt (§7 keeps the per-network history in `social_publish_attempt`, added
-- with S2). Denormalized deliberately: the invariant above needs both columns
-- in one row, and the card the founder clicks needs the URL without a join.
create table if not exists public.social_post (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  agent_id uuid references public.agents (id) on delete set null,
  body text not null,
  scheduled_at timestamptz,
  timezone text not null default 'UTC',
  media_ids uuid[] not null default '{}',
  networks text[] not null default '{}',
  status text not null default 'scheduled'
    check (status in ('scheduled', 'publishing', 'live', 'failed', 'unknown', 'blocked')),
  blocked_reason text,
  external_post_id text,
  permalink text,
  -- Proves the standing approval: a human set this time (§4). The clock reads
  -- it; a post nobody created cannot be published.
  created_by uuid references auth.users (id) on delete set null,
  objective_id uuid references public.objectives (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint social_post_live_needs_permalink
    check (status <> 'live' or (permalink is not null and external_post_id is not null)),
  constraint social_post_scheduled_needs_a_time
    check (status = 'blocked' or scheduled_at is not null)
);

-- The clock's read: due posts for one workspace, oldest first.
create index if not exists social_post_due_idx
  on public.social_post (workspace_id, scheduled_at)
  where status = 'scheduled';

create index if not exists social_post_workspace_idx
  on public.social_post (workspace_id, scheduled_at desc);

-- Multi-workspace from the first migration (§13). Fail closed like every other
-- tenant table on this plane: the edge function reads with the service role and
-- scopes by workspace_id itself.
alter table public.social_post enable row level security;

drop policy if exists social_post_anon_deny on public.social_post;
drop policy if exists social_post_authenticated_deny on public.social_post;
create policy social_post_anon_deny on public.social_post
  for all to anon using (false) with check (false);
create policy social_post_authenticated_deny on public.social_post
  for all to authenticated using (false) with check (false);
