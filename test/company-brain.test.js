/**
 * THE COMPANY BRAIN — the intelligence layer, tested for the two things that
 * make it either an asset or a liability.
 *
 * The addendum that produced this layer says the distinction in one line: *do
 * not build a smarter agent, build the intelligence layer of the company.* The
 * difference is observable, and every test below is one of the two halves.
 *
 *   HALF ONE — IT KNOWS WHAT IT KNOWS. Every belief cites the row it came from,
 *   every claim declares what SORT of claim it is, and the constructor refuses
 *   to build knowledge with no provenance. A Brain is the easiest place in a
 *   system to manufacture confident nonsense, because its output is sentences
 *   and sentences all look equally true.
 *
 *   HALF TWO — IT KNOWS WHEN NOT TO ACT. Four of its five decisions are forms
 *   of not acting. A layer that decides "proceed" every five minutes because a
 *   cron fired is not autonomous, it is uncontrolled — and it would be
 *   indistinguishable from this one on any test that only checks the happy path.
 *
 * So the shape of nearly every test here is a PAIR: the same company, one field
 * different, and the two decisions must differ. A single-sided assertion would
 * pass against a function that returns a constant.
 *
 * The final test in this file is the one the addendum names as the acceptance
 * criterion, and it lives in its own file:
 * `the-brain-does-not-launch-an-agent-on-a-direction.test.js`.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  belief,
  readCompanyModel,
  deliberate,
  decisionSummary,
  prioritizeObjectives,
  identifyBottleneck,
  classifyFailure,
  founderAttentionMetric,
  learningsFrom,
  carryForwardContext,
  rankBeliefs,
  foldNearDuplicates,
  CARRY_FORWARD_BANDS,
  CARRY_FORWARD_BELIEF_KINDS,
  CARRY_FORWARD_BUDGET_CHARS,
  challenge,
  brainView,
  whatChanged,
  planOrBlock,
  BRAIN_DECISIONS,
  BRAIN_DECISION_VALUES,
  ACTING_DECISIONS,
  FAILURE_CLASSES,
  FAILURE_CLASS_POLICY,
  KNOWLEDGE_KINDS,
  DERIVED_KINDS,
  PERSISTED_KINDS,
  BOTTLENECK_ORDER,
  CHALLENGE_QUESTIONS,
  BRAIN_RANK,
} from "../base44/shared/company-brain.js";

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

/** A workspace that can actually execute: a machine is linked. */
const LINKED = { id: "ws-1", owner_email: "founder@example.com", cli_token_hash: "hash", acl_epoch: 0 };
/** The same company with no machine. One field different, everything else equal. */
const UNLINKED = { ...LINKED, cli_token_hash: null };

function objective(over = {}) {
  return {
    id: "obj-1",
    workspace_id: "ws-1",
    department_id: "engineering",
    statement: "Ship the tax rounding fix",
    target: "npm test passes on main with the rounding case covered",
    status: "executing",
    plan: [],
    ...over,
  };
}

function snapshot(over = {}) {
  return {
    agents: [ENGINEER],
    environments: [ONLINE_ENV],
    missions: [],
    memory: [],
    judgment: { count: 0, items: [] },
    objectives: [],
    ...over,
  };
}

const modelFor = (snap, ws = LINKED, opts = {}) =>
  readCompanyModel({ snapshot: snap, workspace: ws, ...opts });

/* ── half one: it knows what it knows ──────────────────────────────────────── */

describe("knowledge is typed and cited, or it is not knowledge", () => {
  it("refuses to build a belief with no citation", () => {
    // The guard is a throw rather than a dropped value on purpose: a dropped
    // belief is invisible, and the edit this catches is exactly the one that
    // would turn the layer into a generator of plausible sentences.
    assert.throws(
      () => belief("fact", "the company is doing well", []),
      /not knowledge/,
    );
    assert.throws(
      () => belief("fact", "the company is doing well", null),
      /not knowledge/,
    );
    // And a cited one is fine — otherwise the test above would pass against a
    // constructor that refuses everything.
    assert.equal(belief("fact", "x", [{ type: "objective", id: "o1" }]).kind, "fact");
  });

  it("refuses a kind that is not in the vocabulary", () => {
    assert.throws(() => belief("vibe", "x", [{ type: "objective", id: "o1" }]), /unknown knowledge kind/);
  });

  it("every belief the model produces carries at least one citation", () => {
    const model = modelFor(snapshot({ objectives: [objective()] }));
    assert.ok(model.beliefs.length > 0, "the model produced no beliefs at all");
    for (const b of model.beliefs) {
      assert.ok(
        Array.isArray(b.citations) && b.citations.length > 0,
        `uncited ${b.kind}: ${b.statement}`,
      );
      assert.ok(KNOWLEDGE_KINDS.includes(b.kind), `unknown kind ${b.kind}`);
    }
  });

  it("the derived kinds and the persisted kinds partition the vocabulary", () => {
    // The anti-parallel-system rule, asserted rather than described. A kind that
    // is in neither list would be one nobody decided how to store; a kind in
    // both would be a truth kept in two places, which is the drift every entity
    // description in this repository warns about.
    assert.deepEqual(
      [...DERIVED_KINDS, ...PERSISTED_KINDS].sort(),
      [...KNOWLEDGE_KINDS].sort(),
    );
    for (const k of DERIVED_KINDS) {
      assert.ok(!PERSISTED_KINDS.includes(k), `${k} is both derived and persisted`);
    }
  });

  it("a persisted belief is carried through with its own provenance, not re-derived", () => {
    const stored = {
      id: "bel-1",
      kind: "learning",
      statement: "Retrying a wrong_strategy failure spends money for the same result.",
      standing: "evidenced",
      citations: [{ type: "failure_class", id: "wrong_strategy" }],
      observed_at: "2026-08-01T00:00:00.000Z",
    };
    const model = modelFor(snapshot(), LINKED, { persisted: [stored] });
    const carried = model.by_kind.learning.find((b) => b.statement === stored.statement);
    assert.ok(carried, "a stored learning was dropped by the model");
    assert.deepEqual(carried.citations, stored.citations);
    assert.equal(carried.observed_at, stored.observed_at);
  });

  it("NOT STAFFED and staffed produce different facts about the same company", () => {
    const staffed = modelFor(snapshot());
    const bare = modelFor(snapshot({ agents: [] }));
    assert.match(
      staffed.by_kind.fact.map((b) => b.statement).join(" "),
      /1 AI Employee\(s\) are hired/,
    );
    assert.match(
      bare.by_kind.fact.map((b) => b.statement).join(" "),
      /NOT STAFFED/,
    );
  });

  it("an objective with no target is recorded as an UNCERTAINTY, not as a failure", () => {
    // The founder did nothing wrong by stating a direction. Calling it a failure
    // would be the system blaming them for the fact that it cannot measure it.
    const model = modelFor(snapshot({ objectives: [objective({ target: null, status: "planning" })] }));
    assert.equal(model.by_kind.uncertainty.length, 1);
    assert.equal(model.by_kind.failure.length, 0);
    assert.deepEqual(model.by_kind.uncertainty[0].citations, [
      { type: "objective", id: "obj-1", field: "target" },
    ]);
  });
});

