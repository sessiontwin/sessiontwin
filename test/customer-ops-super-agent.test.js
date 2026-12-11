/**
 * The FIRST Super Agent — Customer Operations — judged without a backend.
 *
 * Every case here is a promise made to a founder or to their customer: a customer
 * who asks for a person gets one, money is never decided by a manager, a defect
 * becomes an owned outcome rather than a ticket, nothing is called resolved that
 * nobody resolved, and the manager's only two doors stay the only two doors.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  routeCase,
  objectiveFromCase,
  founderVisibilityPatch,
  recordCaseOutcome,
  recordOutcomesForManaged,
  diversifyByWorkspace,
  routeOneCase,
  CASE_ROUTES,
  CUSTOMER_OPS_SUPER_AGENT,
} from "../base44/shared/customer-ops-super-agent.js";
import {
  analyzeConversation,
  buildCustomerOpsDepartment,
  HUMAN_REQUEST_PHRASE_CORPUS,
} from "../base44/shared/customer-ops.js";
import { buildJudgmentQueue } from "../base44/shared/os-brief.js";
import { publicObjective, publicPlan } from "../base44/shared/public-sanitize.js";
import { loadPlan, planDelta } from "../base44/shared/super-agent-tick.js";
import { MACHINE_ALLOWED_ACTIONS } from "../base44/shared/service-token.js";
import { separateCheckerClaim } from "./claims-a-separate-checker.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

function customerCase(over = {}) {
  return {
    id: "case-1",
    workspace_id: "ws-1",
    case_number: "CS-0001",
    customer_email: "dana@acme.test",
    customer_name: "Dana",
    subject: "The export button does nothing",
    status: "open",
    category: "technical",
    intent: "bug_report",
    needs_engineering: true,
    ...over,
  };
}

/* ── routing ───────────────────────────────────────────────────────────────── */

describe("routing a real case", () => {
  it("routes only into the five moves it declares", () => {
    for (const c of [
      customerCase(),
      customerCase({ status: "human_required" }),
      customerCase({ needs_engineering: false, category: "billing", needs_billing: true }),
      customerCase({ needs_engineering: false, category: "product" }),
      customerCase({ status: "resolved" }),
    ]) {
      assert.ok(CASE_ROUTES.includes(routeCase(c).route), JSON.stringify(routeCase(c)));
    }
  });

  it("a customer who asks for a human is never given a mission", () => {
    const analysis = analyzeConversation("I want to speak to a human, this isn't helping");
    assert.equal(analysis.human_required, true, "the ingest must already know");
    const r = routeCase(customerCase({ status: "human_required", needs_engineering: true }));
    assert.equal(r.route, "human");
    assert.equal(r.creates_work, false, "a person was asked for; work is not an answer");
    assert.equal(r.queue, "judgment");
  });

  it("legal outranks everything a manager could do", () => {
    const r = routeCase(customerCase({ needs_legal: true, needs_engineering: true }));
    assert.equal(r.route, "human");
    assert.equal(r.creates_work, false);
  });

  it("a refund is money and money is the founder's, even when a bug is mentioned", () => {
    const r = routeCase(customerCase({ intent: "refund_request", needs_billing: true, needs_engineering: true }));
    assert.equal(r.route, "money");
    assert.equal(r.creates_work, false);
  });

  it("but a DEFECT about billing is a defect — no false escalation", () => {
    // `needs_billing` fires on the word "invoice". Routing this to the founder
    // would hand them a bug report labelled as a refund.
    const analysis = analyzeConversation("There is a bug in your invoice totals, every line rounds down");
    assert.equal(analysis.needs_billing, true);
    assert.equal(analysis.needs_engineering, true);
    const r = routeCase(customerCase({ ...analysis, needs_billing: true, needs_engineering: true }));
    assert.equal(r.route, "engineering");
  });

  it("a billing question with no defect behind it goes to a human", () => {
    const r = routeCase(customerCase({ needs_billing: true, needs_engineering: false, category: "billing" }));
    assert.equal(r.route, "money");
  });

  it("an ordinary question creates nothing at all", () => {
    const r = routeCase(customerCase({ needs_engineering: false, category: "product", intent: "how_to" }));
    assert.equal(r.route, "reply");
    assert.equal(r.creates_work, false);
  });

  it("a closed case is not managed", () => {
    assert.equal(routeCase(customerCase({ status: "resolved" })).route, "none");
    assert.equal(routeCase(customerCase({ status: "closed" })).route, "none");
  });

  it("the reason names the case fields, never a score", () => {
    const r = routeCase(customerCase());
    assert.ok(r.evidence.includes("needs_engineering"), JSON.stringify(r.evidence));
    const text = JSON.stringify(r);
    assert.ok(!/confidence|\bscore\b|\d+%/i.test(text), text);
  });
});

