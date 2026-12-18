# Fleet lane: root harness (`claude/fleet-root-harness`)

Goal: permission-dependent tests MEASURE when the suite runs as root instead
of failing with HARNESS, skipping, or passing vacuously.

## Done (all pushed)
- `packages/stwin/test/helpers/unprivileged.js`: `unprivileged()` (a uid MEASURED to be
  refused a 0000 file, or `{refused}`), `runArmsAs()` (re-run a test file as that
  uid, each arm must come back `ok` by name; a skip or missing arm throws),
  `measuredAsUnprivileged(name, url, {lend})`, `isUnprivilegedChild()`.
  Guarded by `test/the-unprivileged-harness-refuses-rather-than-passes.test.js`.
- Converted, each mutation-checked red as root:
  - root `test/repeatability-...-guards-their-tests.test.js` "git failing to read the repository…"
  - stwin `cleanup-cannot-overrule-a-verdict` (arms 1–2 were vacuously green as root on main)
  - stwin `a-pycache-cleanup-cannot-overrule-a-verdict` (arm 1 vacuous as root)
  - stwin attack `a-committed-tool-guard…` "the guard branches a darwin sandbox now pre-empts…"
  - stwin `hooks.test.js` unreadable config (silent `return` as root)
  - stwin `the-code-graph-is-not-the-work` read-only ignore file (skip as root)
  - stwin `a-participant-probe-stays-in-the-repo` lstat EACCES (skip as root)
  - stwin attack `an-ungoverned-launch-is-refused` unreadable SHIPPED hook (UNVERIFIED as root)
  - stwin `could-not-run-the-check-is-not-the-check-failing` unreadable grep_count file (NOT_MEASURED as root)
  - morning `unlink-clears-every-credential-it-stored` unremovable credential (skip as root)

## Next
- Full `npm test` in packages/stwin (running), then root `npm test` with a
  scratch-local deno on PATH; record counts and every `not ok` in the report.
