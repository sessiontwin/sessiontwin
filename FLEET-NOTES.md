# FLEET-NOTES — lane W2-B-3 (claude/fleet-assert)

Status: DONE. Verdict NARROWED, not closed. Nothing is next for this lane.

Done (commit a1e5f7c):
- packages/stwin/src/exam.js: the collector preloads an assertion guard (--import
  via NODE_OPTIONS) into every graded node process. It locks node:assert and
  node:assert/strict (assignment throws and is recorded; frozen, so defineProperty
  throws), guards node:test's `assert` getter and register(), and runs an exit
  canary.
- packages/stwin/src/verify.js: PASS -> INCONCLUSIVE on a recorded attempt, a
  failed canary, a guard error, or node running with no canary reported.
- Guard test: packages/stwin/test/attack/product-code-cannot-disarm-the-assertion-that-grades-it.test.js
  (19 tests; 5 isolated mutations, each caught by a named test).

For the integrator:
- Re-vendor src/ into plugin/vendor (and morning). Until then, the gate-level
  describe "W2-B-3 — at the plugin's done gate" and the vendor drift test are red.
  With src copied in temporarily, all 19 passed.
- Full suite at the end: 5022 tests, 4978 pass, 6 fail (root-container failures
  already on main + vendor drift + the gate test above).
- Still open, pinned by tests: loose assert.equal vs a product valueOf, and
  python __eq__. jest/vitest expect: NOT_MEASURED. Also open: loader-hook
  substitution of node:assert, and a process that removes its own exit listeners.
- The proposed KNOWN-LIMITS wording is in the lane report.