describe("what changed is read from rows, and absence of a comparison is not stability", () => {
  const model = modelFor(snapshot({
    objectives: [objective({ status: "achieved", closed_at: "2026-08-10T12:00:00.000Z" })],
  }));

  it("with no comparison point it says so instead of saying nothing changed", () => {
    const r = whatChanged({ model });
    assert.equal(r.known, false);
    assert.deepEqual(r.changes, []);
    assert.match(r.why, /not the same as nothing having changed/);
  });

  it("with one, it names the row that moved", () => {
    const r = whatChanged({ model, since: "2026-08-10T00:00:00.000Z" });
    assert.equal(r.known, true);
    assert.equal(r.changes.length, 1);
    assert.equal(r.changes[0].kind, "objective_closed");
    assert.deepEqual(r.changes[0].citations, [{ type: "objective", id: "obj-1" }]);
  });

  it("and a window that excludes the change reports none", () => {
    const r = whatChanged({ model, since: "2026-08-10T18:00:00.000Z" });
    assert.equal(r.known, true);
    assert.deepEqual(r.changes, []);
  });
});

/* ── half two: it knows when not to act ────────────────────────────────────── */

describe("the decision vocabulary is closed, and mostly not acting", () => {
  it("exactly one of the five decisions hands work onward", () => {
    assert.equal(ACTING_DECISIONS.length, 1);
    assert.equal(ACTING_DECISIONS[0], BRAIN_DECISIONS.PROCEED);
    assert.equal(BRAIN_DECISION_VALUES.length, 5);
  });

  it("a runnable objective proceeds", () => {
    const snap = snapshot({ objectives: [objective()] });
    const d = deliberate({ objective: objective(), model: modelFor(snap) });
    assert.equal(d.decision, BRAIN_DECISIONS.PROCEED);
  });

  it("the SAME objective in a company with no linked machine waits instead", () => {
    // One field different: `cli_token_hash`. A mission created here could never
    // be claimed, so creating it would buy the founder a stuck worker in thirty
    // minutes instead of telling them about the missing machine now.
    const snap = snapshot({ objectives: [objective()] });
    const d = deliberate({ objective: objective(), model: modelFor(snap, UNLINKED) });
    assert.equal(d.decision, BRAIN_DECISIONS.WAIT_EXTERNAL);
    assert.match(d.why, /could never be claimed/);
    assert.ok(d.citations.some((c) => c.type === "workspace" && c.field === "cli_token_hash"));
  });

  it("the SAME objective with nobody hired needs the founder instead", () => {
    const snap = snapshot({ agents: [], objectives: [objective()] });
    const d = deliberate({ objective: objective(), model: modelFor(snap) });
    assert.equal(d.decision, BRAIN_DECISIONS.FOUNDER_JUDGMENT);
    assert.match(d.why, /NOT STAFFED/);
  });

  it("a terminal objective is NO ACTION REQUIRED — a successful tick, not a null one", () => {
    for (const status of ["achieved", "failed", "cancelled"]) {
      const o = objective({ status });
      const d = deliberate({ objective: o, model: modelFor(snapshot({ objectives: [o] })) });
      assert.equal(d.decision, BRAIN_DECISIONS.NO_ACTION, status);
    }
  });
});

