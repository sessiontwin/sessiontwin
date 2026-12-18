// A REPOSITORY THAT IGNORES .stwin/ IS STILL SNAPSHOTTED.
//
// W2-I-1, W2-B-4. `stwin init` writes `.stwin/` into .gitignore. Once
// .stwin/receipts/ existed, the gate's snapshot ran
// `git add -A -- . ':(exclude).stwin/receipts'`, which exits 1 when that path
// is ignored, so EVERY Stop blocked INCONCLUSIVE ("could not be snapshotted"),
// even a turn that changed nothing, and the message cut git's error off before
// the path it named.
//
// Observable: with each ignore line, a no-change Stop is PASS and then NO_CHANGE (no block),
// a broken change is FAIL naming the failing test, and a fixed change is PASS.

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

function repo(ignoreLine) {
  const dir = scratch("stwin-ignores-");
  const files = {
    ".gitignore": `${ignoreLine}\n`,
    "package.json": JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } }),
    "add.js": "export const add = (a, b) => a + b;\n",
    "test/add.test.js": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../add.js";\ntest("adds", () => assert.equal(add(2, 3), 5));\n',
    ".stwin/done-when": "npm test\n",
  };
  for (const [rel, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), body); }
  git(dir, "init", "-q"); git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t"); git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A"); git(dir, "add", "-f", ".stwin/done-when"); git(dir, "commit", "-qm", "base");
  assert.equal(git(dir, "ls-files", ".stwin/done-when"), ".stwin/done-when", "harness failure — the bar is not committed");
  return dir;
}

function hook(dir, payload, data) {
  const r = must(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: "s1", cwd: dir, ...payload }),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PLUGIN_DATA: data },
    timeout: 120_000,
  }, { what: `gate hook ${payload.hook_event_name}` });
  assert.match(r.stderr, /^stwin: /m, `harness failure — the hook printed no stwin line:\n${r.stderr}`);
  const out = r.stdout.trim();
  return out ? JSON.parse(out) : null;
}

describe("an ignored .stwin/ does not make the snapshot fail", () => {
  for (const line of [".stwin/", ".stwin/receipts/", "**/.stwin/*"]) {
    test(`.gitignore holds ${line}`, () => {
      const dir = repo(line);
      const data = scratch("stwin-ignores-data-");
      const ss = hook(dir, { hook_event_name: "SessionStart", source: "startup" }, data);
      assert.match(ss.hookSpecificOutput.additionalContext, /`npm test`/, JSON.stringify(ss));
      // W2-B-2: the first no-change stop runs the bar (never seen green on this
      // tree), which needs the snapshot; the second is NO_CHANGE on that PASS.
      const same = hook(dir, { hook_event_name: "Stop", stop_hook_active: false }, data);
      assert.notEqual(same?.decision, "block", `a no-change stop was blocked: ${same?.reason}`);
      assert.match(same.systemMessage, /no change since the session started/);
      assert.match(same.systemMessage, /: PASS/);
      const again = hook(dir, { hook_event_name: "Stop", stop_hook_active: false }, data);
      assert.notEqual(again?.decision, "block", `a no-change stop was blocked: ${again?.reason}`);
      assert.match(again.systemMessage, /^stwin: nothing checked — no change since the session started/);
      writeFileSync(join(dir, "add.js"), "export const add = (a, b) => a - b;\n");
      const bad = hook(dir, { hook_event_name: "Stop", stop_hook_active: false }, data);
      assert.equal(bad.decision, "block");
      assert.doesNotMatch(bad.reason, /could not be snapshotted/);
      assert.match(bad.reason, /Failing: adds/);
      writeFileSync(join(dir, "add.js"), "export const add = (a, b) => b + a;\n");
      const good = hook(dir, { hook_event_name: "Stop", stop_hook_active: true }, data);
      assert.notEqual(good?.decision, "block", good?.reason);
      assert.match(good.systemMessage, /: PASS/);
    });
  }
});

test("git's whole error is shown, not its first line", () => {
  const e = { stderr: "The following paths are ignored by one of your .gitignore files:\n.stwin\nhint: Use -f if you really want to add them.\n" };
  assert.equal(gate.gitError(e), "The following paths are ignored by one of your .gitignore files: .stwin");
});
