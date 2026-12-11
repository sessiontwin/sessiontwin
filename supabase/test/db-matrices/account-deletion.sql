-- An account can be deleted, and the rulings it made are kept — asked of a
-- real database. Run by
-- an-account-can-be-deleted-and-the-rulings-it-made-are-kept-on-a-real-cluster.test.mjs
-- against the cluster scripts/migrations-apply-check.sh hands on
-- (ST_KEEP_CLUSTER), the same way workspace-deletion.sql does. This file
-- builds no cluster and repeats none of that gate's own assertions.
--
-- Fixtures use the e2 prefix so this file can run after the gate's own
-- fixtures and after the a1/b1/c1/d1/d2 matrices.
--
-- The block ends with `raise notice 'matrix(account_deletion): ok - …'` ONLY
-- on the success path; the caller requires that name to appear.
--
-- WHAT THIS PROVES, and why the fake in supabase-fake.js cannot: 20260830120000
-- declared `founder_rulings.ruled_by uuid not null references auth.users (id)
-- on delete no action` — the ONE foreign key in this repository that could
-- refuse deleting a person outright, for a ruling that outlives its company's
-- own cascade (a member's ruling, a company that changed hands, an account
-- deleted without going through delete_workspace first). 20260924100000
-- changes it to `on delete set null` and gives `founder_rulings_guard` exactly
-- one exemption for the UPDATE that carries out. Only PostgreSQL — not
-- deletion.ts, not any fake — can prove the constraint, the trigger and the
-- exemption's narrowness agree.

set client_min_messages = notice;

insert into public.workspaces (id, name, owner_email)
values ('e2e2e2e2-0000-0000-0000-000000000001', 'matrix-account-deletion', 'e@example.com');

insert into auth.users (id, email)
values ('e2e2e2e2-0000-0000-0000-0000000000a1', 'e@example.com');

insert into public.founder_rulings (workspace_id, ruled_by, subject_kind, subject_path, subject_digest, ruling, reason)
values (
  'e2e2e2e2-0000-0000-0000-000000000001',
  'e2e2e2e2-0000-0000-0000-0000000000a1',
  'document', 'matrix/account-deletion.md', repeat('a', 64),
  'accepted', 'matrix fixture ruling, twelve chars minimum reached'
);

-- CONTROL: while the account still exists, the guard refuses every hand
-- edit exactly as before — the exemption below must not be a general escape
-- hatch for `ruled_by`, and must not touch any other column.
do $$
begin
  begin
    update public.founder_rulings set ruled_by = null
     where workspace_id = 'e2e2e2e2-0000-0000-0000-000000000001';
    raise exception 'a hand update to null was accepted while the account still exists — the guard is gone';
  exception when restrict_violation then null;
  end;

  begin
    update public.founder_rulings set reason = 'a different sentence, still long enough to pass the check'
     where workspace_id = 'e2e2e2e2-0000-0000-0000-000000000001';
    raise exception 'a content edit was accepted — the guard is gone';
  exception when restrict_violation then null;
  end;
end $$;

-- THE ACT: delete the auth user, the way `finishAccountDeletion` does
-- through the service-role Auth admin API.
delete from auth.users where id = 'e2e2e2e2-0000-0000-0000-0000000000a1';

do $$
declare
  r record;
begin
  -- The ruling survived, detached, with its content untouched.
  select * into r from public.founder_rulings where workspace_id = 'e2e2e2e2-0000-0000-0000-000000000001';
  if r.ruled_by is not null then
    raise exception 'ruled_by was not set null after the ruling account was deleted';
  end if;
  if r.reason <> 'matrix fixture ruling, twelve chars minimum reached' then
    raise exception 'the ruling content changed on the way to detachment';
  end if;

  -- THE EXEMPTION IS NARROW: a NULL ruled_by cannot be hand-reattached.
  -- Re-running the "detach" shape (new.ruled_by is null) with old.ruled_by
  -- already null fails the guard's own `old.ruled_by is not null` test, so
  -- this update falls through to the ordinary refusal.
  begin
    update public.founder_rulings set ruled_by = 'e2e2e2e2-0000-0000-0000-0000000000a1'
     where workspace_id = 'e2e2e2e2-0000-0000-0000-000000000001';
    raise exception 'a NULL ruled_by was re-attached by hand — the exemption is not narrow';
  exception when restrict_violation then null;
  end;
end $$;

-- WHAT THE OLD NOT NULL USED TO REFUSE IS STILL REFUSED: an INSERT naming no
-- account at all.
do $$
begin
  insert into public.founder_rulings (workspace_id, ruled_by, subject_kind, subject_path, subject_digest, ruling, reason)
  values (
    'e2e2e2e2-0000-0000-0000-000000000001', null,
    'document', 'matrix/orphan.md', repeat('b', 64),
    'accepted', 'a NULL ruled_by must not be insertable directly'
  );
  raise exception 'an INSERT with a NULL ruled_by was accepted — the NOT NULL replacement failed';
exception when not_null_violation or insufficient_privilege then null;
end $$;

-- THE CONSTRAINT ITSELF, in the catalogue: exactly one foreign key from
-- founder_rulings into auth.users, and it is SET NULL ('n'), not NO ACTION
-- ('a') or RESTRICT ('r').
do $$
declare
  fk record;
begin
  select con.confdeltype into fk
    from pg_catalog.pg_constraint con
   where con.conrelid = 'public.founder_rulings'::regclass
     and con.contype = 'f'
     and con.confrelid = 'auth.users'::regclass;
  if fk.confdeltype is distinct from 'n' then
    raise exception 'founder_rulings_ruled_by_fkey is % delete, not SET NULL', coalesce(fk.confdeltype, '(missing)');
  end if;
end $$;

do $$ begin raise notice 'matrix(account_deletion): ok - ruled_by detached, ruling kept, exemption narrow, fk set null'; end $$;
