# Lane A2 — fleet notes

Status: DONE. Nothing is left to resume.

- A2 is CLOSED when the participant runs on a different uid, and NARROWED under same-UID (grader digest plus disclosure).
- Commits: d8492dc (fix), cc0b065 (guards), c72fce8 (the fleet parent reads the start record).
- Guards:
  - packages/stwin/test/attack/a-grader-the-employee-can-write-is-not-machine-owned.test.js
  - packages/stwin/test/fleet/a-fleet-grader-changed-after-start-is-not-a-pass.test.js
  - All 10 mutations, each run alone, turned a named test red.
- Full stwin suite: 5022 tests, 4979 pass, 5 fail, 37 skipped. The failures are:
  - the 2 known root-container failures (darwin-sandbox .npmrc guard, cleanup-cannot-overrule);
  - "the plugin's vendored verifier", 3 subtests: src/ drift, expected, not re-vendored.
- The "21 failures" were MORNING tests, not stwin.
  - Morning's node_modules is not installed in this container, so `import "stwin"` fails.
  - The list is identical on base 2129549.
  - With node_modules/stwin linked to the source stwin: 655/655 typed-bar and grader tests pass on both trees.
- Integrator to-do: re-vendor (plugin and morning), and the KNOWN-LIMITS wording (in the lane report).
