# FLEET-NOTES — lane claude/fleet-hooks

Status: DONE (fix commit a9e4946). Nothing is next on this lane.

The six hook gaps of 2026-10-24 (KNOWN-LIMITS.md §4):

| # | gap | verdict | guard (packages/stwin/test/attack/) |
|---|---|---|---|
| 1 | brace / zero-segment `**` globs | CLOSED for the forms read | a-protected-path-spelled-by-expansion-is-protected |
| 2 | bare `stwin` shadowed by shell function/alias | NARROWED (bash only; startup-state attacker open) | the-admitted-bare-stwin-cannot-be-shadowed-by-the-shell |
| 3 | deleting an ancestor of HOME asked a human | CLOSED for the deleters read | deleting-an-ancestor-of-the-governance-is-refused |
| 4 | 15 s claim reused an earlier authorisation | CLOSED where tool_use_id is present | an-earlier-authorisation-is-not-a-siblings |
| 5 | `~/.claude.json` not protected | CLOSED | the-user-claude-config-is-governance |
| 6 | design record vs code | CLOSED (record corrected) | the-plugin-binding-record-matches-the-code |

- All guards red at HEAD~1; each fix reverted alone turns named tests red.
- Full stwin suite: 5049 tests, 5009 pass, 2 fail (both known root-container failures).
- Not touched: KNOWN-LIMITS.md, READMEs, vendor dirs. Proposed wording is in the lane report.
- Open residuals: post-tool claim has no call id; `cd` chains without globs; repo-internal ancestors (`rm -rf .stwin`) still go to a human; zsh NOT_MEASURED for gap 2.