/* ── the objective a case becomes ──────────────────────────────────────────── */

describe("the outcome a case becomes", () => {
  it("cannot be built without a real case row", () => {
    assert.equal(objectiveFromCase(null).ok, false);
    assert.equal(objectiveFromCase({ id: "x" }).ok, false, "a case with no workspace is not a case");
  });

  it("refuses to build one for a route that creates no work", () => {
    for (const over of [
      { status: "human_required" },
      { intent: "refund_request", needs_billing: true, needs_engineering: false },
      { needs_engineering: false, category: "product" },
    ]) {
      const built = objectiveFromCase(customerCase(over));
      assert.equal(built.ok, false, JSON.stringify(over));
    }
  });

  it("owns a measurable outcome instead of guessing what 'fixed' means", () => {
    const built = objectiveFromCase(customerCase());
    assert.equal(built.ok, true);
    assert.match(built.objective.target, /INDEPENDENT verdict/);
    assert.match(built.objective.target, /reports itself completed does not count/);
  });

  it("attributes the direction to the customer, never to the manager", () => {
    const built = objectiveFromCase(customerCase());
    assert.equal(built.objective.source, "customer_case");
    assert.equal(built.objective.customer_case_id, "case-1");
    assert.equal(built.objective.created_by, "dana@acme.test");
    assert.equal(built.objective.owner_super_agent, CUSTOMER_OPS_SUPER_AGENT);
  });

  it("carries the customer's own words, and no verifier command", () => {
    const built = objectiveFromCase(customerCase(), { latestMessage: "Clicking export does nothing at all." });
    assert.match(built.step.goal, /Clicking export does nothing/);
    // A case subject is customer-supplied text. It must never arrive at a
    // machine in the position of something to run.
    assert.equal(built.step.done_when, null);
  });

  it("starts pending with nothing delegated and nothing claimed", () => {
    const { step } = objectiveFromCase(customerCase());
    assert.equal(step.status, "pending");
    assert.equal(step.mission_id, null);
    assert.equal(step.agent_id, null);
    assert.equal(step.attempts, 0);
  });
});

/* ── the ONE queue ─────────────────────────────────────────────────────────── */

