/**
 * THE FINAL BRAIN TEST, stated by the founder as the acceptance criterion for
 * this whole layer:
 *
 *   Give the system a high-level objective such as "Grow the company."
 *   It should NOT immediately launch an agent.
 *
 * That sentence is a negative, and a negative is the only honest way to state
 * it. Every plausible-looking failure of this layer passes a positive test: a
 * system that reads "grow", matches it against a table of five specialists,
 * writes a plan with four confident phases and spends real money on it looks
 * *more* intelligent than one that stops and asks. This repository already
 * contains that mistake — `founder-orchestrator.js` matches Hebrew and English
 * substrings, writes `payload: {simulated: true}`, marks the mission completed
 * with no verifier, and reports "Chain complete".
 *
 * So the distinguishing observable is:
 *
 *   THE SAME OBJECTIVE, one field different — `target` — must produce two
 *   different decisions. Without a target: nothing is delegated and the founder
 *   is asked, with the question built from rows. With one: the company proceeds
 *   without asking their anything.
 *
 * A test that only asserted the first half would pass against a Brain that
 * refuses everything, which removes the founder's operational load by removing
 * the company. A test that only asserted the second would pass against the
 * keyword planner. Both halves, or neither.
 *
 * WHAT "IT SHOULD FIRST DETERMINE" MEANS HERE. The founder's list — what growth
 * means for this company, what evidence exists, what the bottleneck is, who owns
 * it, who is capable, how success would be measured — is answered from ROWS or
 * not at all. A candidate the rows do not name is not offered, and the barren
 * case at the end of this file is the control that proves the candidates are
 * read rather than generated: same objective, empty company, zero candidates.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  deliberate,
  readCompanyModel,
  decisionSummary,
  prioritizeObjectives,
  interpretDirection,
  identifyBottleneck,
  BRAIN_DECISIONS,
  ACTING_DECISIONS,
} from "../base44/shared/company-brain.js";
import { planObjective } from "../base44/shared/super-agent.js";

const ENGINEER = {
  id: "agent-eng",
  display_name: "Claude",
  department_id: "engineering",
  executor_uri: "cli://claude-code",
  environment_id: "env-1",
  status: "active",
  hire_phase: "ready",
};
const SUPPORT = {
  id: "agent-support",
  display_name: "Cursor",
  department_id: "customer-operations",
  executor_uri: "cli://cursor",
  environment_id: "env-1",
  status: "active",
  hire_phase: "ready",
};

const WORKSPACE = { id: "ws-1", owner_email: "founder@example.com", cli_token_hash: "hash", acl_epoch: 0 };

/** The founder types four words into the chat rail and closes their laptop. */
const GROW = {
  id: "obj-grow",
  workspace_id: "ws-1",
  statement: "Grow the company",
  target: null,
  horizon: null,
  status: "planning",
  source: "founder",
  created_by: "founder@example.com",
  plan: [],
};

/**
 * A company with real history: a verified outcome, a stuck queue, a blocked
 * objective. This is the state the Brain is supposed to reason FROM.
 */
function busyCompany(over = {}) {
  return {
    agents: [ENGINEER, SUPPORT],
    environments: [{ id: "env-1", status: "online", label: "macbook" }],
    missions: [],
    memory: [],
    judgment: {
      count: 2,
      items: [
        { id: "approval:a1", kind: "approval", approval_id: "a1", title: "Refund $400?" },
        { id: "objective:obj-old", kind: "objective", objective_id: "obj-old", title: "Objective cannot start — NOT STAFFED" },
      ],
    },
    objectives: [
      GROW,
      {
        id: "obj-done",
        statement: "Ship the tax rounding fix",
        target: "npm test passes",
        status: "achieved",
        department_id: "engineering",
        evidence: [{ type: "verdict", id: "v1", mission_id: "m1" }],
        plan: [{ order: 1, status: "verified", done_when: "npm-test", mission_id: "m1" }],
      },
      {
        id: "obj-old",
        statement: "Answer the backlog of support mail",
        target: "no case older than 48h",
        status: "blocked",
        blocked_reason: "not_staffed",
        department_id: "customer-operations",
        plan: [],
      },
    ],
    ...over,
  };
}

const modelOf = (snap) => readCompanyModel({ snapshot: snap, workspace: WORKSPACE, approvals: [] });

/* ── the test itself ───────────────────────────────────────────────────────── */

