-- Two evidence tables that every writer in this tree treats as append-only, and
-- that the database has never once enforced.
--
-- WHAT WAS AUDITED, AND HOW. Enumerated from the catalogue of the throwaway
-- cluster `scripts/migrations-apply-check.sh` builds — not read off the .sql
-- text — every table in `public` that carries `workspace_id`, against the
-- triggers it actually has:
--
--     select c.relname, t.tgname from pg_class c
--       left join pg_trigger t on t.tgrelid = c.oid and not t.tgisinternal ...
--
-- Nine tables came back guarded. `mission_outcomes`, `twin_snapshots`,
-- `founder_rulings`, `skill_carries`, `workspace_deletions` and the three money
-- ledgers (`checkout_redemptions`, `license_activations`, `stripe_events`) each
-- carry an append-only guard, and six of those also carry the statement-level
-- TRUNCATE trigger that 20260901113000 exists for.
--
-- TWO DID NOT, and both are the same KIND of table as the nine:
--
--   public.model_lane_calls   — one row per call on the model lane, the only
--                               place this plane spends money with a vendor.
--                               `input_tokens` / `output_tokens` are the whole
--                               of what this repository knows about that spend;
--                               20260906120000's own comment says there is
--                               deliberately no `cost_usd` because tokens are
--                               the measurement and a price would be a fiction.
--                               So these two integers ARE the meter. An UPDATE
--                               rewrites what was spent; a TRUNCATE says it was
--                               never spent at all.
--
--   public.session_learnings  — one row per thing a mission learned, which
--                               20260830103000 is titled for: the learning the
--                               founder PAID FOR has somewhere to land. A
--                               learning that can be edited after the fact is
--                               not evidence, it is a draft, and the party with
--                               the motive to edit it is the party being
--                               measured by it.
--
-- WHY THAT GAP WAS INVISIBLE. Nothing was wrong in the handlers. Measured
-- across `supabase/functions/**` and `supabase/scripts/**`:
--
--     grep -rn "model_lane_calls\|session_learnings" --include=*.ts --include=*.mjs \
--       | grep -iE '\.delete\(|\.update\(|truncate|upsert'
--
-- returns NOTHING. `_shared/model-lane-meter.ts` inserts and does nothing else;
-- `report/index.ts:1762` inserts and does nothing else. The tables have always
-- been append-only IN PRACTICE, by the discipline of two call sites — which is
-- exactly the shape of guarantee this repository's own gate exists to refuse to
-- accept. A property held by every current caller agreeing to hold it is not
-- held; it is unbroken, which is a different word. The next handler, the next
-- refactor, or one `psql` at the founder's terminal is all it takes, and the
-- rows that would go are the only record that the spend and the learning
-- happened.
--
-- TRUNCATE IS NOT COVERED BY THE OTHER TWO CLAUSES, and that is the whole
-- reason 20260901113000 was written: TRUNCATE fires no row-level trigger at
-- all, so a `before update or delete ... for each row` guard watches it go past
-- without a word. Each table below therefore gets THREE triggers, matching
-- `mission_outcomes` exactly: row-level before update, row-level before delete,
-- and statement-level before truncate.
--
-- WHAT IS DELIBERATELY STILL PERMITTED. The cascade. `workspace/index.ts:1069`
-- issues one `delete from workspaces where id = $1`, and tenant deletion has to
-- stay TOTAL — a guard that refused the cascade would turn "this company's data
-- is gone" into "this company's data is gone except the two tables that say what
-- it cost", which is worse than either answer alone. A cascade is recognised the
-- way `mission_outcomes_guard` recognises one: the parent row is ALREADY GONE by
-- the time the child trigger runs. `pg_trigger_depth() > 1` is not used and must
-- not be reintroduced — 20260901113000 removed it because it means "reached from
-- inside a trigger", which any DELETE issued from any trigger body satisfies.
--
-- NEITHER TABLE HAS AN `on delete set null` FOREIGN KEY, so neither needs the
-- update exemption `mission_outcomes_guard` carries for `employee_id` or
-- `money_ledger_guard` carries for `workspace_id`. Measured, not assumed:
--
--     select conrelid::regclass, conname, confrelid::regclass, confdeltype
--       from pg_constraint where contype = 'f' and conrelid in (...)
--
--     model_lane_calls  -> workspaces  confdeltype = c
--     session_learnings -> missions    confdeltype = c
--     session_learnings -> workspaces  confdeltype = c
--
-- Every one is `c`. There is no referential action on either table that
-- produces a legitimate UPDATE, so UPDATE is refused unconditionally, and if a
-- later migration adds a `set null` key it will go red here rather than quietly
-- widening the guard.
--
-- WHAT THIS FILE DOES NOT CLAIM. Nothing about the hosted project: this is
-- written, not applied, until the founder runs `supabase db push`. Nothing
-- about lock behaviour or duration against a populated table — NOT_MEASURED,
-- by anything in this repository.

