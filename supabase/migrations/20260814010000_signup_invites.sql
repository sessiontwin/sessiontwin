-- Invite-only signup allowlist (tip). Edge uses service_role; anon/authenticated denied.

create table if not exists public.signup_invites (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  created_by text not null,
  note text not null default '',
  expires_at timestamptz,
  revoked_at timestamptz,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

-- One open invite per email (revoked rows may coexist for audit).
create unique index if not exists signup_invites_open_email_uidx
  on public.signup_invites (lower(email))
  where revoked_at is null;

create index if not exists signup_invites_email_idx
  on public.signup_invites (lower(email));

alter table public.signup_invites enable row level security;

drop policy if exists signup_invites_anon_deny on public.signup_invites;
drop policy if exists signup_invites_authenticated_deny on public.signup_invites;
create policy signup_invites_anon_deny
  on public.signup_invites for all to anon using (false) with check (false);
create policy signup_invites_authenticated_deny
  on public.signup_invites for all to authenticated using (false) with check (false);
