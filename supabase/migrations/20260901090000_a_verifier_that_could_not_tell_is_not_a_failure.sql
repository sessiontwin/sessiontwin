-- 2026-09-01 · A verifier that could not tell is not a failure.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE DEFECT, MEASURED
-- ═══════════════════════════════════════════════════════════════════════════
--
-- The runtime's verdict vocabulary is CLOSED at four words:
--
--     PASS   FAIL   INCONCLUSIVE   ABANDONED
--
-- read from `.claude/skills/stwin-effect-vocabulary/SKILL.md` ("Four verdicts
-- ... INCONCLUSIVE is never promoted to PASS. Everything that could not be
-- measured returns INCONCLUSIVE, never FAIL") and enforced in the runtime
-- itself at three places:
--
--   · stwin/src/verify.js:1598
--         const verdict = failed > 0 ? "FAIL"
--                       : inconclusive > 0 ? "INCONCLUSIVE" : "PASS";
--   · stwin/src/lifecycle.js:132 — the `no-inconclusive` guard on
--     VERIFYING → COMPLETED, one of eight.
--   · stwin/src/supervise.js:1415-1436 — "A VERIFIER THAT COULD NOT RUN IS
--     INCONCLUSIVE — NEVER A MISSING VERDICT", written after one transient git
--     failure ended a night with a mission carrying no verdict at all. The
--     worktree leak behind it is measured, not hypothetical: 47 stale
--     `stwin-verify-*` registrations, 17 more during the next run.
--
-- `public.verdicts` (20260814030000:10) has exactly one column for that
-- answer:
--
--     passed boolean not null
--
-- Two values for a four-word vocabulary. INCONCLUSIVE has one seat available
-- to it — `false` — and `false` is also what FAIL writes. So the control plane
-- COLLAPSES "the verifier could not tell" into "the work is wrong", and there
-- is no query anyone can run afterwards to separate them. The most careful
-- distinction the runtime makes is destroyed at the moment it is persisted.
--
-- WHAT THAT COSTS, CONCRETELY. `docs/PLAN-EMPLOYEES.md` §5 states the quality
-- prediction as a number read straight off this table: "reaches
-- `verdicts.passed = true` at `verdicts.attempt = 1` more often ... the metric
-- is first-attempt PASS rate, read from two columns that already exist". Run
-- that experiment today and every torn worktree, every ENOSPC mid-checkout,
-- every killed verification is scored as a defeat for the arm it happened to
-- land in — at n=8 per arm, two of them decide the result. The experiment
-- cannot be run honestly against a boolean.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHAT THIS FILE DOES, AND THE THREE THINGS IT REFUSES TO DO
-- ═══════════════════════════════════════════════════════════════════════════
--
-- It adds `verdict text`, backfilled from `passed`, CHECKed against the four
-- words and tied to `passed` by a constraint so the two cannot disagree.
--
--   1. IT DOES NOT DROP `passed`. This directory is append-only and the column
--      has readers: 15 occurrences of `.passed` across 7 files under
--      `supabase/functions/` (measured 2026-08-31 — verify/index.ts,
--      report/index.ts, _shared/verdict-write.ts, _shared/verdict-evidence.ts,
--      _shared/os-brief-edge.ts, _shared/employee-chat.ts,
--      _shared/super-agent-observe-edge.ts). Dropping it in the same migration
--      that adds its replacement would break every one of them at `db push`,
--      against the live plane, on deploy day — the exact failure
--      `scripts/migrations-apply-check.sh` was written to end. `passed` stays
--      for one release, kept honest by the constraint below, and its removal
--      is a later timestamped file written after the readers have moved.
--
--   2. IT DOES NOT INTRODUCE A FIFTH WORD. There is no UNVERIFIED here.
--      UNVERIFIED is not in the vocabulary and it is already expressed the
--      only way it can be: as the ABSENCE of a verdict row
--      (20260830093000's closing note, and 20260830120000:401 restates it —
--      "which is how UNVERIFIED is expressed: absence, never a row saying
--      so"). A row that says "no row" is a contradiction.
--
--   3. IT DOES NOT MAKE ANYTHING WRITE `INCONCLUSIVE`. This migration gives
--      the database the ABILITY to record the word. The only writer,
--      `_shared/verdict-write.ts:265`, still composes a row with `passed` and
--      no `verdict`, and it is edge-hand's file, not this one. Until it
--      changes, every new row is still PASS-or-FAIL and the collapse continues
--      at the layer above. NOT_MEASURED: that a single INCONCLUSIVE verdict
--      will ever be recorded. A green migration is not a recorded verdict.
--
-- THIS IS THE SEPARATE, DELIBERATE DECISION 20260830093000 NAMED AND DEFERRED:
-- "`passed boolean` is not widened into a state enum ... a separate,
-- deliberate decision with its own migration and its own test. It is not
-- smuggled into an additive change." This is that migration. The test named
-- after it belongs to plane-test-mender and is not written here.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE COMPATIBILITY TRIGGER, AND EXACTLY HOW MUCH IT IS ALLOWED TO DO
-- ═══════════════════════════════════════════════════════════════════════════
--
-- MEASURED, and the reason this file is not two statements long:
-- `_shared/verdict-write.ts:259-271` returns a row of
-- `{workspace_id, mission_id, attempt, passed, unbound, ledger_unbound,
--   binding, head_authenticated}` — no `verdict` key — and `verify/index.ts:195`
-- inserts it verbatim. With `verdict` defaulting to 'FAIL' and
-- `verdicts_passed_agrees_with_verdict` in force, EVERY PASS that handler
-- writes would be refused by the database the moment this file is pushed. A
-- migration that silently breaks the one path that mints a PASS is worse than
-- the defect it fixes.
--
-- So a BEFORE INSERT trigger translates the old two-valued fact into the new
-- four-word one, and it is bounded to exactly that:
--
--   · It fires ONLY on INSERT, and ONLY on the shape `verdict = 'FAIL'` (the
--     column default — a writer that named no verdict) together with
--     `passed = true` (a writer that named the only fact the old schema had).
--     That combination is not a verdict anyone means: it is the legacy row.
--   · It sets `verdict := 'PASS'` and RAISES A NOTICE naming the writer's
--     silence, so the shim is audible in the logs for as long as it is needed
--     and its removal is a countdown someone can watch.
--   · It CANNOT reach INCONCLUSIVE or ABANDONED. Those two words can only
--     arrive from a writer that named them, and a writer that names one while
--     also claiming `passed = true` is contradicting itself and is REFUSED by
--     the constraint, not repaired by this function.
--   · It CANNOT demote. `verdict = 'PASS'` with `passed = false` is left
--     exactly as written and refused by the constraint. PASS is the dangerous
--     word; nothing here repairs a row into or out of it except from the
--     writer's own explicit `passed = true`.
--
-- WHAT THE CONSTRAINT STILL REFUSES AFTER THE TRIGGER — so the check has not
-- quietly ceased to exist (`.claude/skills/a-check-that-ceased-to-exist`):
-- three of the four contradiction shapes, including every one in which PASS is
-- the written word. Only the single legacy shape is translated.
--
--   INCONCLUSIVE + passed=true  → refused    ABANDONED + passed=true → refused
--   PASS         + passed=false → refused    FAIL      + passed=true → shim
--
-- The trigger dies with `passed`. When edge-hand's writer sets `verdict`
-- itself, this function repairs nothing, and the migration that drops the
-- column drops the trigger with it.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- APPLICATION AND IDEMPOTENCY
-- ═══════════════════════════════════════════════════════════════════════════
--
-- The ADD COLUMN and its backfill are inside ONE guarded block, together, and
-- run only when the column does not exist. Written as two bare statements, a
-- second application (a `db reset`, a re-run of the gate against a populated
-- cluster) would re-run the backfill and rewrite every INCONCLUSIVE row back
-- to FAIL — an idempotent-looking file that destroys the exact fact it was
-- written to preserve.
--
-- The backfill maps `passed` through `case when passed then 'PASS' else 'FAIL'
-- end`, which is the only honest reading available: the old rows were written
-- by a verifier whose INCONCLUSIVEs had already been flattened before they
-- reached the database. This does not RECOVER the lost distinction for
-- history — nothing can — it stops new rows from losing it.
--
-- STATUS: written, not applied. This file reaches the live project only when
-- the founder runs `supabase db push`; until then it has touched nothing.
-- RLS untouched: `verdicts` is deny-all for `anon` and `authenticated`
-- (20260814030000, following 20260813023000_rls_fail_closed.sql) and columns
-- inherit their table's policies. No index: no read pattern for this column
-- has been measured, and a speculative index is a write cost with no evidence
-- behind it.

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'verdicts' and column_name = 'verdict'
  ) then
    alter table public.verdicts
      add column verdict text not null default 'FAIL';
    -- Runs exactly once, in the same block that created the column it fills.
    update public.verdicts
       set verdict = case when passed then 'PASS' else 'FAIL' end;
  end if;
end $$;

do $$
begin
  -- Named, and scoped to this table: `conname` is unique per relation, not per
  -- database, so a bare name lookup would find another table's constraint and
  -- skip creating this one.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.verdicts'::regclass
      and conname = 'verdicts_verdict_is_one_of_four'
  ) then
    alter table public.verdicts
      add constraint verdicts_verdict_is_one_of_four
      check (verdict in ('PASS', 'FAIL', 'INCONCLUSIVE', 'ABANDONED'));
  end if;

  -- The two columns may not disagree while both exist. Valid on arrival: the
  -- backfill above derived one from the other, so every historical row already
  -- satisfies it and the scan cannot fail on the live plane.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.verdicts'::regclass
      and conname = 'verdicts_passed_agrees_with_verdict'
  ) then
    alter table public.verdicts
      add constraint verdicts_passed_agrees_with_verdict
      check ((verdict = 'PASS') = passed);
  end if;
