-- 2026-09-01 · An append-only table that TRUNCATE walks past.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- FOUR HOLES IN 20260901100000's IMMUTABILITY GUARD
-- ═══════════════════════════════════════════════════════════════════════════
--
-- `mission_outcomes` (20260901100000) carries the table comment "written once
-- and never edited or directly deleted". Its guard is a BEFORE UPDATE OR
-- DELETE FOR EACH ROW trigger. Four things walk past it, and none of them
-- could have been caught by a test in `supabase/test/`, because every one of
-- them is a fact about how PostgreSQL dispatches triggers rather than about
-- the text of a migration.
--
-- ── 1. TRUNCATE REMOVES EVERY ROW AND FIRES NOTHING ─────────────────────────
--
--     truncate public.mission_outcomes;
--
-- TRUNCATE does not fire row-level DELETE triggers — it does not delete rows
-- one at a time at all, it replaces the relation's storage. A FOR EACH ROW
-- trigger has nothing to be called for. One keyword empties the only record of
-- what every mission this company has run cost, and the guard raises nothing.
-- The table comment was false under one keyword.
--
-- A `before truncate ... for each statement` trigger is the only guard
-- PostgreSQL offers here, and this file adds one. It refuses UNCONDITIONALLY —
-- there is no cascade exemption, and that is not an oversight:
--
--   · Tenant deletion, the case the DELETE exemption exists for, is a `delete
--     from public.workspaces`, which cascades by referential action and fires
--     ROW triggers. It never truncates anything. Refusing every TRUNCATE
--     therefore cannot make a customer undeletable, which is the failure the
--     original header was right to be afraid of.
--   · `truncate public.missions cascade` WOULD reach this table, and it should
--     be refused too. Truncating the mission table on a live plane is not an
--     operation this product has; a refusal that says so is the correct
--     outcome, and the operator who genuinely means it can drop this trigger
--     in a migration with a stated reason, which is exactly the visibility the
--     append-only rule is for.
--
-- ── 2. `pg_trigger_depth() > 1` NAMES THE WRONG PREDICATE ───────────────────
--
-- 20260901100000 flagged this as a residual; it is confirmed, and it is worse
-- than a residual. The guard read:
--
--     cascading := pg_trigger_depth() > 1
--               or not exists (select 1 from public.missions   …)
--               or not exists (select 1 from public.workspaces …);
--
-- `pg_trigger_depth() > 1` asks "was I reached from inside SOME trigger". A
-- referential cascade satisfies it, but so does a DELETE issued from the body
-- of ANY trigger on ANY table in this schema — and OR-ed, that single signal
-- is sufficient on its own to permit the delete. "Nested" and "cascaded" are
-- different predicates and the guard was testing the first while claiming the
-- second.
--
-- THE SECOND SIGNAL IS THE SOUND ONE, AND IT IS SOUND ALONE. The parent row
-- being already gone is not a heuristic:
--
--   · It is NECESSARY for every cascade that can reach this table. Both
--     cascading parents — `missions` and `workspaces`, each `on delete
--     cascade` — run their referential action AFTER the parent row is removed,
--     so when this trigger fires the parent is gone in the current command's
--     view. A workspace deletion that cascades through `missions` leaves both
--     gone.
--   · It is UNREACHABLE by a direct delete. Both keys are NOT NULL and
--     foreign-key enforced with immediate (non-deferred) constraints, so there
--     is no moment at which a row exists whose parent does not. An orphan is
--     not a state this schema can be in.
--
-- So `pg_trigger_depth()` is REMOVED rather than AND-ed. This is narrower than
-- the original in exactly one direction — a nested non-cascade delete is now
-- refused — and no wider in any direction, so the "AND-ing would break
-- customer deletion" argument in 20260901100000's header does not apply: the
-- remaining signal is not a second condition being added, it is the only one
-- that was ever measuring the right thing.
--
-- ── 3. THE GUARD'S PROBES RAN UNDER THE CALLER'S RLS ────────────────────────
--
-- The function was NOT `security definer`. Its two `not exists` probes read
-- `missions` and `workspaces` with the caller's privileges and the caller's
-- row-level security. A role that can DELETE from `mission_outcomes` but
-- cannot SELECT the matching `missions` row sees `not exists` → true →
-- "cascading" → the direct delete is permitted. The guard would hand its
-- strongest exemption to precisely the least privileged caller.
--
-- No such role exists today: `anon` and `authenticated` are denied the table
-- outright, and `service_role` has BYPASSRLS. But the guard's correctness then
-- rests on a role attribute asserted nowhere near it, in another migration, in
-- another file — and "correct because of something written elsewhere" is how
-- a check ceases to exist. `security definer` moves the probes to the table
-- owner, so their answer no longer depends on who is asking. `search_path`
-- stays pinned empty and every name stays schema-qualified, which is what
-- makes `security definer` safe here and what
-- scripts/migrations-apply-check.sh independently requires of every one.
--
-- ── 4. DELETING AN EMPLOYEE WAS IMPOSSIBLE ──────────────────────────────────
--
-- Found while fixing the three above, and it is the same class of defect:
-- `employee_id uuid references public.agents (id) on delete set null`. A SET
-- NULL referential action is performed as an UPDATE on the referencing table,
-- and it fires BEFORE UPDATE row triggers. The guard refuses EVERY update. So
-- from the moment one outcome row named an employee, `delete from
-- public.agents where id = …` raised
--
--     mission_outcomes is written once — what a mission cost is not editable
--     by the party being measured.
--
-- and firing an employee became impossible. That is the same shape as the
-- cascade trap the original header caught for DELETE and missed for UPDATE,
-- and it contradicts that column's own comment: "an outcome outlives the
-- employee, and firing an employee must not erase what its missions cost."
--
-- The fix permits EXACTLY the referential action and nothing that resembles
-- it. The row must be unchanged in every column except `employee_id`, that
-- column must go from a value to NULL, and the agent it named must already be
-- gone — which, `employee_id` being foreign-key enforced and immediate, is a
-- state no direct UPDATE can arrange. The "unchanged" test is
-- `to_jsonb(new) - 'employee_id' = to_jsonb(old) - 'employee_id'`, which is
-- total over the row: a column added to this table in a later migration is
-- covered the day it is added, with nobody remembering to extend a list.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHAT IS STILL NOT GUARDED, SAID PLAINLY
-- ═══════════════════════════════════════════════════════════════════════════
--
--   · `drop table public.mission_outcomes` and `alter table … disable trigger`
--     are refused by OWNERSHIP, not by this file: service_role does not own
--     the table. That is a property of the hosted project's role setup and
--     NOT_MEASURED here — scripts/migrations-apply-check.sh applies every
--     migration as a superuser and can say nothing about it.
--   · A superuser can do anything, including `alter table … disable trigger
--     all`. No trigger can guard against the role that can turn triggers off.
--   · Nothing observes whether this table is ever written. It is still empty
--     on arrival and still has no producer, exactly as 20260901100000 said;
--     an empty table measures nothing.
--
-- STATUS: written, not applied. It reaches the live project only when the
-- founder runs `supabase db push`. This file adds no column, no policy and no
-- index; RLS on `mission_outcomes` is unchanged and still deny-all for `anon`
-- and `authenticated` (20260901100000, following 20260813023000).

