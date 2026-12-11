/**
 * Audit F186 — A RESTATED PLAN IS NOT A PLAN.
 *
 * `validateProposedPlan` is the deterministic floor between the model's answer
 * and the Needs You card the user is asked to approve, and approving it enqueues
 * paid missions. Three answers walked through it:
 *
 *   - a numbered restatement: "Step 1: <the objective>", "Step 2: <the
 *     objective>" — the label defeated both prefix checks in isRestatement;
 *   - a goal with no letters or digits ("...", "—"): it normalises to "", and
 *     isRestatement returns false on empty input;
 *   - the same step twice.
 *
 * The genuine two-step plan from a-plan-is-proposed-not-decided must still pass,
 * or the floor could pass these by refusing everything.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateProposedPlan } from "../lib/objective-plan.js";

const STATEMENT = "Add rate limiting to the public API";

const GOOD = [
  { title: "Limiter", goal: "Add a token-bucket limiter to the shared middleware, reading per-route budgets from config.", done_when: "npm-test" },
  { title: "Headers", goal: "Return X-RateLimit-Remaining and Retry-After on every public route.", done_when: "npm-test" },
];

test("a numbered restatement of the objective is refused", () => {
  for (const label of ["Step 1: ", "1. ", "Step 2 - "]) {
    const raw = [{ goal: `${label}${STATEMENT}` }, GOOD[1]];
    const got = validateProposedPlan(raw, { statement: STATEMENT });
    assert.equal(got.ok, false, `accepted: ${JSON.stringify(got.plan)}`);
    assert.match(got.reason, /restates the objective/);
  }
});

test("a step that wraps the whole objective in a few words is a restatement", () => {
  const raw = [{ goal: `Please ${STATEMENT.toLowerCase()} now.` }, GOOD[1]];
  const got = validateProposedPlan(raw, { statement: STATEMENT });
  assert.equal(got.ok, false, `accepted: ${JSON.stringify(got.plan)}`);
  assert.match(got.reason, /restates the objective/);
});

test("a goal with no letters or digits is not a step", () => {
  const raw = [{ goal: "..." }, { goal: "—" }];
  const got = validateProposedPlan(raw, { statement: STATEMENT });
  assert.equal(got.ok, false, `accepted: ${JSON.stringify(raw)}`);
  assert.match(got.reason, /no goal/);
});

test("the same step twice is not two steps", () => {
  const raw = [{ goal: "Write the code." }, { goal: "write the code" }];
  const got = validateProposedPlan(raw, { statement: STATEMENT });
  assert.equal(got.ok, false, `accepted: ${JSON.stringify(got.plan)}`);
  assert.match(got.reason, /repeats step 1/);
});

test("a genuine decomposition, including one that names the objective's words inside a narrower step, still passes", () => {
  const got = validateProposedPlan(GOOD, { statement: STATEMENT });
  assert.equal(got.ok, true, got.reason);
  const narrower = [
    { goal: "Add rate limiting to the public API's login and signup routes first, with a per-IP budget read from config." },
    GOOD[1],
  ];
  const got2 = validateProposedPlan(narrower, { statement: STATEMENT });
  assert.equal(got2.ok, true, got2.reason);
});
