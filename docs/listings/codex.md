# Codex CLI — plugins

## Catalog
Codex installs plugins from marketplaces it is told about, and reads
`.claude-plugin/marketplace.json` as one (openai/codex
`codex-rs/core-plugins/src/marketplace.rs`), so our repository is already a
Codex marketplace. Codex also ships OpenAI-curated marketplaces; a listing there
is by OpenAI (route UNVERIFIED: developers.openai.com could not be read here).

## Install command
```
codex plugin marketplace add sessiontwin/sessiontwin
codex plugin add sessiontwin-verify@sessiontwin
```
Then trust the plugin's hooks in `/hooks`: Codex skips plugin hooks until they are trusted.

## Submission copy
**Short:** Done gate for Codex: Codex can't end a turn as "done" until your committed check passes.
**Long:** As for Claude Code (claude-code.md), through Codex's Stop hook; the plugin manifest is `packages/stwin/plugin/.codex-plugin/plugin.json`. No MCP tools in Codex yet: set the bar in `.stwin/done-when` yourself.

## What is measured
- PASS — codex-cli 0.179.0 (npm `@openai/codex`), throwaway `CODEX_HOME`: `marketplace add` of this repository and `plugin add sessiontwin-verify@sessiontwin` (2026-12-18).
- PASS — the gate driven with Codex's Stop and SessionStart payloads, through the command `.codex-plugin/hooks.json` declares (`packages/stwin/test/the-plugin-done-gate-gates-codex.test.js`).
- FAIL, fixed — the shared `.mcp.json` names its server through `${CLAUDE_PLUGIN_ROOT}`, which `codex mcp list` showed unexpanded; the Codex package now points at an empty MCP config, and `codex mcp list` shows no server (2026-12-18).
- PASS — a Codex SubagentStop is recorded NOT_CHECKED, not skipped (`the-plugin-done-gate-gates-codex.test.js`).
- NOT_MEASURED — the hook firing in a live, signed-in Codex session.
- Limit — a session started with `source: "fork"` records no base, so its stops block INCONCLUSIVE until the cap; start a new session instead.

## Done in the repo
`.codex-plugin/plugin.json`, `.codex-plugin/hooks.json`, `--engine codex`.

## Needs the maintainer
A live run in a signed-in Codex session; a request to OpenAI for a curated listing.
