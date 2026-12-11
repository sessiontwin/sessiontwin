-- 2026-09-01 · A verdict that cites nothing cannot say PASS.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE SCAR THIS IS SHAPED AROUND
-- ═══════════════════════════════════════════════════════════════════════════
--
--     stwin/src/verify.js:1596-1598
--       const inconclusive = results.filter((r) => r.status === "INCONCLUSIVE").length;
--       const failed       = results.filter((r) => r.status === "FAIL").length;
--       const verdict = failed > 0 ? "FAIL" : inconclusive > 0 ? "INCONCLUSIVE" : "PASS";
--
-- Read it with `results = []`. Zero failed, zero inconclusive, and the
-- expression returns **PASS**. A verdict over nothing at all is a pass — the
-- repository's most-repeated defect class, named in
-- `.claude/skills/a-check-that-ceased-to-exist/SKILL.md` in exactly these
-- words: "`[].every` is true on empty", and "a check that ceases to exist is
-- worse than a check that fails".
--
-- That runtime expression is not this file's to change, and the two verifier
-- entry points do guard the empty-contract case upstream. What the DATABASE
-- can do is refuse to record the result: a PASS or a FAIL arrives with at
-- least one citation of what was actually looked at, or it is not written.
-- The Edge can be refactored, raced past, or replaced; a constraint cannot.
--
-- WHY THE ARRAY, AND WHAT GOES IN IT. `verify()` already returns exactly this
-- shape (stwin/src/verify.js:1290, `@returns {{verdict, results: object[], ...}}`):
-- one object per predicate, `{id, status, judged, detail}` — `judged` being
-- `"deterministic"` or a model, which is the difference between a measurement
-- and an opinion. `evidence` is that array, stored. Nothing is summarised into
-- it, and nothing is invented for it.
--
-- WHY INCONCLUSIVE AND ABANDONED MAY CARRY AN EMPTY ARRAY, AND WHY THAT IS THE
-- WHOLE POINT. Not being able to measure is precisely the case in which there
-- is no evidence. `supervise.js:1417` writes an INCONCLUSIVE for a verifier
-- that could not run at all — a torn worktree, an unreadable `commondir`,
-- ENOSPC mid-checkout. Demanding a citation there would force the writer to
-- manufacture one, and a manufactured citation is worse than an empty array
-- because it reads like a measurement. ABANDONED is not produced by `verify()`
-- at any line: it is a lifecycle state (stwin/src/lifecycle.js:17) reaching
-- the verdict vocabulary from the other side, and a mission nobody finished
-- has nothing to cite by definition.
--
-- So the constraint is not "every verdict carries evidence". It is: **the two
-- words that claim a MEASUREMENT must carry one; the two words that admit
-- there was none may not be forced to fake one.**
--
-- ═══════════════════════════════════════════════════════════════════════════
-- ORDERING. READ THIS BEFORE `supabase db push`.
-- ═══════════════════════════════════════════════════════════════════════════
--
-- THIS FILE CHANGES WHAT A WRITER MUST SUPPLY, AND THE WRITER HAS NOT CHANGED
-- YET. Measured 2026-08-31: `_shared/verdict-write.ts:259-271` composes a row
-- of {workspace_id, mission_id, attempt, passed, unbound, ledger_unbound,
-- binding, head_authenticated} and `verify/index.ts:195` inserts it verbatim.
-- No `evidence` key. Pushed as-is, every PASS and every FAIL that handler
-- writes is REFUSED by the database with a check violation, and missions stop
-- reaching "achieved" until the handler is deployed.
--
--   · The handler is edge-hand's file (`supabase/functions/`), not this one.
--   · The order is therefore: land the writer, deploy the functions, THEN
--     push this migration. Not the other way round.
--   · If it is pushed early, the symptom is a check violation naming
--     `verdicts_a_measured_verdict_cites_evidence` on every verdict insert,
--     and the exact command that undoes it, in full, so nobody has to derive
--     it under pressure:
--
--         alter table public.verdicts
--           drop constraint verdicts_a_measured_verdict_cites_evidence;
--
--     Re-adding it is this file, re-run. The `if not exists` guards make that
--     safe.
--
-- The alternative designs were considered and refused. A shim that fills
-- `evidence` with a placeholder manufactures evidence for a run nobody
-- observed — the exact fiction 20260830093000 refused when it declined to
-- backfill its five columns ("Backfilling would be manufacturing evidence for
-- runs nobody observed"). A trigger that downgrades an uncited PASS to
-- INCONCLUSIVE would silently stop real missions closing and would falsify an
-- outcome the verifier did measure. Refusing the write is the only option that
-- neither invents a fact nor hides one.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHY `NOT VALID`, AND WHAT IT DOES AND DOES NOT MEAN
-- ═══════════════════════════════════════════════════════════════════════════
--
-- The live plane holds verdict rows written before an `evidence` column
-- existed. `add column ... not null default '[]'::jsonb` gives every one of
-- them an empty array — honestly, because no citation was ever captured for
-- them — and a VALIDATED constraint would then scan those rows, find the empty
-- arrays, and abort the migration. `not valid` is the difference between a
-- file that applies and a file that cannot.
--
-- `not valid` skips the initial scan ONLY. The constraint is fully enforced on
-- every INSERT and on every UPDATE from the moment it exists, including an
-- update to one of those historical rows — which is correct: a row being
-- rewritten today is a row whose writer can cite something. `validate
-- constraint` is deliberately NOT run here and must not be run casually: it
-- would fail against exactly the rows this file refuses to fabricate evidence
-- for.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHAT THIS IS NOT
-- ═══════════════════════════════════════════════════════════════════════════
--
-- It is not a sixth copy of the evidence columns from 20260830093000. Those
-- five are FIXED-ARITY facts ABOUT the attempt — the pack digest, the skills
-- granted, the self-critique path and digest, the attempt cost — every one
-- nullable on purpose, and every one of which must STAY nullable, because NULL
-- there is the honest reading "not recorded". None of them can express arity:
-- there is no value any of them can hold that means "this verdict looked at
-- nothing". `evidence` is the open list of what was examined, and the only
-- column in the table that a `>= 1` can be asserted against. The warning in
-- 20260830160000 about building a third copy of a fact this plane already
-- records twice is the reason this paragraph exists.
--
-- `confidence` and `reason` are added in the same file because they are the
-- other two things an INCONCLUSIVE needs in order to be readable at all — see
-- their column comments. NOTHING WRITES ANY OF THE THREE YET.
--
-- STATUS: written, not applied. RLS untouched: `verdicts` is deny-all for
-- `anon` and `authenticated` (20260814030000 following
-- 20260813023000_rls_fail_closed.sql), all real access is service_role through
-- the Edge, and columns inherit their table's policies. No index: no read
-- pattern over these columns has been measured.

alter table public.verdicts
  add column if not exists evidence jsonb not null default '[]'::jsonb,
  add column if not exists confidence numeric,
  add column if not exists reason text;

do $$
begin
  -- ── THE ONE THAT MATTERS ────────────────────────────────────────────────
  --
  -- Written as a `case` over all four words with `else false`, the same shape
  -- and for the same reason as founder_rulings_one_subject (20260830120000):
  -- a fifth word added to the vocabulary without opening THIS constraint in
  -- the same migration is REFUSED, loudly, rather than admitted uncited. A
  -- deny-list (`verdict not in ('INCONCLUSIVE','ABANDONED')`) would silently
  -- wave the new word through, which is how a check ceases to exist.
  --
  -- `jsonb_typeof(evidence) = 'array'` is repeated inside every branch rather
  -- than split into a second constraint: `jsonb_array_length` on a non-array
  -- RAISES instead of returning false, and constraint evaluation order is not
  -- specified, so a separate type constraint could not be relied on to run
  -- first. Repeated, the expression is total — it returns true or false for
  -- every possible value and never errors.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.verdicts'::regclass
      and conname = 'verdicts_a_measured_verdict_cites_evidence'
  ) then
    alter table public.verdicts
      add constraint verdicts_a_measured_verdict_cites_evidence
      check (
        case verdict
          when 'PASS'         then jsonb_typeof(evidence) = 'array' and jsonb_array_length(evidence) >= 1
          when 'FAIL'         then jsonb_typeof(evidence) = 'array' and jsonb_array_length(evidence) >= 1
          -- Could not measure ⇒ there is nothing to cite. An empty array here
          -- is the honest answer and the only one that does not invite a lie.
          when 'INCONCLUSIVE' then jsonb_typeof(evidence) = 'array'
          when 'ABANDONED'    then jsonb_typeof(evidence) = 'array'
          else false
        end
      )
      not valid;
  end if;

  -- A probability, or nothing. 0 and 1 are both admissible values and NEITHER
  -- is a stand-in for "unknown" — that is what NULL is for.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.verdicts'::regclass
      and conname = 'verdicts_confidence_is_a_unit_interval'
  ) then
    alter table public.verdicts
      add constraint verdicts_confidence_is_a_unit_interval
      check (confidence is null or (confidence >= 0 and confidence <= 1));
  end if;

  -- A sentence, bounded. Not required — see the column comment for why that is
  -- a deliberate omission and not an oversight.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.verdicts'::regclass
      and conname = 'verdicts_reason_is_a_sentence'
  ) then
    alter table public.verdicts
      add constraint verdicts_reason_is_a_sentence
      check (reason is null or char_length(reason) between 1 and 2000);
  end if;
