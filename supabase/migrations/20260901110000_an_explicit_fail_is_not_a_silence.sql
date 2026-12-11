-- 2026-09-01 · An explicit FAIL is not a silence.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE DEFECT THIS CLOSES, AND WHY IT IS IN A NEW FILE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- 20260901090000 added `verdicts.verdict` with `default 'FAIL'`, a CHECK that
-- ties it to `passed`, and a BEFORE INSERT shim whose header asserts:
--
--     "It fires ONLY on INSERT, and ONLY on the shape `verdict = 'FAIL'` (the
--      column default — a writer that named no verdict) ..."
--
-- THAT SENTENCE IS NOT TRUE, AND NO TEST COULD HAVE CAUGHT IT. A BEFORE INSERT
-- trigger cannot observe whether a column value arrived from the DEFAULT or
-- from the INSERT's own column list. Defaults are applied while the tuple is
-- built, before any row trigger runs; by the time NEW exists, "the writer said
-- nothing" and "the writer said FAIL" are the same four bytes. The shim's
-- predicate was written to read a distinction the database does not carry.
--
-- So this insert — a writer that EXPLICITLY said FAIL —
--
--     insert into public.verdicts
--       (workspace_id, mission_id, attempt, passed, verdict, evidence)
--     values (…, true, 'FAIL', '[{"id":"x"}]'::jsonb);
--
-- was silently rewritten to PASS. Without the shim,
-- `verdicts_passed_agrees_with_verdict` would have refused it as one of the
-- four contradiction shapes. The shim did not fill a silence: it overrode an
-- explicit negative with the most dangerous word in the vocabulary, on the
-- strength of a boolean that contradicted it. A verdict table whose FAIL can
-- be turned into a PASS by the row that carries it is worse than the two-value
-- collapse 20260901090000 was written to end.
--
-- APPEND-ONLY, DELIBERATELY. 20260901090000 is not edited. Two reasons, and
-- the second is the load-bearing one:
--
--   1. This directory is append-only. `supabase db push` is the only thing
--      that decides what the live project has seen, and this repository cannot
--      ask it — whether 20260901090000 has been applied anywhere is
--      NOT_MEASURED from here. "It has never run" is a claim about a database
--      nothing in this working tree can reach, and rewriting history on the
--      strength of an unverifiable claim is the exact move the append-only
--      rule exists to prevent.
--   2. The defect and its refutation should both be readable. A reviewer who
--      finds the shim in 090000 and wonders whether anyone noticed finds this
--      file three timestamps later. Edited in place, the wrong sentence simply
--      disappears and nobody learns that the DEFAULT-vs-explicit distinction
--      is unobservable in a trigger — which is the transferable part.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE FIX: MAKE THE ABSENCE REAL, RATHER THAN GUESS AT IT
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Two statements:
--
--   · `alter column verdict drop default` — so a writer that names no verdict
--     produces NULL in NEW, and NULL is a state no writer can send as a value
--     under this table's constraints. Absence becomes a fact the trigger can
--     actually read, instead of a fact it was asserted to read.
--   · the shim is retargeted to `new.verdict is null`, and fills PASS or FAIL
--     from `passed` — which is exactly, and only, the translation of the old
--     two-valued schema that 090000 set out to perform.
--
-- `verdict` STAYS `not null`. That is what makes NULL unstorable rather than a
-- new third state: NOT NULL is checked AFTER before-row triggers fire, so the
-- only window in which `verdict` is NULL is the microseconds between the
-- writer's INSERT and this trigger's assignment. If this trigger is ever
-- dropped without a writer in place, an insert that names no verdict fails
-- with a not-null violation — loud, refused, and nothing recorded. That is the
-- correct direction to fail.
--
-- WHAT EACH SHAPE DOES NOW. The four contradiction shapes are all refused by
-- `verdicts_passed_agrees_with_verdict`, including the one the shim used to
-- convert:
--
--     verdict omitted      + passed=true   → NULL → PASS          (the shim)
--     verdict omitted      + passed=false  → NULL → FAIL          (the shim)
--     verdict='FAIL'       + passed=true   → REFUSED  ← the defect, closed
--     verdict='PASS'       + passed=false  → REFUSED
--     verdict='INCONCLUSIVE' + passed=true → REFUSED
--     verdict='ABANDONED'  + passed=true   → REFUSED
--
-- The three properties 090000 got right are untouched and still hold: the shim
-- cannot demote, it cannot mint INCONCLUSIVE or ABANDONED, and `before insert`
-- alone is correct because the CHECK covers UPDATE.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHY NOT SIMPLY DELETE THE TRIGGER
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Because a live writer still inserts a verdict row with no `verdict` key, and
-- deleting the shim converts that path from "recorded" to "500". MEASURED by
-- reading the files, 2026-08-31 — cited by SYMBOL and not by line, because
-- both files are edge-hand's and were being edited while this was written:
--
--   · `_shared/verdict-write.ts`, the `VerdictColumns` / `VerdictDecision`
--     types, under the comment "The four columns of this wave, kept OFF `row`
--     on purpose": `verdict`, `evidence`, `confidence` and `reason` are held
--     off `decision.row` deliberately — "functions and migrations ship on
--     separate commands" — so `row` is the pre-2026-08-22 shape and carries no
--     verdict at all.
--   · `verify/index.ts`, the `firstInsert` call, DOES send `verdict`
--     (`{...decision.row, ...decision.verdictColumns, ...}`), so the audit's
--     "supplies `verdict` on every path" is true of that one call.
--   · But the `retry` a few lines below it is a second, reachable insert —
--     `sr.from("verdicts").insert(decision.row)` — taken when the first insert
--     fails on a MISSING EVIDENCE COLUMN (`fellBack`). It sends `row` alone:
--     no `verdict`. Against a database that has `verdict` and is missing an
--     evidence column, that insert is a writer naming no verdict.
--
-- That combination is not reachable in this repository's migration ORDER
-- (20260830093000 adds `evidence` before 20260901090000 adds `verdict`), so
-- the fallback is unlikely rather than impossible. The instruction was to pick
-- the fix that makes the failure mode impossible rather than unlikely — and
-- that is the point: keeping a shim whose precondition is a REAL absence costs
-- nothing and cannot mis-record anything, while deleting it would rest the
-- PASS path on a deploy-ordering argument. The shape that was possible has
-- been made impossible; the shape that is merely unlikely is still handled.
--
-- The shim still dies with `passed`, exactly as 090000 said: when the drop
-- migration lands, this trigger and its function go with it.
--
-- STATUS: written, not applied. It reaches the live project only when the
-- founder runs `supabase db push`; until then it has touched nothing. RLS
-- untouched — `verdicts` is deny-all for `anon` and `authenticated`
-- (20260814030000 following 20260813023000_rls_fail_closed.sql). No index: no
-- read pattern over `verdict` has been measured.

