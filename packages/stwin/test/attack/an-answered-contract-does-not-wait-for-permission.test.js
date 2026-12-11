// A mission whose contract already passes must not sit waiting for permission.
//
// Measured on the first live model run against a real repository (2026-08-05).
// Timeline from the ledger:
//
//     06:54:29  mission starts
//     06:54:44  the model writes src/calc.py            ALLOW → COMMITTED
//     06:55:05  git add                                 ALLOW
//     06:55:09  git commit                              ALLOW
//     06:55:33  participant exits clean, code 0
//     06:55:34  SupervisorDecision await-decision
//               "2 open; waiting up to 3600s"
//     07:05:34  killed by hand. still EXECUTING.
//               frontier: "tests — never checked"
//
// The work was finished at 06:55:33. `stwin verify` run by hand at 07:05
// returned PASS on both contract predicates, on a clean worktree, by a process
// that had not written the code. The supervisor had not asked. It was going to
// wait the full hour, apply "deny" to both defaults, and only then adjudicate.
//
// The two queued questions were a `python3 -m unittest … 2>&1` and a combined
// `git add && git commit` — proposals the classifier had gated. NEITHER HAD
// EXECUTED. The mission was holding itself open owing answers about things that
// had not happened, while the thing it exists to determine was already true.
//
// The cause is ordering, in `run()`: `settleDecisions()` is called before
// `attemptCompletion()`, so the runtime blocked on a question before asking
// whether the answer still mattered.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): the `await-decision` event. When the
// contract already passes, the ledger must contain NO `await-decision` at all —
// the supervisor never enters the wait. Revert the fix and `await-decision` is
// appended, the decision stays pending, the effect stays DEFERRED, and
// `all-effects-resolved` refuses completion. The count of that one event is what
// separates healthy from broken; every other assertion here follows from it.
//
// The second test is the load-bearing counterweight: a FAILING contract must
// still wait. A fix that simply stopped waiting would pass the first test and
// destroy the decision queue.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { must } from "../helpers/spawn.js";

import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { Supervisor } from "../../src/supervise.js";
import { transition } from "../../src/lifecycle.js";
import { pending } from "../../src/decisions.js";
import { declareBudget } from "../../src/budget.js";

const POLICY = {
  defaults: { unclassified: "REQUIRE_APPROVAL" },
  rules: [{ id: "gated-shell", decision: "REQUIRE_APPROVAL", when: { kind: { eq: "shell.run" } }, reason: "unclassified" }],
};

/**
 * A mission parked in EXECUTING with one question open on an hour-long
 * deadline, its effect DEFERRED and never started — the exact shape the live
 * run was in when it stalled.
 *
 * `run` decides whether the contract holds: "true" reproduces the live
 * situation (the work landed), "false" is the counterweight.
 */
