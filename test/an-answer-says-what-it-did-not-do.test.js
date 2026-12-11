/**
 * An answer says what it did NOT do — Needs You, the Elena rail and the
 * employee chat all read the `answer` response, not only the button pressed.
 *
 * supabase/functions/answer/index.ts records every answer, and then says in
 * the same response what that answer did not set in motion:
 *  - the runs-exhausted payment card ("Raise the limit to let them continue,
 *    or leave it stopped?") answers `billing: { limit_raised: false, next:
 *    { do: "Nothing here raises a run limit. Subscribe from Settings → Plan
 *    ..." } }`;
 *  - an approved Mac plan that was not adopted answers `plan_adopted: false`
 *    (+ `plan_adopt_error`);
 *  - an operational approval whose lease was not given back answers
 *    `lease_released: false` + `lease_release_error`.
 *
 * The SPA threw the response away. The user pressed Approve on "raise the limit",
 * read "Recorded: Approve", the card left Needs You (and advance does not ask
 * again this period), and the company stayed stopped. The rail said "The
 * company continues from this decision." for the same card.
 *
 * These tests run the real handleApprove body and the real judgment branches,
 * sliced out of the source and fed the plane's real response shapes — the
 * billing sentences are read out of answer/index.ts, not retyped here, so a
 * reworded plane sentence cannot leave this test asserting a stale string.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as osUi from "../src/lib/os-ui.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const OS = read("src/pages/OS.runtime.jsx");
const RAIL = read("src/components/os/ChatRail.jsx");
const EMP = read("src/components/os/views/EmployeeChatView.jsx");
const ANSWER = read("supabase/functions/answer/index.ts");

/* ---- the plane's own words, read from the handler ---- */
function planeSentence(lead) {
  const re = new RegExp(`do: "(${lead}[^"]*)"\\s*\\n\\s*\\+ "([^"]*)"`);
  const m = ANSWER.match(re);
  assert.ok(m, `HARNESS: billing next.do starting "${lead}" not found in answer/index.ts`);
  return m[1] + m[2];
}
const BILLING_APPROVE_DO = planeSentence("Nothing here raises a run limit\\.");
const BILLING_DENY_DO = planeSentence("Left stopped\\.");
const LEASE_RELEASE_FAILED = (ANSWER.match(/const LEASE_RELEASE_FAILED = "([^"]+)"/) || [])[1];
const PLAN_DECISION_FAILED = (ANSWER.match(/const PLAN_DECISION_FAILED = "([^"]+)"/) || [])[1];
assert.ok(LEASE_RELEASE_FAILED && PLAN_DECISION_FAILED, "HARNESS: answer/index.ts error constants moved");
for (const key of ["limit_raised", "plan_adopt_error", "lease_release_error", "lease_released", "plan_adopted"]) {
  assert.ok(ANSWER.includes(key), `HARNESS: answer/index.ts no longer answers ${key}; this fixture is stale`);
}

const billingApprove = {
  ok: true, approval_id: "ap-billing", answer: "approve", answered_by: "human",
  lease_released: null, plan_adopted: null,
  billing: { limit_raised: false, plan: "free", next: { function: "billing", action: "create_checkout", do: BILLING_APPROVE_DO } },
};

/* ---- slicing ---- */
function balanced(src, openAt, open, close) {
  let depth = 0;
  for (let i = openAt; i < src.length; i += 1) {
    if (src[i] === open) depth += 1;
    else if (src[i] === close) { depth -= 1; if (depth === 0) return i; }
  }
  throw new Error("HARNESS: unbalanced");
}

/** The callback passed to `const handleApprove = useCallback(`. */
function handleApproveBody() {
  const at = OS.indexOf("const handleApprove = useCallback(");
  assert.ok(at > -1, "HARNESS: handleApprove not found in OS.runtime.jsx");
  const open = OS.indexOf("(", at + "const handleApprove = useCallback".length);
  const inner = OS.slice(open + 1, balanced(OS, open, "(", ")"));
  return inner.slice(0, inner.lastIndexOf(",", inner.lastIndexOf("["))).trim();
}

/** `if (judgment) { ... }` right after `const judgment = parseJudgmentFromChat(q);`. */
function judgmentBranch(src, file) {
  const at = src.indexOf("const judgment = parseJudgmentFromChat(q);");
  assert.ok(at > -1, `HARNESS: judgment rung not found in ${file}`);
  const ifAt = src.indexOf("if (judgment) {", at);
  const open = src.indexOf("{", ifAt);
  return src.slice(ifAt, balanced(src, open, "{", "}") + 1);
}

async function runApprove(planeResponse, answer) {
  const shown = { toast: [], loadErr: [] };
  // eslint-disable-next-line no-new-func
  const fn = new Function(
    "client", "approveDecision", "setApproving", "setToast", "approvalToastMessage",
    "setOfficeAgent", "load", "workspaceId", "setLoadErr",
    `return (${handleApproveBody()});`,
  )(
    {}, async () => planeResponse, () => {}, (t) => shown.toast.push(t), osUi.approvalToastMessage,
    () => {}, async () => ({}), "ws-1", (t) => shown.loadErr.push(t),
  );
  await fn(planeResponse.approval_id, answer);
  assert.equal(shown.loadErr.length, 0, `HARNESS: handleApprove failed: ${shown.loadErr.join(" | ")}`);
  return shown.toast.join(" | ");
}

