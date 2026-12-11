/**
 * CONTINUE — the responsibility that decides whether the founder is still the
 * dispatcher.
 *
 * Every other responsibility can be satisfied by a manager that handles ONE
 * mission and then goes quiet. That manager has removed nothing: the founder
 * still has to come back, see that the worker finished, and hand out the next
 * piece of work. The product test in `docs/DIRECTION-2026-08-10.md` is
 * *"Did the founder still have to manage the agents by hand?"*, and a manager
 * that stops after one mission answers YES.
 *
 * So the distinguishing observable of this whole file is a NEGATIVE one:
 *
 *   between a worker finishing step N and a worker starting step N+1, the
 *   inputs that represent a human — `openEscalations`, `answeredEscalations` —
 *   are EMPTY, and the decision that comes back contains zero `escalate`
 *   entries and one `delegate` entry for the next step.
 *
 * The whole plan is driven by nothing but Verdicts. If a founder answer were
 * secretly load-bearing, `escalations` in the loop test below could not be 0.
 *
 * The mirror image is tested just as hard, because a manager that continues past
 * a stop is worse than one that never continues: an escalated step, an open
 * question and a step the founder denied must each STOP the plan where it is,
 * with the steps behind it left exactly as they were.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  decideNext,
  stepDedupeKey,
  OBJECTIVE_TERMINAL,
  RECOVERY_POLICY,
} from "../base44/shared/super-agent.js";
import { planDelta } from "../base44/shared/super-agent-tick.js";

const ENGINEER = {
  id: "agent-1",
  display_name: "Claude",
  department_id: "engineering",
  executor_uri: "cli://claude-code",
  environment_id: "env-1",
  status: "active",
  hire_phase: "ready",
};

const ONLINE_ENV = { id: "env-1", label: "macbook", status: "online", status_label: "Online" };

function objective(over = {}) {
  return {
    id: "obj-1",
    workspace_id: "ws-1",
    department_id: "engineering",
    statement: "Ship the tax rounding fix",
    target: "npm test passes on main with the rounding case covered",
    status: "executing",
    plan: [],
    mission_ids: [],
    ...over,
  };
}

function snapshot(over = {}) {
  return {
    agents: [ENGINEER],
    environments: [ONLINE_ENV],
    missions: [],
    judgment: { count: 0, items: [] },
    ...over,
  };
}

/** A real independent verdict on a real mission row. Nothing else closes a step. */
const verified = (missionId, verdictId) => ({
  mission: { id: missionId, status: "completed" },
  verdict: { id: verdictId, passed: true, verifier: "cli://local", executor: "cli://claude-code" },
  steps: [],
});

/** Three steps: one just finished, two have never run. */
const threePart = (over = {}) => objective({
  plan: [
    { order: 1, goal: "Write the failing test", status: "delegated", mission_id: "m1", agent_id: "agent-1", attempts: 1 },
    { order: 2, goal: "Fix the rounding", status: "pending" },
    { order: 3, goal: "Document the change", status: "pending" },
  ],
  ...over,
});

/** The only human-shaped inputs `decideNext` has. Empty means nobody was asked. */
const NOBODY_WAS_ASKED = { openEscalations: [], answeredEscalations: [] };

describe("continue — a finished worker starts the next mission, not the founder", () => {
  const d = decideNext({
    objective: threePart(),
    snapshot: snapshot(),
    missionViews: { m1: verified("m1", "v1") },
    ...NOBODY_WAS_ASKED,
  });

  it("the finished step closes on its verdict and the NEXT one is delegated in the same decision", () => {
    assert.equal(d.plan[0].status, "verified");
    assert.equal(d.plan[1].status, "delegated");
    const delegations = d.decisions.filter((x) => x.type === "delegate");
    assert.equal(delegations.length, 1);
    assert.equal(delegations[0].step_order, 2);
    assert.equal(delegations[0].dedupe_key, stepDedupeKey("obj-1", 2, 1));
  });

  it("and nobody was asked to make that happen — zero escalations, no human input", () => {
    assert.equal(d.decisions.filter((x) => x.type === "escalate").length, 0);
    assert.equal(d.status, "executing");
    assert.equal(d.blocked_reason, null);
  });

  it("the next step's employee is chosen from a real Agent row, not carried over", () => {
    const del = d.decisions.find((x) => x.type === "delegate");
    const real = snapshot().agents.map((a) => a.id);
    assert.ok(real.includes(del.agent_id), `${del.agent_id} is not a hired employee`);
    assert.equal(del.executor, "cli://claude-code");
  });

  it("only the next step moves — step 3 waits its turn", () => {
    assert.equal(d.plan[2].status, "pending");
    assert.equal(d.plan[2].mission_id, null);
    assert.equal(d.plan[2].attempts, 0);
  });

  it("it does NOT report the objective achieved while a step has not run", () => {
    assert.notEqual(d.status, "achieved");
    assert.equal(d.decisions.filter((x) => x.type === "report_outcome").length, 0);
  });

  it("the verdict that closed step 1 is cited, and says which mission it judged", () => {
    const cite = d.evidence.find((e) => e.type === "verdict");
    assert.equal(cite?.id, "v1");
    assert.equal(cite?.mission_id, "m1");
  });
});

