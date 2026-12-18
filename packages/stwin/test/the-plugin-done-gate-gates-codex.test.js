// THE PLUGIN'S DONE GATE GATES CODEX CLI.
//
// Codex loads a plugin from .codex-plugin/plugin.json and runs its hooks with
// CLAUDE_PLUGIN_ROOT / PLUGIN_ROOT and CLAUDE_PLUGIN_DATA / PLUGIN_DATA set
// (openai/codex codex-rs/hooks/src/engine/discovery.rs). Payload fields are
// Codex's own Stop and SessionStart schemas (codex-rs/hooks/schema/generated).
// Every case runs the command .codex-plugin/hooks.json declares.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "./helpers/scratch.js";
import { PLUGIN, RED, project, runDeclared, declaredCommands } from "./helpers/engine-gate.js";

const MANIFEST = join(PLUGIN, ".codex-plugin", "plugin.json");
const HOOKS = join(PLUGIN, ".codex-plugin", "hooks.json");
const { readReceipts } = await import(join(PLUGIN, "lib", "gate.mjs"));

const base = (dir) => ({ cwd: dir, session_id: "codex-s1", transcript_path: null, model: "gpt-5-codex", permission_mode: "default" });

function session() {
  const dir = project();
  const data = scratch("stwin-codex-data-");
  const env = { CLAUDE_PLUGIN_ROOT: PLUGIN, PLUGIN_ROOT: PLUGIN, CLAUDE_PLUGIN_DATA: data, PLUGIN_DATA: data };
  const start = runDeclared(HOOKS, "SessionStart", { ...base(dir), hook_event_name: "SessionStart", source: "startup" }, { env });
  const stop = (active = false) => runDeclared(HOOKS, "Stop",
    { ...base(dir), hook_event_name: "Stop", turn_id: "t1", last_assistant_message: "done", stop_hook_active: active }, { env });
  return { dir, start, stop };
}

test("the Codex manifest is well formed and matches the Claude one", () => {
  const m = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const claude = JSON.parse(readFileSync(join(PLUGIN, ".claude-plugin", "plugin.json"), "utf8"));
  assert.equal(m.name, "sessiontwin-verify");
  assert.equal(m.version, claude.version);
  for (const k of ["hooks", "mcpServers", "skills"]) assert.ok(existsSync(join(PLUGIN, m[k])), `${k} → ${m[k]} exists`);
  assert.equal(join(PLUGIN, m.hooks), HOOKS);
});

test("every Codex hook command runs the gate as codex", () => {
  for (const e of ["SessionStart", "Stop", "SubagentStop"]) {
    const [cmd] = declaredCommands(HOOKS, e);
    assert.match(cmd, /gate-hook\.mjs" --engine codex$/, e);
  }
});

test("SessionStart tells Codex the committed bar", () => {
  const s = session();
  assert.match(s.start.hookSpecificOutput.additionalContext, /`npm test`/);
});

test("BLOCKS ON RED: Codex is sent back to work, naming the failing test", () => {
  const s = session();
  writeFileSync(join(s.dir, "add.js"), RED);
  const out = s.stop();
  assert.equal(out?.decision, "block", JSON.stringify(out));
  assert.match(out.reason, /Failing: adds two numbers/);
  assert.match(out.systemMessage, /blocked stop 1 of 3/);
  assert.equal(readReceipts(s.dir).receipts.at(-1).verdict, "FAIL");
});

test("ALLOWS ON GREEN with a PASS receipt", () => {
  const s = session();
  writeFileSync(join(s.dir, "add.js"), "export const add = (a, b) => b + a;\n");
  const out = s.stop();
  assert.equal(out?.decision, undefined, JSON.stringify(out));
  assert.match(out.systemMessage, /PASS/);
  assert.equal(readReceipts(s.dir).receipts.at(-1).verdict, "PASS");
});

test("at the cap Codex is let go and told the work is NOT done, in Codex's name", () => {
  const s = session();
  writeFileSync(join(s.dir, "add.js"), RED);
  s.stop(false); s.stop(true); s.stop(true);
  const out = s.stop(true);
  assert.equal(out?.decision, undefined, JSON.stringify(out));
  assert.match(out.systemMessage, /Letting Codex stop/);
  assert.match(out.systemMessage, /NOT done/);
  assert.equal(readReceipts(s.dir).receipts.at(-1).gaveUp, true);
});