-- Hard dependency on 20260901090000, stated by failing loudly rather than by a
-- guard that would let this file "succeed" against a table with no `verdict`
-- column and leave the shim reading a DEFAULT it believes is a silence.
alter table public.verdicts
  alter column verdict drop default;

-- NOT security definer: it reads no other table and needs no privilege the
-- caller lacks. search_path pinned empty; every name it touches is a builtin.
-- Same signature as 20260901090000's — a `create or replace` that changed a
-- function's signature is the failure scripts/migrations-apply-check.sh exists
-- to catch, so it does not change one.
create or replace function public.verdicts_verdict_follows_passed()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- AN ABSENCE, AND NOTHING ELSE. Before 20260901110000 this read
  -- `new.verdict = 'FAIL'`, which a trigger cannot distinguish from a writer
  -- that typed FAIL — and so it rewrote explicit FAILs into PASSes. With the
  -- DEFAULT dropped, NULL here means exactly one thing: the INSERT named no
  -- verdict. A writer that names a word gets that word, and the CHECK decides
  -- whether it may keep it.
  if new.verdict is null then
    new.verdict := case when new.passed then 'PASS' else 'FAIL' end;
    raise notice
      'verdicts: a row arrived with no verdict named — recorded as % from `passed` by the one-release compatibility shim (20260901090000, corrected by 20260901110000). The writer (_shared/verdict-write.ts) should set verdict itself; until it does, INCONCLUSIVE cannot be reached from this path at all.',
      new.verdict;
  end if;
  return new;
end;
$$;

-- `create or replace` preserves the ACL, so the revoke from 20260901090000
-- still stands; re-stated so this file is complete on its own.
revoke all on function public.verdicts_verdict_follows_passed() from public;

-- The trigger definition itself is unchanged — before insert, for each row.
-- Re-created so that a database which somehow lost it is repaired by applying
-- this file, and so the whole shim is legible in one place.
drop trigger if exists verdicts_verdict_follows_passed_trg on public.verdicts;
create trigger verdicts_verdict_follows_passed_trg
  before insert on public.verdicts
  for each row execute function public.verdicts_verdict_follows_passed();

comment on function public.verdicts_verdict_follows_passed() is
  'A ONE-RELEASE compatibility shim that fires ONLY on a genuine absence — `new.verdict is null`, reachable only because 20260901110000 dropped the column DEFAULT. Its first version keyed on `verdict = ''FAIL''` and called that "the default"; a BEFORE INSERT trigger cannot tell a DEFAULT from a value the writer typed, so it silently rewrote an EXPLICIT FAIL into a PASS whenever passed=true — turning a contradiction the CHECK would have refused into the most dangerous word in the vocabulary. It now fills PASS or FAIL from `passed` when nothing was named, raises a NOTICE naming the silent writer, and touches nothing else: it cannot demote, cannot mint INCONCLUSIVE or ABANDONED, and every contradiction shape reaches verdicts_passed_agrees_with_verdict unmodified. Deleted together with the `passed` column.';

comment on column public.verdicts.verdict is
  'The verdict, in the runtime''s CLOSED four-word vocabulary: PASS | FAIL | INCONCLUSIVE | ABANDONED. Source: .claude/skills/stwin-effect-vocabulary/SKILL.md ("Four verdicts"), enforced in code at stwin/src/verify.js:1598, stwin/src/lifecycle.js:132 (the no-inconclusive guard) and stwin/src/supervise.js:1415-1436. INCONCLUSIVE means the verifier COULD NOT TELL and is never promoted to PASS — and, just as load-bearing, is never read as FAIL. There is deliberately no fifth word: UNVERIFIED is the ABSENCE of a row, never a row saying so. NOT NULL and WITHOUT A DEFAULT since 20260901110000: the absence of a default is what lets the compatibility shim distinguish "the writer named nothing" (NULL, filled from `passed`) from "the writer named FAIL" (kept, and refused by verdicts_passed_agrees_with_verdict if it contradicts `passed`). Restoring a default would silently re-open that hole. Backfilled from `passed`, which cannot have carried an INCONCLUSIVE, so history reads PASS-or-FAIL and nothing here pretends otherwise.';