describe("a human-routed case enters the ONE judgment queue", () => {
  it("visibility is the status the existing feed already reads — no new field", () => {
    const c = customerCase({ needs_engineering: false, needs_founder: true });
    const patch = founderVisibilityPatch(c, routeCase(c));
    assert.equal(patch.status, "human_required");
    assert.equal(Object.keys(patch).sort().join(","), "assigned_role,status");
  });

  it("a case already visible is not rewritten every five minutes", () => {
    const c = customerCase({ status: "human_required" });
    assert.equal(founderVisibilityPatch(c, routeCase(c)), null);
  });

  it("an engineering case is never made founder-visible by the manager", () => {
    const c = customerCase();
    assert.equal(founderVisibilityPatch(c, routeCase(c)), null);
  });

  it("and it lands in buildJudgmentQueue as one item, with no second counter", () => {
    const c = customerCase({ status: "human_required", needs_engineering: false });
    const dept = buildCustomerOpsDepartment([c], []);
    const q = buildJudgmentQueue({ missions: [], approvals: [], customerOps: dept });
    assert.equal(q.count, 1);
    assert.equal(q.primary.kind, "customer_case");
    assert.equal(q.primary.case_id, c.id);
    assert.deepEqual(
      Object.keys(q.citations).sort(),
      ["blocked_objectives", "customer_cases", "pending_approvals", "stuck_workers"],
    );
    assert.equal(q.citations.customer_cases, 1);
    // The queue's count is the length of the one list. Not a sum of feeds.
    assert.equal(q.count, q.items.length);
  });

  it("D3.2 — every human-request phrase routes to Judgment, never a mission", () => {
    for (const [i, phrase] of HUMAN_REQUEST_PHRASE_CORPUS.entries()) {
      const analysis = analyzeConversation(phrase);
      assert.equal(analysis.human_required, true, `phrase missed: ${JSON.stringify(phrase)}`);
      const c = customerCase({
        id: `phrase-case-${i}`,
        status: "human_required",
        needs_engineering: false,
        needs_billing: false,
        needs_founder: false,
        category: "general",
        intent: analysis.intent || "question",
        subject: phrase.slice(0, 80),
      });
      const route = routeCase(c);
      assert.equal(route.route, "human", `route for ${JSON.stringify(phrase)}`);
      assert.equal(route.creates_work, false, `must not create work: ${JSON.stringify(phrase)}`);
      assert.equal(route.queue, "judgment", `queue for ${JSON.stringify(phrase)}`);
      const q = buildJudgmentQueue({
        missions: [],
        approvals: [],
        customerOps: buildCustomerOpsDepartment([c], []),
      });
      assert.equal(q.count, 1, `Judgment count for ${JSON.stringify(phrase)}`);
      assert.equal(q.primary?.kind, "customer_case");
      assert.equal(q.primary?.case_id, c.id);
    }
  });

  it("one customer is one row, even when their objective also blocked", () => {
    // The case is founder-visible AND the objective the manager opened for it is
    // blocked. That is one problem seen from two ends, not two problems.
    const c = customerCase({ status: "human_required", risk_level: "high" });
    const q = buildJudgmentQueue({
      missions: [],
      approvals: [],
      customerOps: buildCustomerOpsDepartment([c], []),
      objectives: [{
        id: "obj-1", status: "blocked", blocked_reason: "not_staffed",
        statement: "Resolve CS-0001", customer_case_id: c.id, plan_id: "p1",
      }],
      plans: [{ id: "p1", objective_id: "obj-1", steps: [], mission_ids: [] }],
    });
    assert.equal(q.count, 1, JSON.stringify(q.items.map((i) => i.kind)));
    assert.equal(q.primary.kind, "customer_case");
  });

  it("but an objective with no case behind it still gets its own row", () => {
    const q = buildJudgmentQueue({
      missions: [],
      approvals: [],
      objectives: [{ id: "obj-1", status: "blocked", blocked_reason: "no_target", statement: "A" }],
    });
    assert.equal(q.count, 1);
    assert.equal(q.primary.kind, "objective");
  });
});

/* ── only a verifier closes anything ───────────────────────────────────────── */