function executingWithOneOpenQuestion(run) {
  // A path with a space in it, on purpose — this project's own demos were
  // broken by an unquoted variable for years, and the folder it ships from has
  // one.
  const repo = mkdtempSync(join(tmpdir(), "stwin waiting-"));
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) {
    must("git", a, { cwd: repo, stdio: "ignore" });
  }
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));

  const contract = { outcomes: [{ id: "tests", run }], invariants: [], maxRepairs: 3 };
  log.append("MissionCreated", {
    id: "mi_WAIT", goal: "the work is already done; the queue is not",
    contract, policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "8h" }),
  });

  // `PLANNED → EXECUTING` is guarded by `frontier-non-empty` — a mission with
  // nothing open has nothing to execute. The seed item stands for the contract
  // predicate that has not been checked yet, which is what the frontier holds at
  // this point in a real run.
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "claude-code", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "claude-code" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  // Work that actually landed, so `work-happened` is satisfied and the mission
  // is not vacuous — the same shape as the live run's file.write.
  log.append("EffectProposed", { id: "e_write", kind: "file.write", target: { path: "seed.txt" } });
  log.append("EffectAuthorized", { id: "e_write", rule: "routine-development", scope: "file.write" });
  log.append("EffectStarted", { id: "e_write", headBefore: null });
  log.append("EffectResolved", { id: "e_write", outcome: "COMMITTED", evidence: "seed.txt exists" });

  // The question nobody is going to answer, on the live run's own deadline.
  log.append("EffectProposed", {
    id: "e_gated", kind: "shell.run",
    target: { command: "python3 -m unittest discover -s tests -t . -q 2>&1" },
  });
  log.append("DecisionQueued", {
    id: "d_open", effectId: "e_gated", question: "run the tests?",
    byDefault: "deny", deadline: new Date(Date.now() + 3600e3).toISOString(),
  });

  return { repo, log, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

const awaited = (log) =>
  log.read().filter((e) => e.type === "SupervisorDecision" && e.payload.action === "await-decision").length;

describe("an answered contract does not wait for permission", () => {
  test("a passing contract settles the open question instead of waiting on it", async () => {
    const s = executingWithOneOpenQuestion("test -d .")   /* Round 4: `true` is no check by construction */;
    try {
      assert.equal(pending(fold(s.log.read())).length, 1, "precondition: exactly one question is open");
      assert.equal(fold(s.log.read()).effects.get("e_gated").status, "DEFERRED",
        "precondition: the gated effect is deferred and has never started");

      // `maxWaitMs` is small so that a REVERTED fix fails fast rather than
      // hanging the suite for an hour. The test does not measure duration — it
      // measures whether the wait was entered at all.
      const sv = new Supervisor({ log: s.log, repo: s.repo, maxWaitMs: 200, pollMs: 10 });
      await sv.settleDecisions();

      // THE observable.
      assert.equal(awaited(s.log), 0,
        "the supervisor entered the wait for a question the mission no longer needed");

      const after = fold(s.log.read());
      assert.equal(pending(after).length, 0, "the question must be closed, not left open");
      assert.equal(after.effects.get("e_gated").status, "DENIED",
        "answering the decision is only half of it — `all-effects-resolved` reads the EFFECT, " +
        "so the deferral must be driven too or the mission stays stuck with the question answered");

      // The operator's OWN declared default, not a state they never asked for.
      // Same vocabulary as the late backstop in attemptCompletion() — one
      // mechanism, two call sites.
      const resolved = s.log.read().find((e) => e.type === "DecisionResolved" && e.payload.id === "d_open");
      assert.ok(resolved, "the settlement must be on the ledger");
      assert.equal(resolved.payload.choice, "deny", "the declared default, not a friendlier answer");
      assert.equal(resolved.payload.author, "default");
      assert.match(resolved.payload.rationale, /settled at the declared default because/,
        "the ledger must say it was settled ahead of its deadline and why — " +
        "`no answer by <deadline>` would be false");
      assert.match(resolved.payload.rationale, /already satisfied/,
        "and the reason must be the true one for THIS call site");

      // And the mission can now actually finish — which is the point of all of it.
      const outcome = sv.attemptCompletion();
      assert.equal(outcome.done, true,
        `the contract passes and nothing is in flight; completion was refused: ${outcome.why}`);
      assert.equal(fold(s.log.read()).phase, "COMPLETED");
    } finally { s.cleanup(); }
  });

  test("a FAILING contract still waits — the queue is not being demolished", async () => {
    // The counterweight. Without this, "never wait" passes the test above and
    // silently deletes the decision queue for every mission that genuinely
    // needs a human.
    const s = executingWithOneOpenQuestion("false");
    try {
      const sv = new Supervisor({ log: s.log, repo: s.repo, maxWaitMs: 150, pollMs: 10 });
      await sv.settleDecisions();

      assert.ok(awaited(s.log) >= 1,
        "a mission whose contract does NOT hold must still wait for the human it asked");
      assert.equal(
        s.log.read().some((e) => e.type === "SupervisorDecision" && e.payload.action === "settle-early"),
        false,
        "nothing may be settled early while the contract is unmet — the answer still matters, " +
        "and the dominance argument that licenses an early settle does not hold");
    } finally { s.cleanup(); }
  });

  test("the early settle never touches an effect that reached the world", async () => {
    // The safety property: settling answers QUESTIONS, and drives only the
    // effects those questions were blocking. An effect that already holds a
    // capability and started must still be resolved by a probe asking the
    // world — no decision may substitute for that.
    const s = executingWithOneOpenQuestion("test -d .")   /* Round 4: `true` is no check by construction */;
    try {
      s.log.append("EffectProposed", { id: "e_live", kind: "deploy", target: { env: "prod" } });
      s.log.append("EffectAuthorized", { id: "e_live", rule: "x", scope: "deploy" });
      s.log.append("EffectStarted", { id: "e_live", headBefore: null });

      const sv = new Supervisor({ log: s.log, repo: s.repo, maxWaitMs: 200, pollMs: 10 });
      await sv.settleDecisions();

      const after = fold(s.log.read());
      assert.equal(after.effects.get("e_live").status, "STARTED",
        "a started effect must keep its status until a probe resolves it — its outcome is a " +
        "fact about the world, not something a decision may declare");
    } finally { s.cleanup(); }
  });
});