describe("it does not blindly retry — the failure taxonomy decides", () => {
  const failedTwice = {
    m1: {
      mission: { id: "m1", status: "failed", summary: "the same assertion failed again" },
      verdict: { id: "v1", passed: false, verifier: "cli://local", executor: "cli://claude-code" },
      steps: [],
    },
  };
  const planWith = (attempts) => ({
    id: "plan-1",
    objective_id: "obj-1",
    mission_ids: ["m1"],
    steps: [{ order: 1, goal: "fix it", status: "delegated", mission_id: "m1", attempts }],
  });

  it("one failed run is TEMPORARY and may be retried", () => {
    const f = classifyFailure({ missionView: failedTwice.m1, attempts: 1 });
    assert.equal(f.class, FAILURE_CLASSES.TEMPORARY);
    assert.equal(f.retry_is_safe, true);
    const d = deliberate({
      objective: objective(),
      model: modelFor(snapshot({ objectives: [objective()] })),
      planRow: planWith(1),
      missionViews: failedTwice,
    });
    assert.equal(d.decision, BRAIN_DECISIONS.PROCEED);
  });

  it("the same failure with the recovery budget spent is WRONG STRATEGY and is withheld", () => {
    // The distinguishing observable: identical mission, identical verdict, one
    // number different. A layer that treated all failure as one thing would
    // return PROCEED both times.
    const f = classifyFailure({ missionView: failedTwice.m1, attempts: 2 });
    assert.equal(f.class, FAILURE_CLASSES.WRONG_STRATEGY);
    assert.equal(f.retry_is_safe, false);
    const d = deliberate({
      objective: objective(),
      model: modelFor(snapshot({ objectives: [objective()] })),
      planRow: planWith(2),
      missionViews: failedTwice,
    });
    assert.equal(d.decision, BRAIN_DECISIONS.INSUFFICIENT_EVIDENCE);
    assert.match(d.why, /wrong_strategy/);
  });

  it("every class states whether a retry is safe, and only one says yes", () => {
    const safe = Object.entries(FAILURE_CLASS_POLICY).filter(([, p]) => p.retry_is_safe);
    assert.deepEqual(safe.map(([k]) => k), [FAILURE_CLASSES.TEMPORARY]);
    for (const klass of Object.values(FAILURE_CLASSES)) {
      assert.ok(FAILURE_CLASS_POLICY[klass], `${klass} has no policy`);
      assert.ok(["os", "brain", "founder"].includes(FAILURE_CLASS_POLICY[klass].owner));
    }
  });

  it("an unrecognised reason is UNKNOWN, and unknown never authorises a retry", () => {
    const f = classifyFailure({ blockedReason: "something_nobody_defined" });
    assert.equal(f.unknown, true);
    assert.equal(f.class, null);
    assert.equal(f.retry_is_safe, false);
  });

  it("a mission that merely completed is UNVERIFIED and belongs to a human", () => {
    const f = classifyFailure({
      missionView: { mission: { id: "m9", status: "completed" }, verdict: null, steps: [] },
    });
    assert.equal(f.class, FAILURE_CLASSES.HUMAN_JUDGMENT);
    assert.equal(f.retry_is_safe, false);
  });
});

describe("the Brain never strands the founder's answer", () => {
  /* THE BUG THIS PREVENTS, found by the e2e harness while building this layer.
   *
   * The Super Agent's tick is the ONLY thing that reads an answered escalation
   * (`applyAnsweredEscalation`). An earlier version of the Brain withheld
   * objectives it had classified `wrong_strategy` — which is precisely what a
   * `recovery_exhausted` block is — so the manager never ran, never raised the
   * `approve`/`deny` Approval, and the founder was left with a block the user could
   * look at and not act on.
   *
   * The correction: a blocked objective goes FIRST. It costs nothing (its tick
   * creates no mission) and it is the only thing that turns their decision into an
   * effect. */
  it("an objective the Super Agent blocked is sent to the front of the queue", () => {
    for (const reason of ["recovery_exhausted", "unverified_close", "not_staffed", "no_target", "lease_expired"]) {
      const o = objective({ status: "blocked", blocked_reason: reason });
      const model = modelFor(snapshot({ objectives: [o] }));
      const d = deliberate({ objective: o, model });
      assert.equal(d.decision, BRAIN_DECISIONS.PROCEED, `${reason} was deferred`);
      assert.match(d.why, /this goes first/);

      const p = prioritizeObjectives({ objectives: [o], model });
      assert.equal(p.ranked[0].rank, BRAIN_RANK.APPLIES_A_DECISION, reason);
      assert.deepEqual(p.deferred, [], `${reason} was deferred`);
    }
  });

  it("a blocked objective outranks a merely runnable one", () => {
    const waiting = objective({ id: "obj-waiting", status: "blocked", blocked_reason: "recovery_exhausted" });
    const running = objective({ id: "obj-running" });
    const model = modelFor(snapshot({ objectives: [running, waiting] }));
    // Input order puts the runnable one first; the ordering must move it.
    const p = prioritizeObjectives({ objectives: [running, waiting], model });
    assert.deepEqual(p.order, ["obj-waiting", "obj-running"]);
  });
});

describe("the bottleneck is read from rows, in a fixed order, or it is unknown", () => {
  it("no machine outranks everything else", () => {
    const b = identifyBottleneck(modelFor(snapshot({ agents: [], objectives: [] }), UNLINKED));
    assert.equal(b.bottleneck, "no_execution_capacity");
    // And the others are still reported, so the user is not shown one cause as if it
    // were the only one.
    assert.ok(b.also.includes("not_staffed"));
    assert.ok(b.also.includes("no_direction"));
  });

  it("a company that can execute and has no objective is limited by direction", () => {
    const b = identifyBottleneck(modelFor(snapshot({ objectives: [] })));
    assert.equal(b.bottleneck, "no_direction");
  });

  it("a healthy busy company names none — and says that is not proof there is none", () => {
    const b = identifyBottleneck(modelFor(snapshot({ objectives: [objective()] })));
    assert.equal(b.known, false);
    assert.equal(b.bottleneck, null);
    assert.match(b.why, /not proof there is none/);
  });

  it("the order is declared, so two ticks over one company agree", () => {
    const snap = snapshot({ agents: [], objectives: [] });
    const a = identifyBottleneck(modelFor(snap, UNLINKED));
    const b = identifyBottleneck(modelFor(snap, UNLINKED));
    assert.equal(a.bottleneck, b.bottleneck);
    assert.deepEqual(a.also, b.also);
    for (const name of [a.bottleneck, ...a.also]) {
      assert.ok(BOTTLENECK_ORDER.includes(name), `${name} is not in the declared order`);
    }
  });
});

describe("founder attention per successful objective refuses to be invented", () => {
  const approvals = [
    { id: "a1", answered: true, answered_by: "human" },
    { id: "a2", answered: true, answered_by: "twin" },
    { id: "a3", answered: false },
  ];

  it("with nothing achieved there is no ratio, and it says so rather than printing 0", () => {
    const m = founderAttentionMetric({ approvals, objectives: [objective({ status: "executing" })] });
    assert.equal(m.known, false);
    assert.equal(m.value, null);
    assert.equal(m.founder_decisions, 1);
    assert.equal(m.objectives_achieved, 0);
  });

  it("with one achieved it is a count of rows — and the Twin's answers are not theirs", () => {
    const m = founderAttentionMetric({ approvals, objectives: [objective({ status: "achieved" })] });
    assert.equal(m.known, true);
    assert.equal(m.value, 1);
    assert.equal(m.founder_decisions, 1, "a Twin-answered approval was counted as founder attention");
  });
});