-- ── model_lane_calls ─────────────────────────────────────────────────────────

create or replace function public.model_lane_calls_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_gone boolean;
begin
  if tg_op = 'TRUNCATE' then
    raise exception
      'model_lane_calls cannot be truncated — TRUNCATE removes every row without firing a single row-level trigger, and these rows are the only record this plane holds of what it spent on the model lane. Deleting a workspace cascades its rows away with their subject, which is the only supported way they leave.'
      using errcode = 'restrict_violation';
  end if;

  if tg_op = 'UPDATE' then
    raise exception
      'model_lane_calls is written once — tokens spent are a measurement, and the party being measured does not get to edit it. This table has no `on delete set null` foreign key, so no referential action produces a legitimate update here. Correcting a bad row means a new migration and a stated reason.'
      using errcode = 'restrict_violation';
  end if;

  -- DELETE, permitted only as part of a referential cascade — recognised by the
  -- one signal that actually distinguishes one: the parent is already gone.
  parent_gone :=
    not exists (select 1 from public.workspaces w where w.id = old.workspace_id);

  if not parent_gone then
    raise exception
      'model_lane_calls rows are never deleted directly — this row is the only record that the call it meters was ever paid for. Deleting the workspace cascades it away with its subject; nothing else may remove it, including a DELETE issued from inside another trigger.'
      using errcode = 'restrict_violation';
  end if;

  return old;
end;
$$;

-- A `security definer` function must not be a call surface. Trigger functions
-- are executed without an EXECUTE privilege check, so this costs nothing.
revoke all on function public.model_lane_calls_guard() from public;

comment on function public.model_lane_calls_guard() is
  'Append-only guard for public.model_lane_calls. Refuses TRUNCATE always (it fires no row-level trigger, so the other two clauses never see it), refuses UPDATE always (the table has no `on delete set null` key, so no referential action needs one), and refuses DELETE unless the parent workspace is already gone — which only a cascade from workspaces can arrange. Tenant deletion therefore stays total while the meter stays unrewritable.';

drop trigger if exists model_lane_calls_guard_trg on public.model_lane_calls;
create trigger model_lane_calls_guard_trg
  before update or delete on public.model_lane_calls
  for each row execute function public.model_lane_calls_guard();

drop trigger if exists model_lane_calls_no_truncate_trg on public.model_lane_calls;
create trigger model_lane_calls_no_truncate_trg
  before truncate on public.model_lane_calls
  for each statement execute function public.model_lane_calls_guard();

-- ── session_learnings ────────────────────────────────────────────────────────

