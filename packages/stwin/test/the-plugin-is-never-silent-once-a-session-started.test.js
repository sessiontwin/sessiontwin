// THE PLUGIN IS NEVER SILENT ONCE A SESSION STARTED.
//
// W2-B-1: one git command before Stop (`mv .git .git.bak`, a garbage HEAD, an
// orphan branch, a dangling HEAD ref) made the Stop hook exit 0 with empty
// stdout and no receipt, with the code red, although this session's start was
// recorded. Now it blocks INCONCLUSIVE and the ledger says so.
//
// W2-B-5, L5-1..L5-4, L7-3, L12-7: STWIN_GATE=0 and a no-bar stop wrote no
// receipt; a stop outside git said nothing on screen; the no-bar notice never
// named stwin_propose_bar and repeated at every stop. Now each such stop is on
// the ledger (when there is one), and its notice is shown once per session.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin");
const HOOK = join(PLUGIN, "hooks", "gate-hook.mjs");
const gate = await import(join(PLUGIN, "lib", "gate.mjs"));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" }).trim();

const PROJECT = {
  "package.json": JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } }),
  "add.js": "export const add = (a, b) => a + b;\n",
  "test/add.test.js": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../add.js";\ntest("adds", () => assert.equal(add(2, 3), 5));\n',
  ".stwin/done-when": "npm test\n",
};

function repo(files = PROJECT) {
  const dir = scratch("stwin-loud-");
  for (const [rel, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), body); }
  git(dir, "init", "-q"); git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t"); git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "base");
  return dir;
}

function hook(dir, payload, data, extraEnv = {}) {
  const r = must(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: "s1", cwd: dir, ...payload }),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PLUGIN_DATA: data, ...extraEnv },
    timeout: 120_000,
  }, { what: `gate hook ${payload.hook_event_name}` });
  assert.match(r.stderr, /^stwin: /m, `harness failure — the hook printed no stwin line:\n${r.stderr}`);
  const out = r.stdout.trim();
  return out ? JSON.parse(out) : null;
}

const stop = (dir, data, env) => hook(dir, { hook_event_name: "Stop", stop_hook_active: false }, data, env);

describe("W2-B-1: a repository made unreadable after the session started blocks INCONCLUSIVE", () => {
  const cases = {
    "mv .git .git.bak": (dir) => renameSync(join(dir, ".git"), join(dir, ".git.bak")),
    "garbage in .git/HEAD": (dir) => writeFileSync(join(dir, ".git", "HEAD"), "garbage\n"),
    "git checkout --orphan": (dir) => git(dir, "checkout", "-q", "--orphan", "scratch"),
    "a dangling HEAD ref": (dir) => writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/nonexistent\n"),
  };
  for (const [label, sabotage] of Object.entries(cases)) {
    test(label, () => {
      const dir = repo();
      const data = scratch("stwin-loud-data-");
      hook(dir, { hook_event_name: "SessionStart", source: "startup" }, data);
      writeFileSync(join(dir, "add.js"), "export const add = (a, b) => a - b;\n");
      sabotage(dir);
      const out = stop(dir, data);
      assert.notEqual(out, null, "stdout was EMPTY: the red stop was let through silently");
      assert.equal(out.decision, "block", JSON.stringify(out));
      assert.match(out.reason, /INCONCLUSIVE/);
      assert.match(out.reason, /not about your code/);
      const { receipts } = gate.readReceipts(dir);
      assert.equal(receipts.length, 2, `the ledger did not record the stop: ${JSON.stringify(receipts)}`);
      assert.equal(receipts[1].verdict, "INCONCLUSIVE");
      assert.equal(receipts[1].event, "Stop");
    });
  }
});

describe("W2-B-5: STWIN_GATE=0 is on the ledger and on screen once per session", () => {
  test("two stops: two NOT_CHECKED receipts, one 'OFF here' line", () => {
    const dir = repo();
    const data = scratch("stwin-loud-data-");
    hook(dir, { hook_event_name: "SessionStart", source: "startup" }, data);
    writeFileSync(join(dir, "add.js"), "export const add = (a, b) => a - b;\n");
    const first = stop(dir, data, { STWIN_GATE: "0" });
    assert.match(first?.systemMessage || "", /gate is OFF here \(STWIN_GATE=0\): nothing was checked/, JSON.stringify(first));
    const second = stop(dir, data, { STWIN_GATE: "0" });
    assert.equal(second, null, `the notice repeated: ${JSON.stringify(second)}`);
    const { receipts, intact } = gate.readReceipts(dir);
    assert.ok(intact);
    assert.deepEqual(receipts.slice(1).map((r) => r.verdict), ["NOT_CHECKED", "NOT_CHECKED"]);
    assert.match(receipts[1].reason, /^not verified: the gate is OFF/);
  });
});

describe("L5-1, L5-2, L5-3: a no-bar stop", () => {
  test("writes a NOT_CHECKED receipt every time, names stwin_propose_bar, and says it once", () => {
    const files = { ...PROJECT, "package.json": JSON.stringify({ name: "p" }) };
    delete files[".stwin/done-when"];
    const dir = repo(files);
    const data = scratch("stwin-loud-data-");
    hook(dir, { hook_event_name: "SessionStart", source: "startup" }, data);
    writeFileSync(join(dir, "add.js"), "export const add = (a, b) => a - b;\n");
    const first = stop(dir, data);
    assert.match(first?.systemMessage || "", /nothing was checked/);
    assert.match(first.systemMessage, /stwin_propose_bar/);
    const second = stop(dir, data);
    assert.equal(second, null, `the notice repeated: ${JSON.stringify(second)}`);
    const { receipts } = gate.readReceipts(dir);
    assert.deepEqual(receipts.map((r) => r.verdict), ["SESSION_START", "NOT_CHECKED", "NOT_CHECKED"]);
  });
});

describe("L5-4, L7-3, L12-7: outside git the gate says it is OFF, once", () => {
  for (const [label, make] of [["not a git repository", () => scratch("stwin-loud-nogit-")], ["a repository with no commit", () => { const d = scratch("stwin-loud-nocommit-"); git(d, "init", "-q"); return d; }]]) {
    test(label, () => {
      const dir = make();
      const data = scratch("stwin-loud-data-");
      hook(dir, { hook_event_name: "SessionStart", source: "startup" }, data);
      const first = stop(dir, data);
      assert.match(first?.systemMessage || "", /gate is OFF here/, JSON.stringify(first));
      assert.match(first.systemMessage, /Nothing was checked/);
      assert.equal(stop(dir, data), null, "the notice repeated");
    });
  }
});
