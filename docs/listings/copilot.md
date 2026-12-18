# GitHub Copilot CLI — plugins

## Catalog
Copilot CLI ships one built-in marketplace, `awesome-copilot`, and installs from
any marketplace a person adds (github/docs
`content/copilot/reference/copilot-cli-reference/cli-plugin-reference.md`). Our
repository already works as one. A listing in `awesome-copilot` is by pull
request to that repository (UNVERIFIED: its contribution rules were not read).

## Install command
```
copilot plugin marketplace add sessiontwin/sessiontwin
copilot plugin install sessiontwin-verify@sessiontwin
```

## Submission copy
**Short:** Done gate for Copilot CLI: Copilot can't end a turn as "done" until your committed check passes.
**Long:** As for Claude Code (claude-code.md), through Copilot's Stop hook. Copilot does not show the gate's message on screen, so PASS and NOT done are read from `.stwin/receipts`.

## What is measured
- PASS — GitHub Copilot CLI 1.0.128 (npm `@github/copilot`), throwaway `COPILOT_HOME`: `marketplace add` and `plugin install sessiontwin-verify@sessiontwin`; `plugin list` shows 0.1.0, enabled (2026-12-18).
- PASS — the gate driven with Copilot's SessionStart (`source: "new"`) and Stop payloads through the command `engines/copilot/hooks.json` declares (`packages/stwin/test/the-plugin-done-gate-gates-copilot.test.js`).
- NOT_MEASURED — which plugin root Copilot gives a hook. The command tries `COPILOT_PLUGIN_ROOT`, `PLUGIN_ROOT`, then `COPILOT_HOOK_DIR/../..`; with none it blocks, saying nothing was verified (tested both ways).
- Limit — with no receipt-writing path (unreadable input, an internal error, not a git repository) nothing is shown or recorded under Copilot (KNOWN-LIMITS).
- NOT_MEASURED — the hook firing in a live, signed-in session; VS Code's agent hooks (preview) and Copilot cloud agent.

## Done in the repo
`packages/stwin/plugin/plugin.json`, `engines/copilot/hooks.json`, `engines/copilot/mcp.json`.

## Needs the maintainer
A live run; a pull request to `awesome-copilot` if wanted.
