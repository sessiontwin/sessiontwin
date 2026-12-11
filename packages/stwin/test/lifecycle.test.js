// The lifecycle is the only thing standing between "a mission advanced" and
// "a mission advanced legally". Every guard here exists because skipping it
// produces a specific, nameable disaster.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Log } from "../src/log.js";
import { fold, frontier } from "../src/state.js";
import { check, transition, GuardViolation, STATES, TRANSITIONS, findTransition } from "../src/lifecycle.js";
import { scratch } from "./helpers/scratch.js";

const tmp = () => scratch("stwin-lc-");

const CONTRACT = {
  outcomes: [{ id: "tests", run: "true" }],
  invariants: [],
  maxRepairs: 3,
};
const BUDGET = { usd: 200, wallClockMs: 8 * 3600e3, irreversibleEffects: 3, blastRadius: { repos: ["."], envs: ["staging"] } };

function mission({ contract = CONTRACT, budget = BUDGET, policy = { rules: [] } } = {}) {
  const log = new Log(tmp());
  log.append("MissionCreated", { id: "m1", goal: "do the thing", contract, policy, budget });
  return log;
}
const ctxOf = (log, extra = {}) => {
  const s = fold(log.read());
  return { state: s, frontier: frontier(s), ...extra };
};

// Drive a mission to EXECUTING the way the CLI does.
function toExecuting(log) {
  transition(log, "DRAFT", "PLANNED", ctxOf(log));
  log.append("LeaseAcquired", { participant: "claude-opus-5", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "claude-opus-5" });
  log.append("EffectProposed", { id: "e1", kind: "file.write", target: { path: "a.py" } });
  transition(log, "PLANNED", "EXECUTING", ctxOf(log));
  return log;
}

describe("the graph itself", () => {
  test("every transition names states that exist", () => {
    for (const t of TRANSITIONS) {
      assert.ok(t.from === "*" || STATES.includes(t.from), `bad from: ${t.from}`);
      assert.ok(STATES.includes(t.to), `bad to: ${t.to}`);
    }
  });

  test("there is no path out of ARCHIVED", () => {
    for (const to of STATES) {
      assert.equal(check("ARCHIVED", to, {}).ok, false, `ARCHIVED should not reach ${to}`);
    }
  });

  test("an undeclared transition is refused rather than assumed", () => {
    const r = check("DRAFT", "COMPLETED", {});
    assert.equal(r.ok, false);
    assert.match(r.violations[0], /no transition/);
  });

  test("wildcard transitions resolve from any live state", () => {
    assert.ok(findTransition("EXECUTING", "RECOVERING"));
    assert.ok(findTransition("VERIFYING", "RECOVERING"));
  });
});

describe("a phase is recorded, then derived — never assigned", () => {
  test("a legal transition appends an event carrying the guards it checked", () => {
    const log = mission();
    transition(log, "DRAFT", "PLANNED", ctxOf(log), "human");
    const e = log.read().at(-1);
    assert.equal(e.type, "MissionPhaseChanged");
    assert.equal(e.payload.to, "PLANNED");
    assert.ok(e.payload.guards.length >= 4);
    assert.ok(e.payload.guards.every((g) => g.ok));
  });

  test("fold reports the phase from the event, so it survives a restart", () => {
    const log = mission();
    transition(log, "DRAFT", "PLANNED", ctxOf(log));
    assert.equal(fold(log.read()).phase, "PLANNED");
    assert.equal(fold(new Log(log.dir).read()).phase, "PLANNED");
  });

  test("an illegal transition throws, records the refusal, and does not advance", () => {
    // This test used to assert `log.read().length === before` — "a refused
    // transition must not append". That conflated two different things: not
    // *advancing* the mission, which is the invariant that matters, and not
    // *recording* the refusal, which is finding 24-a. The README's claim is that
    // every refusal names the guard that refused it, in the ledger, forever, and
    // this was the assertion that pinned it false for every guard in the state
    // machine.
    //
    // The two halves are now separate, which is strictly stronger than the
    // original: the phase must be unchanged AND no MissionPhaseChanged may appear,
    // so "writes nothing" cannot be traded for "writes the wrong thing".
    const log = mission();
    const before = log.read();
    const phaseBefore = fold(before).phase;

    assert.throws(() => transition(log, "DRAFT", "EXECUTING", ctxOf(log)), GuardViolation);

    const after = log.read();
    const added = after.slice(before.length);

    assert.deepEqual(added.map((e) => e.type), ["GuardViolation"],
      "a refused transition records exactly one thing: that it was refused");
    assert.deepEqual(added[0].payload.violations, ["no transition DRAFT → EXECUTING"],
      "and the record names the reason it was refused");
    assert.equal(added[0].payload.to, "EXECUTING",
      "and what was attempted");
    assert.equal(fold(after).phase, phaseBefore,
      "a refused transition must not advance the mission");
    assert.equal(after.filter((e) => e.type === "MissionPhaseChanged").length,
                 before.filter((e) => e.type === "MissionPhaseChanged").length,
                 "and must append no MissionPhaseChanged at all");
  });
});

