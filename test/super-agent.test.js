/**
 * The Super Agent's judgment, tested without a backend.
 *
 * Every case here is a founder-visible promise: it will not claim progress for a
 * plan that has not run, it will not accept "completed" as verification, it will
 * not invent an employee, it will recover the routine failures by itself, and it
 * will stop rather than duplicate a real effect.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  decideNext,
  escalationAnswerMeaning,
  missionOutcome,
  normalizePlan,
  observeStuckWorker,
  selectEmployee,
  stepDedupeKey,
  superAgentUri,
  RECOVERY_POLICY,
  SUPER_AGENT_SCHEMA,
} from "../base44/shared/super-agent.js";
import {
  loadAnsweredEscalations,
  loadOpenEscalations,
} from "../base44/shared/super-agent-tick.js";
import {
  buildJudgmentQueue,
  buildOrganizationMemory,
  OBJECTIVE_BLOCK_TITLES,
} from "../base44/shared/os-brief.js";
import { buildDepartments } from "../base44/shared/departments.js";
import { precedent } from "../base44/shared/twin.js";
import { CUSTOMER_OPS_SUPER_AGENT } from "../base44/shared/customer-ops-super-agent.js";
import {
  isFounderBlockingApproval,
  FOUNDER_BLOCKING_APPROVAL_KINDS,
} from "../base44/shared/founder-orchestrator.js";
import {
  collectOpenPaymentApprovals,
  FOUNDER_BLOCKING_KINDS_LOCAL,
} from "../base44/shared/os-load.js";

const ENGINEER = {
  id: "agent-1",
  display_name: "Claude",
  department_id: "engineering",
  executor_uri: "cli://claude-code",
  environment_id: "env-1",
  status: "active",
  hire_phase: "ready",
};

const SECOND_ENGINEER = {
  id: "agent-2",
  display_name: "Codex",
  department_id: "engineering",
  executor_uri: "cli://codex",
  environment_id: "env-2",
  status: "active",
  hire_phase: "ready",
};

const ONLINE_ENV = {
  id: "env-1",
  label: "macbook",
  status: "online",
  status_label: "Online",
};

function objective(over = {}) {
  return {
    id: "obj-1",
    workspace_id: "ws-1",
    department_id: "engineering",
    statement: "Ship the tax rounding fix",
    target: "npm test passes on main with the rounding case covered",
    status: "planning",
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

describe("plan", () => {
  it("an objective with no plan is one step, not zero and not invented extras", () => {
    const plan = normalizePlan(objective());
    assert.equal(plan.length, 1);
    assert.equal(plan[0].order, 1);
    assert.equal(plan[0].goal, "Ship the tax rounding fix");
    assert.equal(plan[0].status, "pending");
  });

  it("a founder-supplied plan keeps its order and gets a department", () => {
    const plan = normalizePlan(objective({
      plan: [
        { order: 2, goal: "Second" },
        { order: 1, goal: "First" },
      ],
    }));
    assert.deepEqual(plan.map((s) => s.goal), ["First", "Second"]);
    assert.deepEqual(plan.map((s) => s.order), [1, 2]);
    assert.equal(plan[0].department_id, "engineering");
  });

  it("the dedupe key is deterministic per objective, step and attempt", () => {
    assert.equal(stepDedupeKey("obj-1", 2, 3), "objective:obj-1:step:2:attempt:3");
    assert.notEqual(stepDedupeKey("obj-1", 2, 1), stepDedupeKey("obj-1", 2, 2));
  });

  it("the manager is named per department", () => {
    assert.equal(superAgentUri("engineering"), "super-agent://engineering");
    assert.equal(superAgentUri(null), "super-agent://company");
  });
});

describe("employee selection — real rows only", () => {
  it("picks the department's employee and names why", () => {
    const pick = selectEmployee({
      step: { department_id: "engineering" },
      objective: objective(),
      agents: [ENGINEER],
      environments: [ONLINE_ENV],
    });
    assert.equal(pick.ok, true);
    assert.equal(pick.agent.id, "agent-1");
    assert.match(pick.why, /Online/);
  });

  it("refuses an agent:// employee — the funnel could not route it", () => {
    const pick = selectEmployee({
      step: { department_id: "engineering" },
      objective: objective(),
      agents: [{ ...ENGINEER, executor_uri: "agent://worker" }],
      environments: [],
    });
    assert.equal(pick.ok, false);
    assert.equal(pick.reason, "not_staffed");
  });

  it("NOT STAFFED when the department is empty — never falls back to another department", () => {
    const pick = selectEmployee({
      step: { department_id: "finance" },
      objective: objective({ department_id: "finance" }),
      agents: [ENGINEER],
      environments: [ONLINE_ENV],
    });
    assert.equal(pick.ok, false);
    assert.match(pick.why, /NOT STAFFED/);
  });

  it("prefers an online Execution Worker over an offline one", () => {
    const pick = selectEmployee({
      step: { department_id: "engineering" },
      objective: objective(),
      agents: [SECOND_ENGINEER, ENGINEER],
      environments: [ONLINE_ENV, { id: "env-2", status: "offline", status_label: "Offline" }],
    });
    assert.equal(pick.agent.id, "agent-1");
  });
});

describe("outcome truth — only a verifier closes a step", () => {
  it("completed with no verdict and no snapshot is UNVERIFIED, not success", () => {
    const out = missionOutcome({ mission: { id: "m1", status: "completed" }, verdict: null, steps: [] });
    assert.equal(out.state, "UNVERIFIED");
  });

  it("an independent verdict passes it", () => {
    const out = missionOutcome({
      mission: { id: "m1", status: "completed" },
      verdict: { id: "v1", passed: true, verifier: "cli://local", executor: "cli://claude-code" },
      steps: [],
    });
    assert.equal(out.state, "VERIFIED");
    assert.ok(out.evidence.some((e) => e.type === "verdict"));
  });

  it("a verified runtime snapshot passes it", () => {
    const out = missionOutcome({
      mission: { id: "m1", status: "completed" },
      verdict: null,
      steps: [{ payload: { runtime_snapshot: { schema: "stwin.report.v1", verified: true } } }],
    });
    assert.equal(out.state, "VERIFIED");
  });

  it("a failing verdict fails it even when the mission says completed", () => {
    const out = missionOutcome({
      mission: { id: "m1", status: "completed" },
      verdict: { id: "v1", passed: false },
      steps: [],
    });
    assert.equal(out.state, "FAILED");
  });

  it("no mission row is UNKNOWN, never a guess", () => {
    assert.equal(missionOutcome({ mission: null }).state, "UNKNOWN");
  });
});

describe("decide — first tick", () => {
  it("an objective with no target is blocked and asks, it does not guess", () => {
    const d = decideNext({ objective: objective({ target: "" }), snapshot: snapshot() });
    assert.equal(d.schema, SUPER_AGENT_SCHEMA);
    assert.equal(d.status, "blocked");
    assert.equal(d.blocked_reason, "no_target");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
    assert.equal(d.decisions[0].type, "escalate");
    assert.equal(d.decisions[0].reason, "no_target");
  });

  it("delegates exactly one step, to a real employee, with a dedupe key", () => {
    const d = decideNext({ objective: objective(), snapshot: snapshot() });
    assert.equal(d.status, "executing");
    const del = d.decisions.filter((x) => x.type === "delegate");
    assert.equal(del.length, 1);
    assert.equal(del[0].agent_id, "agent-1");
    assert.equal(del[0].executor, "cli://claude-code");
    assert.equal(del[0].environment_id, "env-1");
    assert.equal(del[0].dedupe_key, "objective:obj-1:step:1:attempt:1");
    assert.equal(d.plan[0].status, "delegated");
    assert.equal(d.plan[0].attempts, 1);
  });

  it("with no employee it blocks NOT STAFFED and creates nothing", () => {
    const d = decideNext({ objective: objective(), snapshot: snapshot({ agents: [] }) });
    assert.equal(d.status, "blocked");
    assert.equal(d.blocked_reason, "not_staffed");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
  });

  it("with no linked machine it blocks before enqueuing work nobody could claim", () => {
    const d = decideNext({
      objective: objective(),
      snapshot: snapshot(),
      capabilities: { linked_machine: false },
    });
    assert.equal(d.status, "blocked");
    assert.equal(d.blocked_reason, "not_staffed");
    assert.match(d.decisions[0].question, /Execution Worker is linked/);
  });

  it("only one step is in flight at a time", () => {
    const d = decideNext({
      objective: objective({ plan: [{ order: 1, goal: "A" }, { order: 2, goal: "B" }] }),
      snapshot: snapshot(),
    });
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 1);
    assert.equal(d.plan[1].status, "pending");
  });
});

describe("decide — observing a delegated step", () => {
  const delegated = (over = {}) => objective({
    status: "executing",
    plan: [{
      order: 1,
      goal: "Ship the tax rounding fix",
      status: "delegated",
      mission_id: "m1",
      agent_id: "agent-1",
      attempts: 1,
      reassignments: 0,
      ...over,
    }],
  });

  it("a verified mission closes the step and the objective is achieved", () => {
    const d = decideNext({
      objective: delegated(),
      snapshot: snapshot(),
      missionViews: {
        m1: {
          mission: { id: "m1", status: "completed" },
          verdict: { id: "v1", passed: true, verifier: "cli://local", executor: "cli://claude-code" },
          steps: [],
        },
      },
    });
    assert.equal(d.status, "achieved");
    assert.equal(d.plan[0].status, "verified");
    assert.ok(d.evidence.some((e) => e.type === "verdict" && e.id === "v1"));
  });

  it("a completed mission with no verdict escalates instead of closing", () => {
    const d = decideNext({
      objective: delegated(),
      snapshot: snapshot(),
      missionViews: { m1: { mission: { id: "m1", status: "completed" }, verdict: null, steps: [] } },
    });
    assert.equal(d.status, "blocked");
    assert.equal(d.blocked_reason, "unverified_close");
    assert.notEqual(d.plan[0].status, "verified");
    assert.equal(d.decisions[0].risk, "high");
  });

  it("a failed mission is retried automatically, without asking", () => {
    const d = decideNext({
      objective: delegated(),
      snapshot: snapshot(),
      missionViews: { m1: { mission: { id: "m1", status: "failed", summary: "tests red" }, verdict: null, steps: [] } },
    });
    assert.equal(d.status, "executing");
    assert.equal(d.decisions.filter((x) => x.type === "escalate").length, 0);
    const del = d.decisions.find((x) => x.type === "delegate");
    assert.ok(del, "should re-delegate");
    assert.equal(del.attempt, 2);
    assert.equal(del.dedupe_key, "objective:obj-1:step:1:attempt:2");
  });

  it("a second failure exhausts recovery and escalates once", () => {
    const d = decideNext({
      objective: delegated({ attempts: RECOVERY_POLICY.max_attempts_per_step }),
      snapshot: snapshot(),
      missionViews: { m1: { mission: { id: "m1", status: "failed" }, verdict: null, steps: [] } },
    });
    assert.equal(d.status, "blocked");
    assert.equal(d.blocked_reason, "recovery_exhausted");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
  });

  it("a running mission is simply waited on — no busywork", () => {
    const d = decideNext({
      objective: delegated(),
      snapshot: snapshot(),
      missionViews: { m1: { mission: { id: "m1", status: "running" }, verdict: null, steps: [] } },
    });
    assert.equal(d.status, "executing");
    assert.equal(d.decisions.length, 0);
  });
});

describe("recovery — reading the ONE judgment queue", () => {
  const stuckSnapshot = (reason, agents = [ENGINEER, SECOND_ENGINEER]) => snapshot({
    agents,
    environments: [ONLINE_ENV, { id: "env-2", status: "online", status_label: "Online" }],
    judgment: {
      count: 1,
      items: [{
        kind: "stuck_worker",
        mission_id: "m1",
        title: "stuck",
        evidence: { stuck_reason: reason, machine_ui: "ready" },
      }],
    },
  });

  const inFlight = objective({
    status: "executing",
    plan: [{
      order: 1, goal: "Ship it", status: "delegated", mission_id: "m1",
      agent_id: "agent-1", attempts: 1, reassignments: 0,
    }],
  });

  it("unclaimed for too long reassigns to a different employee", () => {
    const d = decideNext({
      objective: inFlight,
      snapshot: stuckSnapshot("unclaimed"),
      missionViews: { m1: { mission: { id: "m1", status: "running" }, verdict: null, steps: [] } },
    });
    assert.equal(d.status, "executing");
    const del = d.decisions.find((x) => x.type === "delegate");
    assert.ok(del);
    assert.notEqual(del.agent_id, "agent-1");
    assert.equal(d.plan[0].reassignments, 1);
  });

  it("unclaimed with nobody else to try escalates NOT STAFFED", () => {
    const d = decideNext({
      objective: inFlight,
      snapshot: stuckSnapshot("unclaimed", [ENGINEER]),
      missionViews: { m1: { mission: { id: "m1", status: "running" }, verdict: null, steps: [] } },
    });
    assert.equal(d.status, "blocked");
    assert.equal(d.blocked_reason, "not_staffed");
  });

  it("an expired lease NEVER re-delegates — a dropped worker may still hold the worktree", () => {
    const d = decideNext({
      objective: inFlight,
      snapshot: stuckSnapshot("lease_expired"),
      missionViews: { m1: { mission: { id: "m1", status: "running" }, verdict: null, steps: [] } },
    });
    assert.equal(d.status, "blocked");
    assert.equal(d.blocked_reason, "lease_expired");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
    assert.equal(d.decisions[0].type, "escalate");
  });

  it("a worker asking for a decision goes to the founder, not to a retry", () => {
    const d = decideNext({
      objective: inFlight,
      snapshot: stuckSnapshot("decision_pending"),
      missionViews: { m1: { mission: { id: "m1", status: "running" }, verdict: null, steps: [] } },
    });
    assert.equal(d.blocked_reason, "worker_decision");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
  });

  it("tool_unavailable escalates as NOT STAFFED, never as a dropped lease", () => {
    const d = decideNext({
      objective: inFlight,
      snapshot: stuckSnapshot("tool_unavailable"),
      missionViews: { m1: { mission: { id: "m1", status: "running" }, verdict: null, steps: [] } },
    });
    assert.equal(d.status, "blocked");
    assert.equal(d.blocked_reason, "not_staffed");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
    const esc = d.decisions.find((x) => x.type === "escalate");
    assert.equal(esc?.reason, "not_staffed");
    assert.equal(esc?.cause, "tool_unavailable");
    assert.match(esc.question, /Connect that tool/i);
  });
});

describe("recovery — managed missions the judgment queue hides", () => {
  /**
   * `buildJudgmentQueue` skips missions a Super Agent is already managing so
   * the founder is not paged about a retry. The manager must still SEE them.
   * These cases pass an EMPTY judgment feed on purpose: if recovery only works
   * when the queue already named the stuck, the exemption would stall the plan.
   */
  const NOW = Date.parse("2026-08-12T12:00:00.000Z");
  const ago = (minutes) => new Date(NOW - minutes * 60 * 1000).toISOString();

  const managed = (over = {}) => objective({
    status: "executing",
    plan: [{
      order: 1, goal: "Ship it", status: "delegated", mission_id: "m1",
      agent_id: "agent-1", attempts: 1, reassignments: 0,
    }],
    ...over,
  });

  const emptyJudgment = () => snapshot({
    agents: [ENGINEER, SECOND_ENGINEER],
    environments: [
      { ...ONLINE_ENV, tools: ["cli://claude-code"] },
      { id: "env-2", status: "online", status_label: "Online", tools: ["cli://claude-code"] },
    ],
    judgment: { count: 0, items: [] },
  });

  const machineView = (missionOver = {}, steps = []) => ({
    mission: {
      id: "m1",
      status: "running",
      source: "cli",
      kind: "machine_queue",
      executor: "cli://claude-code",
      repo: "acme/billing",
      lease_holder: null,
      created_date: ago(45),
      ...missionOver,
    },
    verdict: null,
    steps,
  });

  it("unclaimed for too long reassigns even when Needs You is empty", () => {
    const d = decideNext({
      objective: managed(),
      snapshot: emptyJudgment(),
      missionViews: { m1: machineView() },
      now: NOW,
    });
    assert.equal(d.status, "executing");
    const del = d.decisions.find((x) => x.type === "delegate");
    assert.ok(del, "manager waited instead of recovering an unclaimed mission");
    assert.notEqual(del.agent_id, "agent-1");
    assert.equal(d.plan[0].reassignments, 1);
    assert.equal(d.decisions.filter((x) => x.type === "escalate").length, 0);
  });

  it("a Cursor pin with only Claude online escalates without a queue row", () => {
    const d = decideNext({
      objective: managed(),
      snapshot: emptyJudgment(),
      missionViews: { m1: machineView({ executor: "cli://cursor" }) },
      now: NOW,
    });
    assert.equal(d.blocked_reason, "not_staffed");
    const esc = d.decisions.find((x) => x.type === "escalate");
    assert.equal(esc?.reason, "not_staffed");
    assert.equal(esc?.cause, "tool_unavailable");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
  });

  it("a dropped worker with an old created_date is lease_expired, never reassigned as unclaimed", () => {
    const d = decideNext({
      objective: managed(),
      snapshot: emptyJudgment(),
      missionViews: {
        m1: machineView(
          { lease_holder: "claimdig:abc", leased_at: ago(20) },
          [{ title: "claimed", seq: 1 }],
        ),
      },
      now: NOW,
    });
    assert.equal(d.blocked_reason, "lease_expired");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
    assert.equal(d.decisions[0].type, "escalate");
  });

  it("observeStuckWorker names the same tokens the judgment queue uses", () => {
    const unclaimed = observeStuckWorker({
      mission: machineView().mission,
      steps: [],
      environments: emptyJudgment().environments,
      now: NOW,
    });
    assert.equal(unclaimed?.stuck_reason, "unclaimed");

    const tool = observeStuckWorker({
      mission: machineView({ executor: "cli://cursor" }).mission,
      steps: [],
      environments: emptyJudgment().environments,
      now: NOW,
    });
    assert.equal(tool?.stuck_reason, "tool_unavailable");

    const dropped = observeStuckWorker({
      mission: machineView({ lease_holder: "claimdig:abc", leased_at: ago(20) }).mission,
      steps: [{ title: "claimed", seq: 1 }],
      environments: emptyJudgment().environments,
      now: NOW,
    });
    assert.equal(dropped?.stuck_reason, "lease_expired");
  });
});