describe("the self-challenge is fixed, and it is allowed to come back unknown", () => {
  const model = modelFor(snapshot({ objectives: [objective()] }));
  const d = deliberate({ objective: objective(), model });

  it("all seven questions are asked, every time", () => {
    assert.deepEqual(d.challenges.map((c) => c.question).sort(), [...CHALLENGE_QUESTIONS].sort());
  });

  it("verdicts are from the closed set, and at least one is unknown on a company with no history", () => {
    for (const c of d.challenges) {
      assert.ok(["held", "broken", "unknown"].includes(c.verdict), c.verdict);
    }
    assert.ok(
      d.challenges.some((c) => c.verdict === "unknown"),
      "every challenge held — a self-critique that always passes is decoration",
    );
  });

  it("a broken challenge does NOT overturn the decision — it is reported instead", () => {
    // A Brain that silently overturns itself on its own critique is reasoning in
    // a loop nobody can audit.
    const broken = d.challenges.filter((c) => c.verdict === "broken");
    assert.equal(d.decision, BRAIN_DECISIONS.PROCEED);
    const summary = decisionSummary(d);
    assert.equal(summary.weakest_points.length, broken.length);
  });

  it("the summary shows the decision, the evidence and the uncertainty — never the working", () => {
    const summary = decisionSummary(d);
    assert.equal(summary.decision, d.decision);
    assert.equal(summary.acting, true);
    // The private half is absent by construction: `options` and `context` are
    // the intermediate reasoning, and narrated reasoning reads as insight
    // whether or not any occurred.
    assert.equal(summary.options, undefined);
    assert.equal(summary.context, undefined);
    assert.equal(summary.challenges, undefined);
    assert.ok(Array.isArray(summary.unknowns));
    assert.ok(Array.isArray(summary.citations));
  });
});

describe("prioritising orders the queue and removes nothing", () => {
  const runnable = objective({ id: "obj-run" });
  const unstaffedDept = objective({ id: "obj-sales", department_id: "sales" });

  it("a deferred objective is ordered last but is still in the order", () => {
    // THE LIMIT OF THIS LAYER'S AUTHORITY, asserted rather than described. The
    // Brain cannot remove work: under the manager's per-tick cap this deferral
    // has teeth, and over it, none.
    const snap = snapshot({ objectives: [unstaffedDept, runnable] });
    const p = prioritizeObjectives({ objectives: [unstaffedDept, runnable], model: modelFor(snap) });
    assert.deepEqual(p.order, ["obj-run", "obj-sales"]);
    assert.equal(p.order.length, 2, "an objective disappeared from the order");
    assert.deepEqual(p.deferred.map((w) => w.objective_id), ["obj-sales"]);
    assert.equal(p.deferred[0].decision, BRAIN_DECISIONS.FOUNDER_JUDGMENT);
    // The deferred one carries the whole reason, not just a flag.
    assert.ok(p.deferred[0].summary.why);
    assert.ok(p.deferred[0].summary.recovery);
  });

  it("the order is stable — two passes over one company produce one queue", () => {
    const objectives = [runnable, unstaffedDept, objective({ id: "obj-two" })];
    const snap = snapshot({ objectives });
    const a = prioritizeObjectives({ objectives, model: modelFor(snap) });
    const b = prioritizeObjectives({ objectives, model: modelFor(snap) });
    assert.deepEqual(a.order, b.order);
    // Equal ranks keep their input order, so nothing reshuffles between ticks.
    assert.deepEqual(a.order, ["obj-run", "obj-two", "obj-sales"]);
  });

  it("one deliberation per objective, always — including the ones it ordered first", () => {
    const snap = snapshot({ objectives: [runnable, unstaffedDept] });
    const p = prioritizeObjectives({ objectives: [runnable, unstaffedDept], model: modelFor(snap) });
    assert.equal(p.deliberations.length, 2);
    for (const d of p.deliberations) {
      assert.ok(BRAIN_DECISION_VALUES.includes(d.decision));
      assert.ok(d.verification, "a decision with no stated verification");
    }
  });
});

describe("organizational learning folds evidence, never claims", () => {
  it("an achieved objective with a verdict becomes a learning", () => {
    const o = objective({
      status: "achieved",
      evidence: [{ type: "verdict", id: "v1", mission_id: "m1" }],
    });
    const out = learningsFrom({
      objective: o,
      planRow: { steps: [{ order: 1, status: "verified", done_when: "npm-test", mission_id: "m1" }] },
    });
    const learning = out.find((b) => b.kind === "learning");
    assert.ok(learning, "a verified outcome taught the company nothing");
    assert.ok(learning.citations.some((c) => c.type === "verdict" && c.id === "v1"));
  });

  it("an achieved objective with NO verdict teaches nothing — a claim is not evidence", () => {
    const o = objective({ status: "achieved", evidence: [{ type: "mission", id: "m1" }] });
    const out = learningsFrom({ objective: o, planRow: { steps: [] } });
    assert.deepEqual(out.filter((b) => b.kind === "learning"), []);
  });

  it("a classified failure becomes both a failure row and a lesson about its class", () => {
    const o = objective({ status: "blocked", blocked_reason: "recovery_exhausted" });
    const out = learningsFrom({ objective: o });
    assert.ok(out.some((b) => b.kind === "failure"));
    const lesson = out.find((b) => b.kind === "learning");
    assert.ok(lesson, "an unsafe-to-retry failure taught nothing");
    assert.match(lesson.statement, /retrying it is not recovery/i);
  });

  it("a merely temporary failure is NOT folded into a lesson — that would fill memory with flakes", () => {
    const out = learningsFrom({
      objective: objective(),
      planRow: { steps: [{ order: 1, mission_id: "m1", attempts: 1 }] },
      missionViews: { m1: { mission: { id: "m1", status: "failed" }, verdict: null, steps: [] } },
    });
    assert.ok(out.some((b) => b.kind === "failure"), "the failure itself was not recorded");
    assert.deepEqual(out.filter((b) => b.kind === "learning"), []);
  });
});

