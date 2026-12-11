/**
 * D1.6 / Session E — Memory consumed on continue.
 *
 * THE-COMPANY.md §22: the company accumulates precedents, and memory must
 * retain provenance. Generated text does not become company truth.
 *
 * WHAT WAS WRONG. `precedent()` already folds the founder's answers, and the
 * runtime already auto-answers operational questions from that fold. The
 * manager's continue path — verified step N, delegate step N+1, nobody asked —
 * never called it. Company memory sat on a screen. Continuing past a class of
 * work the founder had already decided was indistinguishable from having no
 * memory at all.
 *
 * The distinguishing observable is the DELEGATION itself, not a display
 * string: with a confident fold the next step's goal cites the real questions
 * it learned from; without one it does not invent an answer, a decider, or a
 * "COMPANY PRECEDENT" lesson. Judgment escalations stay unanswered — Twin is
 * consulted to brief the continue, never to skip asking.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decideNext, citePrecedent } from "../base44/shared/super-agent.js";
import { precedent } from "../base44/shared/twin.js";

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

/** The question the next step will actually run — a real product string. */
const NEXT_GOAL = "Delete 40 generated files under src/gen?";

function objective() {
  return {
    id: "obj-1",
    workspace_id: "ws-1",
    department_id: "engineering",
    statement: "Ship the tax rounding fix",
    target: "npm test passes on main with the rounding case covered",
    status: "executing",
    plan: [
      { order: 1, goal: "Write the failing test", status: "delegated", mission_id: "m1", agent_id: "agent-1", attempts: 1 },
      { order: 2, goal: NEXT_GOAL, status: "pending" },
    ],
  };
}

function snapshot() {
  return {
    agents: [ENGINEER],
    environments: [ONLINE_ENV],
    missions: [],
    judgment: { count: 0, items: [] },
  };
}

const verified = {
  mission: { id: "m1", status: "completed" },
  verdict: { id: "v1", passed: true, verifier: "cli://local", executor: "cli://claude-code" },
  steps: [],
};

const NOBODY_WAS_ASKED = { openEscalations: [], answeredEscalations: [] };

const ANSWERED_AT = "2026-08-04T09:15:00.000Z";

function humanApproval(n, over = {}) {
  return {
    id: `ap-${n}`,
    mission_id: `m-old-${n}`,
    owner_email: "founder@example.com",
    question: `Delete ${n * 7} generated files under src/gen?`,
    answered: true,
    answered_by: "human",
    answered_by_email: "teammate@example.com",
    answered_at: new Date(Date.parse(ANSWERED_AT) + n * 60_000).toISOString(),
    answer: "approve",
    ...over,
  };
}

function continueNext(approvalHistory) {
  return decideNext({
    objective: objective(),
    snapshot: snapshot(),
    missionViews: { m1: verified },
    approvalHistory,
    ...NOBODY_WAS_ASKED,
  });
}

describe("continue with Twin precedent present cites it, and the goal changes", () => {
  const history = [1, 2, 3].map((n) => humanApproval(n));
  const d = continueNext(history);
  const del = d.decisions.find((x) => x.type === "delegate");
  const known = precedent(NEXT_GOAL, history);

  it("the continue still happens — Twin does not become a second dispatcher", () => {
    assert.equal(d.plan[0].status, "verified");
    assert.equal(d.status, "executing");
    assert.equal(d.decisions.filter((x) => x.type === "escalate").length, 0);
    assert.ok(del);
    assert.equal(del.step_order, 2);
  });

  it("Twin is confident from the rows that were actually handed in", () => {
    assert.equal(known.confident, true);
    assert.equal(del.precedent.consulted, true);
    assert.equal(del.precedent.confident, true);
    assert.equal(del.precedent.answer, "approve");
    assert.equal(del.precedent.agreed, 3);
    assert.equal(del.precedent.opposed, 0);
  });

  it("the delegated goal cites the real questions, not a generated summary", () => {
    assert.match(del.goal, /COMPANY PRECEDENT/);
    assert.match(del.goal, /you answered "approve" the last 3 times/);
    for (const row of history) {
      assert.ok(del.goal.includes(row.question), `missing ${row.question}`);
      assert.ok(del.precedent.examples.includes(row.question));
    }
  });

  it("provenance points at the LAST human row, and not at the mission owner", () => {
    assert.equal(del.precedent.source.approval_id, "ap-3");
    assert.equal(del.precedent.source.decided_by, "teammate@example.com");
    assert.equal(del.precedent.source.formed_at, history[2].answered_at);
    assert.equal(del.precedent.source.decided_by === "founder@example.com", false);
    const cite = d.evidence.find((e) => e.type === "approval" && e.id === "ap-3");
    assert.ok(cite, "the continue did not cite the Approval it folded");
  });

  it("the observation names the fold, so a caller that ignores the decision field still sees it", () => {
    const obs = d.observations.find((o) => o.kind === "precedent");
    assert.equal(obs?.confident, true);
    assert.equal(obs?.detail, known.reason);
  });
});