describe("escalation discipline", () => {
  it("an unanswered question stops the tick — it never asks twice", () => {
    const d = decideNext({
      objective: objective({ status: "blocked", blocked_reason: "not_staffed" }),
      snapshot: snapshot({ agents: [] }),
      openEscalations: [{ id: "ap-1", answered: false, question: "Hire someone?" }],
    });
    assert.equal(d.decisions.length, 0);
    assert.equal(d.status, "blocked");
  });

  it("a terminal objective is not managed at all", () => {
    for (const status of ["achieved", "failed", "cancelled"]) {
      const d = decideNext({ objective: objective({ status }), snapshot: snapshot() });
      assert.equal(d.decisions.length, 0, status);
      assert.equal(d.status, status);
    }
  });

  it("every escalation carries the policy line that produced it", () => {
    const d = decideNext({ objective: objective({ target: "" }), snapshot: snapshot() });
    assert.equal(d.decisions[0].policy, RECOVERY_POLICY.rules.no_target);
  });
});

describe("the one queue absorbs the management layer", () => {
  it("a judgment approval is founder-blocking; an operational one still is not", () => {
    assert.equal(isFounderBlockingApproval({ kind: "judgment", answered: false }), true);
    assert.equal(isFounderBlockingApproval({ kind: "payment", answered: false }), true);
    assert.equal(isFounderBlockingApproval({ kind: "operational", answered: false }), false);
    assert.equal(isFounderBlockingApproval({ kind: "judgment", answered: true }), false);
  });

  it("os-load's local copy of the blocking kinds has not drifted", () => {
    assert.deepEqual(
      [...FOUNDER_BLOCKING_KINDS_LOCAL].sort(),
      [...FOUNDER_BLOCKING_APPROVAL_KINDS].sort(),
    );
  });

  it("a Super Agent judgment approval reaches the judgment queue", () => {
    const q = buildJudgmentQueue({
      missions: [{ id: "m1", goal: "Ship it", status: "awaiting_approval" }],
      approvals: [{
        id: "ap-1", mission_id: "m1", answered: false, kind: "judgment",
        question: "Accept an unverified close?", risk: "high",
      }],
    });
    assert.equal(q.count, 1);
    assert.equal(q.primary.kind, "approval");
  });

  it("a blocked objective with no mission still enters the same queue", () => {
    const q = buildJudgmentQueue({
      missions: [],
      approvals: [],
      objectives: [{
        id: "obj-1", status: "blocked", blocked_reason: "not_staffed",
        statement: "Ship the tax rounding fix", department_id: "engineering", plan: [],
      }],
    });
    assert.equal(q.count, 1);
    assert.equal(q.primary.kind, "objective");
    assert.match(q.primary.title, /NOT STAFFED/);
    assert.equal(q.citations.blocked_objectives, 1);
  });

  it("an objective that is merely working is not an item", () => {
    const q = buildJudgmentQueue({
      missions: [],
      approvals: [],
      objectives: [{ id: "obj-1", status: "executing", statement: "Ship it" }],
    });
    assert.equal(q.count, 0);
  });

  it("the department invariant survives the new feed", () => {
    const judgment = buildJudgmentQueue({
      missions: [],
      approvals: [],
      objectives: [
        { id: "o1", status: "blocked", blocked_reason: "not_staffed", statement: "A", department_id: "engineering" },
        { id: "o2", status: "blocked", blocked_reason: "no_target", statement: "B", department_id: "not-a-department" },
      ],
    });
    const depts = buildDepartments({ missions: [], judgment });
    const sum = depts.departments.reduce((n, d) => n + d.needs_you, 0) + depts.unassigned.needs_you;
    assert.equal(sum, judgment.count);
    assert.equal(depts.departments.find((d) => d.id === "engineering").needs_you, 1);
    assert.equal(depts.unassigned.needs_you, 1);
  });

  it("a failed mission the manager is already retrying does not page the founder", () => {
    const mission = {
      id: "m1", status: "failed", source: "cli", kind: "machine_queue",
      created_date: new Date().toISOString(),
    };
    const unmanaged = buildJudgmentQueue({ missions: [mission], approvals: [] });
    assert.equal(unmanaged.citations.stuck_workers, 1, "baseline: it would normally show");

    const managed = buildJudgmentQueue({
      missions: [mission],
      approvals: [],
      objectives: [{ id: "o1", status: "executing", statement: "Ship it", plan_id: "p1" }],
      // The missions an objective produced live on its Plan row. The queue reads
      // them from there, so a plan it could not load can never silently become
      // "this objective spawned nothing".
      plans: [{ id: "p1", objective_id: "o1", steps: [], mission_ids: ["m1"] }],
    });
    assert.equal(managed.count, 0);
  });

  it("without the Plan row the shield is off — an unknown plan never hides a stuck worker", () => {
    const mission = {
      id: "m1", status: "failed", source: "cli", kind: "machine_queue",
      created_date: new Date().toISOString(),
    };
    const q = buildJudgmentQueue({
      missions: [mission],
      approvals: [],
      objectives: [{ id: "o1", status: "executing", statement: "Ship it", plan_id: "p1" }],
      plans: [],
    });
    assert.equal(q.citations.stuck_workers, 1, "fail towards showing the founder, never away from it");
  });

  it("…but a manager that has given up stops shielding it", () => {
    const mission = {
      id: "m1", status: "failed", source: "cli", kind: "machine_queue",
      created_date: new Date().toISOString(),
    };
    const q = buildJudgmentQueue({
      missions: [mission],
      approvals: [{
        id: "ap-1", mission_id: "m1", answered: false, kind: "judgment",
        question: "Recovery exhausted — change the approach or stop?", risk: "high",
      }],
      objectives: [{
        id: "o1", status: "blocked", blocked_reason: "recovery_exhausted",
        statement: "Ship it", plan_id: "p1", escalation_approval_id: "ap-1",
      }],
      plans: [{ id: "p1", objective_id: "o1", steps: [], mission_ids: ["m1"] }],
    });
    // Exactly one item: the question the user can answer. Not the approval AND the
    // stuck worker AND the objective — one problem is one row.
    assert.equal(q.count, 1, JSON.stringify(q.items.map((i) => i.kind)));
    assert.equal(q.primary.kind, "approval");
  });

  it("stuck workers carry a machine-readable reason, not just a sentence", () => {
    const now = Date.now();
    const q = buildJudgmentQueue({
      missions: [
        { id: "f1", status: "failed", source: "cli", kind: "machine_queue", created_date: new Date(now).toISOString() },
        {
          // `repo` because `unclaimed` means "a machine could take this and has
          // not". Without one no machine ever could, which is a different
          // finding with a different word — see
          // `a-mission-nobody-can-claim-does-not-say-ready.test.js`.
          id: "u1", status: "running", source: "cli", kind: "machine_queue",
          repo: "acme/billing",
          created_date: new Date(now - 45 * 60000).toISOString(),
        },
      ],
      approvals: [],
      stepsByMission: {},
    });
    const reasons = Object.fromEntries(q.items.map((i) => [i.mission_id, i.evidence.stuck_reason]));
    assert.equal(reasons.f1, "failed");
    assert.equal(reasons.u1, "unclaimed");
  });
});