describe("company context survives the worker", () => {
  /* The state at the moment of a re-delegation, exactly as the manager produces
   * it: `retryOrEscalate` has already nulled the step's `mission_id`, while the
   * PLAN still records the mission that failed. `manageObjective` closes over
   * the pre-decision plan for that reason — the history has to survive the reset
   * that makes room for the next attempt. */
  const planRow = {
    mission_ids: ["m1"],
    steps: [{ order: 1, mission_id: "m1", attempts: 2 }],
  };
  const stepBeingRedelegated = {
    order: 1,
    mission_id: null,
    attempts: 2,
    last_error: "the rounding case still fails",
  };
  const views = {
    m1: {
      mission: { id: "m1", status: "failed", summary: "same assertion" },
      verdict: { id: "v1", passed: false },
      steps: [],
    },
  };

  it("a first attempt carries nothing — no 'previous attempts: none' header", () => {
    const text = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: objective(),
    });
    assert.equal(text, "");
  });

  it("a retry carries the prior mission, its outcome and the classified failure", () => {
    const text = carryForwardContext({
      step: stepBeingRedelegated,
      planRow,
      missionViews: views,
      objective: objective(),
    });
    assert.match(text, /m1/);
    assert.match(text, /FAILED/);
    assert.match(text, /wrong_strategy/);
    assert.match(text, /the rounding case still fails/);
    // It says what it is: rows, not advice. A worker told "you should try X"
    // by a layer that has never read the code is being given a guess.
    assert.match(text, /rows from this company's/);
  });

  it("standing Beliefs ride the wire even on a first attempt", () => {
    const text = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: objective(),
      beliefs: [
        { kind: "failure", standing: "evidenced", statement: "Rounding edge cases failed as wrong_strategy" },
        { kind: "learning", standing: "evidenced", statement: "When work fails as wrong_strategy, retrying is not recovery" },
        { kind: "policy", standing: "contradicted", statement: "Should not ride — contradicted" },
        // asserted, unrelated to this objective: held back by the relevance floor
        { kind: "assumption", standing: "asserted", statement: "Unrelated quarterly logistics guess" },
      ],
    });
    assert.match(text, /Company Beliefs that still stand/);
    assert.match(text, /wrong_strategy/);
    assert.match(text, /\[learning\]/);
    assert.doesNotMatch(text, /Should not ride/);
    assert.doesNotMatch(text, /Unrelated quarterly/);
    assert.doesNotMatch(text, /not your first contact/);
  });
});

/**
 * SELECTION, not construction. These hold the rules that decide WHICH rows
 * reach a worker — the part that was `.slice(0, 5)` over a recency-sorted array
 * and therefore had no rules at all.
 */
