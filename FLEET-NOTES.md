# FLEET-NOTES — lane A7 (added test file's exit handler rewrites the report)

Status: DONE. Verdict NARROWED (in-process residual through product code is inherent, pinned by a test).

Done:
- src/exam.js `lockToBase`: added files a read runner (node/pytest/jest/vitest/unittest) would discover are
  taken out of the locked checkout (`lock.excluded`); literal operands kept. `addedTestsFor(parts, lock)` exported.
- src/verify.js: HEAD tree made when tests were excluded; the H2 HEAD run also fires for added tests (FAIL /
  INCONCLUSIVE only, never PASS); `grep_count` reads the HEAD tree (INCONCLUSIVE if none could be made).
- Guard: packages/stwin/test/attack/an-added-test-file-does-not-share-the-base-exams-run.test.js (22 tests).
- round-6 R1 `npx jest -i` added-exit-0 case now expects FAIL; the no-report INCONCLUSIVE path is kept via a
  product-code variant.
- New finding: pytest and unittest added-file atexit forges graded PASS on main; now FAIL.
- Mutations (each alone): exclusion, HEAD-run trigger, grep_count routing, headTree trigger — all caught.
- Full suite: 5026 tests, 4983 pass, 5 fail (3 files: two known root-container, plugin-vendor drift).

Next (for the integrator): re-vendor; KNOWN-LIMITS wording is in the lane report.