end $$;

-- NOT security definer: this function reads no other table and needs no
-- privilege the caller lacks, so it takes none. search_path is pinned empty
-- anyway; every name it touches is a plpgsql builtin. service_role does not
-- own `verdicts`, so the Edge cannot `alter table ... disable trigger` past it.
create or replace function public.verdicts_verdict_follows_passed()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- The legacy shape, and only it: no verdict named (the column default), and
  -- `passed` true. See the header for the three repairs this refuses to make.
  if new.verdict = 'FAIL' and new.passed then
    new.verdict := 'PASS';
    raise notice
      'verdicts: a row arrived with passed=true and no verdict — recorded as PASS by the one-release compatibility shim (20260901090000). The writer (_shared/verdict-write.ts) should set verdict itself; until it does, INCONCLUSIVE cannot be reached from this path at all.';
  end if;
  return new;
end;
$$;

-- Trigger functions are executed without an EXECUTE privilege check, so this
-- costs the shim nothing and removes a direct call surface.
revoke all on function public.verdicts_verdict_follows_passed() from public;

drop trigger if exists verdicts_verdict_follows_passed_trg on public.verdicts;
create trigger verdicts_verdict_follows_passed_trg
  before insert on public.verdicts
  for each row execute function public.verdicts_verdict_follows_passed();

