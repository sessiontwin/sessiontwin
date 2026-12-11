-- Web Push endpoints the founder's own devices handed us.
--
-- One row is a browser's push subscription: where to deliver (endpoint) and the
-- two client-held secrets that let us encrypt to it (p256dh, auth). It is NOT a
-- second way to answer an approval — the approvals table stays the only place
-- an answer is written, and a notification only carries a link back to it.
--
-- Edge uses service_role (bypasses RLS). PostgREST is fail-closed in the same
-- shape as approvals / policies: a browser JWT may never read or write this
-- table directly, because the two secrets in it are the whole capability to
-- deliver to that device.

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- The push service URL. Unique across the table: one physical browser
  -- profile owns one endpoint, and re-registering must refresh the row rather
  -- than fan a single device out into duplicate buzzes.
  endpoint text not null unique check (char_length(endpoint) between 8 and 2048),
  -- Client public key (P-256 uncompressed point, base64url) and auth secret
  -- (16 bytes, base64url) from PushSubscription.getKey().
  p256dh text not null check (char_length(p256dh) between 1 and 256),
  auth text not null check (char_length(auth) between 1 and 128),
  user_agent text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create index if not exists push_subscriptions_workspace_idx
  on public.push_subscriptions (workspace_id, last_seen_at desc);

alter table public.push_subscriptions enable row level security;

drop policy if exists push_subscriptions_anon_deny on public.push_subscriptions;
drop policy if exists push_subscriptions_authenticated_deny on public.push_subscriptions;
create policy push_subscriptions_anon_deny on public.push_subscriptions
  for all to anon using (false) with check (false);
create policy push_subscriptions_authenticated_deny on public.push_subscriptions
  for all to authenticated using (false) with check (false);