describe("DRAFT → PLANNED freezes a contract that can actually be run", () => {
  test("a contract whose predicate the runtime cannot execute is refused at second zero", () => {
    const log = mission({ contract: { outcomes: [{ id: "vibes", assert: "looks_good_to_me" }] } });
    const r = check("DRAFT", "PLANNED", ctxOf(log));
    assert.equal(r.ok, false);
    assert.ok(r.violations.includes("contract-executable"));
  });

  test("an empty contract is refused — a mission with no acceptance test cannot end", () => {
    const log = mission({ contract: { outcomes: [] } });
    assert.ok(check("DRAFT", "PLANNED", ctxOf(log)).violations.includes("contract-executable"));
  });

  test("a budget missing any of the four dimensions is refused", () => {
    const log = mission({ budget: { usd: 200, wallClockMs: 1000 } });
    assert.ok(check("DRAFT", "PLANNED", ctxOf(log)).violations.includes("budget-declared"));
  });

  test("a goal of whitespace is not a goal", () => {
    const log = new Log(tmp());
    log.append("MissionCreated", { id: "m1", goal: "   ", contract: CONTRACT, policy: { rules: [] }, budget: BUDGET });
    assert.ok(check("DRAFT", "PLANNED", ctxOf(log)).violations.includes("goal-present"));
  });
});

describe("PLANNED → EXECUTING requires exactly one authorised writer", () => {
  test("no lease, no execution", () => {
    const log = mission();
    transition(log, "DRAFT", "PLANNED", ctxOf(log));
    log.append("EffectProposed", { id: "e1", kind: "file.write", target: {} });
    assert.ok(check("PLANNED", "EXECUTING", ctxOf(log)).violations.includes("lease-held"));
  });

  test("a lease without handover acknowledgment is not enough", () => {
    const log = mission();
    transition(log, "DRAFT", "PLANNED", ctxOf(log));
    log.append("LeaseAcquired", { participant: "gpt-5-codex", fencingToken: 1 });
    log.append("EffectProposed", { id: "e1", kind: "file.write", target: {} });
    assert.ok(check("PLANNED", "EXECUTING", ctxOf(log)).violations.includes("handover-acknowledged"));
  });

  test("a mission with nothing left to do does not start executing", () => {
    const log = mission({ contract: { outcomes: [{ id: "t", run: "true" }] } });
    transition(log, "DRAFT", "PLANNED", ctxOf(log));
    log.append("LeaseAcquired", { participant: "p", fencingToken: 1 });
    log.append("ComprehensionGatePassed", { participant: "p" });
    log.append("VerificationVerdict", { verdict: "PASS", verifier: "v", results: [{ id: "t", status: "PASS", judged: "deterministic" }] });
    assert.ok(check("PLANNED", "EXECUTING", ctxOf(log)).violations.includes("frontier-non-empty"));
  });
});