create or replace function public.session_learnings_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_gone boolean;
begin
  if tg_op = 'TRUNCATE' then
    raise exception
      'session_learnings cannot be truncated — TRUNCATE removes every row without firing a single row-level trigger, and these rows are what the founder paid the missions to find out. Deleting a mission or a workspace cascades them away with their subject, which is the only supported way they leave.'
      using errcode = 'restrict_violation';
  end if;

  if tg_op = 'UPDATE' then
    raise exception
      'session_learnings is written once — a learning that can be edited after the fact is a draft, not evidence, and the party with a motive to edit it is the party it measures. Both of this table''s foreign keys are `on delete cascade`, so no referential action produces a legitimate update here. Superseding a learning means writing a new row, not rewriting the old one.'
      using errcode = 'restrict_violation';
  end if;

  -- Either parent may be the one that cascaded: mission_id and workspace_id are
  -- both `on delete cascade`, and deleting the mission alone is legitimate.
  parent_gone :=
    not exists (select 1 from public.missions   m where m.id = old.mission_id)
    or not exists (select 1 from public.workspaces w where w.id = old.workspace_id);

  if not parent_gone then
    raise exception
      'session_learnings rows are never deleted directly — this row is the only record of what mission % found out. Deleting the mission or the workspace cascades it away with its subject; nothing else may remove it, including a DELETE issued from inside another trigger.',
      old.mission_id
      using errcode = 'restrict_violation';
  end if;

  return old;
end;
$$;

revoke all on function public.session_learnings_guard() from public;

comment on function public.session_learnings_guard() is
  'Append-only guard for public.session_learnings. Refuses TRUNCATE always, refuses UPDATE always (both foreign keys are `on delete cascade`, so no referential action needs an exemption), and refuses DELETE unless the parent mission or the parent workspace is already gone — which only a cascade can arrange. A superseded learning is a new row; the old one stays.';

drop trigger if exists session_learnings_guard_trg on public.session_learnings;
create trigger session_learnings_guard_trg
  before update or delete on public.session_learnings
  for each row execute function public.session_learnings_guard();

drop trigger if exists session_learnings_no_truncate_trg on public.session_learnings;
create trigger session_learnings_no_truncate_trg
  before truncate on public.session_learnings
  for each statement execute function public.session_learnings_guard();

-- ── founder_rulings and skill_carries: guarded on the way IN, not on the way OUT