describe("carry-forward selection — priority, budget, dedupe, determinism", () => {
  const OBJ = () => objective({ id: "obj-1", statement: "Ship the tax rounding fix", target: "npm test passes" });

  /** n beliefs of one kind, distinct and irrelevant to the objective. */
  const filler = (kind, n, tag = "z") =>
    Array.from({ length: n }, (_, i) => ({
      kind,
      standing: "evidenced",
      statement: `${tag}${i} unrelated ${kind} about quarterly logistics paperwork`,
      created_date: `2026-08-${String(10 + i).padStart(2, "0")}T00:00:00Z`,
    }));

  it("a constraint outranks newer learnings instead of falling off a slice", () => {
    /* THE BUG THIS PINS. With `.slice(0, 5)` over `-created_date`, five newer
     * learnings buried the one rule the company operates by, and the worker
     * was never told about it. */
    const policy = {
      kind: "policy", standing: "evidenced",
      statement: "Never deploy on a Friday without a named owner",
      created_date: "2026-08-01T00:00:00Z", // the OLDEST row here
    };
    const text = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: OBJ(),
      beliefs: [...filler("learning", 8), policy],
    });
    assert.match(text, /Never deploy on a Friday/);
    assert.match(text, /\[policy\]/);
  });

  it("bands order the block: constraints before failures before learnings", () => {
    const text = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: OBJ(),
      beliefs: [
        { kind: "learning", standing: "evidenced", statement: "LEARNINGROW about rounding" },
        { kind: "failure", standing: "evidenced", statement: "FAILUREROW about rounding" },
        { kind: "policy", standing: "evidenced", statement: "POLICYROW about rounding" },
      ],
    });
    assert.ok(text.indexOf("POLICYROW") < text.indexOf("FAILUREROW"), "policy must precede failure");
    assert.ok(text.indexOf("FAILUREROW") < text.indexOf("LEARNINGROW"), "failure must precede learning");
  });

  it("relevance beats recency — the objective's own row rides over newer strangers", () => {
    const ranked = rankBeliefs(
      [
        { kind: "learning", standing: "evidenced", statement: "newest but unrelated", created_date: "2026-08-20T00:00:00Z" },
        { kind: "learning", standing: "evidenced", statement: "older, same objective", objective_id: "obj-1", created_date: "2026-08-01T00:00:00Z" },
      ],
      { objective: OBJ() },
    );
    assert.equal(ranked[0].statement, "older, same objective");
  });

  it("term overlap ranks an on-topic row above an off-topic one of the same age", () => {
    const ranked = rankBeliefs(
      [
        { kind: "learning", standing: "evidenced", statement: "quarterly logistics paperwork", created_date: "2026-08-05T00:00:00Z" },
        { kind: "learning", standing: "evidenced", statement: "rounding breaks the tax total", created_date: "2026-08-05T00:00:00Z" },
      ],
      { objective: OBJ() },
    );
    assert.equal(ranked[0].statement, "rounding breaks the tax total");
  });

  it("respects the budget and says how much it left out", () => {
    const text = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: OBJ(),
      beliefs: filler("learning", 30),
      budgetChars: 900,
    });
    assert.match(text, /lower-priority lines omitted/);
    assert.match(text, /900-character context budget/);
  });

  it("never prints a block larger than the budget it claims", () => {
    /* THE MEASURED DEFECT. A block announcing "omitted to stay within the
     * 4000-character context budget" was itself 4371 characters: the header,
     * label, notice and footer were printed outside the accounting. A budget
     * that excludes its own output is not a budget — and the number was shown
     * to the founder as if it were. */
    for (const budgetChars of [700, 1200, 2000, 4000]) {
      const text = carryForwardContext({
        step: { order: 1, mission_id: null, last_error: "something broke in the rounding path" },
        planRow: { mission_ids: [], steps: [] },
        objective: OBJ(),
        beliefs: filler("learning", 40),
        budgetChars,
      });
      assert.ok(text.length <= budgetChars,
        `block was ${text.length} chars against a stated budget of ${budgetChars}`);
    }
  });

  it("folds restatements of one fact and says how many sessions recorded it", () => {
    /* Real data: six sessions on this machine independently recorded that shell
     * commands are gated and wait for a human. Unfolded, that was half the
     * context block. */
    const restatements = [
      "Bash commands are intercepted by the pre-tool hook as shell.run effects and queued for human approval, so any shell command stalls an unattended run until a human acts.",
      "Under stwin governance, shell commands classify as shell.run and are queued for human approval, so unattended agents cannot run builds or tests.",
      "Under the stwin hook, git commands and general shell run as shell.run effects queued for human decision, so unattended Bash workflows stall until a human approves.",
    ].map((statement, i) => ({
      kind: "learning", standing: "asserted", objective_id: "obj-1", statement,
      created_date: `2026-08-1${i}T00:00:00Z`,
    }));
    const text = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: objective({ id: "obj-1", statement: "Run the fleet proof unattended", target: "streams commit" }),
      beliefs: restatements,
    });
    const lines = text.split("\n").filter((l) => l.startsWith("  · ["));
    assert.equal(lines.length, 1, "three restatements of one fact must ride once");
    assert.match(text, /recorded in 3 sessions/);
  });

  it("does not fold two statements whose numbers differ", () => {
    /* The fold's hard constraint: "3 tests fail" and "300 tests fail" are the
     * same sentence and different knowledge. */
    const text = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: OBJ(),
      beliefs: [
        { kind: "failure", standing: "evidenced", objective_id: "obj-1", statement: "3 rounding tests fail on the invoice totals path" },
        { kind: "failure", standing: "evidenced", objective_id: "obj-1", statement: "300 rounding tests fail on the invoice totals path" },
      ],
    });
    const lines = text.split("\n").filter((l) => l.startsWith("  · ["));
    assert.equal(lines.length, 2);
    assert.doesNotMatch(text, /recorded in 2 sessions/);
  });

  it("a tight budget still never drops a constraint or a do-not-repeat", () => {
    /* THE REQUIREMENT: critical bands are admitted before the budget is
     * consulted. A worker starved of context is recoverable; a worker that
     * violates a rule it was never shown is not. */
    const text = carryForwardContext({
      step: { order: 1, mission_id: null, last_error: "BLOCKERROW segfault in the rounding path" },
      planRow: { mission_ids: [], steps: [] },
      objective: OBJ(),
      beliefs: [
        { kind: "policy", standing: "evidenced", statement: "CONSTRAINTROW never deploy on a Friday" },
        { kind: "failure", standing: "evidenced", statement: "DONOTREPEATROW the v1 API cannot round" },
        ...filler("learning", 40),
      ],
      budgetChars: 0, // nothing non-critical may fit
    });
    assert.match(text, /CONSTRAINTROW/);
    assert.match(text, /DONOTREPEATROW/);
    assert.match(text, /BLOCKERROW/);
    assert.doesNotMatch(text, /unrelated learning/);
    assert.match(text, /Nothing critical was dropped/);
  });

  it("suppresses duplicates, keeping the higher band's copy", () => {
    const same = "The v1 API cannot round half-cents";
    const text = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: OBJ(),
      beliefs: [
        { kind: "learning", standing: "evidenced", statement: same },
        { kind: "policy", standing: "evidenced", statement: `${same}.` },   // trailing stop only
        { kind: "failure", standing: "evidenced", statement: same.toUpperCase() }, // case only
      ],
    });
    const hits = text.toLowerCase().split(same.toLowerCase()).length - 1;
    assert.equal(hits, 1, "the same statement must ride exactly once");
    assert.match(text, /\[policy\]/, "the highest band keeps the copy");
  });

  it("does not fold two statements that differ only in a number", () => {
    /* Guards against reusing `patternOf` here: "3 tests fail" and "300 tests
     * fail" are not the same knowledge. */
    const text = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: OBJ(),
      beliefs: [
        { kind: "failure", standing: "evidenced", statement: "3 rounding tests fail" },
        { kind: "failure", standing: "evidenced", statement: "300 rounding tests fail" },
      ],
    });
    assert.match(text, /3 rounding tests fail/);
    assert.match(text, /300 rounding tests fail/);
  });

  it("is deterministic — same rows in, same block out, byte for byte", () => {
    const args = () => ({
      step: { order: 1, mission_id: null, last_error: "the rounding case still fails" },
      planRow: { mission_ids: ["m1"], steps: [] },
      missionViews: { m1: { mission: { id: "m1", status: "failed" }, verdict: { id: "v1", passed: false }, steps: [] } },
      objective: OBJ(),
      beliefs: [
        { kind: "learning", standing: "evidenced", statement: "tie A", created_date: "2026-08-05T00:00:00Z" },
        { kind: "learning", standing: "evidenced", statement: "tie B", created_date: "2026-08-05T00:00:00Z" },
        { kind: "policy", standing: "evidenced", statement: "a rule" },
      ],
    });
    const a = carryForwardContext(args());
    const b = carryForwardContext(args());
    assert.equal(a, b);
    // and the tie is broken by a total order, not by input order
    const flipped = args();
    flipped.beliefs = [flipped.beliefs[1], flipped.beliefs[0], flipped.beliefs[2]];
    assert.equal(carryForwardContext(flipped), a);
  });

  it("an asserted belief is marked as unverified, never rendered as settled", () => {
    /* The fact/inference boundary at the last seam before the text leaves the
     * company. This is what makes session-extracted rows safe to admit later. */
    const text = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: OBJ(),
      beliefs: [
        { kind: "failure", standing: "asserted", statement: "ASSERTEDROW the rounding fix retry path is wrong" },
        { kind: "failure", standing: "evidenced", statement: "EVIDENCEDROW the v1 API cannot round" },
      ],
    });
    assert.match(text, /ASSERTEDROW/);
    assert.match(text, /asserted, not verified/);
    // the evidenced row carries no such marker
    const evidencedLine = text.split("\n").find((l) => l.includes("EVIDENCEDROW"));
    assert.doesNotMatch(evidencedLine, /asserted/);
  });

  it("an asserted belief rides only where it is relevant; an evidenced one always ranks", () => {
    /* THE FLOOR. An `evidenced` row is the company's own record. An `asserted`
     * row is a claim — a founder's, or a model's, having read one session — and
     * a claim about something else is noise a worker cannot tell from
     * knowledge. Relevance is the price of admission for a guess. */
    const args = (beliefs) => ({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: OBJ(),
      beliefs,
    });

    const offTopicAsserted = { kind: "learning", standing: "asserted", statement: "OFFTOPIC quarterly logistics paperwork is filed monthly" };
    const onTopicAsserted = { kind: "learning", standing: "asserted", statement: "ONTOPIC the tax rounding helper truncates strings" };
    const offTopicEvidenced = { ...offTopicAsserted, standing: "evidenced", statement: "RECORDROW quarterly logistics paperwork is filed monthly" };

    const text = carryForwardContext(args([offTopicAsserted, onTopicAsserted, offTopicEvidenced]));
    assert.match(text, /ONTOPIC/, "an asserted row about this work rides");
    assert.doesNotMatch(text, /OFFTOPIC quarterly/, "an asserted row about something else does not");
    assert.match(text, /RECORDROW/, "an evidenced row is the company's record and is not filtered");

    // objective_id alone is enough — it is the row saying where it came from
    const byObjective = carryForwardContext(args([
      { kind: "learning", standing: "asserted", objective_id: "obj-1", statement: "BYOBJECTIVE unrelated words entirely" },
    ]));
    assert.match(byObjective, /BYOBJECTIVE/);
  });

  it("a lesson from another codebase does not ride on shared engineering words", () => {
    /* MEASURED LEAK, generalization run. A belief about acme/billing's Cloudflare
     * deploy reached an acme/app objective about a vite dev server, because
     * both texts contain "server" and "branch" — which is the entire two-term
     * floor. Across projects the shared vocabulary of software clears any
     * lexical bar, so the repo the belief was learned in has to count.
     *
     * The rule is already law elsewhere in this codebase — stwin/src/precedent.js
     * refuses to cross a repository for the same reason. */
    const foreign = {
      kind: "learning", standing: "asserted", objective_id: "obj-billing",
      citations: [{ type: "session", repo: "acme/billing" }],
      statement: "LEAKROW a manual wrangler deploy ships the branch/directory it is run from, so running it from the main repo worktree deploys without the change and the server serves the wrong branch",
    };
    const objective = { id: "obj-app", statement: "Fix the acme/app vite dev server port and stale bundle problem", target: "vite serves the current branch on a predictable port" };

    const leaked = carryForwardContext({
      step: { order: 1, mission_id: null }, planRow: { mission_ids: [], steps: [] },
      objective, beliefs: [foreign], repo: "acme/app",
    });
    assert.equal(leaked, "", "a foreign-repo belief must not ride on vocabulary alone");

    // same repo: it rides, because now the words are about the same codebase
    const native = { ...foreign, citations: [{ type: "session", repo: "acme/app" }] };
    assert.match(
      carryForwardContext({
        step: { order: 1, mission_id: null }, planRow: { mission_ids: [], steps: [] },
        objective, beliefs: [native], repo: "acme/app",
      }),
      /LEAKROW/);

    // unknown repo on either side disables the rule rather than guessing
    assert.match(
      carryForwardContext({
        step: { order: 1, mission_id: null }, planRow: { mission_ids: [], steps: [] },
        objective, beliefs: [foreign], repo: null,
      }),
      /LEAKROW/, "an unknown repo must not silently suppress older rows");
  });

  it("a foreign-repo belief still rides when a row says it belongs to this outcome", () => {
    /* `objective_id` is a row, not a guess — it outranks the repo heuristic. */
    const b = {
      kind: "learning", standing: "asserted", objective_id: "obj-1",
      citations: [{ type: "session", repo: "somewhere-else" }],
      statement: "CROSSROW the shared deploy pipeline rejects unsigned bundles",
    };
    assert.match(
      carryForwardContext({
        step: { order: 1, mission_id: null }, planRow: { mission_ids: [], steps: [] },
        objective: OBJ(), beliefs: [b], repo: "this-repo",
      }),
      /CROSSROW/);
  });

  it("one shared word is not a connection", () => {
    /* MEASURED LEAK. An objective to "rewrite the landing page headline for the
     * pricing section" was handed a belief about stwin's effect classifier,
     * because the belief said "queued for human approval instead of
     * auto-approved" and the target said "headline approved by the founder".
     * The shared word was "approved". A floor of one term degrades to no floor
     * at all as the store grows. */
    const text = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: { id: "obj-copy", statement: "Rewrite the landing page headline for the pricing section", target: "headline approved by the founder" },
      beliefs: [{
        kind: "learning", standing: "asserted", objective_id: "obj-other",
        statement: "LEAKROW the classifier falls back to shell.run, which is queued for human approval instead of auto-approved",
      }],
    });
    assert.equal(text, "", "a single incidental word must not carry a belief across subjects");
  });

  it("a relevant assumption now rides, and can never look settled", () => {
    /* It used to be extracted, stored, counted — and dropped silently at this
     * seam. The evaluation found the most useful item real extraction produced
     * was an assumption, so it rides; the marker is what makes that safe. */
    const text = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: OBJ(),
      beliefs: [{
        kind: "assumption", standing: "asserted", objective_id: "obj-1",
        statement: "ASSUMEDROW the rounding failure is caused by missing node_modules, never verified",
      }],
    });
    assert.match(text, /ASSUMEDROW/);
    assert.match(text, /\[assumption · asserted, not verified\]/);
  });

  it("carries a long statement whole rather than cutting mid-sentence", () => {
    /* The measured defect: a 296-char failure was cut at 200, losing the only
     * clause that said what to do, while 3,370 budget chars went unused. */
    const long = "Every attempt to diagnose the npm run build failure was blocked because the pre-tool hook "
      + "classifies npm and shell commands as shell.run effects that require human approval, while the "
      + "mission was in REPAIRING mode where no effect is authorized until stwin repair --strategy is declared";
    const text = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: OBJ(),
      beliefs: [{ kind: "failure", standing: "asserted", objective_id: "obj-1", statement: long }],
    });
    assert.match(text, /stwin repair --strategy is declared/, "the actionable tail must survive");
    assert.doesNotMatch(text, /…/, "no ellipsis for a statement inside the entity cap");
  });

  it("carries the objective only when there are rows for it to frame", () => {
    const bare = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: OBJ(),
    });
    assert.equal(bare, "", "an objective alone is a header with no body");

    const withRows = carryForwardContext({
      step: { order: 1, mission_id: null },
      planRow: { mission_ids: [], steps: [] },
      objective: OBJ(),
      beliefs: [{ kind: "policy", standing: "evidenced", statement: "a rule" }],
    });
    assert.match(withRows, /Objective: Ship the tax rounding fix/);
  });

  it("names an open loop separately from a failed attempt", () => {
    const text = carryForwardContext({
      step: { order: 2, mission_id: "m3" },
      planRow: { mission_ids: ["m1", "m2"], steps: [] },
      missionViews: {
        m1: { mission: { id: "m1", status: "failed" }, verdict: { id: "v1", passed: false }, steps: [] },
        m2: { mission: { id: "m2", status: "running" }, steps: [] },
      },
      objective: OBJ(),
    });
    const openLine = text.split("\n").find((l) => l.startsWith("Still open"));
    assert.match(openLine, /m2/);
    assert.doesNotMatch(openLine, /m1/, "a failed attempt is not an open loop");
    // the history band still lists both, which is a different statement
    assert.match(text, /Previous attempts on this outcome: m1, m2/);
  });

  it("the kinds allowed on the wire are a declared list, not a filter inline", () => {
    assert.deepEqual([...CARRY_FORWARD_BELIEF_KINDS].sort(), ["assumption", "failure", "learning", "policy"]);
    /* `assumption` was admitted after evaluation: it was being extracted,
     * stored and counted while no worker could ever see it. It is safe only
     * because it always carries the "asserted, not verified" marker — so that
     * is asserted here, next to the kind, rather than trusted. */
    assert.ok(CARRY_FORWARD_BELIEF_KINDS.includes("assumption"));
    assert.ok(!CARRY_FORWARD_BELIEF_KINDS.includes("uncertainty"), "nothing produces uncertainty yet");
    assert.equal(typeof CARRY_FORWARD_BUDGET_CHARS, "number");
    assert.ok(CARRY_FORWARD_BANDS.some((b) => b.critical), "some band must be undroppable");
  });
});

