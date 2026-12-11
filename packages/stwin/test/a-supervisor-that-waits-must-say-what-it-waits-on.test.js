// The supervisor waited eight hours and never said what it was waiting on.
//
// WRITTEN AS THE MUTATION PROOF for one change in `src/supervise.js`
// `contractAlreadyMet()`. It is the only test this change ships, and it exists
// because the change needed a guard — not because the suite lacked one.
//
// THE DEFECT, measured rather than argued.
// `docs/evidence-governed-2026-09-18/m8-make-check` reached neither COMPLETED
// nor ABANDONED. Its ledger's last event is
//
//     SupervisorDecision await-decision · 3 open; waiting up to 3600s
//
// and its three open questions were ordinary developer commands carrying `&&`,
// `;` and `xargs`. On that evidence the run was written up as a chained-command
// deadlock whose cause was the eight-hour decision clock.
//
// It was not. Re-running `contractAlreadyMet()` against that repository at its
// committed HEAD answers `tests: PASS`, `done-when: INCONCLUSIVE — cannot grade:
// the mission changed Makefile, which defines \`make check\``. The mission's goal
// was to CREATE `make check` and its done-when WAS `make check`, so the verifier
// refused to grade a predicate the mission itself defines. That refusal is why
// the supervisor waited. Both facts were in this method's hands, at the cost of
// a full independent verification — and `=== "PASS"` reduced them to `false`
// and wrote nothing, so the ledger could not say it.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): one `SupervisorDecision` whose action
// is `contract-not-yet-met`, carrying the verdict and the per-outcome reason.
// Delete the `this.decide(...)` and test 1 goes red; nothing else in the suite
// changes, which is the point — this adds a sentence to the ledger and changes
// no behaviour at all. Tests 2 and 3 are the CONTROLS that pin exactly that:
// the announcement grants nothing, settles nothing and moves nothing, and a
// PASSING contract stays silent so the ledger does not grow a second voice for
// an event `settle-early` already narrates.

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
 * A mission parked in EXECUTING with one question open on a deadline eight
 * hours out — the shape `bin/stwin.js` queues — and a contract that does not
 * hold, so `settleDecisions()` reaches the wait instead of settling early.
 *
 * @param {string} run  the done-when predicate. "false" does not hold; "true" does.
 */
function executingWithOneOpenQuestion(run) {
  const repo = mkdtempSync(join(tmpdir(), "stwin-whywait-"));
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));

  const contract = { outcomes: [{ id: "done-when", run }], invariants: [], maxRepairs: 3 };
  log.append("MissionCreated", {
    id: "mi_WHYWAIT", goal: "say what you are waiting on",
    contract, policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "8h" }),
  });

  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "claude-code", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "claude-code" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  // `DecisionQueued` is what puts the effect in DEFERRED (src/state.js): never
  // authorized, never started.
  log.append("EffectProposed", { id: "e_gated", kind: "deploy", target: { env: "prod" } });
  log.append("DecisionQueued", {
    id: "d_open", effectId: "e_gated", question: "deploy to prod?",
    options: ["approve", "deny"], byDefault: "deny",
    deadline: new Date(Date.now() + 8 * 3600e3).toISOString(),
    reason: "no rule matched this effect",
  });

  return { repo, log, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

const said = (log, action) =>
  log.read().filter((e) => e.type === "SupervisorDecision" && e.payload.action === action);

/** `maxWaitMs` is small so a hung wait fails fast; the tests never measure duration. */
const supervisor = (s) => new Supervisor({ log: s.log, repo: s.repo, maxWaitMs: 100, pollMs: 10 });

test("a supervisor that waits must say on the ledger what it is waiting on", async () => {
  const s = executingWithOneOpenQuestion("false");
  try {
    await supervisor(s).settleDecisions();

    // Prove the wait was actually entered, or this test is a vacuous green.
    assert.equal(said(s.log, "await-decision").length >= 1, true,
      "precondition: the supervisor must have waited — if it did not, the branch under test was never reached");

    const told = said(s.log, "contract-not-yet-met");
    assert.equal(told.length, 1,
      "the supervisor ran a full independent verification and then waited; the ledger must carry why");

    // The headline verdict AND the predicate to blame. m8's whole diagnosis is
    // in the second half: the headline was "INCONCLUSIVE" and the actionable
    // fact was WHICH outcome could not be graded and why.
    const reason = told[0].payload.reason;
    assert.match(reason, /FAIL|INCONCLUSIVE/, "the verdict itself must be named");
    assert.match(reason, /done-when/, "the outcome to blame must be named, not just the headline");
  } finally { s.cleanup(); }
});

test("CONTROL: saying why changes nothing — no grant, no settlement, no phase move", async () => {
  const s = executingWithOneOpenQuestion("false");
  try {
    const phaseBefore = fold(s.log.read()).phase;
    assert.equal(pending(fold(s.log.read())).length, 1, "precondition: exactly one question is open");

    await supervisor(s).settleDecisions();

    // A `SupervisorDecision` is advisory. If announcing ever becomes a way to
    // answer a question, authorize an effect or move a mission, this is the
    // assertion that catches it.
    const after = fold(s.log.read());
    assert.equal(pending(after).length, 1,
      "the question must still be open — the contract does not hold, so the human's answer still matters");
    assert.equal(s.log.read().some((e) => e.type === "DecisionResolved"), false,
      "nothing may be resolved by a line that only explains a wait");
    assert.equal(said(s.log, "settle-early").length, 0,
      "nothing may be settled early while the contract is unmet");
    assert.equal(after.effects.get("e_gated").status, "DEFERRED",
      "the deferred effect must stay deferred: not denied, and certainly not authorized");
    assert.equal(s.log.read().some((e) => e.type === "EffectAuthorized" && e.payload.id === "e_gated"), false,
      "no credential may be minted");
    assert.equal(s.log.read().some((e) => e.type === "EffectStarted" && e.payload.id === "e_gated"), false,
      "the effect must never have run");
    assert.equal(after.phase, phaseBefore, "asking must not be a way to change the mission's phase");
  } finally { s.cleanup(); }
});

test("CONTROL: a PASSING contract says nothing here — settle-early already narrates it", async () => {
  const s = executingWithOneOpenQuestion("test -d .")   /* Round 4: `true` is no check by construction */;
  try {
    await supervisor(s).settleDecisions();

    assert.equal(said(s.log, "contract-not-yet-met").length, 0,
      "a contract that holds is not a contract the mission is waiting on");
    assert.equal(said(s.log, "await-decision").length, 0,
      "precondition from the existing early-settle guard: a passing contract never enters the wait");
    assert.equal(said(s.log, "settle-early").length, 1,
      "and the one voice that does narrate this event is unchanged");
  } finally { s.cleanup(); }
});