async function runRail(planeResponse, answer) {
  let messages = [];
  // eslint-disable-next-line no-new-func
  const fn = new Function(
    "judgment", "approveDecision", "client", "setMessages", "onJudgmentAnswered", "answerDidNotDo",
    `return (async () => { ${judgmentBranch(RAIL, "ChatRail.jsx")} })();`,
  );
  await fn(
    { approvalId: planeResponse.approval_id, answer }, async () => planeResponse, {},
    (u) => { messages = typeof u === "function" ? u(messages) : u; }, () => {}, osUi.answerDidNotDo,
  );
  return messages.map((m) => m.text).join(" | ");
}

async function runEmployee(planeResponse, answer) {
  const said = [];
  // eslint-disable-next-line no-new-func
  const fn = new Function(
    "judgment", "approveDecision", "client", "reply", "onEffectComplete", "answerDidNotDo",
    `return (async () => { ${judgmentBranch(EMP, "EmployeeChatView.jsx")} })();`,
  );
  await fn(
    { approvalId: planeResponse.approval_id, answer }, async () => planeResponse, {},
    async (m) => { said.push(m.text); }, () => {}, osUi.answerDidNotDo,
  );
  return said.join(" | ");
}

/* ---- Needs You ---- */
test("Needs You: approving 'raise the limit' repeats the plane's sentence that no limit moved", async () => {
  const said = await runApprove(billingApprove, "approve");
  assert.ok(said.includes(BILLING_APPROVE_DO),
    `the plane said "${BILLING_APPROVE_DO.slice(0, 60)}…"; the page said: ${said}`);
  assert.match(said, /^Recorded: Approve/, "what was recorded is still said first");
});

test("Needs You: leaving it stopped says it stays stopped", async () => {
  const said = await runApprove({
    ...billingApprove, answer: "deny",
    billing: { limit_raised: false, plan: "free", next: { do: BILLING_DENY_DO } },
  }, "deny");
  assert.ok(said.includes(BILLING_DENY_DO), `the plane said "${BILLING_DENY_DO.slice(0, 40)}…"; the page said: ${said}`);
});

test("Needs You: an approved plan that was not adopted says so, with the plane's reason", async () => {
  const said = await runApprove({
    ok: true, approval_id: "ap-plan", answer: "approve", answered_by: "human",
    lease_released: null, plan_adopted: false, plan_adopt_error: PLAN_DECISION_FAILED,
  }, "approve");
  assert.ok(said.includes(PLAN_DECISION_FAILED), `plan_adopted:false; the page said: ${said}`);
});

test("Needs You: an approved plan that lost the race (no error text) still says it was not adopted", async () => {
  const said = await runApprove({
    ok: true, approval_id: "ap-plan", answer: "approve", answered_by: "human",
    lease_released: null, plan_adopted: false,
  }, "approve");
  assert.match(said, /plan was not adopted/i, `plan_adopted:false; the page said: ${said}`);
});

test("Needs You: a lease that was not given back says the mission was not released", async () => {
  const said = await runApprove({
    ok: true, approval_id: "ap-op", answer: "approve", answered_by: "human",
    lease_released: false, lease_release_error: LEASE_RELEASE_FAILED, plan_adopted: null,
  }, "approve");
  assert.ok(said.includes(LEASE_RELEASE_FAILED), `lease_released:false; the page said: ${said}`);
});

test("Needs You: an answer that left nothing undone still reads exactly 'Recorded: …' (no invented caveat)", async () => {
  assert.equal(await runApprove({
    ok: true, approval_id: "ap-1", answer: "approve", answered_by: "human",
    lease_released: true, plan_adopted: null,
  }, "approve"), "Recorded: Approve");
  assert.equal(await runApprove({
    ok: true, approval_id: "ap-2", answer: "approve", answered_by: "human",
    lease_released: null, plan_adopted: true,
  }, "approve"), "Recorded: Approve");
  // A plan the user DECLINED is plan_adopted:false by design, with no error — not a failure.
  assert.equal(await runApprove({
    ok: true, approval_id: "ap-3", answer: "deny", answered_by: "human",
    lease_released: null, plan_adopted: false,
  }, "deny"), "Recorded: Deny");
});

/* ---- the Elena rail ---- */
test("Elena rail: 'Approve: <id>' on the billing card does not say the company continues", async () => {
  const said = await runRail(billingApprove, "approve");
  assert.doesNotMatch(said, /continues from this decision/i, `the rail said: ${said}`);
  assert.ok(said.includes(BILLING_APPROVE_DO), `the plane said no limit moved; the rail said: ${said}`);
});

test("Elena rail: an ordinary approve keeps its sentence", async () => {
  const said = await runRail({
    ok: true, approval_id: "ap-1", answer: "approve", answered_by: "human", lease_released: null, plan_adopted: null,
  }, "approve");
  assert.equal(said, "Judgment recorded: approve. The company continues from this decision.");
});

/* ---- the employee chat ---- */
test("Employee chat: 'Approve: <id>' on the billing card repeats that no limit moved", async () => {
  const said = await runEmployee(billingApprove, "approve");
  assert.ok(said.includes(BILLING_APPROVE_DO), `the plane said no limit moved; the employee said: ${said}`);
});
