# Session Twin in every engine's own catalog — design

Date: 2026-12-18. Status: draft for the maintainer's approval.

## Intent

A person using any major AI coding agent or AI chat finds Session Twin in that
product's **own built-in list** (its plugin, extension, app or connector
directory) and installs it from there. Today it is installable only from our
own Claude Code marketplace (`.claude-plugin/marketplace.json`).

Two things get listed, the approach the maintainer chose ("both tracks"):

1. **The done gate (sessiontwin-verify)** — local plugin/extension for the
   coding agents: the agent cannot end its turn as "done" while the committed
   check is red. Today Claude Code only.
2. **The Session Twin connector** — the existing remote MCP server
   (`mcp/`, `https://mcp.sessiontwin.ai/mcp`) listed in the chat products'
   connector directories: read the Daily Brief, missions, verdicts.

## Goals

- Each engine below has a package in its native format, passing that
  engine's own validation, plus a ready submission (copy, screenshots list,
  links, form answers) in `docs/listings/<engine>.md`.
- One gate, many engines: the verdict logic stays in `lib/gate.mjs`;
  each engine gets a thin adapter that translates that engine's hook input
  and output. No forked gate logic.
- Every listing says honestly what is measured for that engine, in the
  project's PASS / FAIL / NOT_MEASURED / UNVERIFIED vocabulary
  (KNOWN-LIMITS.md and the README "Which agents" section are updated).

## Non-goals

- Per-tool-call governance (`stwin hooks install`) in the new engines. Only
  the done gate is ported.
- New MCP tools or changes to what the connector can do.
- Engines with no stop/end-of-turn hook (the gate cannot work there) —
  they get the connector only.

## Anti-goals (a failure even if it "works")

- A listing that claims "governed" or "verified" for an engine no live run
  was recorded against.
- A listing of the remote connector while production is down: a directory
  whose reviewer or scanner gets refused risks rejection or removal.
- Submitting anything to an outside directory without the maintainer: every
  submission is sent by the maintainer from their own accounts.

## Targets

Engine hook facts are from each vendor's docs as searched 2026-12-18; each
is re-read from the live docs before its adapter is written (the README's
"Codex and Gemini have no hooks" is out of date: both have hooks now).

### Track 1 — the done gate

| Engine | End-of-turn hook | How a block is expressed (to verify) | Catalog |
|---|---|---|---|
| Claude Code | `Stop`, `SubagentStop` | `decision: "block"` + `reason` (works today) | Anthropic official plugin directory, plus our marketplace |
| Codex CLI | `Stop` (plugin `hooks/hooks.json`; user must trust plugin hooks via `/hooks`) | Stop output with block decision | Codex plugin directory |
| Gemini CLI | `AfterAgent` (≥ v0.26; extensions can bundle hooks) | AfterAgent retry decision with reason | Gemini CLI extensions gallery |
| Cursor | `stop` (`.cursor/hooks.json`) | `followup_message` (known-flaky in some versions per Cursor forum) | Cursor marketplace |
| GitHub Copilot (VS Code agent, Copilot CLI) | `Stop` (preview in VS Code) | block decision / exit 2 | Copilot plugin listing (awesome-copilot / CLI plugin marketplace) |

### Track 2 — the connector (remote MCP)

| Directory | State today (`mcp/docs/SUBMISSION.md`) |
|---|---|
| Claude Connectors Directory | code-side checks PASS locally; blocked on live URL, legal pages, reviewer account |
| ChatGPT apps directory | same blockers, plus ChatGPT redirect URIs and OpenAI org verification |
| Official MCP Registry (feeds GitHub/VS Code MCP gallery) | `server.json` name is `TODO_FOUNDER`; needs a namespace and a live server |
| Cursor MCP directory, Gemini | listed after the registry entry exists; exact path verified at submit time |

## Approaches considered

1. **Shared core + thin per-engine adapters, one source tree (chosen).**
   `decide()` in `hooks/gate-hook.mjs` already returns an engine-neutral
   result; add `adapters/<engine>.mjs` that maps input (project dir, session
   id, data dir, "already continued" flag) in and maps the result out. All
   engine manifests live next to each other in `packages/stwin/plugin/`.
   Trade-off: one manifest per engine to keep in step; offset by a test that
   reads them all.