describe("nothing is called done that nobody verified", () => {
  const store = (over = {}) => {
    const cases = [{ ...customerCase({ linked_objective_id: "obj-1" }), ...over.customerCase }];
    const messages = [];
    const updates = [];
    return {
      cases,
      messages,
      updates,
      sr: {
        entities: {
          Objective: { get: async (id) => (over.objective && over.objective.id === id ? over.objective : null) },
          Plan: { get: async (id) => (over.plan && over.plan.id === id ? over.plan : null) },
          CaseMessage: {
            filter: async ({ external_id }) => messages.filter((m) => m.external_id === external_id),
            create: async (row) => { messages.push(row); return { id: `msg-${messages.length}`, ...row }; },
          },
          CustomerCase: {
            get: async (id) => cases.find((c) => c.id === id) || null,
            update: async (id, patch) => { updates.push(patch); Object.assign(cases[0], patch); return cases[0]; },
          },
          Workspace: { get: async () => ({ id: "ws-1", owner_email: "alice@example.com" }) },
        },
      },
    };
  };

  it("an objective still executing records nothing", async () => {
    const s = store({ objective: { id: "obj-1", workspace_id: "ws-1", status: "executing" } });
    const out = await recordCaseOutcome(s.sr, { ws: { id: "ws-1", owner_email: "a@b.c" }, customerCase: s.cases[0] });
    assert.equal(out.recorded, false);
    assert.equal(s.messages.length, 0);
  });

  it("a verified outcome does NOT resolve the case — nobody replied to the customer", async () => {
    const s = store({
      objective: {
        id: "obj-1", workspace_id: "ws-1", status: "achieved", plan_id: "plan-1",
        evidence: [{ type: "verdict", id: "verdict-9" }],
      },
      plan: { id: "plan-1", objective_id: "obj-1", mission_ids: ["m-1"] },
    });
    const out = await recordCaseOutcome(s.sr, { ws: { id: "ws-1", owner_email: "a@b.c" }, customerCase: s.cases[0] });
    assert.equal(out.recorded, true);
    assert.notEqual(s.cases[0].status, "resolved");
    assert.notEqual(s.cases[0].status, "closed");
    assert.ok(s.updates.every((p) => !("status" in p)), JSON.stringify(s.updates));
    assert.ok(s.cases[0].linked_mission_ids.includes("m-1"));
    assert.match(s.messages[0].body, /verdict-9/);
    assert.match(s.messages[0].body, /customer has NOT been told/);
    assert.match(s.cases[0].suggested_response, /Draft reply · review before sending/);
    assert.equal(s.messages[0].kind, "engineering_update");
    assert.notEqual(s.messages[0].kind, "outbound", "the manager never sends");
  });

  it("an achieved outcome cites its Verdicts by id and does not call them independent", async () => {
    /* audit v2 F4, the verifier on 2c4e7ac: this line read "Closed on an
     * independent verdict: …" over Verdicts the plane cannot attribute — the
     * CLI close writes them as `cli://local`, the worker's own machine. */
    const s = store({
      objective: {
        id: "obj-1", workspace_id: "ws-1", status: "achieved", plan_id: "plan-1",
        evidence: [{ type: "verdict", id: "verdict-9" }],
      },
      plan: { id: "plan-1", objective_id: "obj-1", mission_ids: ["m-1"] },
    });
    await recordCaseOutcome(s.sr, { ws: { id: "ws-1", owner_email: "a@b.c" }, customerCase: s.cases[0] });
    assert.equal(s.messages.length, 1, "HARNESS: no outcome was posted");
    const body = String(s.messages[0].body);
    assert.ok(body.split("\n").includes("Closed on Verdict(s): verdict-9."), body);
    assert.equal(separateCheckerClaim(body), null, body);
  });

  it("an achieved objective with no verdict citation says UNVERIFIED rather than implying proof", async () => {
    const s = store({
      objective: { id: "obj-1", workspace_id: "ws-1", status: "achieved", plan_id: "plan-1", evidence: [] },
      plan: { id: "plan-1", objective_id: "obj-1", mission_ids: [] },
    });
    await recordCaseOutcome(s.sr, { ws: { id: "ws-1", owner_email: "a@b.c" }, customerCase: s.cases[0] });
    assert.match(s.messages[0].body, /UNVERIFIED/);
  });

  it("the same outcome is never posted twice", async () => {
    const s = store({
      objective: {
        id: "obj-1", workspace_id: "ws-1", status: "achieved", plan_id: "plan-1",
        evidence: [{ type: "verdict", id: "v-1" }],
      },
      plan: { id: "plan-1", objective_id: "obj-1", mission_ids: ["m-1"] },
    });
    const ws = { id: "ws-1", owner_email: "a@b.c" };
    await recordCaseOutcome(s.sr, { ws, customerCase: s.cases[0] });
    const again = await recordCaseOutcome(s.sr, { ws, customerCase: s.cases[0] });
    assert.equal(again.recorded, false);
    assert.equal(again.deduped, true);
    assert.equal(s.messages.length, 1);
  });

  it("a failed objective says so, and still does not close the case", async () => {
    const s = store({
      objective: {
        id: "obj-1", workspace_id: "ws-1", status: "failed", plan_id: "plan-1",
        blocked_reason: "recovery_exhausted", evidence: [],
      },
      plan: { id: "plan-1", objective_id: "obj-1", mission_ids: ["m-1"] },
    });
    await recordCaseOutcome(s.sr, { ws: { id: "ws-1", owner_email: "a@b.c" }, customerCase: s.cases[0] });
    assert.match(s.messages[0].body, /ended failed/);
    assert.match(s.messages[0].body, /case stays open/);
    assert.notEqual(s.cases[0].status, "resolved");
  });
});