describe('"Grow the company" — the Brain does not launch an agent', () => {
  const snap = busyCompany();
  const d = deliberate({ objective: GROW, model: modelOf(snap) });

  it("does not proceed, and therefore nothing is delegated", () => {
    assert.equal(d.decision, BRAIN_DECISIONS.FOUNDER_JUDGMENT);
    assert.equal(ACTING_DECISIONS.includes(d.decision), false);
    // Nothing that could become work exists on the record.
    assert.equal(d.plan, null);
    assert.equal(d.expected_outcome, null);
  });

  it("it is deferred to the back of the queue, with the whole reason attached", () => {
    const p = prioritizeObjectives({ objectives: [GROW], model: modelOf(snap) });
    assert.equal(p.deferred.length, 1);
    assert.equal(p.deferred[0].objective_id, "obj-grow");
    assert.equal(p.deferred[0].decision, BRAIN_DECISIONS.FOUNDER_JUDGMENT);
    // And it is STILL in the order. The Brain cannot remove work — the layer
    // that stops this objective is the Super Agent, which blocks on `no_target`
    // and asks them. The Brain's contribution is the answer to their next
    // question, not the refusal itself.
    assert.deepEqual(p.order, ["obj-grow"]);
  });

  it("and the layer below WOULD have carried it whole into one runnable step — which is what was stopped", () => {
    // The control that gives the test its teeth. `planObjective` is not broken:
    // handed this objective it produces exactly one cited step and would hand it
    // to a real worker on a real machine. The Brain's refusal is the only thing
    // between four words and a mission.
    const planned = planObjective({ objective: { ...GROW, target: "some target" }, snapshot: snap });
    assert.equal(planned.ok, true);
    assert.equal(planned.steps.length, 1);
  });

  it("says why in the founder's terms: a direction is not an outcome", () => {
    assert.match(d.why, /direction, not an outcome/);
    assert.ok(
      d.unknowns.some((u) => /no target is recorded/.test(u)),
      `the missing target was not named: ${JSON.stringify(d.unknowns)}`,
    );
  });

  it("determines what the company CAN measure, from work it has actually verified", () => {
    // "How will success be measured" is answerable only from a verifier this
    // company has already passed. `npm-test` is on the record because a real
    // verdict closed a real step on it.
    assert.match(d.evidence.join(" "), /npm-test/);
    assert.match(d.verification, /npm-test/);
  });

  it("names the bottleneck it is reasoning from, with the rows behind it", () => {
    const b = identifyBottleneck(modelOf(snap));
    assert.equal(b.known, true);
    assert.equal(b.bottleneck, "founder_attention");
    assert.ok(b.citations.length > 0);
    assert.ok(d.context.some((c) => c.includes(b.bottleneck)));
  });

  it("offers candidates that each cite a bottleneck the rows show — and chooses none", () => {
    assert.ok(d.options.length > 0, "a company with named bottlenecks got no candidates");
    for (const o of d.options) {
      assert.equal(o.chosen, false, "the Brain chose a direction for the founder");
      assert.match(o.why, /Named because rows show it, not because it sounds important/);
    }
  });

  it("names who could execute — from hired rows, never from a role catalogue", () => {
    const named = d.options.map((o) => o.why).join(" ");
    assert.ok(
      named.includes("Claude") || named.includes("Cursor"),
      `no real employee was named: ${named}`,
    );
    assert.ok(!/Head of|VP |Chief /.test(named), "a job title nobody hired was offered as staffing");
  });

  it("the summary a founder reads carries the decision, the unknowns and the citations", () => {
    const s = decisionSummary(d);
    assert.equal(s.acting, false);
    assert.equal(s.decision, BRAIN_DECISIONS.FOUNDER_JUDGMENT);
    assert.ok(s.unknowns.length > 0);
    assert.ok(s.citations.length > 0);
    assert.match(s.recovery, /Restate the objective with a target/);
  });
});

describe("the other half — the same objective WITH a target is not withheld", () => {
  // Without this, everything above would pass against a Brain that refuses all
  // work, which removes the founder's operational load by removing the company.
  const measurable = {
    ...GROW,
    target: "20 paying customers by the end of Q4, measured by Stripe subscriptions",
    department_id: "engineering",
  };
  const snap = busyCompany({ objectives: [measurable] });

  it("proceeds without asking their anything", () => {
    const d = deliberate({ objective: measurable, model: modelOf(snap) });
    assert.equal(d.decision, BRAIN_DECISIONS.PROCEED);
    assert.ok(d.plan, "a proceeding decision named no plan");
    assert.match(d.expected_outcome, /20 paying customers/);
  });

  it("and nothing about it is deferred", () => {
    const p = prioritizeObjectives({ objectives: [measurable], model: modelOf(snap) });
    assert.deepEqual(p.deferred, []);
    assert.deepEqual(p.order, ["obj-grow"]);
  });
});

describe("the control — a company whose rows name no problem offers no candidates", () => {
  /* THE PROOF THAT THE CANDIDATES ARE READ RATHER THAN GENERATED.
   *
   * Same four words. A company that is staffed, linked, has an open objective
   * and an empty judgment queue — so nothing in its state names a limiting
   * factor. The honest output is a question with no suggestions attached, and a
   * layer that produced a plausible list here would have been producing one in
   * the busy case too.
   *
   * An EMPTY company would have been the wrong control: `not_staffed` is a real,
   * cited bottleneck, so "hire someone" is a candidate the rows genuinely name.
   * Learning that while writing this test is the reason it says so here. */
  const quiet = {
    agents: [ENGINEER],
    environments: [{ id: "env-1", status: "online" }],
    missions: [],
    memory: [],
    judgment: { count: 0, items: [] },
    objectives: [GROW],
  };
  const model = readCompanyModel({ snapshot: quiet, workspace: WORKSPACE, approvals: [] });

  it("the rows name no bottleneck, and it says that is not proof there is none", () => {
    const b = identifyBottleneck(model);
    assert.equal(b.known, false);
    assert.match(b.why, /not proof there is none/);
  });

  it("still refuses to start work", () => {
    const d = deliberate({ objective: GROW, model });
    assert.equal(ACTING_DECISIONS.includes(d.decision), false);
  });

  it("and says explicitly that it has no evidence-backed candidate", () => {
    const out = interpretDirection({ objective: GROW, model });
    assert.deepEqual(out.options, []);
    assert.match(out.why, /No candidate is offered/);
    assert.ok(
      out.unknowns.some((u) => /has not yet closed a single step on an independent verifier/.test(u)),
      "an unproven company claimed it knew how to measure something",
    );
  });
});
