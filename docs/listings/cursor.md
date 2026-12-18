# Cursor

## Catalog
Read 2026-12-18. `cursor.com/docs/...` now answers 308 to `docs.grok.com/build/agents-window/...`
(the product is named "Grok Build" there; every path, variable and field is
still Cursor's: `.cursor-plugin/plugin.json`, `CURSOR_PLUGIN_ROOT`). Sources:
`docs.grok.com/build/agents-window/plugins`, `/reference/plugins`, `/hooks`.

- **Done gate:** the Cursor Marketplace (`cursor.com/marketplace`). A plugin is
  a public Git repository with `.cursor-plugin/plugin.json` (only `name`
  required); it is submitted at `cursor.com/marketplace/publish` and manually
  reviewed, every update included. All plugins must be open source. A
  multi-plugin repository lists them in `.cursor-plugin/marketplace.json` at
  its root. Submission checklist (from `/reference/plugins`): valid manifest,
  unique lowercase kebab-case `name`, a clear `description`, relative manifest
  paths with no `..`, a README, tested locally (`~/.cursor/plugins/local`).
  The community directory `cursor.directory` is separate.
- **Connector:** Cursor installs a remote MCP server from a deeplink.

## Install command
Done gate, until it is listed: copy `packages/stwin/plugin` to
`~/.cursor/plugins/local/sessiontwin-verify` (a copy, not a symlink: Cursor
skips a symlink whose target is outside that folder), then **Developer: Reload
Window**, then start a new conversation. Once listed: **Customize → Install**.
Connector: the Cursor link in `mcp/README.md` ("Install in your client"),
printed by `node mcp/bin/install-links.mjs`.

## Submission copy
**Short:** Done gate for Cursor: the agent can't end a turn as "done" until your committed check passes.
**Long:** As for Claude Code (claude-code.md), through Cursor's `stop` hook: a failing bar sends the agent back to work with a `followup_message` naming the failing tests; after a bounded number of follow-ups it lets the agent stop and records the work as NOT done in `.stwin/receipts`. It does not govern individual tool calls.

## What is measured
- PASS — the gate driven with Cursor's `sessionStart` and `stop` payloads (`conversation_id`, `workspace_roots`, `status`, `loop_count`) through the command `engines/cursor/hooks.json` declares: red → `followup_message` naming `adds two numbers`; green → none, receipt PASS; `loop_count > 0` counts toward the cap, which gives up with `gaveUp: true`; a stop the user aborted is not sent back (`packages/stwin/test/the-plugin-done-gate-gates-cursor.test.js`).
- PASS — the manifest: name, version 0.1.0 as the Claude manifest, every path it names exists (same file, and `test/the-plugin-manifest-is-well-formed.test.js`).
- PASS — the deeplink decodes to the server URL (`mcp/test/the-install-links-point-at-the-server.test.js`).
- NOT_MEASURED — the Cursor CLI: its package (2026.12.15-99da7c2) was downloaded, but running it was not permitted in this session, so the plugin was not loaded or validated by Cursor itself.
- NOT_MEASURED — any live, signed-in Cursor run; Cursor expanding `${CURSOR_PLUGIN_ROOT}` in the MCP config (documented, not observed); Cursor installing and connecting through the deeplink (production is paused).
- UNVERIFIED — whether `stop` runs again once `loop_count` reaches `loop_limit` (the gate gives up by its 4th block, under the pinned limit of 5); which manifest Cursor reads in a directory that also has Copilot's root `plugin.json`; whether Cursor shows a stop hook's message anywhere; Cursor's forum reports that `followup_message` does not always reach the model.

## Done in the repo
`packages/stwin/plugin/.cursor-plugin/plugin.json`, `engines/cursor/hooks.json`, `engines/cursor/mcp.json`, the cursor mapping in `plugin/lib/engines.mjs`; the install link.

## Needs the maintainer
A local install and one live run in Cursor; submission at `cursor.com/marketplace/publish` with the public repository; redeploy production for the connector.
