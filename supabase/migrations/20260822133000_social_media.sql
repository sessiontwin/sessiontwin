-- The photos and videos the founder drops on a post.
-- docs/SOCIAL-SUPER-AGENT.md §5.2 · §6 ("existing storage or R2/S3 per
-- workspace — never put binaries in git") · §7 (`social_post.media_ids`).
--
-- The row is the RECEIPT, not the file. Bytes live in Storage under a
-- workspace-prefixed path; this table records what was uploaded, by whom, and
-- crucially WHETHER THE OBJECT ACTUALLY ARRIVED. A media row starts `pending`
-- and only becomes `ready` when the edge has seen the object in the bucket —
-- because the failure this prevents is the ugly one: a post scheduled with an
-- image that never finished uploading, going out silently as text, or failing
-- at 09:00 on a platform that requires media with nobody awake to see it.
create table if not exists public.social_media (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- `<workspace_id>/<id>.<ext>` — the workspace prefix is what makes a signed
  -- URL for one tenant useless for another even if the id were guessed.
  storage_path text not null,
  kind text not null check (kind in ('image', 'video')),
  mime_type text not null,
  byte_size bigint,
  status text not null default 'pending'
    check (status in ('pending', 'ready', 'failed')),
  uploaded_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,

  unique (workspace_id, storage_path),

  -- Ready is a claim that bytes exist. It is made only after the edge looked.
  constraint social_media_ready_was_confirmed
    check (status <> 'ready' or confirmed_at is not null)
);

create index if not exists social_media_workspace_idx
  on public.social_media (workspace_id, created_at desc);

alter table public.social_media enable row level security;

drop policy if exists social_media_anon_deny on public.social_media;
drop policy if exists social_media_authenticated_deny on public.social_media;
create policy social_media_anon_deny on public.social_media
  for all to anon using (false) with check (false);
create policy social_media_authenticated_deny on public.social_media
  for all to authenticated using (false) with check (false);

-- A PRIVATE bucket. A company's unpublished campaign is not public just because
-- guessing a UUID is hard; the edge mints short-lived signed URLs instead, and
-- the publisher gets one only at the moment it publishes.
insert into storage.buckets (id, name, public)
values ('social-media', 'social-media', false)
on conflict (id) do nothing;

-- No storage policies for anon/authenticated: uploads and reads both go
-- through signed URLs the edge issues after checking the workspace. Adding a
-- broad authenticated policy here would let any signed-in user of any
-- workspace walk the bucket.