/* ── tenancy ───────────────────────────────────────────────────────────────── */

describe("a Super Agent in workspace A touches nothing in B", () => {
  it("a plan pointer into another tenant reads as NO plan, never as an empty one", async () => {
    const sr = {
      entities: {
        Plan: { get: async () => ({ id: "plan-b", workspace_id: "ws-B", objective_id: "obj-1", steps: [{ order: 1 }] }) },
      },
    };
    assert.equal(await loadPlan(sr, { id: "obj-1", workspace_id: "ws-A", plan_id: "plan-b" }), null);
  });

  it("nor a plan belonging to a different objective in the same tenant", async () => {
    const sr = {
      entities: {
        Plan: { get: async () => ({ id: "p", workspace_id: "ws-A", objective_id: "obj-2", steps: [] }) },
      },
    };
    assert.equal(await loadPlan(sr, { id: "obj-1", workspace_id: "ws-A", plan_id: "p" }), null);
  });

  it("an outcome is never written onto a case in another workspace", async () => {
    const written = [];
    const sr = {
      entities: {
        Objective: {
          get: async () => ({
            id: "obj-1", workspace_id: "ws-A", status: "achieved",
            source: "customer_case", customer_case_id: "case-B",
          }),
        },
        Workspace: { get: async () => ({ id: "ws-A", owner_email: "alice@example.com" }) },
        CustomerCase: { get: async () => ({ id: "case-B", workspace_id: "ws-B" }) },
        CaseMessage: { filter: async () => [], create: async (r) => { written.push(r); return r; } },
      },
    };
    const out = await recordOutcomesForManaged(sr, [{ objective: "obj-1", status: "achieved" }]);
    assert.deepEqual(out, []);
    assert.equal(written.length, 0);
  });

  it("a case with no workspace is reported, not silently skipped", async () => {
    const sr = { entities: { Workspace: { get: async () => null } } };
    const r = await routeOneCase(sr, customerCase({ workspace_id: "gone" }));
    assert.equal(r.error, "workspace_missing");
    assert.equal(r.route, null);
  });

  it("one busy tenant cannot eat the tick budget", () => {
    const rows = [
      { id: "a1", workspace_id: "A" }, { id: "a2", workspace_id: "A" },
      { id: "a3", workspace_id: "A" }, { id: "b1", workspace_id: "B" },
    ];
    const picked = diversifyByWorkspace(rows, 2).map((r) => r.workspace_id);
    assert.deepEqual(picked, ["A", "B"]);
  });
});

/* ── one manager per case, under a crash ───────────────────────────────────── */

