-- The streams of a fleet mission.
--
-- A fleet is ONE mission row (kind = 'fleet_queue') whose work is N streams,
-- each with its own goal, its own write scope, and its own verifier. The
-- machine runs them in separate git worktrees on separate branches and merges
-- them onto one integration branch.
--
-- WHY A TABLE AND NOT A jsonb COLUMN ON missions
--
-- A jsonb column was the cheaper migration and is the wrong shape here:
--
--   1. Uniqueness. `stream_key` becomes a git branch name on the machine
--      (fleet/<id>/<stream_key>). Two streams sharing a key are two worktrees
--      merging onto one branch. `unique (mission_id, stream_key)` is a rule the
--      database keeps; inside a jsonb array it is a rule every writer must
--      remember.
--   2. Lost updates. A jsonb array is replaced whole. Any second writer — a
--      retry, a future "add a stream" — overwrites streams it never read. Rows
--      are inserted one at a time and a partial failure is visible as a partial
--      set, not as a silently truncated blob.
--   3. RLS. These rows carry `path_prefix`, which is a WRITE SCOPE handed to an
--      autonomous worker. A column on `missions` inherits whatever `missions`
--      grants; a table of its own is denied to anon and authenticated outright,
--      the same fail-closed shape as approvals / push_subscriptions, and is
--      reachable only through the Edge service role.
--   4. The mission stays an ordinary mission. Every existing query over
--      `missions` keeps working, unchanged, and only the two functions that
--      know what a fleet is ever join to this table.
--
-- Nothing in this table is a verdict. It is what the founder ASKED FOR. Whether
-- a stream passed is decided on their machine by `stwin`, never by this row (§21).

create table if not exists public.fleet_streams (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- The parent fleet mission. Cascade: a deleted fleet must not leave orphan
  -- streams that a worker could still be handed.
  mission_id uuid not null references public.missions (id) on delete cascade,
  -- The operator's own ordering, so the worker and the report agree on which
  -- stream is "the first one".
  position integer not null default 0,
  -- Becomes a branch name on the machine — plain characters only.
  stream_key text not null
    check (char_length(stream_key) between 1 and 64)
    check (stream_key ~ '^[A-Za-z0-9._-]+$'),
  goal text not null check (char_length(goal) between 1 and 2000),
  -- The whole anti-collision rule: two streams may not share a write scope.
  -- Overlap between streams is refused in the Edge (`_shared/fleet-streams.ts`,
  -- ported from stwin `prefixesOverlap`) before any row here is written.
  path_prefix text not null check (char_length(path_prefix) between 1 and 400),
  -- A verifier NAME from the accepted vocabulary (`_shared/done-when.ts`),
  -- never free-form shell. G-4: text that arrived over the network is not run.
  done_when text not null check (char_length(done_when) between 1 and 64),
  created_at timestamptz not null default now(),
  unique (mission_id, stream_key)
);

create index if not exists fleet_streams_mission_idx
  on public.fleet_streams (mission_id, position);

create index if not exists fleet_streams_workspace_idx
  on public.fleet_streams (workspace_id, created_at desc);

alter table public.fleet_streams enable row level security;

-- Fail-closed for PostgREST (Edge uses service_role, which bypasses RLS).
-- Same shape as approvals / push_subscriptions: a browser JWT may never read or
-- write this table directly. A path_prefix is a write scope, and an anon or
-- authenticated caller that could insert one could point a worker at any path
-- in the repo.
drop policy if exists fleet_streams_anon_deny on public.fleet_streams;
drop policy if exists fleet_streams_authenticated_deny on public.fleet_streams;
create policy fleet_streams_anon_deny on public.fleet_streams
  for all to anon using (false) with check (false);
create policy fleet_streams_authenticated_deny on public.fleet_streams
  for all to authenticated using (false) with check (false);