describe("EXECUTING → VERIFYING requires a world in a known state", () => {
  test("an effect still in flight blocks verification", () => {
    const log = toExecuting(mission());
    log.append("EffectStarted", { id: "e1" });
    assert.ok(check("EXECUTING", "VERIFYING", ctxOf(log)).violations.includes("ambiguity-set-empty"));
  });

  test("once it resolves, verification may proceed", () => {
    const log = toExecuting(mission());
    log.append("EffectStarted", { id: "e1" });
    log.append("EffectResolved", { id: "e1", outcome: "COMMITTED", evidence: "sha" });
    assert.equal(check("EXECUTING", "VERIFYING", ctxOf(log)).ok, true);
  });
});

describe("VERIFYING → COMPLETED is the hardest gate in the system", () => {
  function verifying(extra = {}) {
    const log = toExecuting(mission());
    log.append("EffectStarted", { id: "e1" });
    log.append("EffectResolved", { id: "e1", outcome: "COMMITTED", evidence: "sha" });
    transition(log, "EXECUTING", "VERIFYING", ctxOf(log));
    const verdict = {
      verdict: "PASS", verifier: "independent-verifier",
      results: [{ id: "tests", status: "PASS", judged: "deterministic" }],
      ...extra,
    };
    log.append("VerificationVerdict", verdict);
    return { log, verdict };
  }

  test("a passing, independent, deterministic verdict completes the mission", () => {
    const { log, verdict } = verifying();
    assert.equal(check("VERIFYING", "COMPLETED", ctxOf(log, { verdict })).ok, true);
  });

  test("the executor may not sign off its own work", () => {
    const { log, verdict } = verifying({ verifier: "claude-opus-5" });
    assert.ok(check("VERIFYING", "COMPLETED", ctxOf(log, { verdict })).violations.includes("verifier-not-executor"));
  });

  test("a model's opinion alone can never complete a mission", () => {
    const { log, verdict } = verifying({ results: [{ id: "tests", status: "PASS", judged: "model" }] });
    assert.ok(check("VERIFYING", "COMPLETED", ctxOf(log, { verdict })).violations.includes("non-model-judged-predicate-passed"));
  });

  test("an INCONCLUSIVE result blocks completion even alongside passes", () => {
    const { log, verdict } = verifying({
      results: [
        { id: "tests", status: "PASS", judged: "deterministic" },
        { id: "flaky", status: "INCONCLUSIVE", judged: "deterministic" },
      ],
    });
    assert.ok(check("VERIFYING", "COMPLETED", ctxOf(log, { verdict })).violations.includes("no-inconclusive"));
  });

  test("an unresolved effect blocks completion however good the verdict", () => {
    const { log, verdict } = verifying();
    log.append("EffectProposed", { id: "e2", kind: "file.write", target: {} });
    log.append("EffectStarted", { id: "e2" });
    const v = check("VERIFYING", "COMPLETED", ctxOf(log, { verdict }));
    assert.ok(v.violations.includes("all-effects-resolved"));
    assert.ok(v.violations.includes("frontier-empty"));
  });

  test("a failing verdict routes to REPAIRING, not COMPLETED", () => {
    const { log } = verifying();
    const verdict = { verdict: "FAIL", verifier: "independent-verifier", results: [{ id: "tests", status: "FAIL", judged: "deterministic", detail: "boom" }] };
    log.append("VerificationVerdict", verdict);
    assert.equal(check("VERIFYING", "COMPLETED", ctxOf(log, { verdict })).ok, false);
    assert.equal(check("VERIFYING", "REPAIRING", ctxOf(log, { verdict })).ok, true);
  });

  test("the repair cap is real — the fourth attempt is refused", () => {
    const { log } = verifying();
    const verdict = { verdict: "FAIL", verifier: "v", results: [{ id: "tests", status: "FAIL", judged: "deterministic" }] };
    log.append("VerificationVerdict", verdict);
    for (let i = 0; i < 3; i++) log.append("RepairStarted", { strategy: `s${i}`, attempt: i + 1 });
    assert.ok(check("VERIFYING", "REPAIRING", ctxOf(log, { verdict })).violations.includes("repairs-under-cap"));
  });
});

