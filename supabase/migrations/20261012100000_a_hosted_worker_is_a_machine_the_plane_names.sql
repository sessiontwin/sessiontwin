-- A HOSTED WORKER IS A MACHINE THE PLANE NAMES — NOT ONE THAT NAMES ITSELF.
--
-- Company OS stage 2 (docs/loop/COMPANY-OS-PLAN.md): `morning` runs headless on
-- a host that is not the founder's Mac, so a stranger's mission does not wait
-- for a laptop to be open. Two columns, both additive:
--
--   service_tokens.purpose   null for every token that exists today and for
--                            every token minted by hand; 'hosted_worker' only
--                            when the owner's browser session minted it
--                            through `workspace` `mint_hosted_worker_token`.
--                            `resolveAuth` reads it off the row the bearer
--                            hashed to (`auth.tokenPurpose`).
--   environments.hosting     'local' | 'hosted'. Written by `report`
--                            (`upsertEnvironment`) from the credential that
--                            polled — `hostingForAuth(auth)`, on insert AND on
--                            update — and from nothing a request body says.
--
-- Every existing environment is 'local' by the default, which is true: until
-- this file no credential could make one hosted.
--
-- TENANCY IS UNCHANGED. Both tables are service-role only: RLS is re-asserted
-- below, and the four deny policies of 20260813023000_rls_fail_closed.sql
-- (`*_anon_deny`, `*_authenticated_deny`) stay the only policies on them. This
-- file creates no policy and grants nothing to anon or authenticated.
--
-- DEPLOY ORDER: this migration before the `workspace` and `report` functions
-- that write the columns. A function deployed first would have its
-- environments upsert refused for an unknown column.

alter table public.service_tokens
  add column if not exists purpose text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.service_tokens'::regclass
       and conname = 'service_tokens_purpose_known'
  ) then
    alter table public.service_tokens
      add constraint service_tokens_purpose_known
      check (purpose is null or purpose = 'hosted_worker');
  end if;
end $$;

comment on column public.service_tokens.purpose is
  'What this token was minted for. null = no purpose (every token minted before 2026-10-12, and any minted by hand). '
  'hosted_worker = minted by the owner''s browser session through workspace mint_hosted_worker_token (the mint door), '
  'and nothing else writes it. Read by resolveAuth into auth.tokenPurpose; the only input to hostingForAuth.';

alter table public.environments
  add column if not exists hosting text not null default 'local';

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.environments'::regclass
       and conname = 'environments_hosting_known'
  ) then
    alter table public.environments
      add constraint environments_hosting_known
      check (hosting in ('local', 'hosted'));
  end if;
end $$;

comment on column public.environments.hosting is
  'Whether the credential that last polled as this machine was a hosted worker''s. Set by report (upsertEnvironment) '
  'from the credential, on insert and on every update: hosted only under a service token with purpose hosted_worker, '
  'local under the CLI token or any other token. Never read from a request body. Says which credential reported, '
  'not where the process runs.';

alter table public.service_tokens enable row level security;
alter table public.environments enable row level security;