describe("continue — the loop runs itself, end to end, on verdicts alone", () => {
  /**
   * The strongest form of the proof available without a backend: run the manager
   * repeatedly, feeding back exactly what the tick feeds back (the mission id it
   * created), and answer every mission with an independent verdict. Nothing in
   * the loop plays the founder. If a founder answer were load-bearing anywhere,
   * `escalations` could not finish at 0 and `delegations` could not reach step 3.
   */
  function runToCompletion(steps, { verdictPasses = () => true, maxTicks = 12 } = {}) {
    let obj = objective({ status: "planning", plan: steps });
    const missionViews = {};
    const delegations = [];
    let escalations = 0;
    let status = obj.status;
    let ticks = 0;

    while (!OBJECTIVE_TERMINAL.includes(status) && ticks < maxTicks) {
      ticks++;
      const d = decideNext({
        objective: { ...obj, status },
        snapshot: snapshot(),
        missionViews,
        ...NOBODY_WAS_ASKED,
      });
      status = d.status;
      escalations += d.decisions.filter((x) => x.type === "escalate").length;

      for (const del of d.decisions.filter((x) => x.type === "delegate")) {
        // Exactly what `manageObjective` does with the funnel's answer.
        const missionId = `m${del.step_order}-a${del.attempt}`;
        const step = d.plan.find((s) => s.order === del.step_order);
        step.mission_id = missionId;
        delegations.push({ step: del.step_order, attempt: del.attempt, mission_id: missionId });

        // A real worker runs it; an independent verifier grades it.
        const passed = verdictPasses(del.step_order, del.attempt);
        missionViews[missionId] = {
          mission: { id: missionId, status: passed ? "completed" : "failed" },
          verdict: { id: `v${delegations.length}`, passed, verifier: "cli://local", executor: "cli://claude-code" },
          steps: [],
        };
      }
      obj = { ...obj, plan: d.plan };
      if (d.decisions.some((x) => x.type === "report_outcome")) {
        obj = { ...obj, lastDecision: d };
      }
      obj.lastDecision = d;
    }
    return { status, ticks, delegations, escalations, plan: obj.plan, last: obj.lastDecision };
  }

  it("three steps become three missions in order, and the founder is never asked", () => {
    const run = runToCompletion([
      { order: 1, goal: "Write the failing test" },
      { order: 2, goal: "Fix the rounding" },
      { order: 3, goal: "Document the change" },
    ]);
    assert.equal(run.status, "achieved");
    assert.deepEqual(run.delegations.map((x) => x.step), [1, 2, 3]);
    assert.equal(run.escalations, 0, "the founder was asked something during a clean run");
    assert.ok(run.plan.every((s) => s.status === "verified"));
    // Four ticks for three steps: delegate 1 · close 1 + delegate 2 ·
    // close 2 + delegate 3 · close 3 + achieve. A manager that noticed a step
    // had finished and then waited for the NEXT cron before starting the one
    // after it would also reach `achieved` — in seven ticks, i.e. half an hour
    // of wall clock the founder pays for nothing. Closing and continuing is one
    // decision, and this is where that is stated as a number.
    assert.equal(run.ticks, 4, `a cron cycle was spent deciding nothing (${run.ticks} ticks for 3 steps)`);
  });

  it("a failure mid-plan is recovered by the manager and the plan still finishes itself", () => {
    // Step 2 fails once. RECOVERY_POLICY allows one retry before a human.
    let seen = 0;
    const run = runToCompletion([
      { order: 1, goal: "A" },
      { order: 2, goal: "B" },
      { order: 3, goal: "C" },
    ], { verdictPasses: (step) => (step === 2 && seen++ === 0 ? false : true) });

    assert.equal(run.status, "achieved");
    assert.equal(run.escalations, 0, "a routine failure became a founder question");
    const step2 = run.delegations.filter((x) => x.step === 2);
    assert.equal(step2.length, 2, "step 2 should have been delegated twice");
    assert.deepEqual(step2.map((x) => x.attempt), [1, 2]);
    // And it went ON afterwards — recovery that does not resume is not recovery.
    assert.ok(run.delegations.some((x) => x.step === 3));
  });

  it("the achieved outcome cites the missions that closed it, not a generated sentence", () => {
    const run = runToCompletion([
      { order: 1, goal: "A" },
      { order: 2, goal: "B" },
    ]);
    const report = run.last.decisions.find((x) => x.type === "report_outcome");
    assert.equal(report.outcome, "achieved");
    assert.equal(report.citations.length, 2);
    assert.deepEqual(report.citations.map((c) => c.step), [1, 2]);
    // Every citation names a mission row this manager actually created.
    const created = new Set(run.delegations.map((x) => x.mission_id));
    assert.ok(report.citations.every((c) => created.has(c.mission_id)), JSON.stringify(report.citations));
    // And the summary the founder reads names them too.
    for (const c of report.citations) assert.match(report.summary, new RegExp(c.mission_id));
  });

  it("a verdict this tick did not read is cited as null, never as a plausible id", () => {
    // Step 1 was verified on an earlier tick, so this tick reads no verdict for it.
    const d = decideNext({
      objective: objective({
        plan: [
          { order: 1, goal: "A", status: "verified", mission_id: "m-old" },
          { order: 2, goal: "B", status: "delegated", mission_id: "m2", attempts: 1 },
        ],
      }),
      snapshot: snapshot(),
      missionViews: { m2: verified("m2", "v2") },
      ...NOBODY_WAS_ASKED,
    });
    assert.equal(d.status, "achieved");
    const report = d.decisions.find((x) => x.type === "report_outcome");
    assert.deepEqual(
      report.citations,
      [
        { type: "plan_step", step: 1, mission_id: "m-old", verdict_id: null },
        { type: "plan_step", step: 2, mission_id: "m2", verdict_id: "v2" },
      ],
    );
  });
});

