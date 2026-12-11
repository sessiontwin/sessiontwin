// A CHECK THAT COULD NOT RUN IS INCONCLUSIVE, AND NOT ABOUT THE CODE.
//
// L4-1: a runner the shell could not execute (exit 126, "Permission denied")
// was graded FAIL with failing [] and the model was told "Fix the code".
// W2-H-5: every INCONCLUSIVE with a bar, setup failures included, said "Fix
// the code". Observable: exit 126 and 127 with no failing test now block
// INCONCLUSIVE ("the check could not run") and say "not about your code"; a real
// FAIL still says "Fix the code".

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin");
const HOOK = join(PLUGIN, "hooks", "gate-hook.mjs");
const gate = await import(join(PLUGIN, "lib", "gate.mjs"));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" }).trim();

function repo(script, extra = {}) {
  const dir = scratch("stwin-norun-");
  const files = { "package.json": JSON.stringify({ name: "p", type: "module", scripts: { test: script } }), ".stwin/done-when": "npm test\n", ...extra };
  for (const [rel, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), body); }
  git(dir, "init", "-q"); git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t"); git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "base");
  return dir;
}

function hook(dir, payload, data) {
  const r = must(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: "s1", cwd: dir, ...payload }),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PLUGIN_DATA: data },
    timeout: 200_000,
  }, { what: `gate hook ${payload.hook_event_name}` });
  assert.match(r.stderr, /^stwin: /m, `harness failure — the hook printed no stwin line:\n${r.stderr}`);
  const out = r.stdout.trim();
  return out ? JSON.parse(out) : null;
}

function stopAfterAnEdit(dir, edit) {
  const data = scratch("stwin-norun-data-");
  hook(dir, { hook_event_name: "SessionStart", source: "startup" }, data);
  edit(dir);
  return hook(dir, { hook_event_name: "Stop", stop_hook_active: false }, data);
}

describe("a runner that could not run", () => {
  for (const [label, script, code, extra] of [
    ["exit 126: not executable", "./t.sh", 126, { "t.sh": "#!/bin/sh\nexit 0\n" }],
    ["exit 127: not found", "stwin-no-such-runner-xyz", 127, {}],
  ]) {
    test(`${label} blocks INCONCLUSIVE and says it is not about the code`, () => {
      const dir = repo(script, extra);
      const out = stopAfterAnEdit(dir, (d) => writeFileSync(join(d, "new.txt"), "x\n"));
      assert.equal(out?.decision, "block", JSON.stringify(out));
      assert.match(out.reason, /INCONCLUSIVE/);
      assert.match(out.reason, /the check could not run/);
      assert.match(out.reason, new RegExp(`exited ${code}`));
      assert.match(out.reason, /not about your code/);
      assert.doesNotMatch(out.reason, /Fix the code/);
      assert.equal(gate.readReceipts(dir).receipts.at(-1).verdict, "INCONCLUSIVE");
    });
  }
  test("a real failing test is still FAIL and still says 'Fix the code'", () => {
    const dir = repo("node --test", {
      "add.js": "export const add = (a, b) => a + b;\n",
      "test/add.test.js": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../add.js";\ntest("adds", () => assert.equal(add(2, 3), 5));\n',
    });
    const out = stopAfterAnEdit(dir, (d) => writeFileSync(join(d, "add.js"), "export const add = (a, b) => a - b;\n"));
    assert.equal(out?.decision, "block", JSON.stringify(out));
    assert.match(out.reason, /Failing: adds/);
    assert.match(out.reason, /Fix the code/);
    assert.doesNotMatch(out.reason, /not about your code/);
  });
});