describe("a case is never owned twice", () => {
  /** A store where an Objective exists but the case→objective link never got written. */
  function halfWrittenSaga() {
    const cases = [customerCase({ linked_objective_id: null })];
    const objectives = [{
      id: "obj-1", workspace_id: "ws-1", status: "executing",
      source: "customer_case", customer_case_id: "case-1",
    }];
    const created = [];
    return {
      cases,
      objectives,
      created,
      sr: {
        entities: {
          Workspace: { get: async () => ({ id: "ws-1", owner_email: "alice@example.com", member_emails: [] }) },
          Objective: {
            get: async (id) => objectives.find((o) => o.id === id) || null,
            filter: async (q) => objectives.filter((o) =>
              o.workspace_id === q.workspace_id && o.customer_case_id === q.customer_case_id),
            create: async (row) => { created.push(row); const o = { id: `obj-${created.length + 1}`, ...row }; objectives.push(o); return o; },
            update: async () => null,
          },
          Plan: { create: async (row) => ({ id: "plan-9", ...row }) },
          CaseMessage: { filter: async () => [], create: async (r) => r },
          CustomerCase: {
            get: async (id) => cases.find((c) => c.id === id) || null,
            update: async (id, patch) => { Object.assign(cases[0], patch); return cases[0]; },
          },
        },
      },
    };
  }

  it("a tick that died before writing the link does not create a second objective", async () => {
    const s = halfWrittenSaga();
    const r = await routeOneCase(s.sr, s.cases[0]);
    assert.equal(r.route, "engineering");
    assert.equal(r.already_owned, true);
    assert.equal(r.created_objective, false);
    assert.equal(s.created.length, 0, "no second manager for one bug");
  });

  it("and it heals the link so the next tick takes the fast path", async () => {
    const s = halfWrittenSaga();
    await routeOneCase(s.sr, s.cases[0]);
    assert.equal(s.cases[0].linked_objective_id, "obj-1");
  });

  it("a case whose objective already CLOSED does not silently open another", async () => {
    const s = halfWrittenSaga();
    s.objectives[0].status = "achieved";
    const r = await routeOneCase(s.sr, s.cases[0]);
    assert.equal(r.already_owned, true);
    assert.equal(r.objective_state, "achieved");
    assert.equal(s.created.length, 0);
  });
});

/* ── unknown is UNKNOWN ────────────────────────────────────────────────────── */

describe("an objective with no real data reports unknown, not a number", () => {
  const objective = {
    id: "obj-1", workspace_id: "ws-1", statement: "Resolve CS-0001", status: "planning", plan_id: "plan-1",
  };

  it("no plan row read → the counts are null, never zero", () => {
    const pub = publicObjective(objective, null);
    assert.equal(pub.steps_total, null);
    assert.equal(pub.steps_verified, null);
    assert.equal(pub.plan, null);
    assert.equal(pub.plan_revision, null);
    // An empty ARRAY is the same fabrication as a zero COUNT — it claims the
    // plan created no work and was never revised. Nobody read it.
    assert.equal(pub.mission_ids, null);
    assert.equal(pub.plan_revisions, null);
  });

  it("every plan-derived field is null together — no field is left claiming zero", () => {
    const pub = publicObjective(objective, null);
    const PLAN_DERIVED = [
      "plan", "plan_revision", "plan_revisions", "steps_total", "steps_verified", "mission_ids",
    ];
    for (const key of PLAN_DERIVED) {
      assert.ok(key in pub, `${key} vanished from the payload`);
      assert.equal(pub[key], null, `${key} answered for a plan row nobody read`);
    }
  });

  it("a plan that genuinely has no steps says zero, because zero is known", () => {
    const pub = publicObjective(objective, { id: "plan-1", objective_id: "obj-1", steps: [], revision: 0 });
    assert.equal(pub.steps_total, 0);
    assert.equal(pub.steps_verified, 0);
    assert.deepEqual(pub.plan, []);
    // A row that WAS read but carries neither array yet: read means known, and
    // known means the empty answer is earned rather than invented.
    assert.deepEqual(pub.mission_ids, []);
    assert.deepEqual(pub.plan_revisions, []);
  });

  it("progress is a count, never a fabricated percentage", () => {
    const pub = publicObjective(objective, {
      id: "plan-1",
      objective_id: "obj-1",
      steps: [{ order: 1, goal: "g", status: "delegated" }, { order: 2, goal: "h", status: "pending" }],
      revision: 3,
    });
    assert.equal(pub.steps_total, 2);
    assert.equal(pub.steps_verified, 0);
    assert.ok(!("progress_pct" in pub) && !("confidence" in pub), Object.keys(pub).join(","));
  });

  it("the judgment queue says UNKNOWN for an objective whose plan it could not read", () => {
    const q = buildJudgmentQueue({
      missions: [],
      approvals: [],
      objectives: [{ id: "obj-1", status: "blocked", blocked_reason: "not_staffed", statement: "A", plan_id: "p" }],
      plans: [],
    });
    assert.equal(q.items[0].evidence.step_count, null);
    assert.equal(q.items[0].evidence.missions_spawned, null);
  });
});

/* ── the plan is a real, revisable row ─────────────────────────────────────── */

