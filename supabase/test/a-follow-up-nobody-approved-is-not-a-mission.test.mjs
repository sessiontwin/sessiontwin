/**
 * THE APPROVAL GATE, WHICH IS THE WHOLE SAFETY ARGUMENT OF THIS MECHANISM.
 *
 * A subscription lets a machine-detected change put a question in front of the
 * founder. Everything that keeps that from becoming "a machine starts work"
 * lives in two places, and this file breaks both:
 *
 *   · THE SHAPE. Proposing creates ONE `approvals` row and NOTHING ELSE. There
 *     is no objective, so there is nothing for advance's enqueue loop to pick
 *     up — not this tick, not any tick, not after a predicate somewhere else
 *     changes. The obvious alternative (create the objective as `blocked` and
 *     unblock on approval) reads fine and is wrong: `blocked` is inside
 *     OPEN_OBJECTIVE_STATUSES, so a proposal parked there is a proposal INSIDE
 *     the machinery. The source assertions below hold the shape.
 *   · THE ADMISSION. `admissionFor` requires answered AND answered_by human
 *     AND an approving word AND not-already-admitted. Dropping any one of the
 *     four is a live hole, and the second is the §19 one: `answer/index.ts`
 *     writes `answered_by: "human"` only for a browser session, so admitting on
 *     `answered` alone would let any machine holding a workspace token approve
 *     the company's own follow-up work.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");
const subs = await import(pathToFileURL(join(ROOT, "functions/_shared/department-subscriptions.ts")).href);
const fold = await import(pathToFileURL(join(ROOT, "functions/_shared/twin-fold.ts")).href);
const WORKSPACE_SRC = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");

const {
  matchSubscriptions, admissionFor, subscriptionApprovalPattern, renderTemplate,
  isApprovingAnswer, isGradedDepartment, isSubscribableDelta,
  SUBSCRIPTION_PATTERN_PREFIX, GRADED_DEPARTMENTS, SUBSCRIBABLE_DELTAS, APPROVING_ANSWERS,
} = subs;

const DELTA = {
  kind: "product_changed",
  subject_id: "v1",
  facts: { mission_id: "m1", repo: "acme/app", department_id: "engineering" },
};

const SUB = {
  id: "s1",
  on_delta: "product_changed",
  department_id: "content",
  status: "active",
  title_template: "Write up what shipped in {{repo}}",
  goal_template: "Engineering verdict {{subject_id}} passed on mission {{mission_id}}. Write the note.",
  done_when: "proof-note",
};

describe("the shape: proposing creates a question and nothing else", () => {
  it("the propose block inserts into approvals and NOT into objectives", () => {
    const start = WORKSPACE_SRC.indexOf("/* ── 3. PROPOSE ─");
    const end = WORKSPACE_SRC.indexOf("twinReport.seq = twinSeq;");
    assert.ok(start > 0 && end > start, "the propose block must be findable — this test pins its shape");
    const block = WORKSPACE_SRC.slice(start, end);
    assert.ok(block.includes('sr.from("approvals").insert('), "a proposal is an approval");
    assert.ok(
      !block.includes('from("objectives")'),
      "PROPOSING MUST NOT TOUCH objectives — an objective is enqueueable and a question is not",
    );
    assert.ok(!block.includes('from("missions")'), "and it must not touch missions either");
  });

  it("the proposal card is kind 'judgment' — nothing is leased, so nothing resumes on an answer", () => {
    const start = WORKSPACE_SRC.indexOf("/* ── 3. PROPOSE ─");
    const block = WORKSPACE_SRC.slice(start, WORKSPACE_SRC.indexOf("twinReport.seq = twinSeq;"));
    assert.ok(block.includes('kind: "judgment"'));
    assert.ok(!block.includes('kind: "operational"'), "operational promises a lease release nobody performs");
  });

  it("the admit block creates the objective, and only after admissionFor said yes", () => {
    const start = WORKSPACE_SRC.indexOf("/* ── 1. ADMIT ─");
    const end = WORKSPACE_SRC.indexOf("/* ── 2. FOLD ─");
    assert.ok(start > 0 && end > start);
    const block = WORKSPACE_SRC.slice(start, end);
    assert.ok(block.includes("admissionFor(row)"), "every admission goes through the gate");
    assert.ok(block.includes('from("objectives")'), "admitting is where an objective is born");
    // The gate must be consulted BEFORE the insert, not after it.
    assert.ok(
      block.indexOf("admissionFor(row)") < block.indexOf('from("objectives")'),
      "the objective must not be created before the gate has spoken",
    );
  });

  it("the follow-up objective carries a ONE-STEP PLAN — reusing the existing enqueue path", () => {
    const start = WORKSPACE_SRC.indexOf("/* ── 1. ADMIT ─");
    const block = WORKSPACE_SRC.slice(start, WORKSPACE_SRC.indexOf("/* ── 2. FOLD ─"));
    assert.ok(
      block.includes("plan: [{ goal, title, done_when: doneWhenName }]"),
      "a stored plan step is what observeObjectivePlanAdvance already turns into a mission — a second enqueue would be a second queue",
    );
  });
});

describe("admission: four gates, four named refusals", () => {
  const base = {
    id: "ap1",
    pattern: subscriptionApprovalPattern("content", DELTA),
    answered: true,
    answered_by: "human",
    answer: "approve",
    objective_id: null,
  };

  it("a fully approved card admits, and recovers the department and subject from the pattern", () => {
    const r = admissionFor(base);
    assert.equal(r.ok, true);
    assert.equal(r.admission.department_id, "content");
    assert.equal(r.admission.subject_id, "v1");
    assert.equal(r.admission.delta_kind, "product_changed");
  });

  it("STILL OPEN does not admit", () => {
    const r = admissionFor({ ...base, answered: false });
    assert.equal(r.ok, false);
    assert.equal(r.refusal.reason, "not_answered");
  });

  it("A MACHINE ANSWER DOES NOT ADMIT — §19, and this is the hole a token would open", () => {
    // answer/index.ts writes answered_by:null for every non-browser principal.
    const r = admissionFor({ ...base, answered_by: null });
    assert.equal(r.ok, false);
    assert.equal(r.refusal.reason, "not_human");
    for (const word of ["twin", "policy", "", "machine"]) {
      assert.equal(admissionFor({ ...base, answered_by: word }).ok, false, `answered_by=${word} must not admit`);
    }
  });

  it("A DENIAL DOES NOT ADMIT — an answer is not a yes", () => {
    for (const word of ["deny", "no", "later", ""]) {
      const r = admissionFor({ ...base, answer: word });
      assert.equal(r.ok, false, `answer=${word} must not admit`);
      assert.equal(r.refusal.reason, word === "" ? "not_approving" : "not_approving");
    }
    for (const word of APPROVING_ANSWERS) {
      assert.equal(admissionFor({ ...base, answer: word }).ok, true, `${word} should admit`);
      assert.equal(admissionFor({ ...base, answer: word.toUpperCase() }).ok, true, "case does not change consent");
    }
  });

  it("ALREADY ADMITTED does not admit twice — the objective_id link is the idempotency key", () => {
    const r = admissionFor({ ...base, objective_id: "o9" });
    assert.equal(r.ok, false);
    assert.equal(r.refusal.reason, "already_admitted");
  });

  it("an approval that is not a subscription card is refused by name, not silently skipped", () => {
    const r = admissionFor({ ...base, pattern: "super agent escalation: mission_stalled" });
    assert.equal(r.ok, false);
    assert.equal(r.refusal.reason, "not_a_subscription");
  });

  it("a subject id containing a colon does not shift the department field", () => {
    const odd = { ...DELTA, subject_id: "v:1:2" };
    const r = admissionFor({ ...base, pattern: subscriptionApprovalPattern("content", odd) });
    assert.equal(r.ok, true);
    assert.equal(r.admission.department_id, "content");
    assert.equal(r.admission.subject_id, "v:1:2");
  });
});

describe("matching: which subscriptions may fire at all", () => {
  it("a graded department on a subscribable delta produces one proposal", () => {
    const { proposals, refusals } = matchSubscriptions([DELTA], [SUB]);
    assert.equal(proposals.length, 1);
    assert.equal(refusals.length, 0);
    assert.equal(proposals[0].department_id, "content");
    assert.equal(proposals[0].done_when, "proof-note");
    assert.match(proposals[0].pattern, new RegExp(`^${SUBSCRIPTION_PATTERN_PREFIX}:product_changed:content:v1$`));
  });

  it("A DEPARTMENT WITH NO GRADER IS REFUSED BY NAME — not silently skipped", () => {
    const { proposals, refusals } = matchSubscriptions([DELTA], [{ ...SUB, department_id: "social" }]);
    assert.equal(proposals.length, 0);
    assert.equal(refusals[0].reason, "department_has_no_grader");
    assert.match(refusals[0].why, /UNVERIFIED/);
  });

  it("a delta that can be stored but cannot fire is refused by name", () => {
    const { proposals, refusals } = matchSubscriptions(
      [{ kind: "employee_hired", subject_id: "a1", facts: {} }],
      [{ ...SUB, on_delta: "employee_hired" }],
    );
    assert.equal(proposals.length, 0);
    assert.equal(refusals[0].reason, "delta_not_subscribable");
  });

  it("a retired subscription fires nothing", () => {
    assert.equal(matchSubscriptions([DELTA], [{ ...SUB, status: "retired" }]).proposals.length, 0);
  });

  it("a malformed subscription is refused rather than half-applied", () => {
    assert.equal(matchSubscriptions([DELTA], [{ ...SUB, goal_template: "" }]).refusals[0].reason, "subscription_malformed");
  });

  it("no deltas means no proposals, whatever is subscribed", () => {
    assert.equal(matchSubscriptions([], [SUB]).proposals.length, 0);
    assert.equal(matchSubscriptions(null, [SUB]).proposals.length, 0);
  });

  it("the pattern is DERIVED and therefore stable across ticks — the dedupe depends on it", () => {
    const a = subscriptionApprovalPattern("content", DELTA);
    const b = subscriptionApprovalPattern("content", DELTA);
    assert.equal(a, b);
    assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(a), "a timestamp in the pattern would raise a new card every five minutes");
  });

  it("proposals come out in a total order", () => {
    const deltas = [
      { ...DELTA, subject_id: "v3" },
      { ...DELTA, subject_id: "v1" },
      { ...DELTA, subject_id: "v2" },
    ];
    const got = matchSubscriptions(deltas, [SUB]).proposals.map((p) => p.pattern);
    assert.deepEqual(got, [...got].sort());
  });
});

describe("templates carry measured facts and nothing else", () => {
  it("known tokens are substituted from the delta", () => {
    assert.equal(
      renderTemplate("shipped in {{repo}} via {{mission_id}}", DELTA),
      "shipped in acme/app via m1",
    );
  });

  it("AN UNKNOWN TOKEN IS LEFT VISIBLE, never blanked", () => {
    // "write about " is invisibly wrong and gets executed; "{{mision_id}}" is
    // visibly wrong and gets fixed.
    assert.equal(renderTemplate("about {{mision_id}}", DELTA), "about {{mision_id}}");
  });

  it("a missing fact leaves the token rather than producing an empty sentence", () => {
    assert.equal(renderTemplate("in {{repo}}", { ...DELTA, facts: {} }), "in {{repo}}");
  });

  it("the substitution vocabulary cannot reach anything a model wrote", () => {
    // The only inputs are the delta's own facts, and a delta is built by
    // diffTwin from rows — never from generated text.
    const rendered = renderTemplate("{{subject_id}}|{{mission_id}}|{{repo}}|{{department_id}}", DELTA);
    assert.equal(rendered, "v1|m1|acme/app|engineering");
  });
});

describe("the two closed lists", () => {
  it("only product_changed may propose today", () => {
    assert.deepEqual([...SUBSCRIBABLE_DELTAS], ["product_changed"]);
    assert.equal(isSubscribableDelta("product_changed"), true);
    for (const k of fold.TWIN_DELTA_KINDS.filter((k) => k !== "product_changed")) {
      assert.equal(isSubscribableDelta(k), false);
    }
  });

  it("every subscribable delta is a delta the fold can actually emit", () => {
    for (const d of SUBSCRIBABLE_DELTAS) {
      assert.ok(fold.isTwinDeltaKind(d), `${d} is not a kind diffTwin emits — the row could never fire`);
    }
  });

  it("graded departments are exactly the ones with a grader", () => {
    assert.equal(isGradedDepartment("content"), true);
    assert.equal(isGradedDepartment("engineering"), false, "engineering has per-path suites, not a department grader");
    assert.equal(isGradedDepartment(""), false);
    assert.equal(isGradedDepartment(null), false);
  });

  it("approving answers do not include a denial", () => {
    assert.equal(isApprovingAnswer("approve"), true);
    assert.equal(isApprovingAnswer("deny"), false);
    assert.equal(isApprovingAnswer(null), false);
  });
});
