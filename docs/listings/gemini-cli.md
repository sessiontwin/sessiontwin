# Gemini CLI — extensions gallery

## Catalog
https://geminicli.com/extensions/browse/ indexes public GitHub repositories on
its own, daily: the repository must be public, carry the topic
`gemini-cli-extension`, and hold `gemini-extension.json` at its root
(google-gemini/gemini-cli `docs/extensions/releasing.md`). No form to submit.

## Install command
`gemini extensions install https://github.com/sessiontwin/sessiontwin-verify`

## Submission copy
**Description (in the manifest):** Done gate for Gemini CLI. An AfterAgent hook refuses 'done' until the bar you committed (.stwin/done-when) passes on a clean copy of the work; every verdict gets a hash-chained receipt in .stwin/receipts.

## What is measured
- PASS — gemini 0.74.1 (npm `@google/gemini-cli`), throwaway HOME: `extensions validate` and `extensions link` of a tree built by `tools/release/gemini-extension-root.mjs`; `extensions list` shows sessiontwin-verify 0.1.0 with MCP server `stwin` (2026-12-18).
- PASS — the gate driven with Gemini's SessionStart and AfterAgent payloads through the command the extension's `hooks/hooks.json` declares; red answers `deny` (`packages/stwin/test/the-plugin-done-gate-gates-gemini.test.js`).
- NOT_MEASURED — the hook firing in a live, signed-in Gemini session.

## Done in the repo
`packages/stwin/plugin/engines/gemini/` and `packages/stwin/tools/release/gemini-extension-root.mjs`.

## Needs the maintainer
1. In the next `sessiontwin-verify` release, run `node tools/release/gemini-extension-root.mjs --out <tree>` and commit `gemini-extension.json` and `hooks/hooks.json` at its root.
2. Add the topic `gemini-cli-extension` to `sessiontwin/sessiontwin-verify` (repository settings, About).
3. After 24–48 hours, check the gallery.
