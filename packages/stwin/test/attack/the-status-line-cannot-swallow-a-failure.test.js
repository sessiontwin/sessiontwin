// The morning summary must not be able to hide a failed effect.
//
// Measured on the first live model run (2026-08-05). The ledger held six
// resolutions:
//
//     4 × EffectResolved  outcome: COMMITTED
//     2 × EffectResolved  outcome: FAILED
//
// and `stwin status` printed:
//
//     effects       4 committed · 0 unknown · 0 denied
//
// There was no slot for FAILED in the line at all. Two failures existed, were
// on the hash-chained ledger, and appeared in no summary the operator would
// ever look at — the only way to see them was to parse events.jsonl by hand.
//
// This is the `stwin log` defect one layer over (rule 7: "refuse loudly rather
// than fake quietly" — a verdict nothing surfaces is decoration), and it is the
// worse direction of it: a report that omits bad news is trusted precisely
// because it looks clean.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): the substring "failed" in the effects
// line, and the count in front of it. With a FAILED effect in the ledger the
// line must contain "1 failed"; before the fix it contained no such text for
// any number of failures.
//
// R6 — guarded at the layer the defect lives at. The defect was in the CLI's
// renderer, not in `fold()`, so this test runs the real `stwin status` in a
// real process against a real ledger. A unit test over the state would not have
// seen it: the state was always correct, and only the display lied.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must } from "../helpers/spawn.js";

import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { transition } from "../../src/lifecycle.js";
import { declareBudget } from "../../src/budget.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/** A mission whose ledger holds one COMMITTED and one FAILED effect. */
function missionWithAFailure() {
  const repo = mkdtempSync(join(tmpdir(), "stwin status-"));
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) {
    must("git", a, { cwd: repo, stdio: "ignore" });
  }
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "mi_STATUS", goal: "one effect landed and one did not",
    contract: { outcomes: [{ id: "tests", run: "true" }], invariants: [], maxRepairs: 3 },
    policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
    budget: declareBudget({ usd: 50, wallClock: "8h" }),
  });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "claude-code", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "claude-code" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  for (const [id, outcome] of [["e_ok", "COMMITTED"], ["e_bad", "FAILED"]]) {
    log.append("EffectProposed", { id, kind: "file.write", target: { path: "seed.txt" } });
    log.append("EffectAuthorized", { id, rule: "routine-development", scope: "file.write" });
    log.append("EffectStarted", { id, headBefore: null });
    log.append("EffectResolved", { id, outcome, evidence: outcome === "FAILED" ? "the world says no" : "seed.txt exists" });
  }
  return { repo, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

const statusOf = (repo) => {
  const r = spawnSync(process.execPath, [CLI, "status"], {
    cwd: repo, encoding: "utf8", env: { ...process.env, STWIN_REPO: repo, NO_COLOR: "1" },
  });
  // R5: assert the process RAN. "the CLI never started" and "the CLI printed the
  // wrong thing" leave the same absent substring, and one of them is a harness
  // failure that must not be reported as a product defect.
  assert.ok(!r.error, `harness failure: stwin status did not start — ${r.error?.message}`);
  const out = (r.stdout || "") + (r.stderr || "");
  assert.match(out, /effects\s+/, `harness failure: stwin status produced no effects line at all\n${out}`);
  return out;
};

describe("the status line cannot swallow a failure", () => {
  test("a FAILED effect is counted where the operator will see it", () => {
    const s = missionWithAFailure();
    try {
      const out = statusOf(s.repo);
      const line = out.split("\n").find((l) => l.includes("effects"));

      assert.match(line, /1 committed/, "the successful effect must still be counted");
      assert.match(line, /1 failed/,
        `a FAILED effect is on the ledger and the summary does not mention it:\n  ${line}`);
    } finally { s.cleanup(); }
  });

  test("a clean mission's line is unchanged — no noise for zero failures", () => {
    // The fix must not turn every ordinary morning into a wall of zeroes.
    const repo = mkdtempSync(join(tmpdir(), "stwin clean-"));
    for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"]]) {
      must("git", a, { cwd: repo, stdio: "ignore" });
    }
    writeFileSync(join(repo, "seed.txt"), "seed\n");
    must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    const log = new Log(join(repo, ".stwin"));
    log.append("MissionCreated", {
      id: "mi_CLEAN", goal: "nothing went wrong",
      contract: { outcomes: [{ id: "tests", run: "true" }], invariants: [], maxRepairs: 3 },
      policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
      budget: declareBudget({ usd: 50, wallClock: "8h" }),
    });
    try {
      const line = statusOf(repo).split("\n").find((l) => l.includes("effects"));
      assert.doesNotMatch(line, /failed/, "a clean run must not mention failures");
      assert.doesNotMatch(line, /withdrawn/, "a clean run must not mention withdrawals");
      assert.match(line, /0 committed · 0 unknown · 0 denied/, "the familiar line must survive intact");
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });
});