describe("the plan links to its objective and to the missions it created", () => {
  const plan = {
    id: "plan-1",
    workspace_id: "ws-1",
    objective_id: "obj-1",
    revision: 2,
    steps: [{ order: 1, goal: "Fix it", status: "verified", mission_id: "m-2" }],
    mission_ids: ["m-1", "m-2"],
    revisions: [
      { revision: 1, reason: "delegate", detail: "step 1: mission m-1" },
      { revision: 2, reason: "retry", detail: "step 1: attempt 2" },
    ],
  };

  it("it names its objective and every mission it produced, including the replaced one", () => {
    const pub = publicPlan(plan);
    assert.equal(pub.objective_id, "obj-1");
    assert.deepEqual(pub.mission_ids, ["m-1", "m-2"]);
    assert.equal(pub.steps[0].mission_id, "m-2");
    assert.ok(pub.mission_ids.includes(pub.steps[0].mission_id));
  });

  it("its revision history is what the founder could not reconstruct from missions", () => {
    const pub = publicPlan(plan);
    assert.equal(pub.revision, 2);
    assert.deepEqual(pub.revisions.map((r) => r.reason), ["delegate", "retry"]);
  });

  it("a tick that decided nothing writes no revision", () => {
    const steps = [{ order: 1, goal: "g", status: "delegated", attempts: 1, reassignments: 0, mission_id: "m-1" }];
    assert.deepEqual(planDelta(steps, steps.map((s) => ({ ...s }))), []);
  });

  it("a retry, a reassignment and a close each say what changed", () => {
    const before = [{ order: 1, goal: "g", status: "delegated", attempts: 1, reassignments: 0, mission_id: "m-1" }];
    const after = [{ order: 1, goal: "g", status: "verified", attempts: 2, reassignments: 1, mission_id: "m-2" }];
    const reasons = planDelta(before, after).map((c) => c.reason);
    assert.deepEqual(reasons.sort(), ["delegate", "reassign", "retry", "verified"]);
  });
});

/* ── the manager's ceiling ─────────────────────────────────────────────────── */

describe("the Super Agent cannot escalate its own permissions", () => {
  it("stating direction is not a machine action", () => {
    for (const action of ["create_objective", "cancel_objective", "create_service_token", "hire_agent"]) {
      assert.ok(!MACHINE_ALLOWED_ACTIONS.includes(action), action);
    }
  });

  it("a machine may only read state, observe an outcome, and start a mission", () => {
    assert.deepEqual([...MACHINE_ALLOWED_ACTIONS].sort(), ["advance", "mission_detail", "os", "start_machine_mission"]);
  });
});

/* ── the guard: one funnel, and no other ───────────────────────────────────── */