describe("the read-only view moves nothing", () => {
  it("reports counts by kind rather than dumping the knowledge", () => {
    const snap = snapshot({ objectives: [objective()] });
    const v = brainView({ snapshot: snap, workspace: LINKED });
    assert.equal(typeof v.knowledge, "object");
    for (const [kind, count] of Object.entries(v.knowledge)) {
      assert.ok(KNOWLEDGE_KINDS.includes(kind));
      assert.equal(typeof count, "number");
    }
    assert.ok(v.bottleneck);
    assert.ok(v.attention);
  });

  it("with no deliberations it reports none rather than omitting the section", () => {
    const v = brainView({ snapshot: snapshot(), workspace: LINKED });
    assert.deepEqual(v.decisions, []);
    assert.equal(v.attention.known, false);
  });
});

describe("planOrBlock — judgable steps or an honest block, never invented work", () => {
  it("no target is a block with zero steps — nothing can judge it", () => {
    const out = planOrBlock({
      objective: objective({ target: null, plan: [] }),
    });
    assert.equal(out.ok, false);
    assert.equal(out.action, "block");
    assert.equal(out.reason, "no_target");
    assert.deepEqual(out.steps, []);
  });

  it("no statement and no steps is a block, not a step read out of nothing", () => {
    const out = planOrBlock({
      objective: objective({ statement: "", plan: [] }),
    });
    assert.equal(out.ok, false);
    assert.equal(out.action, "block");
    assert.equal(out.reason, "no_plan");
    assert.deepEqual(out.steps, []);
  });

  it("a judgeable Objective with no founder plan is ONE step, not a phase list", () => {
    const out = planOrBlock({ objective: objective({ plan: [] }) });
    assert.equal(out.ok, true);
    assert.equal(out.action, "plan");
    assert.equal(out.steps.length, 1);
    assert.equal(out.source, "objective");
  });
});
