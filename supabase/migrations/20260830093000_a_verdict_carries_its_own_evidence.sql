-- 2026-08-30 · A verdict must carry its own evidence.
--
-- THE GAP, MEASURED. `public.verdicts` (20260814030000, plus
-- head_authenticated in 20260816120000) can record THAT a mission passed on
-- attempt N against a ledger head. It can record nothing about WHAT produced
-- that result: which skills the worker was carrying, which exact instruction
-- bytes were in force, whether the employee ever critiqued its own work, or
-- what the attempt cost. Walked end to end against the live dry run
-- (docs/PLAN-EMPLOYEES.md §7, mission mi_MT4R5ZES, 2026-08-22): "nine columns,
-- none able to hold a pack digest, a self-critique path, or a retry token
-- cost." A Verdict that cannot be re-derived by anyone but its writer is a
-- claim, not evidence.
--
-- Five columns, every one NULLABLE, and NO BACKFILL. NULL here is not a hole
-- waiting to be filled by a plausible value — it is the honest reading of
-- every verdict written before a writer for these fields existed: UNKNOWN.
-- Backfilling would be manufacturing evidence for runs nobody observed, which
-- is the exact fiction the columns are meant to end.
--
--   · pack_digest text — sha256 over the sorted materialized pack files
--     (`.claude/skills/**`). The point of the recipe is that the founder can
--     recompute it themselves, from the working tree, without asking the writer:
--
--         find .claude/skills -type f | sort | xargs cat | shasum -a 256
--
--     A digest only its writer can compute is not evidence; it is a second
--     copy of the writer's word. NULL means no pack ran — never a zero digest,
--     never the digest of an empty directory dressed up as a measurement.
--
--   · skills_granted jsonb — `[{slug, version}]` in force at CLAIM time, the
--     pair minted by 20260830090000 (skills.version). This column is the whole
--     reason `skill_retire` must never hard-delete: a verdict stays readable
--     only while every {slug, version} it cites still resolves, so retirement
--     is a status flip and deletion would quietly blind every verdict behind
--     it. NULL means the grant was not recorded — never "the worker carried
--     nothing", which is a different fact and would need its own empty array.
--
--   · self_critique_path text — path to `.sessiontwin/self-critique.md` if the
--     file is present at verify time. NULL MEANS ABSENT, WHICH IS DATA — it
--     must never be synthesized into a FAIL. The employee prompt asks for the
--     file (docs/PROMPT-EMPLOYEE-QUALITY.md); nothing in this schema, and
--     nothing in the verifier, may convert its absence into a failing verdict.
--     Absence is recorded, reported, and left as a fact for the founder to
--     read. A verifier that fails a mission because a column is NULL has
--     invented a rule the mission was never given.
--
--   · self_critique_digest text — sha256 of the critique CONTENT as verify saw
--     it, so an edit to that file after the fact becomes detectable rather than
--     invisible. Same recomputation rule as pack_digest: `shasum -a 256` over
--     the same bytes, by anyone.
--
--   · attempt_cost jsonb — `{wall_seconds, input_tokens?, output_tokens?,
--     usd?}`. `usd` IS NULLABLE ON PURPOSE. Customers run this on a Claude
--     Max/Pro subscription where no metered dollars exist at all, so there is
--     no dollar figure to record and inventing one — a token count multiplied
--     by a list price the customer never paid — would be fiction under §38 No
--     Fiction. wall_seconds is measurable everywhere; the token counts are
--     present only when the runtime reports them; usd is present only when
--     real metered spend was billed.
--
-- DELIBERATELY NOT IN THIS MIGRATION: `passed boolean` is not widened into a
-- state enum. UNVERIFIED is a DERIVED state — a mission with NO verdict row —
-- and absence is how it is expressed, never a written row saying so. Turning
-- `passed` into `state` changes what every existing reader means by a verdict
-- and is a separate, deliberate decision with its own migration and its own
-- test. It is not smuggled into an additive change.
--
-- NOTHING WRITES THESE YET. The verify handler
-- (functions/verify/index.ts, `_shared/verdict-write.ts`) is edge-hand's file;
-- until it populates them, every column below is NULL on every new row, and
-- that is the correct reading: the evidence was not captured. A green
-- migration is not a captured digest.
--
-- RLS untouched: `verdicts` is deny-all for anon and authenticated
-- (20260814030000, following 20260813023000_rls_fail_closed.sql), all real
-- access is service_role through the Edge, and columns inherit their table's
-- policies. No index is added — a read pattern for these columns has not been
-- measured, and a speculative index is a cost with no evidence behind it.

alter table public.verdicts
  add column if not exists pack_digest text,
  add column if not exists skills_granted jsonb,
  add column if not exists self_critique_path text,
  add column if not exists self_critique_digest text,
  add column if not exists attempt_cost jsonb;

comment on column public.verdicts.pack_digest is
  'sha256 over the sorted materialized pack files (.claude/skills/**), recomputable by anyone with the tree: find .claude/skills -type f | sort | xargs cat | shasum -a 256. NULL means no pack ran — never a zero digest, never a guess. A digest only its writer can compute is not evidence.';

comment on column public.verdicts.skills_granted is
  'The [{slug, version}] pairs in force at claim time (skills.version, 20260830090000). THIS is why skill_retire must never hard-delete: a verdict is readable only while every pair it cites still resolves, so retirement is a status flip. NULL = not recorded (UNKNOWN), which is not the same fact as an empty array.';

comment on column public.verdicts.self_critique_path is
  'Path to .sessiontwin/self-critique.md if present at verify time. NULL means absent, which is DATA — it must never be synthesized into a FAIL. Absence is recorded and reported, never converted into a failing verdict by any reader.';

comment on column public.verdicts.self_critique_digest is
  'sha256 of the self-critique CONTENT as verify saw it, so a post-hoc edit to that file is detectable instead of invisible. NULL whenever self_critique_path is NULL.';

comment on column public.verdicts.attempt_cost is
  '{wall_seconds, input_tokens?, output_tokens?, usd?}. usd is nullable ON PURPOSE: customers run on a Claude Max/Pro subscription where no metered dollars exist, and inventing a dollar figure would be fiction (§38 No Fiction). A missing key is UNKNOWN, never 0.';
