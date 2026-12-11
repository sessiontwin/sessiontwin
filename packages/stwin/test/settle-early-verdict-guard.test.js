// The `r.verdict === "PASS"` half of the early-settle branch, finally guarded.
//
// src/supervise.js `attemptCompletion()` has a last-chance branch that runs when
// a mission has reached the no-repair-headroom point: rather than abandon a
// mission whose CONTRACT HAS PASSED with a decision still open, it settles that
// decision at its declared default (a dominance argument — the human gets the
// same default either way, and the verified work is not thrown away). The branch
// is gated on `r.verdict === "PASS" && stillPending.length`.
//
// The `r.verdict === "PASS"` half is the one that was latent. If a FAILING
// mission reaches the same point with an open decision, the dominance argument
// does not hold: there is no verified work to protect, so force-settling the
// human's question about work that is being discarded is pure cost. The guard
// refuses to do it.
//
// Four earlier attempts tried to STEER a real, launched mission into this branch
// with a failing contract and a still-pending decision, and every one abandoned
// earlier for a different reason (launch cap, futility, inertness), so deleting
// the check left the suite green. This test does not steer a run at all — it is
// the fifth approach: build a VERIFYING-phase state directly and call
// `attemptCompletion()` in-process, against a contract that fails on a clean
// checkout (`run: "false"`), with one decision open on a long deadline and the
// repair cap already spent. That reaches the branch deterministically.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): the open decision. With the guard, a
// failing mission leaves it OPEN. Remove `r.verdict === "PASS"` and the branch
// runs `applyDefaults(this.log, this.state(), Infinity, …)`, which settles every
// pending decision regardless of its deadline — so the decision flips to
// resolved, a `DecisionResolved{author:"default"}` and a `settle-early`
// SupervisorDecision appear, and the three assertions below go red. Nothing about
// whether the mission COMPLETES changes (the COMPLETED guard already requires
// `verdict-pass`, so a failing mission never completes either way); the guard's
// entire job, and this test's entire subject, is that it does not settle first.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { must } from "./helpers/spawn.js";

import { Log } from "../src/log.js";
import { fold } from "../src/state.js";
import { Supervisor } from "../src/supervise.js";
import { transition } from "../src/lifecycle.js";
import { pending } from "../src/decisions.js";
import { declareBudget } from "../src/budget.js";

const POLICY = { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [
  { id: "gated-deploy", decision: "REQUIRE_APPROVAL", when: { kind: { eq: "deploy" } }, reason: "deploys need a human" },
]};

/**
 * A real git repo whose mission is parked in VERIFYING with:
 *   - a contract that FAILS on a clean checkout (`run: "false"` exits nonzero),
 *   - exactly one decision open, on a deadline an hour out, and
 *   - its one repair already spent, so REPAIRING is refused and
 *     `attemptCompletion()` falls through to the early-settle branch.
 */
function verifyingWithFailingContractAndOpenDecision() {
  const repo = mkdtempSync(join(tmpdir(), "stwin-settle-"));
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));

  const contract = { outcomes: [{ id: "always-fails", run: "false" }], invariants: [], maxRepairs: 1 };
  log.append("MissionCreated", {
    id: "mi_SETTLE", goal: "reach the no-repair-headroom settle branch with a failing contract",
    contract, policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "1h" }),
  });

  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "script", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "script" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  // One decision left genuinely open. The deadline is an hour out, so nothing on
  // the normal path (`applyDefaults(…, Date.now(), …)`) would settle it — only
  // the early-settle branch's `Infinity` sweep can, which is exactly what the
  // guard is there to prevent on a failing mission.
  log.append("EffectProposed", { id: "e_gated", kind: "deploy", target: { env: "prod" } });
  log.append("DecisionQueued", {
    id: "d_open", effectId: "e_gated", question: "deploy to prod?",
    byDefault: "deny", deadline: new Date(Date.now() + 3600e3).toISOString(),
  });

  // The one repair this contract allows is already spent, so `repairs-under-cap`
  // is false and VERIFYING → REPAIRING is refused: the branch under test is the
  // only place left to go.
  log.append("RepairStarted", { strategy: "the-one-and-only-attempt" });

  // The gated effect is DEFERRED (not STARTED), so the ambiguity set is empty and
  // this transition into VERIFYING is legal.
  transition(log, "EXECUTING", "VERIFYING", ctx());

  return { repo, log, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

test("a FAILING contract at the no-repair-headroom point must not settle open decisions", () => {
  const s = verifyingWithFailingContractAndOpenDecision();
  try {
    assert.equal(pending(fold(s.log.read())).length, 1, "precondition: exactly one decision is open");

    const sv = new Supervisor({ log: s.log, repo: s.repo });
    const outcome = sv.attemptCompletion();

    // Prove the early-settle branch was actually reached, rather than an earlier
    // exit — this is the trap the four previous attempts fell into. A FAIL
    // verdict rules out the COMPLETED return; `repairable !== true` rules out the
    // REPAIRING return; "no repair headroom" is the string only the final
    // fall-through produces. If any of these is wrong, the test below would be a
    // vacuous green, so they are load-bearing.
    assert.equal(outcome.done, false);
    assert.equal(outcome.verdict.verdict, "FAIL",
      "the contract must have FAILED — if this is INCONCLUSIVE the git checkout in verify() broke, a harness failure");
    assert.notEqual(outcome.repairable, true, "REPAIRING must be refused so control reaches the settle branch");
    assert.match(outcome.why, /no repair headroom/, "execution must have fallen through to the settle branch");

    // The observable. Removing `r.verdict === "PASS"` lets the branch settle the
    // open decision to its default via applyDefaults(…, Infinity, …); the guard
    // keeps it open.
    const after = fold(s.log.read());
    assert.equal(pending(after).length, 1,
      "a failing mission must leave the open decision OPEN, not settle it early");
    assert.equal(s.log.read().some((e) => e.type === "DecisionResolved"), false,
      "no decision may be resolved by the early-settle path when the contract failed");
    assert.equal(
      s.log.read().some((e) => e.type === "SupervisorDecision" && e.payload.action === "settle-early"),
      false,
      "the settle-early decision must not fire on a failing contract");
  } finally { s.cleanup(); }
});