-- THE SAME AUDIT FOUND A SECOND, NARROWER SHAPE, and it is worth naming
-- separately because at a glance these two tables look guarded. They each have
-- a `..._guard_trg`, and `pg_trigger` shows one. But:
--
--     founder_rulings_guard_trg  before INSERT OR UPDATE ... for each row
--     skill_carries_guard_trg    before INSERT OR UPDATE ... for each row
--
-- Neither fires on DELETE. Neither fires on TRUNCATE — and a `for each row`
-- trigger could not fire on TRUNCATE even if its event list said so, which is
-- the point 20260901113000 exists to make. So a table whose whole purpose is to
-- be the record of a human act (`founder_rulings`: "a founder ruling records a
-- human act and is not editable", its own guard says so on UPDATE) could be
-- emptied by one statement, and the guard that refuses to let a model-generated
-- row BECOME a founder ruling would not have been consulted.
--
-- THESE ARE ADDITIVE. The existing functions are not replaced and the existing
-- triggers are not dropped: 20260830120000 and 20260830160000 are history, and
-- their insert/update guards are the reason those tables can be trusted at all.
-- A second `before` trigger on the same table is fine — PostgreSQL fires them in
-- name order — and keeping them separate means a later reader can see which
-- migration made which promise.
--
-- WHY skill_carries GETS NO UPDATE CLAUSE, stated because its absence looks
-- like an oversight. `report/index.ts:1577-1584` updates it for real:
--
--     .from(SKILL_CARRIES_TABLE)
--     .update(entry.patch)
--     .eq("workspace_id", workspaceId).eq("mission_id", missionId)
--     .eq("skill_id", skillId)
--
-- A carry row is written when the skill is handed over and FILLED IN when the
-- worker reports what the skill actually did. That is one fact being completed,
-- not a fact being rewritten, and refusing it would break a live handler to make
-- a rule look tidier. The rule this file is willing to enforce is the one the
-- code already obeys: a carry row, once written, is never removed. Whether the
-- UPDATE should be narrowed to only-the-unset-columns is a real question and it
-- is NOT answered here — it needs the shape of `entry.patch`, which is
-- `_shared/skill-report.ts`'s and not this lane's to change.
--
-- founder_rulings, by contrast, already refuses UPDATE outright in
-- 20260830120000's own guard, so only the two missing verbs are added.

create or replace function public.founder_rulings_append_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'TRUNCATE' then
    raise exception
      'founder_rulings cannot be truncated — TRUNCATE fires no row-level trigger, so founder_rulings_guard (which refuses every UPDATE because a ruling records a human act) would never be consulted. These rows are the decisions the founder made themselves. Deleting the workspace cascades them away with their subject; nothing else may remove them.'
      using errcode = 'restrict_violation';
  end if;

  -- Only workspace_id cascades here: the keys to missions, verdicts, skills and
  -- session_learnings are all NO ACTION, so no other parent can take a ruling
  -- with it. A ruling outlives its subject on purpose.
  if exists (select 1 from public.workspaces w where w.id = old.workspace_id) then
    raise exception
      'founder_rulings rows are never deleted directly — a ruling records a human act, and the latest ruling for a subject wins rather than the earlier one being removed. Deleting the workspace cascades it away with its subject; nothing else may remove it.'
      using errcode = 'restrict_violation';
  end if;

  return old;
end;
$$;

revoke all on function public.founder_rulings_append_only() from public;

comment on function public.founder_rulings_append_only() is
  'The two verbs founder_rulings_guard does not fire on. That guard is `before insert or update` — it refuses every UPDATE and checks that ruled_by is a human who belongs to the company — but DELETE and TRUNCATE walked past it. Refuses TRUNCATE always and DELETE unless the parent workspace is already gone, which only the cascade from workspaces can arrange.';

drop trigger if exists founder_rulings_append_only_trg on public.founder_rulings;
create trigger founder_rulings_append_only_trg
  before delete on public.founder_rulings
  for each row execute function public.founder_rulings_append_only();

drop trigger if exists founder_rulings_no_truncate_trg on public.founder_rulings;
create trigger founder_rulings_no_truncate_trg
  before truncate on public.founder_rulings
  for each statement execute function public.founder_rulings_append_only();

create or replace function public.skill_carries_append_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_gone boolean;
begin
  if tg_op = 'TRUNCATE' then
    raise exception
      'skill_carries cannot be truncated — TRUNCATE fires no row-level trigger, so skill_carries_guard never sees it. These rows are the record of which skill a mission actually carried, which is the only evidence that a skill fired at all. Deleting the mission or the workspace cascades them away with their subject.'
      using errcode = 'restrict_violation';
  end if;

  -- mission_id and workspace_id are both `on delete cascade`; skill_id is NO
  -- ACTION, so a skill cannot take its carriage record with it.
  parent_gone :=
    not exists (select 1 from public.missions   m where m.id = old.mission_id)
    or not exists (select 1 from public.workspaces w where w.id = old.workspace_id);

  if not parent_gone then
    raise exception
      'skill_carries rows are never deleted directly — this row is the only record that skill % was carried by mission %. Deleting the mission or the workspace cascades it away with its subject; nothing else may remove it.',
      old.skill_id, old.mission_id
      using errcode = 'restrict_violation';
  end if;

  return old;
end;
$$;

revoke all on function public.skill_carries_append_only() from public;

comment on function public.skill_carries_append_only() is
  'The two verbs skill_carries_guard does not fire on. That guard is `before insert or update`; DELETE and TRUNCATE walked past it. Refuses TRUNCATE always and DELETE unless the parent mission or workspace is already gone. UPDATE is deliberately NOT refused: report/index.ts:1577 fills a carry row in when the worker reports what the skill did, which is one fact being completed rather than rewritten.';

drop trigger if exists skill_carries_append_only_trg on public.skill_carries;
create trigger skill_carries_append_only_trg
  before delete on public.skill_carries
  for each row execute function public.skill_carries_append_only();

drop trigger if exists skill_carries_no_truncate_trg on public.skill_carries;
create trigger skill_carries_no_truncate_trg
  before truncate on public.skill_carries
  for each statement execute function public.skill_carries_append_only();
