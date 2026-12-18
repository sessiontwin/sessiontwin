# Session Twin in every engine's catalog — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the sessiontwin-verify done gate as a native package for Codex CLI, Gemini CLI, GitHub Copilot CLI and Cursor (next to Claude Code), and prepare every catalog submission for the gate and for the remote MCP connector.

**Architecture:** The verdict logic stays in `plugin/lib/gate.mjs` and `decide()` in `plugin/hooks/gate-hook.mjs`. A new `plugin/lib/engines.mjs` translates each engine's hook payload into the Claude-shaped input `decide()` already reads, and translates its output back. Each engine's hook file runs `gate-hook.mjs --engine <name>`; with no flag the engine is `claude`, so today's install is byte-for-byte unchanged.

**Tech Stack:** Node ≥ 18, ESM, zero runtime dependencies, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-18-every-engine-catalogs-design.md`

All paths below are relative to `packages/stwin/` unless they start with `mcp/` or `docs/` (repository root).

## Engine hook contracts (read 2026-12-18 from each engine's own source)

| | Codex CLI | Gemini CLI | Copilot CLI (PascalCase config) | Cursor |
|---|---|---|---|---|
| Source | `openai/codex` `codex-rs/hooks/schema/generated/*.schema.json` | `google-gemini/gemini-cli` `docs/hooks/reference.md` | `github/docs` `content/copilot/reference/hooks-reference.md` | not readable here (cursor.com blocked) — Task 5 Step 1 |
| End-of-turn event | `Stop` | `AfterAgent` | `Stop` | `stop` |
| Session start | `SessionStart`, `source` ∈ startup, resume, clear, compact, fork | `SessionStart`, `source` ∈ startup, resume, clear | `SessionStart`, `source` ∈ startup, resume, new | UNVERIFIED |
| Already-continued flag | `stop_hook_active` | `stop_hook_active` | `stop_hook_active` | `loop_count` (UNVERIFIED) |
| Block output | `{"decision":"block","reason":…}` | `{"decision":"deny","reason":…}` | `{"decision":"block","reason":…}` | `{"followup_message":…}` (UNVERIFIED) |
| Session-start output | `hookSpecificOutput.additionalContext` | `hookSpecificOutput.additionalContext` | top-level `additionalContext` | UNVERIFIED |
| `systemMessage` shown | yes | yes | not in the Stop contract (ignored) | UNVERIFIED |
| Project dir | `cwd` | `GEMINI_PROJECT_DIR`, alias `CLAUDE_PROJECT_DIR` | `cwd` | UNVERIFIED |
| Plugin data dir | `CLAUDE_PLUGIN_DATA` (set by Codex) | none | none for hooks | UNVERIFIED |
| Package | `.codex-plugin/plugin.json`; marketplace read from `.claude-plugin/marketplace.json` | `gemini-extension.json` + `hooks/hooks.json` at the extension root; gallery = public repo, topic `gemini-cli-extension`, manifest at repo root | root `plugin.json` (legacy, wins over `.claude-plugin/plugin.json`), `hooks` path field, hooks file `{"version":1,"hooks":{…}}` | `.cursor-plugin/plugin.json` (UNVERIFIED) |
| Hook timeout unit | seconds | milliseconds | `timeoutSec` | UNVERIFIED |
| Runaway cap | — | — | 8 consecutive blocks | UNVERIFIED |

## Global Constraints

- Zero runtime dependencies in `plugin/`; Node ≥ 18.
- Existing Claude Code behavior and every existing test unchanged: with no `--engine` flag, the hook's stdout is identical to today's.
- Nothing is sent to sessiontwin.ai, the plane or any catalog from this work; every submission is the maintainer's.
- Each listing and README line says what is measured, using PASS / FAIL / NOT_MEASURED / UNVERIFIED. A live run against an engine binary is NOT_MEASURED until the maintainer records one.
- All engine manifests carry the same `version` as `plugin/.claude-plugin/plugin.json` (`0.1.0`).
- Gate hook timeout everywhere: 2100 s for stop events, 120 s for session start (Gemini: 2100000 / 120000 ms).

## Review Focus

1. **Unknown or misspelled `--engine`** — the hook must not crash or allow silently: it prints a `systemMessage` that nothing was verified and exits 0 (Task 1 test `an unknown engine is said, not guessed`).
2. **Engine sends a field shape the adapter did not expect** (missing `hook_event_name`, `source` missing) — the input passes through to `decide()`, which already treats a missing session record as INCONCLUSIVE; the adapter must never invent a `source: "startup"` (Task 1 test `a missing source is not a startup`).
3. **Copilot `source: "new"`** — a new session must record a base like `startup`, or every stop would block INCONCLUSIVE (Task 1 test).
4. **Stop event on an engine that drops `systemMessage`** (Copilot) — PASS and NO_CHANGE still write their receipt; the listing says the on-screen line is not shown there (Task 4 test reads the ledger).
5. **The block cap vs the engine's own cap** — Copilot ends the turn after 8 blocks; the gate's cap is 3 (max 8), so the gate's "NOT done" receipt is written before Copilot's guard can cut it off (Task 4 test: 4th stop writes `gaveUp: true`).

---

### Task 1: The engine adapter

**Files:**
- Create: `plugin/lib/engines.mjs`
- Modify: `plugin/hooks/gate-hook.mjs` (`main()`, and the user-facing strings that name the agent)
- Test: `test/the-plugin-done-gate-speaks-each-engines-dialect.test.js`

**Interfaces:**
- Produces:
  - `ENGINES: readonly ["claude","codex","gemini","copilot","cursor"]`
  - `engineFromArgv(argv: string[]) -> { engine: string|null, error: string|null }` — `--engine <name>`; absent → `{engine:"claude"}`; unknown → `{engine:null, error:"unknown engine \"x\""}`.
  - `toGateInput(engine: string, raw: object, env: object) -> { input: object, env: object }` — returns Claude-shaped input and an env copy with `STWIN_AGENT` / `STWIN_AGENT_APP` set.
  - `fromGateOutput(engine: string, input: object, output: object|null) -> object|null`
  - `agentNames(env) -> { who: string, app: string }` — defaults `{who:"Claude", app:"Claude Code"}`.
- Labels: claude `Claude`/`Claude Code`, codex `Codex`/`Codex`, gemini `Gemini`/`Gemini CLI`, copilot `Copilot`/`Copilot CLI`, cursor `Cursor`/`Cursor`.

Mapping (normative):
- codex: input and output pass through unchanged.
- gemini: `hook_event_name: "AfterAgent"` → `"Stop"`; Stop output `decision: "block"` → `"deny"`; everything else unchanged.
- copilot: `source: "new"` → `"startup"`; SessionStart output `{hookSpecificOutput:{additionalContext:X}}` → `{additionalContext:X}`; Stop output unchanged.
- cursor: filled in by Task 5; until then `toGateInput("cursor", …)` returns input unchanged and `fromGateOutput` returns a `followup_message` equal to the block `reason`.

- [ ] **Step 1: Write the failing tests** (unit tests on `engines.mjs`, no spawn)

```js
test("no flag is claude", () => assert.deepEqual(engineFromArgv([]), { engine: "claude", error: null }));
test("an unknown engine is said, not guessed", () => assert.equal(engineFromArgv(["--engine","gpt"]).engine, null));
test("gemini AfterAgent is a Stop", () => assert.equal(toGateInput("gemini", { hook_event_name: "AfterAgent" }, {}).input.hook_event_name, "Stop"));
test("gemini block is deny", () => assert.equal(fromGateOutput("gemini", {hook_event_name:"AfterAgent"}, { decision: "block", reason: "r" }).decision, "deny"));
test("copilot new is a startup", () => assert.equal(toGateInput("copilot", { hook_event_name: "SessionStart", source: "new" }, {}).input.source, "startup"));
test("a missing source is not a startup", () => assert.equal(toGateInput("copilot", { hook_event_name: "SessionStart" }, {}).input.source, undefined));
test("copilot session context is top-level", () => assert.deepEqual(
  fromGateOutput("copilot", { hook_event_name: "SessionStart" }, { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "c" } }), { additionalContext: "c" }));
test("codex passes through", () => { const o = { decision: "block", reason: "r", systemMessage: "m" }; assert.deepEqual(fromGateOutput("codex", {hook_event_name:"Stop"}, o), o); });
test("claude labels are unchanged", () => assert.deepEqual(agentNames({}), { who: "Claude", app: "Claude Code" }));
test("the label follows the engine", () => assert.equal(agentNames(toGateInput("gemini", {}, {}).env).app, "Gemini CLI"));
```

- [ ] **Step 2: Run** `node --test test/the-plugin-done-gate-speaks-each-engines-dialect.test.js` — Expected: FAIL, `Cannot find module '…/engines.mjs'`.
- [ ] **Step 3: Implement `plugin/lib/engines.mjs`** with the interfaces above. Pure functions; never mutate `raw` or `env`.
- [ ] **Step 4: Wire `main()`** in `gate-hook.mjs`: `engineFromArgv(process.argv.slice(2))`; on error write `{systemMessage:"stwin: <error>; nothing was checked and nothing is verified."}` and exit 0; else `toGateInput` → `decide(input, env)` → `fromGateOutput`. Replace each user-facing "Claude Code" with `agentNames(env).app` and each standalone "Claude" with `.who` in `gate-hook.mjs` (11 occurrences) and `lib/gate.mjs` (1). Add one spawn test: `gate-hook.mjs --engine gpt` exits 0 and stdout's `systemMessage` contains `nothing is verified`.
- [ ] **Step 5: Run the whole plugin suite** `node --test test/the-plugin-*.test.js` — Expected: all PASS, including every pre-existing test (proves the Claude path is unchanged).
- [ ] **Step 6: Commit** `git add plugin/lib/engines.mjs plugin/hooks/gate-hook.mjs plugin/lib/gate.mjs test/the-plugin-done-gate-speaks-each-engines-dialect.test.js && git commit -m "stwin plugin: engine adapter for the done gate"`

### Task 2: Codex CLI package

**Files:**
- Create: `plugin/.codex-plugin/plugin.json`, `plugin/.codex-plugin/hooks.json`
- Test: `test/the-plugin-done-gate-gates-codex.test.js`

**Interfaces:** Consumes `--engine codex` from Task 1.

- `plugin.json`: `name` `sessiontwin-verify`, `version` `0.1.0`, the same `description`, `license`, `keywords` as the Claude manifest, `"skills": "./skills/"`, `"hooks": "./.codex-plugin/hooks.json"`, `"mcpServers": "./.mcp.json"`.
- `hooks.json`: same shape as `plugin/.claude-plugin/hooks.json`, events `SessionStart`, `Stop`, `SubagentStop`, command `"node" "${CLAUDE_PLUGIN_ROOT}/hooks/gate-hook.mjs" --engine codex` (Codex sets `CLAUDE_PLUGIN_ROOT` and `PLUGIN_ROOT` for plugin hooks).

- [ ] **Step 1: Write the failing test** — copy the scratch-repo harness of `the-plugin-done-gate-refuses-done-until-the-committed-bar-passes.test.js`. Payloads use the Codex Stop schema fields (`cwd, hook_event_name, last_assistant_message, model, permission_mode, session_id, stop_hook_active, transcript_path, turn_id`) and SessionStart (`…, source:"startup"`). Cases: red work → stdout `decision === "block"` and `reason` contains `adds two numbers`; green → no `decision`, ledger's last receipt `verdict === "PASS"`; the manifest test: `.codex-plugin/plugin.json` parses, `version` equals the Claude manifest's, and every path it names exists.
- [ ] **Step 2: Run** — Expected: FAIL (manifest missing).
- [ ] **Step 3: Add the two files.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: If `npm i -g @openai/codex` succeeds here**, run `codex plugin marketplace add <path to repo root>` and record the output in the Task 8 listing as PASS or FAIL; if it cannot run, write NOT_MEASURED with the reason.
- [ ] **Step 6: Commit** `git commit -m "stwin plugin: Codex CLI package"` (files by path).

### Task 3: Gemini CLI extension

**Files:**
- Create: `plugin/engines/gemini/gemini-extension.json`, `plugin/engines/gemini/hooks.json`, `tools/release/gemini-extension-root.mjs`
- Test: `test/the-plugin-done-gate-gates-gemini.test.js`

**Interfaces:**
- `gemini-extension-root.mjs --out <dir>` writes `<dir>/gemini-extension.json` and `<dir>/hooks/hooks.json` (copies of the two files), where `<dir>` is the root of a tree that holds `plugin/` (the sessiontwin-verify layout). Exit 2 if `<dir>/plugin/hooks/gate-hook.mjs` is missing.
- `gemini-extension.json`: `name` `sessiontwin-verify`, `version` `0.1.0`, `description`, `mcpServers.stwin = { command: "node", args: ["${extensionPath}${/}plugin${/}mcp${/}server.mjs"], cwd: "${workspacePath}" }`.
- `hooks.json`: events `SessionStart` (timeout 120000) and `AfterAgent` (timeout 2100000), command `node "${extensionPath}${/}plugin${/}hooks${/}gate-hook.mjs" --engine gemini`.

- [ ] **Step 1: Write the failing test** — scratch tree with a copy of `plugin/`; run `gemini-extension-root.mjs --out <tree>`; assert both files exist at the root and every `${extensionPath}` path resolves inside the tree. Spawn the hook with Gemini payloads (base fields `session_id, transcript_path, cwd, hook_event_name, timestamp`; AfterAgent adds `prompt, prompt_response, stop_hook_active`) and env `GEMINI_PROJECT_DIR`=`CLAUDE_PROJECT_DIR`=repo: red → `decision === "deny"`; green → no `decision`, receipt PASS.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Add the files and the script.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: If `npm i -g @google/gemini-cli` succeeds**, run `gemini extensions link <tree>` (or `install --path`) and `gemini extensions list`; record PASS/FAIL/NOT_MEASURED for Task 8.
- [ ] **Step 6: Commit.**

### Task 4: GitHub Copilot CLI plugin

**Files:**
- Create: `plugin/plugin.json`, `plugin/engines/copilot/hooks.json`
- Test: `test/the-plugin-done-gate-gates-copilot.test.js`

**Interfaces:**
- `plugin/plugin.json` (legacy format, no `$schema`): `name`, `version` `0.1.0`, `description`, `license`, `keywords`, `"hooks": "./engines/copilot/hooks.json"`, `"mcpServers": "./.mcp.json"`, `"skills": "./skills/"`.
- `hooks.json`: `{"version":1,"hooks":{"SessionStart":[…],"Stop":[…],"SubagentStop":[…]}}`, each entry `{"type":"command","bash":"node \"$PLUGIN_ROOT/hooks/gate-hook.mjs\" --engine copilot","timeoutSec":2100}` (SessionStart 120). PascalCase event names select the snake_case payload the gate reads.

- [ ] **Step 1: Write the failing test** — Copilot payloads: SessionStart `{hook_event_name:"SessionStart", session_id, timestamp, cwd, source:"new"}`; Stop `{hook_event_name:"Stop", session_id, timestamp, cwd, transcript_path, stop_reason:"end_turn", stop_hook_active}`. Cases: SessionStart stdout has top-level `additionalContext` mentioning the bar; red → `decision === "block"`; green → receipt PASS read from the ledger (screen line not relied on); cap: four red stops with `stop_hook_active: true` after the first → fourth has no `decision` and the ledger's last receipt has `gaveUp: true`. Manifest: parses, version matches, paths exist.
- [ ] **Step 2–4:** run (FAIL) → add files → run (PASS).
- [ ] **Step 5:** whether `$PLUGIN_ROOT` is set for plugin hook commands is UNVERIFIED (the reference documents it for MCP servers). If `npm i -g @github/copilot` succeeds, install the plugin from the local path and run `copilot plugin list --json`; record the result. Otherwise NOT_MEASURED.
- [ ] **Step 6: Commit.**

### Task 5: Cursor plugin

**Files:** `plugin/.cursor-plugin/plugin.json`, `plugin/engines/cursor/hooks.json`, `plugin/lib/engines.mjs` (cursor mapping), `test/the-plugin-done-gate-gates-cursor.test.js`

- [ ] **Step 1: Read the contract.** Fetch `https://cursor.com/docs/agent/hooks` and Cursor's plugin docs. If the host is refused, stop this task, mark Cursor NOT_MEASURED in Task 8, and tell the maintainer that `cursor.com` must be allowed. Record in the test file header: the stop payload fields, the continuation output, the session-start event (or the first-prompt event to use instead, `beforeSubmitPrompt`, recording a base only on a conversation's first prompt), the plugin manifest path and the hooks file path.
- [ ] **Step 2: Write the failing test** with those fields: red → `followup_message` contains the failing test name; green → no `followup_message`, receipt PASS; `loop_count > 0` maps to `stop_hook_active: true`.
- [ ] **Step 3–5:** run (FAIL) → fill the cursor mapping in `engines.mjs` and add the files → run (PASS), plus the Task 1 suite still PASS.
- [ ] **Step 6: Commit.**

### Task 6: One manifest check for all engines

**Files:** Modify `test/the-plugin-manifest-is-well-formed.test.js`

- [ ] **Step 1:** Add a test that reads every engine manifest that exists (`.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, `plugin.json`, `.cursor-plugin/plugin.json`, `engines/gemini/gemini-extension.json`) and asserts: same `name` (`sessiontwin-verify`), same `version`, every hook command names `gate-hook.mjs` with the matching `--engine` (none for Claude), and every referenced file exists.
- [ ] **Step 2:** Run it, PASS. Break one version by hand, see it FAIL, restore.
- [ ] **Step 3: Commit.**

### Task 7: Connector install links

**Files:** Create `mcp/bin/install-links.mjs`; modify `mcp/README.md`; test `mcp/test/the-install-links-point-at-the-server.test.js`

**Interfaces:** `installLinks(url: string) -> { cursor: string, vscode: string }` exported from the script; the script prints both for `MCP_PUBLIC_URL` or `https://mcp.sessiontwin.ai/mcp`.
- cursor: `cursor://anysphere.cursor-deeplink/mcp/install?name=sessiontwin&config=<base64 of {"url":<url>}>`
- vscode: `vscode:mcp/install?<encodeURIComponent of {"name":"sessiontwin","type":"http","url":<url>}>`

- [ ] **Step 1: Failing test:** decode each link's payload and assert its `url` equals the input; a non-https, non-loopback URL throws.
- [ ] **Step 2–4:** FAIL → implement → PASS (`npm test --prefix mcp` for this file).
- [ ] **Step 5:** Add an "Install in your client" section to `mcp/README.md` with both links and a line: the server is paused, so the links fail until production is live (NOT_MEASURED).
- [ ] **Step 6: Commit.**

### Task 8: Listings and honest status

**Files:** Create `docs/listings/README.md` and one file each: `claude-code.md`, `codex.md`, `gemini-cli.md`, `copilot.md`, `cursor.md`, `claude-connectors.md`, `chatgpt.md`, `mcp-registry.md`. Modify `packages/stwin/README.md` ("Which agents"), `packages/stwin/plugin/README.md` (install per engine), `KNOWN-LIMITS.md`.

Each listing file has these sections, in order: **Catalog** (URL, how listing happens, rules as read on 2026-12-18 with source), **Install command**, **Submission copy** (short and long description), **What is measured** (PASS/FAIL/NOT_MEASURED/UNVERIFIED lines, including Tasks 2–5 Step 5 results), **Done in the repo**, **Needs the maintainer**.

Fixed facts to carry:
- Gemini gallery: public repo `sessiontwin/sessiontwin-verify`, topic `gemini-cli-extension`, `gemini-extension.json` at its root (written by `tools/release/gemini-extension-root.mjs` when the public tree is published); crawled daily.
- Codex and Copilot read our existing `.claude-plugin/marketplace.json`; listing in OpenAI's curated directory and in `awesome-copilot` is by the maintainer's submission.
- The three connector directories (Claude, ChatGPT, MCP Registry) point to `mcp/docs/SUBMISSION.md` for the checklist and repeat its blockers: production paused, legal pages drafts, no reviewer account, no registry namespace (`ai.sessiontwin` by DNS TXT or `io.github.sessiontwin` by GitHub org login).
- Limits to add to KNOWN-LIMITS: the SubagentStop transcript check is Claude-only; Copilot does not show the gate's `systemMessage`; no live run against Codex, Gemini, Copilot or Cursor is recorded; Cursor's continuation is reported flaky in some versions (Cursor forum).

- [ ] **Step 1:** Write the files.
- [ ] **Step 2:** Replace the README "Codex CLI and Gemini CLI: ungoverned by construction … these tools have no hooks" paragraph: the done gate now runs in both through their stop hooks; per-tool-call governance (`stwin hooks install`) still does not.
- [ ] **Step 3:** Run the full package suite `npm test` in `packages/stwin` and `npm test --prefix mcp` — Expected: PASS. Run `node tools/release/check-release.mjs` if the release checks read README or KNOWN-LIMITS, and fix what it reports.
- [ ] **Step 4: Commit.**
