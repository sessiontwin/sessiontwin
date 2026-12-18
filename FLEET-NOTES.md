# FLEET-NOTES — lane `claude/fleet-gate` (the plugin's done gate)

## Done (pushed)
- ec24762 fix: `packages/stwin/plugin/hooks/gate-hook.mjs`, `packages/stwin/plugin/lib/gate.mjs`
  - W2-B-2: no-change stop runs the bar unless a PASS receipt graded the same base+bar+tree; red → block
    (session may have written / transcript unreadable) or allow-as-NOT-done (read-only transcript).
  - L12-1: plugin file digest recorded at SessionStart (anchored), Stop blocks INCONCLUSIVE on change;
    per-turn stop count vs Claude Code transcript → `watch.unseenStops`; next SessionStart audits earlier sessions ("Audit" NOT_CHECKED receipt).
  - Settings: `.claude/settings*.json` / user settings switch-offs recorded at start (anchored), new ones reported + `watch.settingsSwitchedOff`;
    STWIN_GATE=0 from a settings file named on the NOT_CHECKED receipt.
  - 3 existing tests updated (they pinned the old NO_CHANGE-allow behaviour).
- guards (test/attack/): the-plugin-done-gate-does-not-let-thrown-away-work-through (6),
  the-plugin-done-gate-reports-what-kept-it-from-running (11), the-plugin-and-the-workforce-stop-gate-combine-by-block (4, W2-E-2).
- Mutation: 11 mutations, each alone, each turned named tests red.

## Next
- Full `npm test` in packages/stwin: 5024 tests, 4984 pass, 2 fail (both known root-container failures), 37 skipped, 1 todo. Lane done; report sent.