describe("REPAIRING → EXECUTING refuses a retry disguised as a repair", () => {
  function repairing() {
    const log = toExecuting(mission());
    log.append("EffectStarted", { id: "e1" });
    log.append("EffectResolved", { id: "e1", outcome: "COMMITTED", evidence: "s" });
    transition(log, "EXECUTING", "VERIFYING", ctxOf(log));
    const verdict = { verdict: "FAIL", verifier: "v", results: [{ id: "tests", status: "FAIL", judged: "deterministic" }] };
    log.append("VerificationVerdict", verdict);
    transition(log, "VERIFYING", "REPAIRING", ctxOf(log, { verdict }));
    return log;
  }

  test("a repair with no declared strategy is refused", () => {
    assert.ok(check("REPAIRING", "EXECUTING", ctxOf(repairing())).violations.includes("distinct-strategy"));
  });

  test("repeating the previous strategy is refused", () => {
    const log = repairing();
    log.append("RepairStarted", { strategy: "widen the regex", attempt: 1 });
    assert.ok(check("REPAIRING", "EXECUTING", ctxOf(log, { strategy: "widen the regex" })).violations.includes("distinct-strategy"));
  });

  test("a genuinely different strategy is allowed through", () => {
    const log = repairing();
    log.append("RepairStarted", { strategy: "widen the regex", attempt: 1 });
    assert.equal(check("REPAIRING", "EXECUTING", ctxOf(log, { strategy: "normalise at the boundary instead" })).ok, true);
  });

  test("an exhausted budget stops repairs even when the strategy is new", () => {
    const log = repairing();
    log.append("BudgetExhausted", { exhausted: ["usd"] });
    assert.ok(check("REPAIRING", "EXECUTING", ctxOf(log, { strategy: "something new" })).violations.includes("budget-headroom"));
  });
});

describe("recovery states", () => {
  test("a live participant cannot be recovered out from under", () => {
    const log = toExecuting(mission());
    assert.ok(check("EXECUTING", "RECOVERING", ctxOf(log)).violations.includes("participant-dead-or-lease-expired"));
  });

  test("a dead participant may be recovered from any live state", () => {
    const log = toExecuting(mission());
    log.append("ParticipantDied", { reason: "SIGKILL" });
    assert.equal(check("EXECUTING", "RECOVERING", ctxOf(log)).ok, true);
  });

  test("death revokes handover acknowledgment, so a successor must re-earn it", () => {
    const log = toExecuting(mission());
    log.append("ParticipantDied", { reason: "SIGKILL" });
    transition(log, "EXECUTING", "RECOVERING", ctxOf(log));
    assert.ok(check("RECOVERING", "EXECUTING", ctxOf(log)).violations.includes("handover-acknowledged"));
  });

  test("an UNKNOWN effect is the one thing that quarantines a mission", () => {
    const log = toExecuting(mission());
    log.append("ParticipantDied", { reason: "SIGKILL" });
    transition(log, "EXECUTING", "RECOVERING", ctxOf(log));
    assert.equal(check("RECOVERING", "QUARANTINED", ctxOf(log)).ok, false);
    log.append("EffectStarted", { id: "e1" });
    log.append("EffectResolved", { id: "e1", outcome: "UNKNOWN", evidence: "no probe" });
    assert.equal(check("RECOVERING", "QUARANTINED", ctxOf(log)).ok, true);
  });

  test("a quarantined mission resumes only on a human's answer", () => {
    const ctx = { state: fold([]), frontier: [] };
    assert.equal(check("QUARANTINED", "EXECUTING", ctx).ok, false);
    assert.equal(check("QUARANTINED", "EXECUTING", { ...ctx, resolution: { author: "alice", answer: "it did not land" } }).ok, true);
  });
});
