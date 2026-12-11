-- 2026-08-30 · A comment that promises a check must hand you the real one.
--
-- THIS MIGRATION EXISTS TO CORRECT A COMMENT THAT SHIPPED WRONG.
--
-- 20260830093000_a_verdict_carries_its_own_evidence.sql set, at :88:
--
--     comment on column public.verdicts.pack_digest is
--       '... recomputable by anyone with the tree: find .claude/skills -type f
--        | sort | xargs cat | shasum -a 256. ...'
--
-- That recipe CANNOT reproduce the column. `packDigest`
-- (morning/lib/knowledge-pack.js:155-164) hashes, for each file in sorted
-- order, the relative PATH, then NUL, then the bytes, then NUL. The one-liner
-- hashes content only and omits the path entirely, so it is a strictly weaker
-- digest over different input. The mismatch is measured, not argued: it is the
-- last check in `scripts/local-plane/chain.js` step 7, which computes both
-- numbers side by side and prints them, precisely so the difference is a
-- recorded fact rather than a surprise on the day someone tries it.
--
-- WHY THAT IS WORSE THAN A COLUMN WITH NO COMMENT AT ALL. A `comment on
-- column` lands IN THE DATABASE. `\d+ verdicts` renders it to whoever asks. So
-- the wrong text was not a stale note in a file nobody opens — it was the
-- database itself instructing a founder to run a command whose output will not
-- match, and inviting them to read a correct digest as tampering. A column that
-- promises checkability and then hands over the wrong check spends trust it
-- cannot repay.
--
-- WHY A NEW FILE AND NOT AN EDIT TO 20260830093000.
--
-- The migrations directory is append-only, and not as a style preference: a
-- migration that has been applied anywhere is history. Editing :88 in place
-- would change only what a FRESH `check:migrations` applies. Any database that
-- already ran that file keeps the old comment verbatim, because `comment on`
-- is executed once, at apply time, and re-reading the edited file is not
-- something a database ever does. The edit would make the repository look
-- fixed while leaving the wrong text exactly where it does harm. `comment on`
-- REPLACES the previous comment on the object, so re-issuing it here is the
-- only correction that reaches a database that has already applied the
-- original — and it reaches one on the same terms as any other migration: when
-- the founder runs `supabase db push`.
--
-- WHERE THE WRONG TEXT CAN STILL BE READ, STATED PLAINLY:
--
--   · In the repository, at 20260830093000_a_verdict_carries_its_own_evidence
--     .sql:24 (header prose) and :88 (the comment literal). Both are still
--     there and are NOT edited by this migration. Append-only cuts both ways.
--   · In git history, permanently, at commit cd0469b.
--   · In any database that applied 20260830093000 and has not yet applied this
--     file. Whether the live project is one of those is NOT_MEASURED from
--     here: nothing in this repository observes hosted schema state, and no
--     worker may connect to it. This file is written, not applied.
--
-- After a fresh apply from empty, the database holds ONLY the corrected text —
-- 20260830093000 runs first and this file overwrites it seconds later. The
-- repository is the only place the old wording survives a clean apply.
--
-- WHAT THE NEW COMMENT DOES DIFFERENTLY: IT CITES, IT DOES NOT TRANSCRIBE.
--
-- The correct second implementation already exists and is committed:
-- `scripts/local-plane/recompute-digest.sh` (088cb40). It includes the path
-- and the NUL separators, it is `cat` and `shasum` and runs no line of
-- morning's code, and `scripts/local-plane/chain.js` step 7 asserts that it
-- agrees with `packDigest` AND that a single changed byte moves both to the
-- same new value. A comment that names that file is checkable and stays true
-- when the algorithm is revised. A comment that transcribes a command is a
-- constant copied out of its source, with nothing to keep the copy honest —
-- which is exactly what rotted here. So the comment below states WHAT IS
-- HASHED, which is the fact that was omitted, and then points at the script
-- rather than pasting a pipeline back in beside it.
--
-- THE SAME QUESTION, ASKED OF THE WHOLE TERRITORY. Every `comment on` literal
-- in supabase/migrations/ was extracted and searched for shell-command tokens,
-- as was config.toml. The content-only recipe appears in ONE file, the one
-- named above. Nothing else in the directory transcribes a runnable command:
-- the other hits are file paths and narrative references to `supabase db
-- push`, which are accurate.
--
-- `self_critique_digest` IS ALSO RE-ISSUED, and not as tidying. Its stored
-- comment was never wrong — it says "sha256 of the CONTENT", which is exactly
-- right for a single file. But 20260830093000:49 called it "the same
-- recomputation rule as pack_digest", and once pack_digest's comment says a
-- content-only hash cannot reproduce it, a reader seeing both columns has a
-- live reason to wonder whether this one is path-salted too. It is not, and
-- saying so in the database costs one sentence and closes the ambiguity the
-- correction itself opens.
--
-- NOTHING ELSE IS TOUCHED. No column is added, dropped or retyped; no data is
-- read or written; RLS is untouched (`verdicts` is deny-all for anon and
-- authenticated, 20260814030000 following 20260813023000_rls_fail_closed.sql).
-- Two catalogue comments change and nothing else, which is the whole of what a
-- correction to a comment should be.

comment on column public.verdicts.pack_digest is
  'sha256 over the materialized pack files (.claude/skills/**), stored with its '
  'prefix, as sha256:<64 hex>. WHAT IS HASHED, for every file in sorted order: '
  'the path relative to .claude/skills, then NUL, then the file bytes, then NUL. '
  'The PATH is hashed as well as the content, deliberately — two packs whose '
  'files are the same bytes under different names are not the same instructions '
  'to an agent that reads them by name. Written by packDigest '
  '(morning/lib/knowledge-pack.js:155). TO RECOMPUTE IT WITHOUT TRUSTING THE '
  'WRITER, run scripts/local-plane/recompute-digest.sh <repo> — a second '
  'implementation in cat and shasum that runs no line of morning code, checked '
  'against packDigest by scripts/local-plane/chain.js step 7, which also proves '
  'both land on the same NEW value when one byte changes. A CONTENT-ONLY digest, '
  'hashing the files without their paths, computes a different number and cannot '
  'reproduce this column: a mismatch from that recipe is the recipe being wrong, '
  'not the digest. This comment names a checked-in script instead of restating a '
  'command, because a restated command is what was wrong here before. NULL means '
  'no pack ran — never a zero digest, never a guess. A digest only its writer '
  'can compute is not evidence.';

comment on column public.verdicts.self_critique_digest is
  'sha256 of the self-critique CONTENT as verify saw it, so a post-hoc edit to '
  'that file becomes detectable instead of invisible. This is a PLAIN hash of '
  'one file and is NOT computed like pack_digest: a pack is many files whose '
  'names carry meaning, so each is salted with its path; a single file has no '
  'ordering and no sibling to be confused with, so there is nothing to salt it '
  'with. NULL whenever self_critique_path is NULL.';
