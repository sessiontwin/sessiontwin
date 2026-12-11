-- 2026-09-24 · An account can be deleted, and the rulings it made are kept.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHY
-- ═══════════════════════════════════════════════════════════════════════════
--
-- `delete_workspace` leaves the founder's `auth.users` row in place
-- (20260917130000 says so in its header). `delete_account`
-- (supabase/functions/_shared/deletion.ts, dispatched by workspace/index.ts)
-- is the door that removes it: every company the account owns is deleted
-- first, by the same counted path, and then the auth user, through the
-- service-role Auth admin API.
--
-- One foreign key in this repository can refuse that deletion outright:
--
--     founder_rulings.ruled_by uuid not null
--       references auth.users (id) on delete no action          (20260830120000)
--
-- A ruling inside one of THEIR companies goes with the company — the workspace
-- cascade, which founder_rulings_append_only exempts (20260918090000). What
-- `no action` still blocks is a ruling that outlives its company's cascade: an
-- account deleted from the Supabase dashboard for an erasure request without
-- going through the door, a company that changed hands, a member's ruling (the
-- guard admits members; the Edge handler admits only owners). Each of those
-- turns "delete this person" into a foreign-key error, and the privacy draft
-- (legal/DRAFT-2026-09-24-global-privacy-policy.md §5, Q4) cannot promise
-- erasure while it can.
--
-- EVERY OTHER REFERENCE TO auth.users, found by grep over supabase/migrations/
-- on 2026-09-24, already detaches and is left as it is:
--
--     social_post.created_by              on delete set null   20260822101500
--     social_media.uploaded_by            on delete set null   20260822133000
--     social_slot.created_by              on delete set null   20260822140000
--     scheduled_instructions.created_by   on delete set null   20260829170000
--     workspace_deletions.deleted_by      no foreign key, on purpose  20260917130000
--
-- None of those four tables carries a trigger that fires on UPDATE, so their
-- `set null` runs as written. The last block of this file checks the whole
-- class in the catalogue rather than trusting this list.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHAT CHANGES, AND WHAT A RULING STILL IS
-- ═══════════════════════════════════════════════════════════════════════════
--
-- 1. `ruled_by` becomes `on delete set null`, and so it must become nullable.
--
-- 2. `founder_rulings_guard` refuses EVERY update — "a founder ruling records
--    a human act and is not editable" — and PostgreSQL carries out `on delete
--    set null` as an UPDATE on the referencing row, which fires that guard. So
--    the foreign key alone would only move the refusal from the constraint to
--    the trigger. The guard gets exactly one exemption, and every one of
--    these must hold:
--        · the old row named an account, and the new row names none;
--        · every other column is unchanged (the whole row compared as jsonb
--          minus `ruled_by`, so a column added later is covered without an
--          edit here);
--        · the account the old row named no longer exists in auth.users.
--    A hand-written `update … set ruled_by = null` while the account still
--    exists is refused exactly as before. Every other UPDATE is refused
--    exactly as before.
--
-- 3. What the NOT NULL used to refuse is still refused, one step later: the
--    guard's INSERT branch requires an auth.users row whose id = ruled_by and
--    who owns or belongs to the workspace, and NULL equals no row. A ruling is
--    still born a human act. NULL on a STORED row means one thing only: the
--    account that ruled was deleted afterwards. The ruling — a decision a
--    person really made — is kept, without the reference to them.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE BREAK-GLASS LINE, AND WHY IT IS HERE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- founder_rulings is one of the ten evidence tables 20260918160000 protects:
-- its `ddl_command_end` event trigger refuses every ALTER TABLE on them unless
-- the session sets `stwin.evidence_ddl` to the exact string that file names
-- as "the way out, named". This file sets it for the two ALTER TABLE
-- statements below and resets it immediately after. Nothing is dropped from
-- the table's data and no guard trigger is dropped or disabled — the guard
-- FUNCTION is replaced in place, and every trigger on the table still points
-- at it. Read this before `supabase db push`: it is the deliberate,
-- in-the-diff change that line exists to make visible.
--
-- STATUS: written, not applied. Reaches the live project only when the
-- founder runs `supabase db push`.
--
-- NOT_MEASURED here: whether the hosted Auth admin API deletes a user whose
-- id is referenced from a schema this repository does not create (the hosted
-- `storage.objects` owner columns among them). The local gate creates only
-- `auth.users (id, email)`; nothing here can ask the hosted database.

set stwin.evidence_ddl = 'i-know-this-destroys-evidence';

-- The constraint is dropped by what it IS (a foreign key from founder_rulings
-- into auth.users), not by a remembered name: 20260830120000 declared it
-- inline, and a name that differs on some database would leave the `no
-- action` key in place beside the new one, still refusing.
do $$
declare
  c record;
begin
  for c in
    select con.conname
      from pg_catalog.pg_constraint con
     where con.conrelid = 'public.founder_rulings'::regclass
       and con.contype = 'f'
       and con.confrelid = 'auth.users'::regclass
  loop
    execute format('alter table public.founder_rulings drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.founder_rulings
  alter column ruled_by drop not null;

alter table public.founder_rulings
  add constraint founder_rulings_ruled_by_fkey
  foreign key (ruled_by) references auth.users (id) on delete set null;

reset stwin.evidence_ddl;

-- ── THE GUARD, WITH ITS ONE EXEMPTION ─────────────────────────────────────────
-- security definer with search_path pinned empty and every name
-- schema-qualified, as scripts/migrations-apply-check.sh requires of every one.
-- The INSERT branch is 20260830120000's, unchanged.
create or replace function public.founder_rulings_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    -- THE ONE UPDATE THAT IS NOT AN EDIT: `on delete set null` detaching a
    -- ruling from an account that has just been deleted. The ruling's content
    -- is untouched and the account is already gone from auth.users.
    if old.ruled_by is not null
       and new.ruled_by is null
       and (pg_catalog.to_jsonb(new) - 'ruled_by') = (pg_catalog.to_jsonb(old) - 'ruled_by')
       and not exists (select 1 from auth.users u where u.id = old.ruled_by)
    then
      return new;
    end if;

    raise exception
      'a founder ruling records a human act and is not editable — record a new ruling instead; the latest ruling for a subject wins'
      using errcode = 'restrict_violation';
  end if;

  -- A uuid that exists is not enough. It must be a human account that owns or
  -- belongs to the company this ruling is filed under, so a handler cannot
  -- attribute a ruling to a stranger or to another company's founder. A NULL
  -- matches no row and is refused here, which is what the NOT NULL used to do.
  if not exists (
    select 1
      from auth.users u
      join public.workspaces w on w.id = new.workspace_id
     where u.id = new.ruled_by
       and u.email is not null
       and (
         lower(u.email) = lower(w.owner_email)
         -- `as mem(email)`, not a bare alias: `unnest(x) m` leaves `m` readable
         -- as either the row or its one column, and a guard whose meaning
         -- depends on that resolution is a guard nobody can check by reading.
         or exists (
              select 1
                from unnest(w.member_emails) as mem(email)
               where lower(mem.email) = lower(u.email)
            )
       )
  ) then
    raise exception
      'founder_rulings.ruled_by must be a human account that owns or belongs to workspace % — a service token has no auth.users row and cannot rule',
      new.workspace_id
      using errcode = 'insufficient_privilege';
  end if;

  return new;
end;
$$;

revoke all on function public.founder_rulings_guard() from public;

comment on function public.founder_rulings_guard() is
  'Refuses every UPDATE to a founder ruling except one: on delete set null detaching ruled_by from an account that no longer exists in auth.users, with every other column unchanged (20260924100000). On INSERT, requires ruled_by to be an auth.users account that owns or belongs to workspace_id — a NULL, a stranger or a service token is refused.';

comment on column public.founder_rulings.ruled_by is
  'The human account that ruled. Checked on INSERT by founder_rulings_guard: it must be an auth.users account that owns or belongs to workspace_id, so a NULL, a stranger''s uuid, or a service token (which has no auth.users row) is refused. NULL on a stored row means one thing only: the account that ruled was deleted afterwards (on delete set null, 20260924100000), and the ruling — a decision a person really made — was kept without the reference to them. There is deliberately no column that can name an agent as the author of a ruling.';

-- ── THE CLASS, CHECKED IN THE CATALOGUE ──────────────────────────────────────
-- Every foreign key from `public` into auth.users must let the account go.
-- `no action` (a) and `restrict` (r) are the two that refuse the delete. This
-- runs once, at this point in the sequence: it covers every key declared up to
-- here, and says nothing about one a later migration adds.
do $$
declare
  offending text;
begin
  select coalesce(string_agg(format('%s.%s (%s)', rel.relname, con.conname, con.confdeltype), ', '), '')
    into offending
    from pg_catalog.pg_constraint con
    join pg_catalog.pg_class rel on rel.oid = con.conrelid
    join pg_catalog.pg_namespace ns on ns.oid = rel.relnamespace
   where ns.nspname = 'public'
     and con.contype = 'f'
     and con.confrelid = 'auth.users'::regclass
     and con.confdeltype in ('a', 'r');
  if offending <> '' then
    raise exception 'a foreign key into auth.users still refuses an account deletion: %', offending;
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_constraint con
     where con.conrelid = 'public.founder_rulings'::regclass
       and con.contype = 'f'
       and con.confrelid = 'auth.users'::regclass
       and con.confdeltype = 'n'
  ) then
    raise exception 'founder_rulings.ruled_by does not reference auth.users with on delete set null';
  end if;
end $$;
