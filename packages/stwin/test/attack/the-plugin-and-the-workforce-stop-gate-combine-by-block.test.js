// TWO STOP GATES: THIS PLUGIN'S AND plugins/workforce'S verified-done (W2-E-2).
//
// With both plugins enabled, Claude Code runs both Stop hooks for the same
// stop. Neither knows the other. Claude Code's documented rule is that a stop
// is blocked when ANY Stop hook returns `decision: "block"`, and that only
// `continue: false` overrides a block (it stops Claude outright). So one gate
// can silently override the other only by printing `continue: false` (or a
// `decision` other than "block", such as "approve"). This file runs both hooks
// on the same stop inputs and pins that neither ever prints either, so the
// stricter gate always wins: an allow from one never cancels a block from the
// other. How Claude Code itself merges them is NOT_MEASURED live here; the
// combination below is the documented rule applied to measured outputs.
//
// THE DISTINGUISHING OBSERVABLE: each hook's parsed stdout — its `decision` and
// the set of keys it prints. Each spawn asserts its hook ran (its own line on
// stderr).

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = join(HERE, "..", "..", "plugin", "hooks", "gate-hook.mjs");
const WORKFORCE = join(HERE, "..", "..", "..", "..", "plugins", "workforce", "hooks", "verified-done.mjs");
const ALLOWED_KEYS = new Set(["decision", "reason", "systemMessage", "hookSpecificOutput"]);

const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe", encoding: "utf8" }).trim();
const RED = "export const add = (a, b) => a - b;\n";
const GREEN = "export const add = (a, b) => a + b;\n";
const TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../add.js";
test("adds two numbers", () => assert.equal(add(2, 3), 5));
`;

function project(code) {
  const dir = scratch("stwin-two-gates-");
  mkdirSync(join(dir, "test")); mkdirSync(join(dir, ".stwin"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } }));
  writeFileSync(join(dir, "test", "add.test.js"), TEST);
  writeFileSync(join(dir, "add.js"), code);
  writeFileSync(join(dir, ".stwin", "done-when"), "npm test\n");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"], ["add", "-A"], ["commit", "-qm", "base"]]) git(dir, ...a);
  return dir;
}

function run(file, ranLine, dir, data, payload, env = {}) {
  const r = must(process.execPath, [file], {
    input: JSON.stringify({ session_id: "s1", cwd: dir, ...payload }),
    env: { PATH: process.env.PATH, HOME: data, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: dir, ...env },
    timeout: 180_000,
  }, { what: `${file} ${payload.hook_event_name}` });
  assert.match(r.stderr, ranLine, `harness failure — ${file} printed no line of its own, so it may not have run:\n${r.stderr}`);
  const out = r.stdout.trim();
  return out ? JSON.parse(out) : null;
}

/** Both Stop hooks on one stop; returns both outputs and the documented combination. */
function bothStop(s, lines, extra = {}, env = {}) {
  writeFileSync(s.tx, lines.join("\n") + "\n");
  const payload = { hook_event_name: "Stop", stop_hook_active: false, transcript_path: s.tx, ...extra };
  const gate = run(GATE, /^stwin: /m, s.dir, s.gateData, payload, env);
  const workforce = run(WORKFORCE, /^verified-done: /m, s.dir, s.wfData, payload, env);
  for (const [name, o] of [["stwin gate", gate], ["workforce", workforce]]) {
    if (!o) continue;
    for (const k of Object.keys(o)) assert.ok(ALLOWED_KEYS.has(k), `${name} printed \`${k}\`, which can override the other gate: ${JSON.stringify(o)}`);
    assert.ok(o.decision === undefined || o.decision === "block", `${name} printed decision ${JSON.stringify(o.decision)}`);
  }
  const blocked = gate?.decision === "block" || workforce?.decision === "block";
  return { gate, workforce, blocked };
}

function session(code) {
  const dir = project(code);
  const gateData = scratch("stwin-two-gates-g-");
  const wfData = scratch("stwin-two-gates-w-");
  const tx = join(gateData, "transcript.jsonl");
  run(GATE, /^stwin: /m, dir, gateData, { hook_event_name: "SessionStart", source: "startup", transcript_path: tx });
  return { dir, gateData, wfData, tx };
}

const toolUse = (name, input) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });

describe("W2-E-2: the two Stop gates combine by block, and neither can cancel the other", () => {
  test("red edit: both block", () => {
    const s = session(GREEN);
    writeFileSync(join(s.dir, "add.js"), RED);
    const r = bothStop(s, [toolUse("Edit", { file_path: join(s.dir, "add.js") })]);
    assert.equal(r.gate?.decision, "block");
    assert.equal(r.workforce?.decision, "block");
    assert.equal(r.blocked, true);
  });

  test("green edit: neither blocks", () => {
    const s = session(GREEN);
    writeFileSync(join(s.dir, "add.js"), "export const add = (a, b) => b + a;\n");
    const r = bothStop(s, [toolUse("Edit", { file_path: join(s.dir, "add.js") })]);
    assert.equal(r.blocked, false, JSON.stringify(r));
    assert.match(r.gate.systemMessage, /: PASS/);
  });

  test("work thrown away with git stash onto a red bar: workforce sees no edit and allows; the stwin gate blocks, so the stop is blocked", () => {
    const s = session(RED);
    const r = bothStop(s, [toolUse("Bash", { command: "git stash" })]);
    assert.equal(r.workforce?.decision, undefined, `workforce now blocks this case too: ${JSON.stringify(r.workforce)}`);
    assert.equal(r.gate?.decision, "block", JSON.stringify(r.gate));
    assert.equal(r.blocked, true);
  });

  test("the stwin gate at its cap lets go while workforce still blocks: the stop stays blocked", () => {
    const s = session(GREEN);
    writeFileSync(join(s.dir, "add.js"), RED);
    const lines = [toolUse("Edit", { file_path: join(s.dir, "add.js") })];
    const env = { STWIN_GATE_MAX_BLOCKS: "1", WORKFORCE_VERIFIED_DONE_MAX_BLOCKS: "3" };
    const first = bothStop(s, lines, {}, env);
    assert.equal(first.blocked, true, "harness failure — the red stop was not blocked");
    const second = bothStop(s, lines, { stop_hook_active: true }, env);
    assert.equal(second.gate?.decision, undefined, `harness failure — the stwin gate did not give up at its cap: ${JSON.stringify(second.gate)}`);
    assert.match(second.gate.systemMessage, /NOT done/);
    assert.equal(second.workforce?.decision, "block");
    assert.equal(second.blocked, true);
  });
});
