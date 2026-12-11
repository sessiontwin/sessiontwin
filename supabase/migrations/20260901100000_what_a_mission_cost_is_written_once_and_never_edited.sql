-- 2026-09-01 · What a mission cost is written once and never edited.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHY A SECOND TABLE, WHEN `verdicts` AND `missions` ALREADY EXIST
-- ═══════════════════════════════════════════════════════════════════════════
--
-- `docs/PLAN-EMPLOYEES.md` §5 states the only falsifiable claim this product
-- makes about employee quality — first-attempt PASS rate, 8 missions per arm,
-- arms interleaved, judged by the independent verifier and not by a model —
-- and §6 lists, under "NOT_MEASURED", the numbers nobody can currently
-- produce: "Tokens or dollars added per mission by the pack", "Added tokens
-- per mission: NOT_MEASURED. No measurement in this repository converts pack
-- bytes to tokens, and the ledger's own `TOKENS:` field prints `—` on the
-- 2026-08-22 mission."
--
-- The experiment is 16 runs long and every one of its rows has to survive
-- being read months later by someone who was not there. That is what this
-- table is: **one row per finished mission, written once, never edited, never
-- deleted.** Not a view over `missions` and `verdicts`, and here is why not:
--
--   · `missions` is MUTABLE by design. `claim_mission_first` rewrites
--     `leased_at`, `lease_holder` and `claim_count` on every lease
--     (20260821170000), `close_mission` rewrites `status` and `summary`, and a
--     capped mission is transitioned to failed by the report Edge afterwards.
--     A cost read off a row that is still being rewritten is a cost that can
--     change after it was quoted.
--   · `verdicts` is per ATTEMPT — `(mission_id, attempt)` is unique
--     (20260814140000) — and answers "did this attempt pass". A mission that
--     was claimed three times and abandoned three times (the measured churn on
--     mission 6dbda619, 20260821170000) has an outcome and NO verdict row at
--     all. The most expensive missions this company has run are exactly the
--     ones `verdicts` cannot see.
--   · Neither has any column for what a human had to do. `human_touches` is
--     the number §6 is really about: "Predicted interruptions, each with its
--     concrete trigger ... E5 on credential / purchase / publish / push."
--
-- ONE ROW PER MISSION, ENFORCED BY `unique (mission_id)`. Not one per attempt:
-- the unit the founder pays for is the mission, and an outcome table that
-- could hold two rows for one mission would be a table where the answer to
-- "what did this cost" depends on which row you read.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- IMMUTABLE, AND WHAT "IMMUTABLE" HAD TO SURVIVE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- A guard trigger refuses every UPDATE and every direct DELETE, following
-- 20260830160000's `skill_carries_guard`. A cost that can be edited after the
-- fact is not a measurement, it is a draft — and the party with the strongest
-- interest in editing it is the party being measured.
--
-- THE TRAP, AND IT IS A REAL ONE: `workspace_id` and `mission_id` are both
-- `on delete cascade`, and a trigger that refuses EVERY delete turns those
-- cascades into hard errors. Deleting a workspace would fail. Tenant deletion
-- must stay TOTAL — the argument is already written out in 20260830120000,
-- which took `on delete no action` on its subject keys precisely so that "a
-- delete from public.workspaces that cascades this table and skills away
-- together still succeeds". An immutable table that cannot be cascaded through
-- is a table that makes a customer undeletable, which is a data-protection
-- problem wearing an integrity guard's clothes.
--
-- So the guard refuses a DELETE unless the delete is arriving through a
-- cascade, and it tests that with two independent signals, OR-ed:
--
--   · `pg_trigger_depth() > 1` — this trigger was reached from inside another
--     trigger. A referential-action cascade is implemented as an AFTER ROW
--     trigger on the PARENT table, so a cascaded child delete runs nested; a
--     `delete from public.mission_outcomes` typed by a person or issued by the
--     Edge runs at depth 1.
--   · the parent row is already gone — `missions` or `workspaces` no longer
--     holds the row this outcome belongs to. Because both keys are NOT NULL
--     and foreign-key enforced, that state is UNREACHABLE outside a cascade:
--     there is no way to have an orphaned row to delete.
--
-- OR-ed rather than AND-ed on purpose. Either signal alone is sufficient to
-- recognise a cascade, and neither is something a direct delete can produce.
-- AND-ing them would mean a cascade that fails to satisfy BOTH becomes an
-- error at `delete from public.workspaces` time, on the live plane, on the day
-- someone deletes a customer — a check that fails closed in the one direction
-- where failing closed is itself the defect.
--
-- WHAT THIS GUARD STILL DOES NOT COVER, said plainly: a future trigger on
-- another table that deletes from this one would run nested and be permitted.
-- No such trigger exists today (the only trigger functions in this schema are
-- `skill_carries_guard`, `founder_rulings_guard`, `verdicts_verdict_follows_passed`
-- and this one, and none of them deletes anything). If one is ever added, this
-- guard is where it has to be re-argued. NOT_MEASURED: nothing observes that
-- claim continuously; it is a fact about today's schema, re-checkable with
-- `select tgname from pg_trigger where not tgisinternal`.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHAT IS DELIBERATELY ABSENT
-- ═══════════════════════════════════════════════════════════════════════════
--
--   · No `passed boolean`. The whole point of 20260901090000 is that the
--     outcome of a mission is one of FOUR words, and this table takes the same
--     four. A mission that was abandoned is ABANDONED here, not a false.
--   · No `notes`, no untyped column. `skill_carries` states the rule: "no
--     untyped column anywhere in this table for one to hide in". Every column
--     below is a number, a timestamp, a key, or a word from a closed list.
--   · No index beyond the two unique keys. No read pattern has been measured,
--     and 20260830120000 already refused a speculative one on the same ground:
--     "an index without one is a write cost with no evidence behind it".
--   · NOTHING WRITES THIS TABLE. There is no producer in
--     `supabase/functions/` (edge-hand's territory) and none in `morning/`.
--     The table is EMPTY on arrival and an empty table measures nothing. By
--     §1's own dead-weight rule — a field with a producer, a waiting consumer
--     and no middle is deleted at both ends — this table earns its place only
--     when a writer lands. If none does, the correct move is a later migration
--     that drops it, not a table left to rot.
--
-- STATUS: written, not applied. It reaches the live project only when the
-- founder runs `supabase db push`. RLS is fail-closed exactly as
-- 20260813023000_rls_fail_closed.sql requires: enabled, with `anon` and
-- `authenticated` denied `using (false) with check (false)`. These rows are
-- what the company spent; a browser session must not reach one directly, and
-- every real read is service_role through the Edge, scoped by `workspace_id`
-- itself.

create table if not exists public.mission_outcomes (
  id uuid primary key default gen_random_uuid(),

  -- Resolved by the Edge from the claim or the session, never read off a
  -- request body. A tenant key a client can name is a tenant key a client can
  -- cross.
  workspace_id uuid not null references public.workspaces (id) on delete cascade,

  -- One outcome per mission, forever. See the header: not per attempt.
  mission_id uuid not null unique references public.missions (id) on delete cascade,

  -- Which employee did the work. NULLABLE and `on delete set null`: an outcome
  -- outlives the employee it was produced by, and a fired employee must not
  -- erase what its missions cost. NULL means UNKNOWN — no employee was
  -- recorded — never "nobody did it".
  employee_id uuid references public.agents (id) on delete set null,

  -- The kind of work, as the writer names it. There is NO closed vocabulary
  -- CHECK here, deliberately: `grep -rn "workflow_kind"` over this repository
  -- returns nothing outside this file (measured 2026-08-31), so any list
  -- written here would be invented rather than measured, and an invented
  -- allow-list refuses real rows on the first day it meets one. Bounded in
  -- SHAPE instead — that is what can honestly be asserted today. When a
  -- producer exists and its words are known, a new migration closes the list.
  workflow_kind text
    check (workflow_kind is null or (
      char_length(workflow_kind) between 1 and 80
      and workflow_kind !~ '[\n\r]'
    )),

  -- The closed four-word vocabulary, the same list and the same source as
  -- verdicts.verdict (20260901090000): a mission nobody could measure is
  -- INCONCLUSIVE, and a mission nobody finished is ABANDONED. Neither is FAIL.
  verdict text not null
    check (verdict in ('PASS', 'FAIL', 'INCONCLUSIVE', 'ABANDONED')),

  -- ── WHAT IT COST ─────────────────────────────────────────────────────────
  -- Every one of these is NULLABLE, and NULL is UNKNOWN — never 0. The
  -- argument is verdicts.attempt_cost's, unchanged (20260830093000): customers
  -- run this on a Claude Max/Pro subscription where no metered dollars exist,
  -- so there is no dollar figure to record, and a token count multiplied by a
  -- list price the customer never paid is fiction. A 0 in any of these columns
  -- is a measurement that says the mission was free.
  cost_usd numeric
    check (cost_usd is null or cost_usd >= 0),
  tokens integer
    check (tokens is null or tokens >= 0),
  -- Time the session was actually working, and time on the wall. They are
  -- different numbers — a mission that waited 40 minutes for an approval
  -- spent no session seconds doing it — and collapsing them would hide
  -- exactly the interruption cost §6 is trying to count.
  session_seconds integer
    check (session_seconds is null or session_seconds >= 0),
  wall_clock_seconds integer
    check (wall_clock_seconds is null or wall_clock_seconds >= 0),

  -- ── WHAT IT COST THEM ─────────────────────────────────────────────────────
  -- These two are NOT NULL DEFAULT 0, and that is the one place in this table
  -- where 0 is a claim rather than a silence: an outcome row is written when
  -- the mission is over, by which time "how many times did a human have to
  -- step in" and "how many regressions did this cause" are both COUNTS the
  -- writer has, and 0 is the honest value for a mission that needed neither.
  -- A writer that does not know cannot express that here; if that turns out to
  -- be a real case, the fix is a nullable column in a new migration, not a 0
  -- standing in for UNKNOWN.
  human_touches integer not null default 0
    check (human_touches >= 0),
  regressions integer not null default 0
    check (regressions >= 0),

  created_at timestamptz not null default now()
);

comment on table public.mission_outcomes is
  'One row per finished mission — outcome, cost, and what it cost a human — written once and never edited or directly deleted (mission_outcomes_guard). It exists because neither of the two tables that look like they could answer this can: `missions` is rewritten on every lease and close, and `verdicts` is per attempt and has NO row at all for the abandoned missions that are the most expensive ones this company has run. This is the table docs/PLAN-EMPLOYEES.md §5''s 16-run experiment and §6''s NOT_MEASURED list are read from. Nothing writes it yet.';

comment on column public.mission_outcomes.workspace_id is
  'Resolved by the Edge, never taken from the request body. on delete cascade so tenant deletion stays TOTAL — which is why the immutability guard permits a cascaded delete and refuses only a direct one; see the migration header.';

comment on column public.mission_outcomes.mission_id is
  'The mission this is the outcome of, UNIQUE: exactly one outcome per mission, forever. Not per attempt — `verdicts` is the per-attempt table (mission_id, attempt is unique there since 20260814140000) and answers a different question.';

comment on column public.mission_outcomes.employee_id is
  'The agent that did the work, or NULL for UNKNOWN. on delete set null: an outcome outlives the employee, and firing an employee must not erase what its missions cost. NULL never means "nobody did it".';

comment on column public.mission_outcomes.workflow_kind is
  'How the work was carried out, in the writer''s words. Shape-checked (1..80 chars, no newlines) and NOT restricted to a list: no vocabulary for this exists anywhere in the repository today (grep -rn "workflow_kind" → this file only, measured 2026-08-31), so a CHECK naming one would be inventing a standard and refusing real rows against it. Closing the list is a later migration, written when a producer exists and its words can be read rather than guessed.';

comment on column public.mission_outcomes.verdict is
  'PASS | FAIL | INCONCLUSIVE | ABANDONED — the runtime''s closed vocabulary (.claude/skills/stwin-effect-vocabulary/SKILL.md; stwin/src/verify.js:1598, stwin/src/lifecycle.js:132), the same four words as verdicts.verdict. A mission whose verifier could not run is INCONCLUSIVE and a mission nobody finished is ABANDONED; recording either as FAIL is the collapse 20260901090000 exists to end, and this table refuses to reintroduce it with a boolean.';

comment on column public.mission_outcomes.cost_usd is
  'Real metered dollars, or NULL. NULL is UNKNOWN and is the correct value on a Claude Max/Pro subscription, where no metered dollars exist at all — inventing one from tokens × list price is fiction (§38 No Fiction), and the same argument is written out at verdicts.attempt_cost (20260830093000). Never 0 for "we do not know": 0 means the mission was free.';

comment on column public.mission_outcomes.tokens is
  'Total tokens the mission consumed, or NULL. NULL is the honest value today: docs/PLAN-EMPLOYEES.md §6 records that no measurement in this repository converts pack bytes to tokens and that the ledger''s own TOKENS: field printed an em dash on the 2026-08-22 mission. This column is where that number lands if a runtime ever reports it, and it stays NULL until one does.';

comment on column public.mission_outcomes.session_seconds is
  'Seconds the session was actually working. Deliberately separate from wall_clock_seconds: a mission that waited 40 minutes on an approval spent none of them working, and one number for both would hide exactly the interruption cost §6 is trying to count. NULL is UNKNOWN.';

comment on column public.mission_outcomes.wall_clock_seconds is
  'Seconds from start to finish on the wall, including every wait for a human. NULL is UNKNOWN.';

comment on column public.mission_outcomes.human_touches is
  'How many times a human had to step in — the number docs/PLAN-EMPLOYEES.md §6 is really about ("Predicted interruptions, each with its concrete trigger ... E5 on credential / purchase / publish / push"). NOT NULL default 0, and here 0 is a CLAIM, not a silence: it says this mission ran without interrupting them. A writer that cannot count them must not write 0 — that case needs a nullable column in a new migration.';

comment on column public.mission_outcomes.regressions is
  'How many regressions this mission caused, counted after the fact. NOT NULL default 0, and 0 is a claim exactly as above. It is the counterweight to a PASS: a mission can pass its own contract and still break something, and a quality number that cannot see that is not a quality number.';

-- ── THE GUARD ────────────────────────────────────────────────────────────────
--
-- NOT security definer: it reads `missions` and `workspaces` and needs no
-- privilege the caller lacks — the only role that can reach this table at all
-- is service_role, which bypasses RLS, and `anon`/`authenticated` are denied
-- the table outright. search_path is pinned empty and every name is qualified.
-- service_role does not own this table, so the Edge cannot
-- `alter table ... disable trigger` its way past it.
create or replace function public.mission_outcomes_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  cascading boolean;
begin
  if tg_op = 'UPDATE' then
    raise exception
      'mission_outcomes is written once — what a mission cost is not editable by the party being measured. Correcting a bad row means a new migration and a stated reason, not an UPDATE.'
      using errcode = 'restrict_violation';
  end if;

  -- DELETE. Permitted ONLY as part of a cascade; see the migration header for
  -- why refusing every delete would make a customer undeletable.
  cascading :=
    pg_trigger_depth() > 1
    or not exists (select 1 from public.missions   m where m.id = old.mission_id)
    or not exists (select 1 from public.workspaces w where w.id = old.workspace_id);

  if not cascading then
    raise exception
      'mission_outcomes rows are never deleted directly — this row is the only record of what mission % cost. Deleting the mission or the workspace cascades it away with its subject; nothing else may remove it.',
      old.mission_id
      using errcode = 'restrict_violation';
  end if;

  return old;
end;
$$;

-- Trigger functions are executed without an EXECUTE privilege check, so this
-- costs the guard nothing and removes a direct call surface.
revoke all on function public.mission_outcomes_guard() from public;

comment on function public.mission_outcomes_guard() is
  'Makes mission_outcomes append-only: every UPDATE is refused, and a DELETE is refused unless it is arriving through a referential cascade (nested trigger depth, or a parent row already gone — two independent signals, OR-ed, because either alone identifies a cascade and neither can be produced by a direct delete). The OR is deliberate: AND-ing them would turn a customer deletion into an error on the live plane. Residual, stated: a future trigger elsewhere that deletes from this table would run nested and be permitted — none exists today.';

drop trigger if exists mission_outcomes_guard_trg on public.mission_outcomes;
create trigger mission_outcomes_guard_trg
  before update or delete on public.mission_outcomes
  for each row execute function public.mission_outcomes_guard();

alter table public.mission_outcomes enable row level security;

drop policy if exists mission_outcomes_anon_deny on public.mission_outcomes;
drop policy if exists mission_outcomes_authenticated_deny on public.mission_outcomes;
create policy mission_outcomes_anon_deny on public.mission_outcomes
  for all to anon using (false) with check (false);
create policy mission_outcomes_authenticated_deny on public.mission_outcomes
  for all to authenticated using (false) with check (false);
