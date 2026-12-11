-- A GITHUB SIGN-IN IS FINISHED ONCE, BY THE OWNER WHO STARTED IT.
--
-- PLAN-TO-100 A3: the repository picker lists their own GitHub repositories
-- through GitHub sign-in (OAuth web flow) instead of a pasted token. The
-- `state` parameter of that flow is the only thing tying GitHub's redirect
-- back to the session that started it, so it is stored here — as a hash — and
-- bound to:
--
--   workspace_id  the company whose picker started it (a tenant table: every
--                 read and write carries this predicate, and deleting the
--                 company cascades its rows away);
--   actor         the owner's address, lower-cased, as `resolveAuth` sets it;
--   user_id       the owner's auth user id — an address re-used by a new
--                 account is not the person who started the flow;
--   expires_at    ten minutes after start (`GITHUB_OAUTH_STATE_TTL_S`);
--   consumed_at   set by the ONE conditional UPDATE in `github_oauth_callback`
--                 whose WHERE is: this hash, this company, this actor, this
--                 user id, consumed_at is null, expires_at >= now. Two tabs
--                 racing on one state cannot both pass it.
--
-- WHAT IS NOT HERE: the raw state (only `state_hash`, SHA-256 with a domain
-- prefix, `_shared/github-oauth-edge.ts` hashOAuthState), and any GitHub token.
-- The token is exchanged, used for one listing, revoked at GitHub, and never
-- written anywhere — there is deliberately no column for it.
--
-- Written 2026-09-27. WRITTEN, NOT APPLIED — no cluster was touched by the
-- lane that wrote it.

create table if not exists public.github_oauth_states (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  state_hash   text not null unique
                 check (state_hash ~ '^[0-9a-f]{64}$'),
  actor        text not null check (char_length(actor) between 3 and 320),
  user_id      text not null check (char_length(user_id) between 1 and 128),
  expires_at   timestamptz not null,
  consumed_at  timestamptz,
  created_at   timestamptz not null default now()
);

create index if not exists github_oauth_states_workspace_expires_idx
  on public.github_oauth_states (workspace_id, expires_at);

alter table public.github_oauth_states enable row level security;
revoke all on table public.github_oauth_states from public, anon, authenticated;
create policy github_oauth_states_anon_deny on public.github_oauth_states
  for all to anon using (false) with check (false);
create policy github_oauth_states_authenticated_deny on public.github_oauth_states
  for all to authenticated using (false) with check (false);
