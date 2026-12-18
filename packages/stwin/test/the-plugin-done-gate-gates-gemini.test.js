// THE PLUGIN'S DONE GATE GATES GEMINI CLI.
//
// A Gemini CLI extension is a directory with gemini-extension.json and
// hooks/hooks.json at its root; the gallery lists a public repository whose
// ROOT holds the manifest (google-gemini/gemini-cli docs/extensions). The
// sessiontwin-verify public tree keeps the plugin in plugin/, so
// tools/release/gemini-extension-root.mjs writes the two root files into that
// tree. Gemini substitutes ${extensionPath} and ${/} before running a hook,
// sets GEMINI_PROJECT_DIR and its alias CLAUDE_PROJECT_DIR, ends a turn with
// AfterAgent, and retries on {"decision":"deny"} (docs/hooks/reference.md).

import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { scratch } from "./helpers/scratch.js";
import { must } from "./helpers/spawn.js";
import { PLUGIN, RED, project, runDeclared, declaredCommands } from "./helpers/engine-gate.js";

const ROOT_SCRIPT = join(PLUGIN, "..", "tools", "release", "gemini-extension-root.mjs");
const { readReceipts } = await import(join(PLUGIN, "lib", "gate.mjs"));

/** A public-tree-shaped directory: plugin/ copied in, then the root files written by the script. */
function extensionTree() {
  const tree = scratch("stwin-gemini-tree-");
  cpSync(PLUGIN, join(tree, "plugin"), { recursive: true });
  must(process.execPath, [ROOT_SCRIPT, "--out", tree], {}, { what: "gemini-extension-root.mjs" });
  return tree;
}

const sub = (s, tree, ws) => s.split("${extensionPath}").join(tree).split("${workspacePath}").join(ws).split("${/}").join(sep);

function session(tree) {
  const dir = project();
  const env = { GEMINI_PROJECT_DIR: dir, CLAUDE_PROJECT_DIR: dir, GEMINI_SESSION_ID: "g1", GEMINI_CWD: dir };
  const vars = { extensionPath: tree, "/": sep, workspacePath: dir };
  const hooks = join(tree, "hooks", "hooks.json");
  const b = { session_id: "g1", transcript_path: "/nonexistent", cwd: dir, timestamp: new Date().toISOString() };
  const start = runDeclared(hooks, "SessionStart", { ...b, hook_event_name: "SessionStart", source: "startup" }, { vars, env });
  const stop = (active = false) => runDeclared(hooks, "AfterAgent",
    { ...b, hook_event_name: "AfterAgent", prompt: "fix it", prompt_response: "done", stop_hook_active: active }, { vars, env });
  return { dir, start, stop };
}

test("the root script writes the manifest and hooks at the tree root", () => {
  const tree = extensionTree();
  const m = JSON.parse(readFileSync(join(tree, "gemini-extension.json"), "utf8"));
  const claude = JSON.parse(readFileSync(join(PLUGIN, ".claude-plugin", "plugin.json"), "utf8"));
  assert.equal(m.name, "sessiontwin-verify");
  assert.equal(m.version, claude.version);
  const server = m.mcpServers.stwin;
  assert.ok(existsSync(sub(server.args[0], tree, tree)), "the MCP server path resolves inside the tree");
  for (const e of ["SessionStart", "AfterAgent"]) {
    const [cmd] = declaredCommands(join(tree, "hooks", "hooks.json"), e);
    assert.match(cmd, /--engine gemini$/, e);
    const path = sub(cmd, tree, tree).match(/"([^"]+gate-hook\.mjs)"/)[1];
    assert.ok(existsSync(path), `${e} hook path resolves: ${path}`);
  }
});

test("the root script refuses a tree with no plugin", () => {
  const empty = scratch("stwin-gemini-empty-");
  must(process.execPath, [ROOT_SCRIPT, "--out", empty], {}, { expect: 2, what: "gemini-extension-root.mjs on an empty tree" });
  assert.equal(existsSync(join(empty, "gemini-extension.json")), false);
});

test("Gemini hook timeouts are in milliseconds and long enough for a test suite", () => {
  const doc = JSON.parse(readFileSync(join(extensionTree(), "hooks", "hooks.json"), "utf8"));
  assert.equal(doc.hooks.AfterAgent[0].hooks[0].timeout, 2100000);
  assert.equal(doc.hooks.SessionStart[0].hooks[0].timeout, 120000);
});

test("SessionStart tells Gemini the committed bar", () => {
  const s = session(extensionTree());
  assert.match(s.start.hookSpecificOutput.additionalContext, /`npm test`/);
});

test("DENIES ON RED: Gemini retries, told which test fails, in Gemini's name", () => {
  const s = session(extensionTree());
  writeFileSync(join(s.dir, "add.js"), RED);
  const out = s.stop();
  assert.equal(out?.decision, "deny", JSON.stringify(out));
  assert.match(out.reason, /Failing: adds two numbers/);
  assert.equal(readReceipts(s.dir).receipts.at(-1).verdict, "FAIL");
});

test("ALLOWS ON GREEN with a PASS receipt", () => {
  const s = session(extensionTree());
  writeFileSync(join(s.dir, "add.js"), "export const add = (a, b) => b + a;\n");
  const out = s.stop();
  assert.equal(out?.decision, undefined, JSON.stringify(out));
  assert.match(out.systemMessage, /PASS/);
  assert.equal(readReceipts(s.dir).receipts.at(-1).verdict, "PASS");
});

test("at the cap Gemini is let go and told the work is NOT done", () => {
  const s = session(extensionTree());
  writeFileSync(join(s.dir, "add.js"), RED);
  s.stop(false); s.stop(true); s.stop(true);
  const out = s.stop(true);
  assert.equal(out?.decision, undefined, JSON.stringify(out));
  assert.match(out.systemMessage, /Letting Gemini stop/);
  assert.equal(readReceipts(s.dir).receipts.at(-1).gaveUp, true);
});