end $$;

comment on column public.verdicts.evidence is
  'What this verdict actually looked at: a jsonb ARRAY, one entry per predicate, in the shape verify() already returns at stwin/src/verify.js:1290 — {id, status, judged, detail} — where `judged` separates a deterministic measurement from a model''s opinion. Required non-empty for PASS and FAIL by verdicts_a_measured_verdict_cites_evidence, because `verify.js:1598` returns PASS over an empty results array and a verdict that cites nothing is the "[].every is true on empty" scar with a row id. Empty IS allowed for INCONCLUSIVE and ABANDONED: not being able to measure is exactly the case where there is no evidence, and forcing a citation there would only buy a fabricated one. Not a summary and not a place for prose — that is `reason`.';

comment on column public.verdicts.confidence is
  'A probability in [0,1], or NULL. NULL is UNKNOWN and is the correct value for every verdict this plane writes today: verify() emits statuses, never probabilities, so a number here can only come from a model-judged predicate that says so itself. 0 is NOT "unknown" — it is a confident claim of zero, which is a different assertion, and no reader may collapse the two. It may never be used to promote: an INCONCLUSIVE with confidence 0.99 is still INCONCLUSIVE (stwin/src/supervise.js:1436, "INCONCLUSIVE is never promoted to PASS").';

comment on column public.verdicts.reason is
  'One sentence saying why, in the writer''s words, capped at 2000 chars. For an INCONCLUSIVE this is the most valuable column in the table — it is where "the verifier could not run: <why>" (stwin/src/supervise.js:1447) lands, and without it a row that says "could not tell" tells nobody anything. It is deliberately NOT required: nothing writes it yet, and a NOT NULL on an unwritten column refuses inserts instead of collecting sentences. Requiring it for INCONCLUSIVE and ABANDONED is the right next constraint and belongs in a new timestamped file, once a writer exists that can satisfy it.';

comment on constraint verdicts_a_measured_verdict_cites_evidence on public.verdicts is
  'PASS and FAIL must cite at least one thing that was examined; INCONCLUSIVE and ABANDONED may cite nothing. Added NOT VALID because historical rows predate the column and carry an empty array honestly — it is enforced on every INSERT and UPDATE regardless, and `validate constraint` must not be run against those rows. To undo it in an emergency: alter table public.verdicts drop constraint verdicts_a_measured_verdict_cites_evidence;';
