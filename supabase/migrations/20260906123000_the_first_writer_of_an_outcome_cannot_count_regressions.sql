-- 2026-09-06 · The first writer of an outcome cannot count regressions.
--
-- `mission_outcomes` was written on 2026-09-01 with `regressions integer not
-- null default 0`, and its own header stated the condition under which that
-- was correct and the remedy if it turned out not to be:
--
--   "an outcome row is written when the mission is over, by which time 'how
--    many times did a human have to step in' and 'how many regressions did
--    this cause' are both COUNTS the writer has, and 0 is the honest value for
--    a mission that needed neither. A writer that does not know cannot express
--    that here; if that turns out to be a real case, the fix is a nullable
--    column in a new migration, not a 0 standing in for UNKNOWN."
--
-- Today the table gets its first writer (`_shared/mission-outcome-write.ts`,
-- called from `verify/index.ts` once a Verdict has been decided), and exactly
-- one of the two counts turned out to be a real case.
--
-- ── human_touches: MEASURABLE, AND STAYS NOT NULL ──────────────────────────
--
-- "How many times did a human have to step in" is `select count(*) from
-- public.approvals where mission_id = …`. Every interruption this product can
-- cause goes through the one judgment queue by construction — that is the
-- §40 rule about not building a second queue, paying for itself. The writer
-- counts the rows. 0 means zero approvals were raised, which is a measurement
-- and the honest value for a mission that never stopped for them.
--
-- ── regressions: NOT MEASURABLE BY THIS WRITER, SO IT BECOMES NULLABLE ─────
--
-- "How many regressions did this cause" asks what BROKE ELSEWHERE. Nothing in
-- this repository measures that. `verify` grades the mission's own contract
-- against a clean checkout of HEAD; a green contract says the named outcomes
-- passed, not that nothing else moved. There is no baseline suite result
-- stored per mission to diff against, no cross-mission ownership map, and the
-- 25 department-grader suites that are red by design would make any naive
-- "count of failing tests" reading report regressions on every mission for
-- ever.
--
-- So the writer does not know, and under the old shape it had exactly two
-- moves: write 0, or write nothing at all. Writing 0 is a MEASUREMENT SAYING
-- THIS MISSION BROKE NOTHING — the §38 fiction, in the column the founder
-- would read to decide whether the machine is safe to leave alone overnight.
-- Writing nothing means the table stays empty for ever and the whole outcome
-- ledger is never populated.
--
-- NULL is the third move, and it is the true one: NOT_MEASURED. It is exactly
-- the value `cost_usd`, `tokens`, `session_seconds` and `wall_clock_seconds`
-- already carry for the same reason, so this makes the column consistent with
-- four of its six neighbours rather than special.
--
-- THIS IS A RELAXATION AND IT LOSES NOTHING. Every row that could be written
-- before can still be written; `insert … (workspace_id, mission_id,
-- employee_id, verdict)` — the shape
-- `supabase/test/db-matrices/verdicts-outcomes-employees-close.sql:103` uses —
-- keeps working, and now lands NULL instead of a 0 nobody measured. No
-- existing row changes: the table holds none, on this plane or any other
-- (20260901113000: "It is still empty on arrival and still has no producer").
--
-- The DEFAULT is dropped as well as the NOT NULL. Leaving `default 0` under a
-- nullable column would mean a writer that omits the column still gets the
-- fiction, silently, which is the same defect with one more step in front of
-- it. Omitting the column must produce UNKNOWN.
--
-- STATUS: written, NOT applied. `supabase db push` is the founder's act.

alter table public.mission_outcomes
  alter column regressions drop default;

alter table public.mission_outcomes
  alter column regressions drop not null;

-- The CHECK is unchanged in effect and restated so this file reads whole:
-- `regressions >= 0` is not satisfied by NULL, it is UNKNOWN for NULL, and a
-- CHECK passes on UNKNOWN. A negative count is still refused.
alter table public.mission_outcomes
  drop constraint if exists mission_outcomes_regressions_check;
alter table public.mission_outcomes
  add constraint mission_outcomes_regressions_check
  check (regressions is null or regressions >= 0);

comment on column public.mission_outcomes.regressions is
  'How many regressions this mission caused, or NULL for NOT_MEASURED. NULL is the correct value for every row written today: nothing in this repository measures what broke ELSEWHERE. `verify` grades the mission''s own contract against a clean checkout — a green contract says the named outcomes passed, not that nothing else moved — and there is no stored per-mission baseline to diff against. It was `not null default 0` until 20260906123000, which gave the first writer a choice between a measurement saying the mission broke nothing and never writing the row at all; the original migration named this exact case and prescribed this exact fix. Never 0 for "we do not know": 0 means measured, and clean.';

comment on column public.mission_outcomes.human_touches is
  'How many times a human had to step in, counted — `select count(*) from public.approvals where mission_id = …`. It stays NOT NULL DEFAULT 0 while `regressions` became nullable because this one IS measurable: every interruption this product can cause goes through the one judgment queue by construction, so counting that queue counts them all. 0 here is a measurement — zero approvals were raised — and the honest value for a mission that never stopped for them.';