describe("the Super Agent creates missions ONLY through enqueueMachineMission", () => {
  /**
   * The management layer, as files. `functions/*​/shared/` is a build artefact
   * of `bin/prepare.js` — the same bytes copied — so the sources are scanned and
   * the copies are proved identical below.
   */
  const SUPER_AGENT_PATH = [
    "base44/shared/super-agent.js",
    "base44/shared/super-agent-tick.js",
    "base44/shared/customer-ops-super-agent.js",
    // The internal company is managed by the same layer under the same rules.
    // Extended here rather than guarded in its own file on purpose: a second
    // copy of this guard is a second allowlist, and the one that is not edited
    // is the one that stops guarding.
    "base44/shared/engineering-super-agent.js",
  ];

  /** Where a Mission row may legitimately be created. Add here only with a reason. */
  const MISSION_CREATE_ALLOWLIST = new Set([
    "base44/shared/control-store.js",     // the queue primitive enqueueMachineMission drives
    "base44/shared/hire-agent.js",        // hiring writes a charter mission
    "base44/shared/founder-orchestrator.js", // the founder's own chat orchestration
    "base44/functions/report/entry.js",   // a machine reporting work it already did
    "base44/functions/chat/entry.js",     // the founder's chat rail
  ]);

  /** Prose about a rule is not a violation of it. */
  const stripComments = (src) =>
    src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  function walk(dir, out = []) {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        // Skip the prepare.js copies; they are asserted identical instead.
        if (full.includes("/base44/functions/") && name === "shared") continue;
        walk(full, out);
      } else if (name.endsWith(".js")) {
        out.push(full);
      }
    }
    return out;
  }

  it("no file in the Super Agent path writes a Mission row directly", () => {
    for (const rel of SUPER_AGENT_PATH) {
      const code = stripComments(readFileSync(join(ROOT, rel), "utf8"));
      for (const forbidden of [
        /entities\s*\.\s*Mission\s*\.\s*create/,
        /entities\s*\.\s*Mission\s*\.\s*update/,
        /entities\s*\.\s*Verdict\s*\.\s*create/,  // only a verifier decides
        /entities\s*\.\s*Step\s*\.\s*update/,     // the ledger is append-only
        /entities\s*\.\s*Contract\s*\.\s*update/, // a contract is frozen
      ]) {
        assert.ok(!forbidden.test(code), `${rel} must not contain ${forbidden}`);
      }
    }
  });

  it("its only mission-creating call is enqueueMachineMission", () => {
    const tick = readFileSync(join(ROOT, "base44/shared/super-agent-tick.js"), "utf8");
    /* The funnel comes from the funnel's module — other names may come with it
     * (`resolveManagedRepo` is the repo-binding rule, which lives beside the
     * rule that requires one), but `enqueueMachineMission` may not be imported
     * from anywhere else, and there is still exactly one call site. */
    assert.match(
      tick,
      /import \{[^}]*\benqueueMachineMission\b[^}]*\} from "\.\/enqueue-machine-mission\.js"/,
      "the tick must import the funnel from the funnel's own module",
    );
    const funnelImports = [...tick.matchAll(/import \{[^}]*\benqueueMachineMission\b[^}]*\} from "([^"]+)"/g)];
    assert.deepEqual(
      funnelImports.map((m) => m[1]), ["./enqueue-machine-mission.js"],
      "enqueueMachineMission may only come from the funnel's module",
    );
    const calls = [...tick.matchAll(/await\s+enqueueMachineMission\(/g)];
    assert.equal(calls.length, 1, "one funnel, called from one place");

    // The Customer Operations Super Agent creates no missions at all — it hands
    // an Objective to the layer that owns the funnel.
    const co = stripComments(readFileSync(join(ROOT, "base44/shared/customer-ops-super-agent.js"), "utf8"));
    assert.ok(!/enqueueMachineMission|createControlStore|\.enqueue\(/.test(co), "customer ops creates no work itself");

    // Neither does the Engineering Super Agent. It maps a backlog onto an
    // Objective and a Plan; the layer that owns the funnel does the rest.
    const eng = stripComments(readFileSync(join(ROOT, "base44/shared/engineering-super-agent.js"), "utf8"));
    assert.ok(!/enqueueMachineMission|createControlStore|\.enqueue\(/.test(eng), "the internal company creates no work itself");
    // And its tick writes nothing at all — no create, no update, on any entity.
    assert.ok(!/entities\s*\.\s*\w+\s*\.\s*(create|update|delete)\s*\(/.test(eng),
      "engineering-super-agent.js must not write any entity");
  });

  it("nowhere else in base44 has quietly grown a second mission funnel", () => {
    const offenders = walk(join(ROOT, "base44"))
      .filter((f) => /entities\s*\.\s*Mission\s*\.\s*create/.test(readFileSync(f, "utf8")))
      .map((f) => f.slice(ROOT.length))
      .filter((rel) => !MISSION_CREATE_ALLOWLIST.has(rel));
    assert.deepEqual(offenders, [], `unreviewed Mission.create: ${offenders.join(", ")}`);
  });

  it("and the deployed copies of the Super Agent are byte-identical to the sources", () => {
    for (const rel of SUPER_AGENT_PATH) {
      const name = rel.split("/").pop();
      const source = readFileSync(join(ROOT, rel), "utf8");
      const copy = readFileSync(join(ROOT, "base44/functions/advance/shared", name), "utf8");
      assert.equal(copy, source, `${name} drifted between base44/shared and functions/advance/shared`);
    }
  });
});
