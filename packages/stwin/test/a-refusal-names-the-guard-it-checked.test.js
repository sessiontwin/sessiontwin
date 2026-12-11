// A refusal screen is read by the agent that was refused, and it acts on it.
//
// On a ledger where the contract FAILED and every predicate was judged
// deterministically (a `run` predicate, no model anywhere), `stwin complete`
// printed two remedies that were false or harmful there:
//
//   non-model-judged-predicate-passed
//     "every predicate that passed was judged by a model" — no predicate passed
//     and no model judged anything. The guard checks that at least one
//     predicate passed without a model's opinion; the remedy described a
//     different ledger.
//
//   work-happened
//     "... or declare one with `stwin effect propose`" — the hooked brief says
//     "Do NOT run `stwin effect propose`" (test/attack/the-brief-does-not-
//     contradict-itself.test.js), and a hand-proposed effect is a shell.run-shaped
//     question that stalls the mission on a founder approval. The refusal sent
//     the agent toward exactly the action its brief forbids.
//
// This test builds that ledger in a temp git repo with a temp HOME and pins
// that the refusal still names both guards, and no longer says either thing.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran, must } from "./helpers/spawn.js";
import { scrubbedStwinEnv } from "./helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
const ANSI = /\x1b\[[0-9;]*m/g;

test("a deterministic-only FAIL: the refusal names both guards and neither false remedy", () => {
  const repo = mkdtempSync(join(tmpdir(), "stwin-refusal-guard-"));
  const keys = mkdtempSync(join(tmpdir(), "stwin-refusal-guard-keys-"));
  const home = mkdtempSync(join(tmpdir(), "stwin-refusal-guard-home-"));
  try {
    const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
    g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
    g("config", "commit.gpgsign", "false");
    // One deterministic predicate, false at HEAD, and nothing will make it true.
    writeFileSync(join(repo, "contract.json"), JSON.stringify({
      version: 1, constraints: [], invariants: [],
      outcomes: [{ id: "ok", run: "test -f done.txt", expect: { exit: 0 } }],
      independence: "required", maxRepairs: 3,
    }));
    writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
      defaults: { unclassified: "REQUIRE_APPROVAL" },
      rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
    }));
    g("add", "-A"); g("commit", "-q", "-m", "init");

    const env = scrubbedStwinEnv({ STWIN_REPO: repo, STWIN_KEY_HOME: keys, HOME: home, NO_COLOR: "1" });
    const opts = { cwd: repo, encoding: "utf8", env };
    must("node", [CLI, "start", "make done.txt exist"], opts, { what: "stwin start" });

    const r = ran("node", [CLI, "complete"], opts, "stwin complete");
    const out = ((r.stdout || "") + (r.stderr || "")).replace(ANSI, "");

    // Not vacuous: the mission was refused, on a failed verdict, by both guards.
    assert.notEqual(r.status, 0, `complete exited 0 on a failing contract:\n${out}`);
    assert.match(out, /REJECTED/, `no rejection was printed:\n${out}`);
    const refusedBy = (out.match(/refused by: ([^\n]*)/) || [])[1] || "";
    assert.match(refusedBy, /non-model-judged-predicate-passed/,
      `harness: this ledger was supposed to trip non-model-judged-predicate-passed:\n${out}`);
    assert.match(refusedBy, /work-happened/,
      `harness: this ledger was supposed to trip work-happened:\n${out}`);

    assert.ok(!out.includes("judged by a model"),
      `the refusal says a model judged a predicate, on a ledger where none did:\n${out}`);
    assert.ok(!out.includes("stwin effect propose"),
      `the refusal sends the agent to \`stwin effect propose\`, which its brief forbids:\n${out}`);

    // And each guard line says what the guard checks.
    assert.match(out, /non-model-judged-predicate-passed — no deterministically judged predicate passed/,
      `the remedy does not say what the guard checks:\n${out}`);
    assert.match(out, /work-happened — no governed tool call was recorded/,
      `the remedy does not say what the guard checks:\n${out}`);
  } finally {
    for (const d of [repo, keys, home]) rmSync(d, { recursive: true, force: true });
  }
});