comment on column public.verdicts.verdict is
  'The verdict, in the runtime''s CLOSED four-word vocabulary: PASS | FAIL | INCONCLUSIVE | ABANDONED. Source: .claude/skills/stwin-effect-vocabulary/SKILL.md ("Four verdicts"), enforced in code at stwin/src/verify.js:1598, stwin/src/lifecycle.js:132 (the no-inconclusive guard) and stwin/src/supervise.js:1415-1436. INCONCLUSIVE means the verifier COULD NOT TELL and is never promoted to PASS — and, just as load-bearing, is never read as FAIL: it is not a defect in the work, it is a gap in the measurement. There is deliberately no fifth word: UNVERIFIED is the ABSENCE of a row, never a row saying so. Backfilled from `passed`, which cannot have carried an INCONCLUSIVE, so history reads PASS-or-FAIL and nothing here pretends otherwise.';

comment on column public.verdicts.passed is
  'KEPT FOR ONE RELEASE, superseded by `verdict` (20260901090000). Two values for a four-word vocabulary: this column is why the control plane could not record "the verifier could not tell". It is retained only because 15 call sites across 7 edge files still read it; verdicts_passed_agrees_with_verdict holds (verdict = ''PASS'') = passed so the two can never disagree, and a later migration drops it once the readers have moved. Never widen it, never read it as the verdict.';

comment on constraint verdicts_passed_agrees_with_verdict on public.verdicts is
  'While both columns exist they must say the same thing. A BEFORE INSERT trigger (verdicts_verdict_follows_passed) translates the ONE legacy shape — no verdict named, passed=true — into PASS; every other contradiction is refused here, including PASS with passed=false and INCONCLUSIVE or ABANDONED with passed=true. Dropping this constraint to "make an insert work" re-opens the collapse this migration closed.';

comment on function public.verdicts_verdict_follows_passed() is
  'A ONE-RELEASE compatibility shim, audible on every use. _shared/verdict-write.ts:265 composes a verdict row with `passed` and no `verdict`; without this, every PASS that handler writes would be refused the moment 20260901090000 is pushed. It only ever rewrites FAIL→PASS from the writer''s own explicit passed=true, never touches INCONCLUSIVE or ABANDONED, never demotes, and raises a NOTICE naming the silent writer each time it fires. It is deleted together with the `passed` column.';
