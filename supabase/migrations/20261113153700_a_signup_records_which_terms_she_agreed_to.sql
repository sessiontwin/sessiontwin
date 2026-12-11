-- A SIGN-UP RECORDS WHICH TERMS THE USER AGREED TO.
--
-- WRITTEN, NOT APPLIED. Nothing in this file has reached the hosted project:
-- no migration does until the founder runs `supabase db push`. Until then the
-- `workspace` action `terms_acceptance` answers 503 terms_acceptance_unavailable
-- for want of this table,
-- and the sign-in door (src/pages/Login.jsx `termsGate`) lets them through
-- WITHOUT a recorded acceptance and says so in the browser console — see the
-- comment there. That is the one fail-open, chosen so a not-yet-pushed table
-- cannot lock every customer out; it closes the day this file is pushed.
--
-- WHY (legal audit 2026-11-13, finding L-03). No acceptance of the Terms
-- existed anywhere: no clickwrap, no stored version, no record. At best the
-- Terms were browsewrap, and the limitation of liability, disclaimers and venue
-- were likely unenforceable against the first customer. The door now asks for
-- an unticked box ("I agree to the Terms of Service and have read the Privacy
-- Policy") and the plane writes one row here per document the user agreed to.
--
-- WHAT A ROW SAYS. Person `user_id` accepted document `document` ('terms' or
-- 'privacy') at version `document_version`, whose served bytes hashed to
-- `document_sha256`, at `accepted_at`, from a browser that called itself
-- `user_agent`. The version and the hash come from ONE constant on the plane,
-- `TERMS_DOCUMENTS` in supabase/functions/_shared/terms-acceptance.ts — never
-- from the request body, so a client cannot record a version it was not shown
-- by naming one. test/a-terms-acceptance-names-the-document-it-was-shown.test.js
-- fails when public/legal/terms.html or privacy-policy.html changes and that
-- constant does not.
--
-- A PERSON, NOT A COMPANY. There is deliberately no `workspace_id` column,
-- although the audit brief suggested a nullable one. A `workspace_id` makes a
-- table a TENANT table here (supabase/test/lib/tenant-boundary-scan.mjs derives
-- the list from that column name), and every tenant table must then either
-- cascade away with its company or be named as one that outlives it
-- (isolation-assert.ts ORPHANED_NOT_REMOVED_TABLES, and the KEEPS_ITS_ROW /
-- NULLABLE_TENANT_COLUMNS decisions in a-deleted-company-leaves-one-row-saying-
-- so.test.mjs). Whether a company's deletion should erase or keep the record
-- that its people agreed to the Terms is a decision for the founder and
-- counsel, not one to take inside a migration. Without the column the
-- question does not arise: the row belongs to the person. Add the column (and
-- that decision) in a later migration if the company is needed on the record.
--
-- `user_id` is `on delete cascade` with the auth user: deleting their account
-- removes their acceptance with it. Whether acceptance records must instead be
-- retained after erasure (as evidence of the contract) is a question for
-- counsel, NOT decided here.
--
-- ONCE PER VERSION. `unique (user_id, document, document_version)`: agreeing
-- again to the same version writes nothing (the action inserts with
-- `on conflict do nothing`); a new version is a new row, so the history of
-- what the user agreed to, and when, is kept.
--
-- APPEND-ONLY. An UPDATE is refused: an acceptance is not edited. A DELETE is
-- allowed: it is how the account deletion cascade and an erasure request reach
-- this table.
--
-- FAIL CLOSED. Row level security on, and the two deny-all policies every
-- table here carries: the Edge holds the service role; the browser roles read
-- and write nothing. The append-only trigger function is executable by
-- service_role only.

create table if not exists public.terms_acceptances (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  document text not null,
  document_version text not null,
  document_sha256 text not null,
  accepted_at timestamptz not null default now(),
  user_agent text,
  constraint terms_acceptances_document_known check (document in ('terms', 'privacy')),
  constraint terms_acceptances_version_present check (length(btrim(document_version)) > 0),
  constraint terms_acceptances_sha256_shape check (document_sha256 ~ '^[0-9a-f]{64}$'),
  constraint terms_acceptances_user_agent_bounded check (user_agent is null or length(user_agent) <= 512),
  constraint terms_acceptances_once_per_version unique (user_id, document, document_version)
);

comment on table public.terms_acceptances is
  'One row per document a person agreed to at sign-up (legal audit L-03). Version and sha256 come from TERMS_DOCUMENTS in supabase/functions/_shared/terms-acceptance.ts, never from the request. Written by the workspace action terms_acceptance with the service role; browser roles are denied.';

alter table public.terms_acceptances enable row level security;

drop policy if exists terms_acceptances_anon_deny on public.terms_acceptances;
drop policy if exists terms_acceptances_authenticated_deny on public.terms_acceptances;
create policy terms_acceptances_anon_deny on public.terms_acceptances for all to anon using (false) with check (false);
create policy terms_acceptances_authenticated_deny on public.terms_acceptances for all to authenticated using (false) with check (false);

create or replace function public.terms_acceptances_append_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'terms_acceptances is append-only: an acceptance is not edited'
    using errcode = '55000';
end;
$$;

drop trigger if exists terms_acceptances_append_only_trg on public.terms_acceptances;
create trigger terms_acceptances_append_only_trg
  before update on public.terms_acceptances
  for each row execute function public.terms_acceptances_append_only();

revoke all on function public.terms_acceptances_append_only() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.terms_acceptances_append_only() from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.terms_acceptances_append_only() from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.terms_acceptances_append_only() to service_role;
  end if;
end;
$$;