describe("continue without precedent does not fabricate", () => {
  it("empty history: no answer, no decider, no invented lesson on the goal", () => {
    const d = continueNext([]);
    const del = d.decisions.find((x) => x.type === "delegate");
    assert.ok(del);
    assert.equal(del.precedent.consulted, true);
    assert.equal(del.precedent.confident, false);
    assert.equal(del.precedent.answer, null);
    assert.equal(del.precedent.agreed, 0);
    assert.equal(del.precedent.examples.length, 0);
    assert.equal(del.precedent.reason, "no precedent");
    assert.equal(del.precedent.source, null);
    assert.equal(del.goal.includes("COMPANY PRECEDENT"), false);
    assert.equal(del.goal.includes("approve"), false);
    assert.equal(d.evidence.some((e) => e.type === "approval"), false);
  });

  it("unrelated history is not inherited by a different question", () => {
    const other = [1, 2, 3].map((n) => humanApproval(n, {
      question: `Deploy commit 9f3c1ab${n} to production?`,
    }));
    const d = continueNext(other);
    const del = d.decisions.find((x) => x.type === "delegate");
    assert.equal(del.precedent.confident, false);
    assert.equal(del.precedent.answer, null);
    assert.equal(del.precedent.reason, "no precedent");
    assert.equal(del.goal.includes("COMPANY PRECEDENT"), false);
    assert.equal(del.goal.includes("Deploy commit"), false);
  });

  it("Twin-written answers do not teach — one automatic yes cannot compound", () => {
    const twins = [1, 2, 3].map((n) => humanApproval(n, { answered_by: "twin" }));
    const d = continueNext(twins);
    const del = d.decisions.find((x) => x.type === "delegate");
    assert.equal(del.precedent.confident, false);
    assert.equal(del.precedent.answer, null);
    assert.equal(del.goal.includes("COMPANY PRECEDENT"), false);
  });

  it("a historical row without an answerer does not promote the mission owner", () => {
    const cited = citePrecedent(NEXT_GOAL, [1, 2, 3].map((n) => humanApproval(n, {
      answered_by_email: undefined,
    })));
    assert.equal(cited.confident, true);
    assert.equal(cited.source.decided_by, null);
    assert.equal(cited.source.approval_id, "ap-3");
  });

  it("one or two prior answers are shown as not enough, never as a decision", () => {
    const d = continueNext([humanApproval(1), humanApproval(2)]);
    const del = d.decisions.find((x) => x.type === "delegate");
    assert.equal(del.precedent.confident, false);
    assert.equal(del.precedent.agreed, 2);
    assert.match(del.precedent.reason, /not enough yet/);
    assert.equal(del.goal.includes("COMPANY PRECEDENT"), false);
  });
});

describe("the tick reads the approvals it already loaded, and does not auto-answer", () => {
  const tick = readFileSync(new URL("../base44/shared/super-agent-tick.js", import.meta.url), "utf8");
  const agent = readFileSync(new URL("../base44/shared/super-agent.js", import.meta.url), "utf8");

  it("manageObjective hands the OS-load approvals to decideNext", () => {
    assert.match(tick, /approvalHistory:\s*Array\.isArray\(osData\.approvals\)/);
    assert.doesNotMatch(tick, /precedent\(|twinProfile\(/);
  });

  it("decideNext is the one that calls precedent — the continue, not the display", () => {
    assert.match(agent, /citePrecedent\(step\.goal, approvalHistory\)/);
    assert.match(agent, /from "\.\/twin\.js"/);
  });

  it("a confident fold is copied onto the signed ledger, not rewritten as an answer", () => {
    assert.match(tick, /precedent: decision\.precedent \|\| null/);
    const at = tick.indexOf("Approval.create(");
    const create = tick.slice(at, tick.indexOf("}).catch", at));
    assert.match(create, /answered:\s*false/);
    assert.doesNotMatch(create, /answered_by/);
  });
});