/* ── the answer comes back ──────────────────────────────────────────────────── */

/**
 * The half of the escalation channel that was missing.
 *
 * Raising a `judgment` question was built; READING the reply was not. The tick
 * loaded only `answered: false` rows, so a founder could tap Approve on "this
 * mission closed with no verdict — what now?" and the manager, five minutes
 * later, would re-delegate the step exactly as if the user had never opened the app.
 * Approve and Deny produced identical behaviour. §22: an answered judgment is
 * how this company learns, and a decision nothing reads teaches nothing.
 */
describe("a founder's answer to an escalation is carried out", () => {
  const escalated = (over = {}) => objective({
    status: "blocked",
    blocked_reason: "unverified_close",
    escalation_approval_id: "ap-1",
    plan: [{
      order: 1,
      goal: "Ship the tax rounding fix",
      status: "escalated",
      mission_id: "m1",
      agent_id: "agent-1",
      attempts: 2,
      reassignments: 0,
      ...over,
    }],
  });

  const views = { m1: { mission: { id: "m1", status: "completed" }, verdict: null, steps: [] } };

  const answered = (answer, over = {}) => [{
    id: "ap-1",
    mission_id: "m1",
    objective_id: "obj-1",
    workspace_id: "ws-1",
    kind: "judgment",
    answered: true,
    answer,
    question: "Mission m1 closed as completed but produced no independent verdict.",
    ...over,
  }];

  it("approve resumes the step instead of being silently discarded", () => {
    const d = decideNext({
      objective: escalated(),
      snapshot: snapshot(),
      missionViews: views,
      answeredEscalations: answered("approve"),
      capabilities: { linked_machine: true },
    });
    assert.equal(d.status, "executing");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 1);
    assert.equal(d.decisions.filter((x) => x.type === "escalate").length, 0);
    assert.ok(d.observations.some((o) => o.kind === "founder_resumed"));
    assert.ok(d.evidence.some((e) => e.type === "approval" && e.id === "ap-1"));
  });

  it("deny stops the objective — it does not quietly retry the same work", () => {
    const d = decideNext({
      objective: escalated(),
      snapshot: snapshot(),
      missionViews: views,
      answeredEscalations: answered("deny"),
      capabilities: { linked_machine: true },
    });
    assert.equal(d.status, "cancelled");
    assert.equal(d.plan[0].status, "abandoned");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
    assert.equal(d.decisions.find((x) => x.type === "report_outcome")?.outcome, "cancelled");
  });

  it("approve and deny are not the same thing — the bug this closes", () => {
    const run = (a) => decideNext({
      objective: escalated(),
      snapshot: snapshot(),
      missionViews: views,
      answeredEscalations: answered(a),
      capabilities: { linked_machine: true },
    });
    assert.notEqual(run("approve").status, run("deny").status);
  });

  it("approving an unverified close never promotes a claim into a verification", () => {
    const d = decideNext({
      objective: escalated(),
      snapshot: snapshot(),
      missionViews: views,
      answeredEscalations: answered("approve"),
      capabilities: { linked_machine: true },
    });
    // The user approved re-running it. A tap is not a verifier (§19/§38), so the step
    // goes back to work and the objective is NOT achieved.
    assert.notEqual(d.plan[0].status, "verified");
    assert.notEqual(d.status, "achieved");
    // And the question the user was asked never offered "accept it as done".
    const asked = decideNext({
      objective: objective({
        status: "executing",
        plan: [{ order: 1, goal: "Ship it", status: "delegated", mission_id: "m1", agent_id: "agent-1", attempts: 1 }],
      }),
      snapshot: snapshot(),
      missionViews: views,
    }).decisions[0];
    assert.equal(asked.reason, "unverified_close");
    assert.doesNotMatch(asked.question, /accept it as done/i);
    assert.match(asked.question, /until a verdict exists/i);
  });

  it("one answer is spent once — a five-minute cron does not re-decide it", () => {
    const d = decideNext({
      objective: escalated({ answered_escalation_id: "ap-1" }),
      snapshot: snapshot(),
      missionViews: views,
      answeredEscalations: answered("deny"),
      capabilities: { linked_machine: true },
    });
    // The deny was already carried out on an earlier tick. Reading it again must
    // not cancel an objective a second time, nor resurrect one.
    assert.notEqual(d.status, "cancelled");
    assert.equal(d.plan[0].answered_escalation_id, "ap-1");
  });

  it("normalizePlan carries the spent-answer marker — it is not erased by the next tick", () => {
    const [step] = normalizePlan({
      statement: "Ship it",
      plan: [{ order: 1, goal: "Ship it", status: "escalated", answered_escalation_id: "ap-9" }],
    });
    assert.equal(step.answered_escalation_id, "ap-9");
  });

  it("an answer outside the vocabulary is not guessed at", () => {
    const d = decideNext({
      objective: escalated(),
      snapshot: snapshot(),
      missionViews: views,
      answeredEscalations: answered("maybe later"),
      capabilities: { linked_machine: true },
    });
    assert.equal(d.status, "blocked");
    assert.equal(d.blocked_reason, "answer_not_understood");
    assert.equal(d.decisions.length, 0, "and the user is not asked the same question twice");
    assert.equal(d.plan[0].answered_escalation_id, null, "nor is the answer consumed — the user can correct it");
  });

  it("the vocabulary is closed on both sides", () => {
    assert.equal(escalationAnswerMeaning("approve"), "proceed");
    assert.equal(escalationAnswerMeaning("DENY"), "stop");
    assert.equal(escalationAnswerMeaning(" Stop "), "stop");
    assert.equal(escalationAnswerMeaning("banana"), null);
    assert.equal(escalationAnswerMeaning(""), null);
    assert.equal(escalationAnswerMeaning(null), null);
  });

  it("an answer on ANOTHER mission does not unblock this step", () => {
    const d = decideNext({
      objective: escalated(),
      snapshot: snapshot(),
      missionViews: views,
      answeredEscalations: answered("approve", { id: "ap-9", mission_id: "m-other" }),
      capabilities: { linked_machine: true },
    });
    assert.equal(d.status, "blocked");
    assert.equal(d.plan[0].status, "escalated");
  });

  it("stopping it does not then page them about the mission the user stopped", () => {
    const mission = {
      id: "m1", status: "failed", source: "cli", kind: "machine_queue",
      created_date: new Date().toISOString(),
    };
    const queue = (status) => buildJudgmentQueue({
      missions: [mission],
      approvals: [{
        id: "ap-1", mission_id: "m1", kind: "judgment", answered: true, answer: "deny",
        question: "Approve to try again, or deny to stop this objective.",
      }],
      objectives: [{ id: "o1", status, statement: "Ship it", plan_id: "p1" }],
      plans: [{ id: "p1", objective_id: "o1", steps: [], mission_ids: ["m1"] }],
    });
    // The user answered "deny". One decision, already made — asking again about the
    // failed mission underneath it is the same question in another costume (§15).
    assert.equal(queue("cancelled").count, 0, JSON.stringify(queue("cancelled").items.map((i) => i.kind)));
    // But nobody decided these, so their missions still speak.
    assert.equal(queue("failed").citations.stuck_workers, 1);
    assert.equal(queue("achieved").citations.stuck_workers, 1);
  });

  it("an OPEN question still stops the tick, answered siblings or not", () => {
    const d = decideNext({
      objective: escalated(),
      snapshot: snapshot(),
      missionViews: views,
      openEscalations: [{ id: "ap-2", answered: false, question: "Still waiting on you" }],
      answeredEscalations: answered("approve"),
      capabilities: { linked_machine: true },
    });
    assert.equal(d.status, "blocked");
    assert.equal(d.decisions.length, 0);
    assert.equal(d.plan[0].answered_escalation_id, null);
  });
});