-- SECURITY DEFINER, with search_path pinned empty and every name qualified —
-- see hole 3 above. Same signature as 20260901100000's, so the `create or
-- replace` cannot silently change one. The trigger on the table keeps pointing
-- at this name and picks the new body up.
create or replace function public.mission_outcomes_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_gone boolean;
begin
  -- ── TRUNCATE ──────────────────────────────────────────────────────────────
  -- Statement-level: OLD and NEW carry nothing here, and there is nothing to
  -- inspect anyway. Refused unconditionally; see the header for why a cascade
  -- exemption would be wrong rather than merely unnecessary.
  if tg_op = 'TRUNCATE' then
    raise exception
      'mission_outcomes cannot be truncated — TRUNCATE removes every row without firing a single row-level trigger, so "written once and never deleted" would be one keyword deep. Deleting a workspace or a mission cascades these rows away by referential action, which is the only supported way they leave.'
      using errcode = 'restrict_violation';
  end if;

  -- ── UPDATE ────────────────────────────────────────────────────────────────
  if tg_op = 'UPDATE' then
    -- The `agents.employee_id on delete set null` referential action, and only
    -- it: the same row in every other column, this one going from a value to
    -- NULL, and the agent already gone — which an immediate foreign key makes
    -- unreachable outside the cascade. Without this branch, an outcome row
    -- naming an employee made that employee undeletable (header, hole 4).
    if old.employee_id is not null
       and new.employee_id is null
       and not exists (select 1 from public.agents a where a.id = old.employee_id)
       and pg_catalog.to_jsonb(new) - 'employee_id'::text
         = pg_catalog.to_jsonb(old) - 'employee_id'::text
    then
      return new;
    end if;

    raise exception
      'mission_outcomes is written once — what a mission cost is not editable by the party being measured. Correcting a bad row means a new migration and a stated reason, not an UPDATE. (Deleting the agent this outcome names is permitted and sets employee_id to NULL.)'
      using errcode = 'restrict_violation';
  end if;

  -- ── DELETE ────────────────────────────────────────────────────────────────
  -- Permitted ONLY as part of a referential cascade, recognised by the ONE
  -- signal that actually distinguishes one: the parent row is already gone.
  -- `pg_trigger_depth() > 1` was removed in 20260901113000 — it identifies
  -- "reached from inside a trigger", which any trigger body's DELETE satisfies.
  parent_gone :=
    not exists (select 1 from public.missions   m where m.id = old.mission_id)
    or not exists (select 1 from public.workspaces w where w.id = old.workspace_id);

  if not parent_gone then
    raise exception
      'mission_outcomes rows are never deleted directly — this row is the only record of what mission % cost. Deleting the mission or the workspace cascades it away with its subject; nothing else may remove it, including a DELETE issued from inside another trigger.',
      old.mission_id
      using errcode = 'restrict_violation';
  end if;

  return old;
end;
$$;

-- A `security definer` function must not be a call surface. Trigger functions
-- are executed without an EXECUTE privilege check, so this costs the guard
-- nothing. `create or replace` preserves the ACL and 20260901100000 already
-- revoked; re-stated so this file stands on its own.
revoke all on function public.mission_outcomes_guard() from public;

comment on function public.mission_outcomes_guard() is
  'Makes mission_outcomes append-only against every path PostgreSQL offers. TRUNCATE is refused by a statement-level trigger — it removes every row and fires no row trigger at all, which left the table''s own comment false under one keyword until 20260901113000. UPDATE is refused except for exactly the agents ON DELETE SET NULL referential action (every other column byte-identical, employee_id value→NULL, agent already gone), because refusing that too made firing an employee impossible. DELETE is refused unless the parent mission or workspace row is ALREADY GONE, which only a referential cascade can arrange and which an immediate foreign key makes unreachable otherwise; the earlier pg_trigger_depth() > 1 signal was dropped because it identifies "reached from inside a trigger" rather than "reached from a cascade", and OR-ed it permitted a DELETE from any trigger body in the schema. SECURITY DEFINER with search_path pinned empty: the two parent probes must not answer differently depending on what the caller is allowed to SELECT.';

-- The row trigger is unchanged in shape; re-created so this file repairs a
-- database that lost it and so the whole guard reads in one place.
drop trigger if exists mission_outcomes_guard_trg on public.mission_outcomes;
create trigger mission_outcomes_guard_trg
  before update or delete on public.mission_outcomes
  for each row execute function public.mission_outcomes_guard();

-- The only guard PostgreSQL offers against TRUNCATE. Statement-level by
-- necessity: there are no rows to be called for.
drop trigger if exists mission_outcomes_no_truncate_trg on public.mission_outcomes;
create trigger mission_outcomes_no_truncate_trg
  before truncate on public.mission_outcomes
  for each statement execute function public.mission_outcomes_guard();

comment on table public.mission_outcomes is
  'One row per finished mission — outcome, cost, and what it cost a human — written once and never edited, never deleted directly, and never truncated (mission_outcomes_guard, on three triggers: before update or delete for each row, and before truncate for each statement). The truncate clause is not decoration: until 20260901113000 this comment claimed an immutability that one TRUNCATE walked straight past, because TRUNCATE fires no row-level trigger. The rows leave only with their subject, by referential cascade from missions or workspaces, so tenant deletion stays total. The table exists because neither of the two tables that look like they could answer this can: `missions` is rewritten on every lease and close, and `verdicts` is per attempt and has NO row at all for the abandoned missions that are the most expensive ones this company has run. This is the table docs/PLAN-EMPLOYEES.md §5''s 16-run experiment and §6''s NOT_MEASURED list are read from. Nothing writes it yet.';

comment on column public.mission_outcomes.employee_id is
  'The agent that did the work, or NULL for UNKNOWN. on delete set null: an outcome outlives the employee, and firing an employee must not erase what its missions cost. NULL never means "nobody did it". That referential action is an UPDATE on this table, and until 20260901113000 the immutability guard refused it — so a single outcome row naming an employee made that employee permanently undeletable. The guard now permits exactly that one shape and nothing that resembles it.';