describe("continue — and the places it must NOT continue", () => {
  it("an unverified close stops the plan where it is; step 3 is not started", () => {
    const d = decideNext({
      objective: objective({
        plan: [
          { order: 1, goal: "A", status: "verified", mission_id: "m1" },
          { order: 2, goal: "B", status: "delegated", mission_id: "m2", attempts: 1 },
          { order: 3, goal: "C", status: "pending" },
        ],
      }),
      snapshot: snapshot(),
      missionViews: { m2: { mission: { id: "m2", status: "completed" }, verdict: null, steps: [] } },
      ...NOBODY_WAS_ASKED,
    });
    assert.equal(d.status, "blocked");
    assert.equal(d.blocked_reason, "unverified_close");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
    assert.equal(d.plan[2].status, "pending");
    // The work already verified is not thrown away by the block.
    assert.equal(d.plan[0].status, "verified");
  });

  it("with a question still open it neither continues nor asks a second time", () => {
    const d = decideNext({
      objective: objective({
        plan: [
          { order: 1, goal: "A", status: "verified", mission_id: "m1" },
          { order: 2, goal: "B", status: "escalated", mission_id: "m2", attempts: 2 },
          { order: 3, goal: "C", status: "pending" },
        ],
      }),
      snapshot: snapshot(),
      missionViews: { m2: { mission: { id: "m2", status: "failed" }, verdict: null, steps: [] } },
      openEscalations: [{ id: "ap-1", answered: false, mission_id: "m2", question: "Approve to try again?" }],
      answeredEscalations: [],
    });
    assert.equal(d.status, "blocked");
    assert.equal(d.decisions.length, 0, JSON.stringify(d.decisions));
    assert.equal(d.plan[2].status, "pending");
    assert.ok(d.observations.some((o) => o.kind === "awaiting_founder"));
  });

  it("a step the user stopped never becomes the next mission", () => {
    const d = decideNext({
      objective: objective({
        plan: [
          { order: 1, goal: "A", status: "verified", mission_id: "m1" },
          { order: 2, goal: "B", status: "escalated", mission_id: "m2", attempts: 2 },
          { order: 3, goal: "C", status: "pending" },
        ],
      }),
      snapshot: snapshot(),
      missionViews: { m2: { mission: { id: "m2", status: "failed" }, verdict: null, steps: [] } },
      openEscalations: [],
      answeredEscalations: [{ id: "ap-1", answered: true, answer: "deny", mission_id: "m2", question: "Approve to try again?" }],
    });
    assert.equal(d.status, "cancelled");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
    assert.equal(d.plan[2].status, "pending");
    assert.equal(d.plan[1].status, "abandoned");
  });

  it("a stopped objective is not managed again on the next tick", () => {
    const d = decideNext({
      objective: objective({
        status: "cancelled",
        plan: [{ order: 1, goal: "A", status: "abandoned" }, { order: 2, goal: "B", status: "pending" }],
      }),
      snapshot: snapshot(),
      ...NOBODY_WAS_ASKED,
    });
    assert.equal(d.status, "cancelled");
    assert.equal(d.decisions.length, 0);
  });

  it("continuing into an unstaffed department is NOT STAFFED, and the verified work survives it", () => {
    const d = decideNext({
      objective: objective({
        plan: [
          { order: 1, goal: "A", status: "delegated", mission_id: "m1", attempts: 1 },
          { order: 2, goal: "Reconcile the ledger", status: "pending", department_id: "finance" },
        ],
      }),
      snapshot: snapshot(),
      missionViews: { m1: verified("m1", "v1") },
      ...NOBODY_WAS_ASKED,
    });
    assert.equal(d.status, "blocked");
    assert.equal(d.blocked_reason, "not_staffed");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
    assert.equal(d.plan[0].status, "verified", "step 1's verified outcome was lost by the block");
    assert.match(d.decisions.find((x) => x.type === "escalate").question, /NOT STAFFED/);
  });

  it("continuation never outruns the recovery budget — it is per step, not per objective", () => {
    // Step 1 spent nothing; step 2 has already spent its whole budget.
    const d = decideNext({
      objective: objective({
        plan: [
          { order: 1, goal: "A", status: "verified", mission_id: "m1" },
          { order: 2, goal: "B", status: "delegated", mission_id: "m2", attempts: RECOVERY_POLICY.max_attempts_per_step },
        ],
      }),
      snapshot: snapshot(),
      missionViews: { m2: { mission: { id: "m2", status: "failed" }, verdict: null, steps: [] } },
      ...NOBODY_WAS_ASKED,
    });
    assert.equal(d.blocked_reason, "recovery_exhausted");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
  });
});