/* ── it cannot escalate its way out of deciding ─────────────────────────────── */

/**
 * THE GUARD, stated: a Super Agent does not choose to ask.
 *
 * It cannot invent a reason (`escalate` is a private closure reached from a
 * fixed set of call sites, and every decision carries the RECOVERY_POLICY line
 * that produced it); it must SPEND its recovery budget before a routine failure
 * is allowed to become a question; and it can never answer itself — `Approval`
 * is `update: false`, `functions/answer` is the only writer and it requires a
 * browser session. An answered escalation refreshes the budget rather than
 * granting a free pass, so asking again costs two more real attempts.
 */
describe("a Super Agent cannot manufacture a founder decision", () => {
  const delegated = (over = {}) => objective({
    status: "executing",
    plan: [{
      order: 1, goal: "Ship it", status: "delegated", mission_id: "m1",
      agent_id: "agent-1", attempts: 1, reassignments: 0, ...over,
    }],
  });
  const failedView = { m1: { mission: { id: "m1", status: "failed", summary: "tests red" }, verdict: null, steps: [] } };

  it("a routine failure must spend its budget before it may become a question", () => {
    const first = decideNext({ objective: delegated(), snapshot: snapshot(), missionViews: failedView });
    assert.equal(first.decisions.filter((x) => x.type === "escalate").length, 0);
    assert.equal(first.status, "executing");

    const spent = decideNext({
      objective: delegated({ attempts: RECOVERY_POLICY.max_attempts_per_step }),
      snapshot: snapshot(),
      missionViews: failedView,
    });
    assert.equal(spent.decisions.find((x) => x.type === "escalate")?.reason, "recovery_exhausted");
  });

  it("every reason it may raise is one the recovery policy wrote down", () => {
    const source = readFileSync(new URL("../base44/shared/super-agent.js", import.meta.url), "utf8");
    // `escalate({reason: "..."})` only — `blocked_reason` is a different field.
    const raised = [...source.matchAll(/[^_\w]reason:\s*"([a-z_]+)"/g)].map((m) => m[1]);
    assert.ok(raised.length >= 5, `expected several escalation reasons, saw ${raised.length}`);
    for (const reason of raised) {
      assert.ok(
        Object.hasOwn(RECOVERY_POLICY.rules, reason),
        `"${reason}" is escalated but no recovery policy rule explains it`,
      );
      // …and the founder reads a sentence, never the token.
      assert.equal(
        typeof OBJECTIVE_BLOCK_TITLES[reason], "string",
        `"${reason}" would reach the judgment queue as a raw token`,
      );
    }
  });

  it("a judgment escalation is NEVER auto-answered, however much precedent exists", () => {
    // The Twin's auto-answer lives in `advance/entry.js:raiseApproval`, which
    // creates worker questions and sets no `kind` — so it can only ever write
    // `operational`. A manager that could answer its own escalation would be a
    // worker and a governor at once (§19).
    const tick = readFileSync(new URL("../base44/shared/super-agent-tick.js", import.meta.url), "utf8");
    const at = tick.indexOf("Approval.create(");
    assert.ok(at > 0, "the escalation is still created here");
    const create = tick.slice(at, tick.indexOf("}).catch", at));
    assert.match(create, /kind:\s*"judgment"/);
    assert.match(create, /answered:\s*false/, "an escalation is always born unanswered");
    assert.doesNotMatch(create, /answered_by/, "the manager must not write an answer of any kind");
    assert.doesNotMatch(create, /twin_confidence/, "nor attach a confidence it did not earn");
    assert.doesNotMatch(tick, /precedent\(|twinProfile\(/, "nor consult precedent to skip asking");

    const advance = readFileSync(new URL("../base44/functions/advance/entry.js", import.meta.url), "utf8");
    const raise = advance.slice(advance.indexOf("async function raiseApproval"));
    assert.match(raise, /answered_by: "twin"/, "the auto-answer path is here");
    assert.doesNotMatch(
      raise.slice(0, raise.indexOf("if (known.confident)")),
      /kind:/,
      "and it creates no kind, so it can never auto-answer a payment or judgment row",
    );

    // Precedent, however unanimous, does not make a judgment row answered.
    const history = Array.from({ length: 9 }, (_, i) => ({
      id: `old-${i}`, answered: true, answered_by: "human", answer: "approve",
      question: "Mission abc1234 closed as completed but produced no independent verdict.",
    }));
    const known = precedent(history[0].question, history);
    assert.equal(known.confident, true, "the Twin is certain…");
    const q = buildJudgmentQueue({
      missions: [{ id: "m1", goal: "Ship it" }],
      approvals: [
        ...history,
        {
          id: "ap-1", mission_id: "m1", answered: false, kind: "judgment", risk: "high",
          question: "Mission def5678 closed as completed but produced no independent verdict.",
        },
      ],
    });
    assert.equal(q.count, 1, "…and it still reaches the founder");
    assert.equal(q.primary.approval_id, "ap-1");
    assert.equal(q.primary.twin.confident, true, "the precedent is SHOWN, never applied");
    assert.equal(q.primary.twin.answer, "approve");
  });
});

/* ── one tenant, one queue ──────────────────────────────────────────────────── */

describe("an escalation in workspace A is invisible in workspace B", () => {
  const store = (rows) => ({
    entities: { Approval: { filter: async () => rows } },
  });
  const row = (over = {}) => ({
    id: "ap-a", objective_id: "obj-1", workspace_id: "ws-A", kind: "judgment",
    mission_id: "m1", question: "Retry or stop?", answered: true, answer: "approve", ...over,
  });

  it("the manager in B reads none of A's answered escalations", async () => {
    const leaky = store([row(), row({ id: "ap-b", workspace_id: "ws-B" })]);
    const inA = await loadAnsweredEscalations(leaky, { id: "obj-1" }, { id: "ws-A" });
    const inB = await loadAnsweredEscalations(leaky, { id: "obj-1" }, { id: "ws-B" });
    assert.deepEqual(inA.map((a) => a.id), ["ap-a"]);
    assert.deepEqual(inB.map((a) => a.id), ["ap-b"]);
  });

  it("nor any of A's open ones — a foreign question cannot stall B's tick", async () => {
    const leaky = store([row({ answered: false, answer: undefined })]);
    assert.equal((await loadOpenEscalations(leaky, { id: "obj-1" }, { id: "ws-B" })).length, 0);
    assert.equal((await loadOpenEscalations(leaky, { id: "obj-1" }, { id: "ws-A" })).length, 1);
  });

  it("a worker's own operational question is not the manager's answered escalation", async () => {
    const mixed = store([row({ id: "ap-op", kind: "operational" }), row()]);
    const seen = await loadAnsweredEscalations(mixed, { id: "obj-1" }, { id: "ws-A" });
    assert.deepEqual(seen.map((a) => a.id), ["ap-a"]);
  });

  it("nor an answered escalation belonging to another objective in the same tenant", async () => {
    const mixed = store([row({ id: "ap-other", objective_id: "obj-2" }), row()]);
    const seen = await loadAnsweredEscalations(mixed, { id: "obj-1" }, { id: "ws-A" });
    assert.deepEqual(seen.map((a) => a.id), ["ap-a"]);
  });

  it("and B's OS snapshot never loads A's open judgment gate", async () => {
    const sr = {
      entities: {
        Approval: {
          filter: async (where) => (where?.workspace_id === "ws-B"
            ? []
            : [{ id: "ap-a", workspace_id: "ws-A", kind: "judgment", answered: false, mission_id: "m1", question: "Retry or stop?" }]),
        },
        Mission: { get: async () => ({ id: "m1", workspace_id: "ws-A" }) },
      },
    };
    const inB = await collectOpenPaymentApprovals(sr, { workspaceId: "ws-B", memberEmails: ["dana@acme.test"] });
    assert.deepEqual(inB.approvals, []);
  });
});

/* ── the first Super Agent uses the one channel ─────────────────────────────── */

describe("the Customer Operations Super Agent escalates through the same door", () => {
  it("its escalation is one approval row, named to it, in the one queue", () => {
    const q = buildJudgmentQueue({
      missions: [{ id: "m1", goal: "[CS-0001] The export button does nothing", status: "failed" }],
      approvals: [{
        id: "ap-1",
        mission_id: "m1",
        objective_id: "obj-cs",
        kind: "judgment",
        raised_by: CUSTOMER_OPS_SUPER_AGENT,
        answered: false,
        risk: "high",
        question: "Step 1 of \"Resolve CS-0001\" failed 2 times. Approve to try again, or deny to stop this objective.",
      }],
      objectives: [{
        id: "obj-cs", status: "blocked", blocked_reason: "recovery_exhausted",
        statement: "Resolve CS-0001", escalation_approval_id: "ap-1",
        owner_super_agent: CUSTOMER_OPS_SUPER_AGENT, plan_id: "p1",
      }],
      plans: [{ id: "p1", objective_id: "obj-cs", steps: [], mission_ids: ["m1"] }],
    });

    // One problem, one row — not the approval AND the objective AND the mission.
    assert.equal(q.count, 1, JSON.stringify(q.items.map((i) => i.kind)));
    const [item] = q.items;
    assert.equal(item.kind, "approval");
    // Same shape as every other feed: twin precedent, evidence, citations.
    assert.equal(item.twin.confident, false);
    assert.equal(item.twin.agreed, 0);
    assert.ok(item.evidence, "an escalation carries evidence, never a summary");
    assert.deepEqual(item.citations, [
      { type: "approval", id: "ap-1" },
      { type: "mission", id: "m1" },
    ]);
  });

  it("and customer-ops-super-agent.js still contains no queue of its own", () => {
    const co = readFileSync(new URL("../base44/shared/customer-ops-super-agent.js", import.meta.url), "utf8");
    assert.doesNotMatch(co, /Approval\s*\.\s*create/, "it escalates through the objective, not a second channel");
    assert.doesNotMatch(co, /needs_you|needs_founder_count/, "and adds no parallel count");
  });
});

/* ── the invariant survives the third kind ──────────────────────────────────── */

describe("the departments invariant holds with a judgment approval present", () => {
  const missions = [
    { id: "m1", executor: "cli://claude-code", status: "failed", goal: "Ship it" },
    { id: "m2", executor: "agent://banking", status: "awaiting_approval", goal: "Pay the invoice" },
    { id: "m3", executor: "who://knows", status: "awaiting_approval", goal: "Unmapped" },
  ];

  it("every kind lands in exactly one bucket, and the sum is the count", () => {
    const judgment = buildJudgmentQueue({
      missions,
      approvals: [
        { id: "ap-j", mission_id: "m1", kind: "judgment", answered: false, question: "Retry or stop?", risk: "high" },
        { id: "ap-p", mission_id: "m2", kind: "payment", answered: false, question: "Pay $4,000?" },
        { id: "ap-o", mission_id: "m1", kind: "operational", answered: false, question: "Delete 12 files?" },
        { id: "ap-u", mission_id: "m3", kind: "judgment", answered: false, question: "Unmapped executor?" },
      ],
      objectives: [{ id: "o1", status: "blocked", blocked_reason: "not_staffed", statement: "A", department_id: "engineering" }],
    });

    assert.equal(judgment.citations.pending_approvals, 3, "the operational one is still not here");
    const depts = buildDepartments({ missions, judgment });
    const sum = depts.departments.reduce((n, d) => n + d.needs_you, 0) + depts.unassigned.needs_you;
    assert.equal(sum, judgment.count);
    assert.equal(depts.unassigned.needs_you, 1, "the unmapped executor's judgment is not silently dropped");
  });

  it("and no item is counted in two buckets", () => {
    const judgment = buildJudgmentQueue({
      missions,
      approvals: [{ id: "ap-j", mission_id: "m1", kind: "judgment", answered: false, question: "Retry or stop?" }],
    });
    const seen = [
      ...judgment.items.map((i) => i.id),
      ...new Set(),
    ];
    const ids = [
      ...buildDepartments({ missions, judgment }).departments.flatMap((d) => d.judgment_item_ids),
      ...buildDepartments({ missions, judgment }).unassigned.judgment_item_ids,
    ];
    assert.equal(new Set(ids).size, ids.length, "one item, one bucket");
    assert.deepEqual([...ids].sort(), [...seen].sort());
  });
});

/* ── answering feeds precedent ──────────────────────────────────────────────── */

describe("an answered judgment becomes company memory", () => {
  /* The rollup header ("your company remembers how it decides") is a count of
   * the fold, not a precedent in it. These cases are about the precedents. */
  const patterns = (memories) => memories.filter((m) => m.type !== "Organization");

  const escalations = (n, answer) => Array.from({ length: n }, (_, i) => ({
    id: `ap-${i}`,
    mission_id: `m${i}`,
    kind: "judgment",
    raised_by: "super-agent://engineering",
    answered: true,
    answered_by: "human",
    answer,
    answered_at: new Date(Date.now() - i * 1000).toISOString(),
    question: `Step 1 of "Ship it" failed 2 times. Last error: exit ${i}. `
      + "Approve to try again with a fresh recovery budget, or deny to stop this objective.",
  }));

  it("the Twin folds it like any other decision — it is not a second history", () => {
    const memories = patterns(buildOrganizationMemory(escalations(3, "approve")));
    assert.ok(memories.length >= 1, JSON.stringify(memories));
    assert.ok(memories.some((m) => m.confident), JSON.stringify(memories));
  });

  it("its citations are the real questions, never a generated summary (§38)", () => {
    const rows = escalations(3, "approve");
    const cited = patterns(buildOrganizationMemory(rows)).flatMap((m) => m.citations.map((c) => c.question));
    assert.ok(cited.length > 0);
    for (const q of cited) {
      assert.ok(rows.some((r) => r.question === q), `"${q}" is not one of the questions actually asked`);
    }
  });

  it("answering both ways keeps it theirs — it never becomes an automatic yes", () => {
    const split = [
      ...escalations(2, "approve"),
      ...escalations(2, "deny").map((r, i) => ({ ...r, id: `d-${i}` })),
    ];
    const memories = patterns(buildOrganizationMemory(split));
    assert.ok(memories.length >= 1);
    for (const m of memories) assert.equal(m.confident, false);
  });

  it("an unanswered escalation teaches nothing", () => {
    const open = escalations(3, "approve").map((r) => ({ ...r, answered: false, answered_by: undefined }));
    assert.deepEqual(buildOrganizationMemory(open), []);
  });
});
