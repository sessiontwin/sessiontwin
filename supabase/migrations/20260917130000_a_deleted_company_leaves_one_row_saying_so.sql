-- 2026-09-17 · A deleted company leaves one row saying so.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHY THIS TABLE EXISTS
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Until today no gate in this repository deleted a workspace. Two migrations
-- said so out loud and left it NOT_MEASURED (20260830120000: "no gate in this
-- repository deletes a workspace"; 20260830160000: "tenant deletion stays
-- total"). The schema was DESIGNED for it all along: every table that carries
-- a `workspace_id` declares `references public.workspaces (id) on delete
-- cascade`, and every append-only guard (mission_outcomes, twin_snapshots)
-- carves out exactly one exemption — "the parent workspace is already gone" —
-- so that a `delete from public.workspaces` walks the whole tenant away by
-- referential action and nothing else can.
--
-- `workspace/index.ts` `delete_workspace` is that gate now: browser owner
-- only, the company name typed back, refused while a mission is running, one
-- statement on the root row, and the cascade counted table by table before
-- and after (isolation-assert.ts TENANT_TABLES — derived by the tests from
-- these migrations, never transcribed).
--
-- After the cascade the company is gone from every tenant table by
-- construction — which is exactly why there has to be somewhere that is NOT
-- a tenant table to say it happened. A deletion that leaves no trace is
-- indistinguishable from a company that never existed, and from a deletion
-- that a bug performed. This row is the trace: which workspace, whose (as a
-- digest — the address itself does not outlive the company), by which
-- account, when, and how many rows each table gave up.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE COLUMN IS `deleted_workspace_id`, NOT `workspace_id`, AND THAT IS THE
-- WHOLE DESIGN
-- ═══════════════════════════════════════════════════════════════════════════
--
-- `supabase/test/lib/tenant-boundary-scan.mjs` derives the tenant table list
-- from these migrations: every table with a `workspace_id` column IS a tenant
-- table, must appear in isolation-assert.ts TENANT_TABLES, and is walked by
-- the cascade. A `workspace_id` column here would make this table a tenant
-- table of the company it records the death of — cascaded away in the same
-- statement it exists to survive, and refused by the isolation suite if it
-- were not. So the id is named for what it is: the id of a workspace that no
-- longer exists. There is no foreign key on it, for the same reason — the row
-- it would point at is gone before this row is written.
--
-- `owner_email_hash` is sha256 hex of the lower-cased owner address, never
-- the address. The company is gone; its founder's email has no business
-- outliving it in a table that is not theirs. The digest is enough to answer
-- "did an account with this address ever delete a company here".
--
-- `deleted_by` is the `auth.users` id the handler took from the verified JWT
-- (never from the request body). No foreign key: their account may be deleted
-- later, and this record must not go with it.
--
-- `counts` is `{ "<table>": <rows removed> | null }` for every table in
-- TENANT_TABLES at the time of deletion, measured by the handler as the
-- difference between a count before the root delete and a count after.
-- `null` is UNKNOWN — a count that could not be read — never zero.
-- `remaining` holds any table where the after-count was NOT zero (a table
-- whose foreign key does not cascade), or null where it could not be read;
-- `{}` means the cascade was total as far as it was measured.
-- `tables_counted` is how many tables the handler walked, so a schema that
-- has since grown is visible against an old row.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- APPEND-ONLY, WITH NO EXEMPTION AT ALL
-- ═══════════════════════════════════════════════════════════════════════════
--
-- The guard is 20260901113000's shape, with the one difference that matters:
-- mission_outcomes and twin_snapshots permit a DELETE when the parent
-- workspace is gone, because tenant deletion must stay total. This table has
-- no parent — it is what survives tenant deletion — so UPDATE, DELETE and
-- TRUNCATE are refused unconditionally. Correcting a wrong row means a new
-- migration and a stated reason. SECURITY DEFINER with search_path pinned
-- empty, as scripts/migrations-apply-check.sh requires of every one.
--
-- RLS follows 20260813023000_rls_fail_closed.sql exactly: enabled, `anon`
-- and `authenticated` denied with `using (false) with check (false)`. Every
-- read is service_role through the Edge.
--
-- WHAT IS NOT CLOSED, said plainly:
--   · `drop table` and `alter table … disable trigger` are refused by
--     OWNERSHIP, not by this file — NOT_MEASURED here, the gate applies
--     migrations as a superuser.
--   · The founder's `auth.users` row is not deleted by `delete_workspace`.
--     A signed-in founder whose company is gone meets the signup gate on them
--     next call (invite-only refuses them; open signup would mint a fresh
--     empty company). That is the plane's existing rule for a session with
--     no workspace, and it is named in the handler rather than changed here.
--
-- STATUS: written, not applied. Reaches the live project only when the
-- founder runs `supabase db push`.

create table if not exists public.workspace_deletions (
  id uuid primary key default gen_random_uuid(),

  -- NOT workspace_id. See the header: this row must survive the cascade it
  -- records, and a workspace_id column would make it tenant data.
  deleted_workspace_id uuid not null,

  -- The name the user typed back to confirm. Bounded; may be empty only if the
  -- handler let an unnamed company through, which it does not.
  workspace_name text not null
    check (char_length(workspace_name) between 1 and 200),

  -- sha256 hex of the lower-cased owner address. Never the address.
  owner_email_hash text not null
    check (owner_email_hash ~ '^[0-9a-f]{64}$'),

  -- auth.users id from the verified JWT; no foreign key on purpose.
  deleted_by uuid,

  deleted_at timestamptz not null default now(),

  -- { "<table>": <rows removed> | null }. null is UNKNOWN, never zero.
  counts jsonb not null
    check (jsonb_typeof(counts) = 'object' and octet_length(counts::text) <= 8192),

  -- { "<table>": <rows still present> | null }. {} = cascade total as measured.
  remaining jsonb not null default '{}'::jsonb
    check (jsonb_typeof(remaining) = 'object' and octet_length(remaining::text) <= 8192),

  tables_counted integer not null
    check (tables_counted >= 0)
);

create index if not exists workspace_deletions_deleted_workspace_idx
  on public.workspace_deletions (deleted_workspace_id);

alter table public.workspace_deletions enable row level security;

drop policy if exists workspace_deletions_anon_deny on public.workspace_deletions;
drop policy if exists workspace_deletions_authenticated_deny on public.workspace_deletions;
create policy workspace_deletions_anon_deny on public.workspace_deletions
  for all to anon using (false) with check (false);
create policy workspace_deletions_authenticated_deny on public.workspace_deletions
  for all to authenticated using (false) with check (false);

-- ── APPEND-ONLY, UNCONDITIONALLY ───────────────────────────────────────────
create or replace function public.workspace_deletions_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'TRUNCATE' then
    raise exception
      'workspace_deletions cannot be truncated — TRUNCATE fires no row-level trigger, so "append-only" would be one keyword deep. This table is the only record that a company was deleted; nothing removes it.'
      using errcode = 'restrict_violation';
  end if;

  if tg_op = 'UPDATE' then
    raise exception
      'workspace_deletions rows are never edited — the counts are what the cascade removed, measured once. A wrong row is corrected by a new migration with a stated reason, not by an UPDATE.'
      using errcode = 'restrict_violation';
  end if;

  -- DELETE. No parent, so no cascade exemption: this row is what survives
  -- the deletion of everything it points at.
  raise exception
    'workspace_deletions rows are never deleted — this row is the only record that workspace % was deleted, and there is no parent whose removal could carry it away.',
    old.deleted_workspace_id
    using errcode = 'restrict_violation';
end;
$$;

revoke all on function public.workspace_deletions_guard() from public;

comment on function public.workspace_deletions_guard() is
  'Makes workspace_deletions append-only against every path PostgreSQL offers: UPDATE, DELETE and TRUNCATE all raise, with NO cascade exemption because the table has no parent — it is what survives tenant deletion. SECURITY DEFINER with search_path pinned empty, the same shape as mission_outcomes_guard and twin_snapshots_guard.';

drop trigger if exists workspace_deletions_guard_trg on public.workspace_deletions;
create trigger workspace_deletions_guard_trg
  before update or delete on public.workspace_deletions
  for each row execute function public.workspace_deletions_guard();

drop trigger if exists workspace_deletions_no_truncate_trg on public.workspace_deletions;
create trigger workspace_deletions_no_truncate_trg
  before truncate on public.workspace_deletions
  for each statement execute function public.workspace_deletions_guard();

comment on table public.workspace_deletions is
  'One row per deleted company, written by workspace/index.ts delete_workspace AFTER the root row is gone and the cascade has been counted. Deliberately NOT a tenant table: the id column is deleted_workspace_id with no foreign key, so the row survives the cascade it records and the tenant-boundary scan does not list it. Append-only with no exemption (workspace_deletions_guard on three triggers). RLS deny-all for anon and authenticated.';

comment on column public.workspace_deletions.deleted_workspace_id is
  'The id of a workspace that no longer exists. Not workspace_id, on purpose — see the migration header — and no foreign key, because the row it would reference is gone before this row is written.';

comment on column public.workspace_deletions.owner_email_hash is
  'sha256 hex of the lower-cased owner address at the time of deletion. Never the address: the company is gone and its founder''s email does not outlive it here.';

comment on column public.workspace_deletions.counts is
  'Rows each tenant table gave up to the cascade, keyed by table name, measured by the handler as before-count minus after-count. null is UNKNOWN (a count that could not be read), never zero. The key set is TENANT_TABLES at the time of deletion; tables_counted says how many.';

comment on column public.workspace_deletions.remaining is
  'Tables where rows were still present after the root delete (a foreign key that did not cascade), or null where the after-count could not be read. {} means the cascade was total as far as it was measured.';
