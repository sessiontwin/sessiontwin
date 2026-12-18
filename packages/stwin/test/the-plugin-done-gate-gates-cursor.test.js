// THE PLUGIN'S DONE GATE GATES CURSOR.
//
// Cursor's contract, read 2026-12-18. https://cursor.com/docs/agent/hooks now
// answers 308 → https://docs.grok.com/build/agents-window/hooks ("Agents
// Window hooks"; the product is named "Grok Build" there, but every path,
// variable and field is still Cursor's: .cursor/hooks.json, CURSOR_PLUGIN_ROOT,
// cursor_version). Plugins: docs.grok.com/build/agents-window/plugins and
// /reference/plugins. Claude Code compatibility:
// /reference/third-party-hooks. Each page was read as Markdown (`.md`).
//
//   stop        stdin: the common fields (conversation_id, generation_id,
//               model, hook_event_name "stop", cursor_version,
//               workspace_roots[], user_email, transcript_path) plus
//               status ("completed" | "aborted" | "error") and loop_count,
//               "how many times the stop hook has already triggered an
//               automatic follow-up for this conversation (starts at 0)".
//               Output {"followup_message": "<text>"}: non-empty, Cursor
//               submits it as the next user message. Loop limit: 5 follow-ups
//               per script by default, set per hook with `loop_limit`
//               (null = no cap). No `cwd` field. Plugin stop hooks run from
//               the workspace root.
//   sessionStart EXISTS: "called when a new composer conversation is created".
//               stdin: session_id (= conversation_id), is_background_agent,
//               composer_mode. Output {"env", "additional_context"}. It is
//               fire-and-forget: the agent loop does not wait for it. It does
//               NOT run in hosted cloud agents. No `source` field: a resumed
//               conversation is documented to fire nothing, so the gate maps
//               sessionStart to a startup and maps nothing else to one
//               (beforeSubmitPrompt is not used: it carries no first-prompt
//               flag, so using it would invent a start on a resumed
//               conversation).
//   subagentStop stdin includes its own loop_count and agent_transcript_path
//               (Cursor's transcript format). Not registered here: the gate
//               reads only Claude Code's transcript, and the main stop grades
//               the whole working tree.
//   env         CURSOR_PROJECT_DIR (always), CLAUDE_PROJECT_DIR (alias,
//               always), CURSOR_VERSION, CURSOR_TRANSCRIPT_PATH,
//               CURSOR_PLUGIN_ROOT ("for plugin hooks").
//   timeout     `timeout`, in seconds.
//   package     `.cursor-plugin/plugin.json` (only `name` required);
//               `hooks` and `mcpServers` name files and replace folder
//               discovery. In mcp.json Cursor expands ${CURSOR_PLUGIN_ROOT}
//               and ${CLAUDE_PLUGIN_ROOT}, and NOT ${PLUGIN_ROOT}. The
//               plugin hooks example has no "version"; the hooks.json schema
//               requires version 1, so it is given.
//   marketplace a public Git repo, submitted at cursor.com/marketplace/publish,
//               manually reviewed; .cursor-plugin/marketplace.json for a
//               multi-plugin repository.
//
// UNVERIFIED (not found in the docs): whether stop runs again once
// loop_count reaches loop_limit (so the gate's cap stays at loop_limit - 1);
// which manifest Cursor reads when a directory has both a root plugin.json
// (Copilot's, no Agent Plugins $schema) and .cursor-plugin/plugin.json;
// whether Cursor shows a stop hook's systemMessage anywhere; whether the
// sessionStart snapshot is taken before the agent's first edit. NOT_MEASURED:
// any live Cursor run.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PLUGIN, RED, project, runDeclared, declaredCommands } from "./helpers/engine-gate.js";

const MANIFEST = join(PLUGIN, ".cursor-plugin", "plugin.json");
const HOOKS = join(PLUGIN, "engines", "cursor", "hooks.json");
const { readReceipts } = await import(join(PLUGIN, "lib", "gate.mjs"));

// Only what Cursor sets. No CLAUDE_PROJECT_DIR and no cwd field, so the gate
// must find the project from workspace_roots: the hook runs from this
// package's directory, a different repository.
function session(conv = "cur1") {
  const dir = project();
  const env = { CURSOR_PLUGIN_ROOT: PLUGIN };
  const b = { conversation_id: conv, generation_id: "g1", model: "m", cursor_version: "2.4.0", workspace_roots: [dir], user_email: null, transcript_path: null };
  const start = runDeclared(HOOKS, "sessionStart", { ...b, hook_event_name: "sessionStart", session_id: conv, is_background_agent: false, composer_mode: "agent" }, { env });
  const stop = (loop_count = 0, status = "completed") => runDeclared(HOOKS, "stop", { ...b, hook_event_name: "stop", status, loop_count }, { env });
  return { dir, start, stop };
}