2. **A separate plugin per engine** (copy of the gate each). Rejected: the
   gate's safety rules (never silent, never re-anchor, capped blocks) would
   drift between copies.
3. **MCP-only everywhere** (no hooks, the agent is asked to call
   `stwin_check`). Rejected: the model could simply not call it, which is
   exactly the "agent calls itself done" the product exists to prevent.

## Design

### Gate adapters

- `packages/stwin/plugin/adapters/{claude,codex,gemini,cursor,copilot}.mjs`
  each export `toInput(raw, env)` and `toOutput(result)`; `hooks/gate-hook.mjs`
  picks the adapter from an argument in the engine's hook command
  (`gate-hook.mjs --engine gemini`), default `claude` so today's install is
  unchanged.
- Environment: project dir from each engine's own variable or the hook's
  `cwd`; state dir from the engine's plugin-data variable if it has one,
  else the existing tmpdir fallback.
- Session start: engines with a session-start hook record the base as today.
  An engine without one gets INCONCLUSIVE on stop, as the gate already does
  for a missing record (never falls back to HEAD). Each engine's actual
  behavior is listed in its listing doc.
- Block cap: use the engine's "already continued" signal where it sends one
  (Claude `stop_hook_active`, Cursor `loop_count`); otherwise the existing
  stored counter, which already bounds the loop.
- SubagentStop transcript check stays Claude-only (other engines' transcript
  formats differ); documented as a limit.

### Packaging

- Manifests side by side in `packages/stwin/plugin/`: `.claude-plugin/`
  (exists), `.codex-plugin/plugin.json` + `hooks/hooks.json`,
  `gemini-extension.json` (+ its hooks file), `.cursor-plugin/`, Copilot
  plugin manifest; each points at the shared `hooks/`, `lib/`, `mcp/server.mjs`.
- Where a catalog requires the manifest at a repository root (likely Gemini's
  gallery), the public tree published to `sessiontwin/sessiontwin-verify`
  carries it at its root (the release manifest in
  `tools/release/public-tree.manifest.json` is extended).
- The local MCP server (`mcp/server.mjs`) is registered in each engine's
  manifest the same way it is for Claude.

### Tests (in `packages/stwin/test`, existing style)

- Per engine: a recorded hook-input fixture → the adapter → `decide()` →
  the engine's expected output, for PASS, FAIL (blocks), the cap (allows and
  says NOT done) and NO_CHANGE (never silent).
- A test that every engine manifest parses, names the same version, and
  points only at files that exist.
- Where the engine's CLI installs from npm without a login (Gemini CLI, Codex
  CLI), a test that the CLI's own validate/list command accepts the package;
  skipped, and reported as NOT_MEASURED, when the CLI is absent.
- A live run against each engine is NOT_MEASURED until the maintainer records
  one; the listing says so.

### Listings

`docs/listings/<engine>.md`: catalog URL and rules (as read on the day),
submission copy, the exact form answers, what is measured, and a checklist
split into "done in the repo" and "needs the maintainer". Track 2 extends
`mcp/docs/SUBMISSION.md` rather than duplicating it.

## Constraints

- Zero runtime dependencies in the plugin (as today), Node ≥ 18.
- Existing Claude Code behavior and tests unchanged.
- Nothing is sent to sessiontwin.ai, the plane or any directory from this work.

## Needs the maintainer (cannot be done in the repo)

- Track 2 needs production up: deploy `mcp.sessiontwin.ai`, finish the legal
  pages, create the reviewer account (all already listed in SUBMISSION.md).
- MCP Registry namespace: `ai.sessiontwin/*` (DNS TXT on sessiontwin.ai) or
  `io.github.sessiontwin/*` (GitHub org login).
- Each submission is sent from the maintainer's accounts.

## Left to the builder

File names inside each adapter, fixture capture, wording of listing copy,
order of engines (suggested: Gemini, Codex, Cursor, Copilot — by how clearly
their stop hook can block).