describe("continue — the manager's record of itself is honest too", () => {
  /**
   * `Plan.revisions` is the one thing the founder cannot reconstruct from
   * missions, so it is the one place a wrong word is not cosmetic. A plan that
   * ran cleanly must not read as a plan that recovered.
   */
  const stepAt = (over) => ({ order: 1, goal: "A", status: "pending", attempts: 0, reassignments: 0, mission_id: null, ...over });

  it("a first attempt is a delegation, never a retry", () => {
    const changes = planDelta(
      [stepAt({})],
      [stepAt({ status: "delegated", attempts: 1, mission_id: "m1" })],
    );
    assert.deepEqual(changes.map((c) => c.reason).sort(), ["delegate", "delegated"]);
    assert.ok(!changes.some((c) => c.reason === "retry"), JSON.stringify(changes));
  });

  it("a second attempt still is a retry — the word is not simply gone", () => {
    const changes = planDelta(
      [stepAt({ status: "pending", attempts: 1 })],
      [stepAt({ status: "delegated", attempts: 2, mission_id: "m2" })],
    );
    assert.ok(changes.some((c) => c.reason === "retry"), JSON.stringify(changes));
  });

  it("three clean steps produce three delegations and no retries at all", () => {
    const before = [1, 2, 3].map((n) => stepAt({ order: n, goal: `S${n}` }));
    const after = [1, 2, 3].map((n) => stepAt({
      order: n, goal: `S${n}`, status: "verified", attempts: 1, mission_id: `m${n}`,
    }));
    const reasons = planDelta(before, after).map((c) => c.reason);
    assert.equal(reasons.filter((r) => r === "delegate").length, 3);
    assert.equal(reasons.filter((r) => r === "retry").length, 0, JSON.stringify(reasons));
  });
});