test("the Cursor manifest is well formed and matches the Claude one", () => {
  const m = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const claude = JSON.parse(readFileSync(join(PLUGIN, ".claude-plugin", "plugin.json"), "utf8"));
  assert.equal(m.name, "sessiontwin-verify");
  assert.equal(m.version, "0.1.0");
  assert.equal(m.version, claude.version);
  assert.match(m.name, /^[a-z0-9][a-z0-9.-]*[a-z0-9]$/, "Cursor: lowercase kebab-case, alphanumeric at both ends");
  assert.equal(m.author?.name, "SessionTwin");
  for (const k of ["hooks", "mcpServers", "skills"]) {
    assert.match(m[k], /^\.\//, `${k} is relative`);
    assert.ok(!m[k].includes(".."), `${k} has no ..`);
    assert.ok(existsSync(join(PLUGIN, m[k])), `${k} → ${m[k]} exists`);
  }
  assert.equal(join(PLUGIN, m.hooks), HOOKS);
  assert.match(m.description, /does not govern individual tool calls/);
});

test("the Cursor MCP config names the server through ${CURSOR_PLUGIN_ROOT}, the variable Cursor expands", () => {
  const m = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const server = JSON.parse(readFileSync(join(PLUGIN, m.mcpServers), "utf8")).mcpServers.stwin;
  assert.equal(server.command, "node");
  assert.deepEqual(server.args, ["${CURSOR_PLUGIN_ROOT}/mcp/server.mjs"]);
  assert.ok(existsSync(join(PLUGIN, "mcp", "server.mjs")));
});

test("the Cursor hooks file is Cursor's shape and runs the gate as cursor", () => {
  const doc = JSON.parse(readFileSync(HOOKS, "utf8"));
  assert.equal(doc.version, 1);
  assert.deepEqual(Object.keys(doc.hooks).sort(), ["sessionStart", "stop"]);
  for (const e of ["sessionStart", "stop"]) {
    const [cmd] = declaredCommands(HOOKS, e);
    assert.match(cmd, /node "\$R\/hooks\/gate-hook\.mjs" --engine cursor;/, e);
    assert.match(cmd, /\$CURSOR_PLUGIN_ROOT/, e);
  }
  assert.equal(doc.hooks.stop[0].timeout, 2100);
  assert.equal(doc.hooks.sessionStart[0].timeout, 120);
  // Pinned, so a changed default cannot move Cursor's cap under the gate's.
  assert.equal(doc.hooks.stop[0].loop_limit, 5);
});

test("a new Cursor conversation records its base and is told the bar", () => {
  const s = session();
  assert.equal(s.start.hookSpecificOutput, undefined);
  assert.match(s.start.additional_context, /`npm test`/);
  const first = readReceipts(s.dir).receipts[0];
  assert.equal(first.verdict, "SESSION_START");
  assert.equal(first.session, "cur1");
});

test("BLOCKS ON RED: Cursor is sent back to work, naming the failing test", () => {
  const s = session();
  writeFileSync(join(s.dir, "add.js"), RED);
  const out = s.stop(0);
  assert.equal(typeof out?.followup_message, "string", JSON.stringify(out));
  assert.match(out.followup_message, /Failing: adds two numbers/);
  assert.equal(out.decision, undefined, "Cursor's own field, not Claude's");
  assert.equal(readReceipts(s.dir).receipts.at(-1).verdict, "FAIL");
});

test("ALLOWS ON GREEN, and the PASS is on the ledger", () => {
  const s = session();
  writeFileSync(join(s.dir, "add.js"), "export const add = (a, b) => b + a;\n");
  const out = s.stop(0);
  assert.equal(out?.followup_message, undefined, JSON.stringify(out));
  const last = readReceipts(s.dir).receipts.at(-1);
  assert.equal(last.verdict, "PASS");
  assert.equal(last.session, "cur1");
});

test("loop_count > 0 is a stop the gate caused: the cap gives up and writes NOT done", () => {
  const s = session();
  writeFileSync(join(s.dir, "add.js"), RED);
  for (const n of [0, 1, 2]) assert.match(s.stop(n)?.followup_message || "", /Failing: adds two numbers/, `loop_count ${n}`);
  const out = s.stop(3);
  assert.equal(out?.followup_message, undefined, JSON.stringify(out));
  const last = readReceipts(s.dir).receipts.at(-1);
  assert.equal(last.gaveUp, true);
  assert.equal(last.verdict, "FAIL");
});

test("loop_count 0 starts a fresh count: a new user turn is blocked again", () => {
  const s = session();
  writeFileSync(join(s.dir, "add.js"), RED);
  for (const n of [0, 1, 2]) s.stop(n);
  s.stop(3); // gives up
  assert.match(s.stop(0)?.followup_message || "", /block 1 of 3/);
});

test("a stop the user aborted is not sent back to work, and says so", () => {
  const s = session();
  writeFileSync(join(s.dir, "add.js"), RED);
  const before = readReceipts(s.dir).receipts.length;
  const out = s.stop(0, "aborted");
  assert.equal(out?.followup_message, undefined, JSON.stringify(out));
  assert.equal(readReceipts(s.dir).receipts.length, before);
});

test("with no CURSOR_PLUGIN_ROOT the stop hook sends a follow-up saying nothing was verified", () => {
  const dir = project();
  const out = runDeclared(HOOKS, "stop", { conversation_id: "cur2", hook_event_name: "stop", workspace_roots: [dir], status: "completed", loop_count: 0 }, { env: {} });
  assert.match(out.followup_message, /could not find its gate script/);
  assert.match(out.followup_message, /nothing was verified/);
});

test("with no CURSOR_PLUGIN_ROOT sessionStart says the gate is not running", () => {
  const dir = project();
  const out = runDeclared(HOOKS, "sessionStart", { conversation_id: "cur3", session_id: "cur3", hook_event_name: "sessionStart", workspace_roots: [dir] }, { env: {} });
  assert.match(out.additional_context, /could not find its gate script/);
});
