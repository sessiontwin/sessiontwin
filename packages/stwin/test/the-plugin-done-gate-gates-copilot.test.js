// THE PLUGIN'S DONE GATE GATES GITHUB COPILOT CLI.
//
// Copilot CLI reads a legacy plugin manifest from plugin.json at the plugin
// root (it wins over .claude-plugin/plugin.json), whose `hooks` field names a
// hooks file in Copilot's own shape: {"version":1,"hooks":{Event:[{bash}]}}.
// PascalCase event names select the VS Code compatible payload, snake_case,
// which the gate reads. SessionStart source is startup | resume | new and its
// output is a top-level additionalContext; Stop blocks with
// {"decision":"block","reason"}; Copilot ends the turn itself after 8
// consecutive blocks (github/docs content/copilot/reference/hooks-reference.md,
// copilot-cli-reference/cli-plugin-reference.md).
//
// Copilot does not show a Stop hook's systemMessage, so PASS here is read from
// the ledger, never from the screen line.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PLUGIN, RED, project, runDeclared, declaredCommands } from "./helpers/engine-gate.js";

const MANIFEST = join(PLUGIN, "plugin.json");
const HOOKS = join(PLUGIN, "engines", "copilot", "hooks.json");
const { readReceipts } = await import(join(PLUGIN, "lib", "gate.mjs"));

function session() {
  const dir = project();
  const env = { PLUGIN_ROOT: PLUGIN };
  const b = { session_id: "c1", cwd: dir, timestamp: new Date().toISOString() };
  const start = runDeclared(HOOKS, "SessionStart", { ...b, hook_event_name: "SessionStart", source: "new" }, { env });
  const stop = (active = false) => runDeclared(HOOKS, "Stop",
    { ...b, hook_event_name: "Stop", transcript_path: "/nonexistent", stop_reason: "end_turn", stop_hook_active: active }, { env });
  return { dir, start, stop };
}

test("the Copilot manifest is well formed and matches the Claude one", () => {
  const m = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const claude = JSON.parse(readFileSync(join(PLUGIN, ".claude-plugin", "plugin.json"), "utf8"));
  assert.equal(m.name, "sessiontwin-verify");
  assert.equal(m.version, claude.version);
  assert.equal(m.$schema, undefined, "no Agent Plugins $schema: Copilot reads the legacy format (hooks and mcpServers fields), and Codex skips a root plugin.json without that $schema and keeps .codex-plugin/plugin.json (openai/codex codex-rs/utils/plugins/src/plugin_namespace.rs)");
  for (const k of ["hooks", "mcpServers", "skills"]) assert.ok(existsSync(join(PLUGIN, m[k])), `${k} → ${m[k]} exists`);
  assert.equal(join(PLUGIN, m.hooks), HOOKS);
});

test("the Copilot MCP config names the server through ${PLUGIN_ROOT}, the variable Copilot expands", () => {
  // The reference lists ${PLUGIN_ROOT}, ${PLUGIN_DATA}, CLAUDE_PLUGIN_DATA and
  // COPILOT_PLUGIN_DATA for stdio servers; ${CLAUDE_PLUGIN_ROOT} is not listed.
  const m = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const server = JSON.parse(readFileSync(join(PLUGIN, m.mcpServers), "utf8")).mcpServers.stwin;
  assert.deepEqual(server.args, ["${PLUGIN_ROOT}/mcp/server.mjs"]);
  assert.ok(existsSync(join(PLUGIN, "mcp", "server.mjs")));
});

test("the Copilot hooks file is Copilot's shape and runs the gate as copilot", () => {
  const doc = JSON.parse(readFileSync(HOOKS, "utf8"));
  assert.equal(doc.version, 1);
  for (const e of ["SessionStart", "Stop", "SubagentStop"]) {
    const [cmd] = declaredCommands(HOOKS, e);
    assert.match(cmd, /node "\$R\/hooks\/gate-hook\.mjs" --engine copilot;/, e);
  }
  assert.equal(doc.hooks.Stop[0].timeoutSec, 2100);
  assert.equal(doc.hooks.SessionStart[0].timeoutSec, 120);
});

test("a new Copilot session records its base and is told the bar", () => {
  const s = session();
  assert.equal(s.start.hookSpecificOutput, undefined);
  assert.match(s.start.additionalContext, /`npm test`/);
});

test("BLOCKS ON RED: Copilot is sent back to work, naming the failing test", () => {
  const s = session();
  writeFileSync(join(s.dir, "add.js"), RED);
  const out = s.stop();
  assert.equal(out?.decision, "block", JSON.stringify(out));
  assert.match(out.reason, /Failing: adds two numbers/);
});

test("ALLOWS ON GREEN, and the PASS is on the ledger", () => {
  const s = session();
  writeFileSync(join(s.dir, "add.js"), "export const add = (a, b) => b + a;\n");
  const out = s.stop();
  assert.equal(out?.decision, undefined, JSON.stringify(out));
  assert.equal(readReceipts(s.dir).receipts.at(-1).verdict, "PASS");
});

test("the gate's own cap writes NOT done before Copilot's 8-block guard", () => {
  const s = session();
  writeFileSync(join(s.dir, "add.js"), RED);
  s.stop(false); s.stop(true); s.stop(true);
  const out = s.stop(true);
  assert.equal(out?.decision, undefined, JSON.stringify(out));
  const last = readReceipts(s.dir).receipts.at(-1);
  assert.equal(last.gaveUp, true);
  assert.equal(last.verdict, "FAIL");
});

// Final-review fixes (2026-12-18). Copilot documents PLUGIN_ROOT for MCP
// servers, and COPILOT_PLUGIN_ROOT / COPILOT_HOOK_DIR for hooks; which one a
// plugin hook gets is NOT_MEASURED. The command tries each, and when none
// leads to the gate it blocks, saying nothing was verified (rule 13).

test("with only COPILOT_HOOK_DIR the gate is found and gates", () => {
  const dir = project();
  const env = { COPILOT_HOOK_DIR: join(PLUGIN, "engines", "copilot") };
  const b = { session_id: "c2", cwd: dir, timestamp: new Date().toISOString() };
  runDeclared(HOOKS, "SessionStart", { ...b, hook_event_name: "SessionStart", source: "new" }, { env });
  writeFileSync(join(dir, "add.js"), RED);
  const out = runDeclared(HOOKS, "Stop", { ...b, hook_event_name: "Stop", stop_reason: "end_turn", stop_hook_active: false }, { env });
  assert.equal(out?.decision, "block");
  assert.match(out.reason, /Failing: adds two numbers/);
});

test("with no root at all the Stop hook blocks, saying nothing was verified", () => {
  const dir = project();
  const out = runDeclared(HOOKS, "Stop", { session_id: "c3", cwd: dir, hook_event_name: "Stop", stop_reason: "end_turn", stop_hook_active: false }, { env: {} });
  assert.equal(out?.decision, "block");
  assert.match(out.reason, /could not find its gate script/);
  assert.match(out.reason, /nothing was verified/);
});

test("with no root at all SessionStart says the gate is not running", () => {
  const dir = project();
  const out = runDeclared(HOOKS, "SessionStart", { session_id: "c4", cwd: dir, hook_event_name: "SessionStart", source: "new" }, { env: {} });
  assert.match(out.additionalContext, /could not find its gate script/);
});
