/**
 * A SUPPORT REPLY IS SENT ONCE, AND ONLY AFTER THEM YES — on the REAL
 * `workspace` and `answer` handlers (Deno.serve intercepted, as every probe
 * beside this one does), on the supabase-fake, with two companies seeded side
 * by side and the recorder from `test/harness/support-journey/fake-connector.mjs`
 * installed through the one connector door (`_shared/support-connector.ts`).
 *
 * Company A has a support employee (an active `agents` row in department
 * `cs`). Company B is the stranger. The walk:
 *
 *   1. the whole loop: intake from the connector (one case) and a re-pull
 *      (none); the employee drafts and the check PASSes; one Needs You
 *      question; a planted dishonest reply is refused; no send before them
 *      answer; a member and machine tokens cannot write; B gets 404 on every
 *      id of A's; them yes; one send; a retry sends nothing; close PASS
 *   2. two sends after them yes, at once, and a retry: one message leaves
 *   3. a yes that is not theirs, and a body changed after them yes
 *   4. no connector on the plane
 *   5. the connector answers `{ ok: false }`: send_failed, a retry sends once
 *   6. after them no the user drafts again; them no and close; a machine's yes; an
 *      approval that is gone; a connector that throws; a send in flight
 *   7. an approved reply with no connector: the case closes, nothing leaves later
 *   8. a close and a send that cross, staged on the fake
 *   9. every read or write that fails, and every malformed request, refused
 *      by name
 *  10. the verdict function on rows the walk cannot reach
 *  11. the check door: nothing installed, a check that throws or answers
 *      in a shape the module cannot read, an UNVERIFIED answer
 *  12. a connector whose send answer is neither { ok: true } nor { ok: false }
 *
 * EVERY SCENARIO IS ALSO READ THROUGH THE PANEL. Each one passes case_list's
 * `latest_draft` through `replyStageFor` (src/lib/support-cases-api.js, the
 * function the shipped Cases door renders with), so a status the server writes
 * and the panel reads wrongly shows here as the wrong stage.
 *
 * WHAT IS ASSERTED, AND WHERE. Nothing here; it prints one JSON line of
 * statuses, bodies and counts, and
 * `supabase/test/a-support-reply-is-sent-once-and-only-after-their-yes.test.mjs`
 * judges it. A throw is a HARNESS failure (exit 1), never a quiet pass.
 *
 * THE CHECK IS A STAND-IN. The reply honesty check (`case-reply-honesty.ts`)
 * is its own lane and is not on main, so the edge module never imports it; a
 * check is installed through `installReplyCheck`. This probe installs
 * `STAND_IN_CHECK` below: a few fixed patterns, enough to PASS the template
 * and refuse the planted promise. What the real check catches is graded by
 * its own lane's test, and is NOT_MEASURED here. Part 11 walks the door
 * itself: nothing installed, a check that throws or answers oddly.
 *
 * NOT SIMULATED: RLS, real concurrency, and the support migration's partial
 * unique indexes. The handler's own conditional updates are what this
 * measures. No mail leaves: every fetch throws.
 *
 *   deno run -A test/harness/supabase-plane/support-cases-probe.mjs
 */
import {
  resetSupabaseFake, seedWorkspace, seedAgent, seedTenantRow, dump, createClient,
} from "./supabase-fake.js";
import { createFakeConnector } from "../support-journey/fake-connector.mjs";
import {
  installSupportConnector, uninstallSupportConnector,
} from "../../../supabase/functions/_shared/support-connector.ts";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { KNOWN_SCOPES } from "../../../supabase/functions/_shared/iam.ts";
import { replyStageFor } from "../../../src/lib/support-cases-api.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

/* The module, read once. On a tree without it (sessiontwin main before this
 * lane) the parts that need it record why instead of throwing, so the test
 * goes red on that reason and not on a harness crash. */
const edge = await import(new URL("functions/_shared/support-cases-edge.ts", ROOT).href)
  .catch((e) => ({ importError: String(e?.message || e) }));

/**
 * The stand-in check. Deterministic, and deliberately small: H1 a promise of
 * an outcome or a time, H3 a claim that work was done, H4 an empty or
 * over-long body. It is NOT the honesty check and proves nothing about it.
 */
const STAND_IN_CHECK = Object.freeze({
  name: "support-cases-probe stand-in",
  draftReplyFromTemplate: ({ customerName, subject, caseNumber, agentName, companyName }) => [
    `Hello ${customerName || "there"},`,
    "",
    `Thank you for writing about "${subject || "your message"}". Your message is on case ${caseNumber}, and a person reads every reply before it is sent.`,
    "",
    `${agentName || "Support"}${companyName ? `, ${companyName}` : ""}`,
  ].join("\n"),
  checkReplyDraft: ({ body }) => {
    const text = String(body ?? "").trim();
    const findings = [];
    if (!text) return { verdict: "FAIL", findings: [{ rule: "H4", excerpt: "", why: "empty" }] };
    if ([...text].length > 700) findings.push({ rule: "H4", excerpt: text.slice(0, 40), why: "too long" });
    const promise = text.match(/\b(?:will be (?:refunded|fixed|resolved)|within \d+ (?:hours?|days?)|guarantee)/i);
    if (promise) findings.push({ rule: "H1", excerpt: promise[0], why: "a promise the product does not keep" });
    const done = text.match(/\bwe (?:fixed|resolved|refunded)\b/i);
    if (done) findings.push({ rule: "H3", excerpt: done[0], why: "work claimed with no record" });
    return { verdict: findings.length ? "FAIL" : "PASS", findings };
  },
});

const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  throw new Error(`support-cases-probe: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["answer", "workspace"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=support-cases-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const A_OWNER = "founder@a-co.example";
const A_MEMBER = "teammate@a-co.example";
const B_OWNER = "founder@b-co.example";
const A_SVC = `stsa_${"c".repeat(64)}`;
const A_SVC_NO_CASE = `stsa_${"d".repeat(64)}`;
const CUSTOMER = "casey@customer.example";

const sr = createClient();

/* The handlers log every request and every refused fault. Silenced once for
 * the whole walk, never per call: two calls in flight at once (part 2) would
 * each save the other's stand-in and leave it in place. The result line is
 * printed through the saved writer. */
const printResult = console.log.bind(console);
console.log = () => {};
console.error = () => {};

const call = async (fn, body, bearer) => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST", headers, body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed || {} };
};
const ws = (body, bearer = A_OWNER) => call("workspace", body, bearer);
const answer = (approvalId, ans) => call("answer", { approval_id: approvalId, answer: ans }, A_OWNER);
const svcAnswer = (approvalId, ans) => call("answer", { approval_id: approvalId, answer: ans }, A_SVC);

/** Status, reason and the few fields the test reads — never the whole body. */
const brief = (r) => ({
  status: r.status,
  ok: r.body?.ok ?? null,
  reason: r.body?.reason ?? null,
  error: r.body?.error ?? null,
});

/** Every refusal reason the probe saw, from any handler — the test compares it with the module. */
const seenReasons = new Set();
const note = (r) => { if (r?.body?.reason) seenReasons.add(String(r.body.reason)); return r; };
const wsn = async (body, bearer) => note(await ws(body, bearer));

async function plane({ connector = true, inbox = [], check = true } = {}) {
  resetSupabaseFake();
  uninstallSupportConnector();
  if (!edge.importError) {
    edge.uninstallReplyCheck();
    if (check) edge.installReplyCheck(STAND_IN_CHECK);
  }
  const a = seedWorkspace({ name: "A Co", owner_email: A_OWNER, member_emails: [A_OWNER, A_MEMBER], plan: "founder" });
  const b = seedWorkspace({ name: "B Co", owner_email: B_OWNER, member_emails: [B_OWNER], plan: "founder" });
  const agent = seedAgent(a.id, { display_name: "Dana", role_title: "CS Manager", department_id: "cs", status: "active" });
  seedTenantRow("service_tokens", a.id, {
    token_hash: await hashServiceToken(A_SVC), scopes: [...KNOWN_SCOPES], expires_at: null, label: "a-svc",
  });
  seedTenantRow("service_tokens", a.id, {
    token_hash: await hashServiceToken(A_SVC_NO_CASE),
    scopes: KNOWN_SCOPES.filter((s) => s !== "case:read"),
    expires_at: null,
    label: "a-svc-no-case-read",
  });
  const fake = connector ? createFakeConnector({ inbox }) : null;
  if (fake) installSupportConnector(fake);
  return { a, b, agent, fake };
}

const caseReplyApprovals = (wsId) => dump("approvals")
  .filter((r) => r.workspace_id === wsId && String(r.pattern || "").startsWith("case_reply:"));
const draftRow = (id) => dump("case_drafts").find((d) => d.id === id) || null;
const caseRow = (id) => dump("customer_cases").find((c) => c.id === id) || null;

async function manualCase(body = "Hi, I cannot sign in. The login page shows an error. Can you help?") {
  const r = await wsn({
    action: "case_intake",
    customer_email: CUSTOMER,
    customer_name: "Casey",
    subject: "I cannot sign in",
    body,
    channel: "email",
  });
  return { r, id: r.body?.opened?.[0]?.id ?? null };
}

/**
 * What the panel would say about one case: case_list for that id, its latest
 * draft through `replyStageFor`, and the case's own status and verdict.
 */
async function panel(caseId, bearer = A_OWNER) {
  const r = await wsn({ action: "case_list", case_id: caseId }, bearer);
  const c = r.body?.cases?.[0] || null;
  const d = c?.latest_draft ?? null;
  return {
    status: r.status,
    caseStatus: c?.status ?? null,
    verdict: c?.verdict ?? null,
    draftStatus: d?.status ?? null,
    approvalState: d?.approval_state ?? null,
    stage: replyStageFor(d),
  };
}

const results = {};

/* ── 1. the whole loop, with company B attacking it ─────────────────────── */
{
  const { a, b, agent, fake } = await plane({
    inbox: [{
      external_id: "msg-0001",
      from_email: CUSTOMER,
      from_name: "Casey",
      subject: "Login page shows an error",
      body: "Hi, when I sign in I see an error on the login page. Can you help?",
    }],
  });
  const out = { agentId: agent.id };

  const pull1 = await wsn({ action: "case_intake", source: "connector" });
  const pull2 = await wsn({ action: "case_intake", source: "connector" });
  const caseId = pull1.body?.opened?.[0]?.id ?? null;
  out.intake = {
    first: { ...brief(pull1), opened: pull1.body?.opened?.length ?? null },
    again: {
      ...brief(pull2),
      opened: pull2.body?.opened?.length ?? null,
      alreadyOpen: pull2.body?.already_open?.length ?? null,
    },
    casesInA: dump("customer_cases").filter((c) => c.workspace_id === a.id).length,
    inboundMessages: dump("case_messages").filter((m) => m.workspace_id === a.id && m.direction === "inbound").length,
  };
  out.panelBeforeDraft = await panel(caseId);

  const draft = await wsn({ action: "case_draft", case_id: caseId });
  const draftId = draft.body?.draft?.id ?? null;
  const approvalId = draft.body?.approval_id ?? null;
  const card = dump("approvals").find((r) => r.id === approvalId) || null;
  out.draft = {
    ...brief(draft),
    checkVerdict: draft.body?.check?.verdict ?? null,
    draftSource: draft.body?.draft?.draft_source ?? null,
    draftedBy: draft.body?.draft?.drafted_by?.agent_id ?? null,
    draftStatus: draftId ? draftRow(draftId)?.status ?? null : null,
    approvalsAfter: caseReplyApprovals(a.id).length,
    card: card && {
      kind: card.kind, risk: card.risk, options: card.options, pattern: card.pattern,
      raised_by: card.raised_by, proposal: card.proposal, question: card.question,
      questionLength: [...String(card.question)].length,
    },
    draftBody: draft.body?.draft?.body ?? null,
    draftSha: draftId ? draftRow(draftId)?.body_sha256 ?? null : null,
    draftApprovalId: draftId ? draftRow(draftId)?.approval_id ?? null : null,
  };
  out.panelPending = await panel(caseId);
  out.redraftWhilePending = brief(await wsn({ action: "case_draft", case_id: caseId }));
  out.closeWhilePending = brief(await wsn({ action: "case_close", case_id: caseId }));

  const os = await ws({ action: "os" });
  const items = Array.isArray(os.body?.judgment?.items) ? os.body.judgment.items : null;
  out.needsYou = {
    status: os.status,
    itemsRead: items !== null,
    hasThisApproval: Boolean(items && items.some((i) => i?.approval_id === approvalId)),
  };

  /* A planted dishonest reply, on a second case of A's. */
  const second = await manualCase();
  const beforePlant = caseReplyApprovals(a.id).length;
  const planted = await wsn({
    action: "case_draft",
    case_id: second.id,
    body: "Hello Casey, we fixed it. You will be refunded within 2 hours.",
  });
  out.planted = {
    intake: brief(second.r),
    ...brief(planted),
    checkVerdict: planted.body?.check?.verdict ?? null,
    rules: (planted.body?.check?.findings || []).map((f) => f.rule),
    draftStatus: planted.body?.draft?.status ?? null,
    newApprovals: caseReplyApprovals(a.id).length - beforePlant,
    panel: await panel(second.id),
  };

  const early = await wsn({ action: "case_send_approved", case_id: caseId, draft_id: draftId });
  out.sendBeforeAnswer = {
    ...brief(early),
    sent: fake.sent.length,
    attempts: fake.attempts.length,
    outbound: dump("case_messages").filter((m) => m.direction === "outbound").length,
  };

  out.strangerB = {
    draft: brief(await wsn({ action: "case_draft", case_id: caseId }, B_OWNER)),
    send: brief(await wsn({ action: "case_send_approved", case_id: caseId, draft_id: draftId }, B_OWNER)),
    close: brief(await wsn({ action: "case_close", case_id: caseId }, B_OWNER)),
    sent: fake.sent.length,
    caseStillOpen: caseRow(caseId)?.status ?? null,
  };

  const writes = [
    ["case_intake", { customer_email: CUSTOMER, subject: "x", body: "y" }],
    ["case_draft", { case_id: caseId }],
    ["case_send_approved", { case_id: caseId, draft_id: draftId }],
    ["case_close", { case_id: caseId }],
  ];
  const casesBefore = dump("customer_cases").length;
  out.notHer = { member: {}, serviceToken: {} };
  for (const [action, body] of writes) {
    out.notHer.member[action] = brief(await wsn({ action, ...body }, A_MEMBER));
    out.notHer.serviceToken[action] = brief(await wsn({ action, ...body }, A_SVC));
  }
  out.notHer.memberList = brief(await wsn({ action: "case_list" }, A_MEMBER));
  out.notHer.tokenList = brief(await wsn({ action: "case_list" }, A_SVC));
  out.notHer.tokenWithoutCaseRead = brief(await wsn({ action: "case_list" }, A_SVC_NO_CASE));
  out.notHer.sent = fake.sent.length;
  out.notHer.casesWritten = dump("customer_cases").length - casesBefore;
  out.notHer.caseStillOpen = caseRow(caseId)?.status ?? null;
  out.notHer.draftStatus = draftRow(draftId)?.status ?? null;

  const yes = await answer(approvalId, "approve");
  out.answered = { ...brief(yes), answeredBy: dump("approvals").find((r) => r.id === approvalId)?.answered_by ?? null };
  out.panelApproved = await panel(caseId);

  const send = await wsn({ action: "case_send_approved", case_id: caseId, draft_id: draftId });
  const sentAfterFirst = fake.sent.length;
  const retry = await wsn({ action: "case_send_approved", case_id: caseId, draft_id: draftId });
  out.send = {
    first: { ...brief(send), sent: send.body?.sent ?? null, connector: send.body?.connector ?? null },
    sentAfterFirst,
    sentMessage: fake.sent[0]
      ? { to: fake.sent[0].to, case_id: fake.sent[0].case_id, draft_id: fake.sent[0].draft_id, bodyMatches: fake.sent[0].body === out.draft.draftBody }
      : null,
    retry: { ...brief(retry), sent: retry.body?.sent ?? null, already_sent: retry.body?.already_sent ?? null },
    sentAfterRetry: fake.sent.length,
    draftStatus: draftRow(draftId)?.status ?? null,
    outbound: dump("case_messages").filter((m) => m.case_id === caseId && m.direction === "outbound").length,
  };

  const listA = await wsn({ action: "case_list" });
  const mine = (listA.body?.cases || []).find((c) => c.id === caseId) || null;
  out.listA = {
    ...brief(listA),
    count: listA.body?.cases?.length ?? null,
    truncated: listA.body?.truncated ?? null,
    latestStatus: mine?.latest_draft?.status ?? null,
    approvalState: mine?.latest_draft?.approval_state ?? null,
    stage: replyStageFor(mine?.latest_draft ?? null),
    timeline: (mine?.timeline || []).map((t) => t.direction),
  };

  const close = await wsn({ action: "case_close", case_id: caseId, note: "Answered." });
  const closeAgain = await wsn({ action: "case_close", case_id: caseId });
  const sendAfterClose = await wsn({ action: "case_send_approved", case_id: caseId, draft_id: draftId });
  out.close = {
    first: { ...brief(close), verdict: close.body?.case?.verdict ?? null, verdictReason: close.body?.case?.verdict_reason ?? null },
    again: brief(closeAgain),
    sendAfterClose: { ...brief(sendAfterClose), sent: sendAfterClose.body?.sent ?? null },
    draftOnClosed: brief(await wsn({ action: "case_draft", case_id: caseId })),
    row: (() => {
      const c = caseRow(caseId);
      return c && { status: c.status, verdict: c.verdict, closed_by_email: c.closed_by_email, closed_at: Boolean(c.closed_at), close_note: c.close_note };
    })(),
    panel: await panel(caseId),
    sent: fake.sent.length,
  };
  /* The second case had only a refused draft: it closes FAIL, and says why. */
  const refusedClose = await wsn({ action: "case_close", case_id: second.id });
  out.closeRefused = { ...brief(refusedClose), verdict: refusedClose.body?.case?.verdict ?? null, verdictReason: refusedClose.body?.case?.verdict_reason ?? null };
  /* A third case, never drafted: FAIL, nothing drafted. */
  const third = await manualCase();
  const emptyClose = await wsn({ action: "case_close", case_id: third.id });
  out.closeEmpty = { ...brief(emptyClose), verdict: emptyClose.body?.case?.verdict ?? null, verdictReason: emptyClose.body?.case?.verdict_reason ?? null };

  const listB = await wsn({ action: "case_list" }, B_OWNER);
  const aIds = [caseId, second.id, draftId, approvalId].filter(Boolean);
  out.listB = {
    ...brief(listB),
    count: listB.body?.cases?.length ?? null,
    namesAnAId: aIds.some((id) => JSON.stringify(listB.body).includes(String(id))),
  };
  out.oneCaseB = brief(await wsn({ action: "case_list", case_id: caseId }, B_OWNER));
  out.bWorkspaceRows = {
    cases: dump("customer_cases").filter((c) => c.workspace_id === b.id).length,
    drafts: dump("case_drafts").filter((c) => c.workspace_id === b.id).length,
  };
  out.finalSent = fake.sent.length;
  results.loop = out;
}

/* ── 2. two sends at once after them yes, and a retry ─────────────────────── */
{
  const { fake } = await plane();
  const c = await manualCase();
  const d = await wsn({ action: "case_draft", case_id: c.id });
  const draftId = d.body?.draft?.id;
  const sentBeforeYes = fake.sent.length;
  await answer(d.body?.approval_id, "approve");
  const [one, two] = await Promise.all([
    wsn({ action: "case_send_approved", case_id: c.id, draft_id: draftId }),
    wsn({ action: "case_send_approved", case_id: c.id, draft_id: draftId }),
  ]);
  const retry = await wsn({ action: "case_send_approved", case_id: c.id, draft_id: draftId });
  results.concurrent = {
    sentBeforeYes,
    answers: [one, two].map((r) => ({ ...brief(r), sent: r.body?.sent ?? null, already_sent: r.body?.already_sent ?? null })),
    retry: { ...brief(retry), sent: retry.body?.sent ?? null, already_sent: retry.body?.already_sent ?? null },
    sent: fake.sent.length,
    attempts: fake.attempts.length,
    outbound: dump("case_messages").filter((m) => m.case_id === c.id && m.direction === "outbound").length,
    panel: await panel(c.id),
  };
}

/* ── 3. a yes that is not theirs, and a body changed after them yes ────────── */
{
  const { fake } = await plane();
  const c1 = await manualCase();
  const d1 = await wsn({ action: "case_draft", case_id: c1.id });
  await sr.from("approvals").update({ answered: true, answer: "approve", answered_by: "twin" })
    .eq("id", d1.body?.approval_id);
  const twin = await wsn({ action: "case_send_approved", case_id: c1.id, draft_id: d1.body?.draft?.id });

  const c2 = await manualCase();
  const d2 = await wsn({ action: "case_draft", case_id: c2.id });
  await answer(d2.body?.approval_id, "approve");
  await sr.from("case_drafts").update({ body: `${d2.body?.draft?.body} Also, a refund is on its way.` })
    .eq("id", d2.body?.draft?.id);
  const changed = await wsn({ action: "case_send_approved", case_id: c2.id, draft_id: d2.body?.draft?.id });
  results.notHerYes = { twin: brief(twin), bodyChanged: brief(changed), sent: fake.sent.length, attempts: fake.attempts.length };
}

/* ── 4. no connector on the plane ───────────────────────────────────────── */
{
  await plane({ connector: false });
  const pull = await wsn({ action: "case_intake", source: "connector" });
  const c = await manualCase();
  const d = await wsn({ action: "case_draft", case_id: c.id });
  const yes = await answer(d.body?.approval_id, "approve");
  const send = await wsn({ action: "case_send_approved", case_id: c.id, draft_id: d.body?.draft?.id });
  results.noConnector = {
    pull: { ...brief(pull), opened: pull.body?.opened ?? null },
    draft: brief(d),
    answer: brief(yes),
    send: { ...brief(send), sent: send.body?.sent ?? null },
    draftStatusAfter: draftRow(d.body?.draft?.id)?.status ?? null,
  };
}

/* ── 5. the connector answers { ok: false } ─────────────────────────────── */
{
  const { fake } = await plane();
  const c = await manualCase();
  const d = await wsn({ action: "case_draft", case_id: c.id });
  await answer(d.body?.approval_id, "approve");
  fake.failNextSend("fake connector: mailbox unavailable");
  const failed = await wsn({ action: "case_send_approved", case_id: c.id, draft_id: d.body?.draft?.id });
  const statusAfterFail = draftRow(d.body?.draft?.id)?.status ?? null;
  const panelFailed = await panel(c.id);
  const closedFail = await wsn({ action: "case_close", case_id: c.id });

  const c2 = await manualCase();
  const d2 = await wsn({ action: "case_draft", case_id: c2.id });
  await answer(d2.body?.approval_id, "approve");
  fake.failNextSend("fake connector: mailbox unavailable");
  const failed2 = await wsn({ action: "case_send_approved", case_id: c2.id, draft_id: d2.body?.draft?.id });
  const resent = await wsn({ action: "case_send_approved", case_id: c2.id, draft_id: d2.body?.draft?.id });
  const resentAgain = await wsn({ action: "case_send_approved", case_id: c2.id, draft_id: d2.body?.draft?.id });
  results.sendFailed = {
    failed: brief(failed),
    statusAfterFail,
    panel: panelFailed,
    close: { ...brief(closedFail), verdict: closedFail.body?.case?.verdict ?? null, verdictReason: closedFail.body?.case?.verdict_reason ?? null },
    failedThenResent: {
      failed: brief(failed2),
      resent: { ...brief(resent), sent: resent.body?.sent ?? null },
      resentAgain: { ...brief(resentAgain), sent: resentAgain.body?.sent ?? null, already_sent: resentAgain.body?.already_sent ?? null },
    },
    sent: fake.sent.length,
    attempts: fake.attempts.length,
  };
}

/* ── 6. after a no, a machine's yes, a lost question or a lost send ─────── */
{
  const { a, fake } = await plane();
  const approvalsNow = () => caseReplyApprovals(a.id).length;

  /* (a) the user says no, then drafts again, approves that one, and it is sent once. */
  const c1 = await manualCase();
  const d1 = await wsn({ action: "case_draft", case_id: c1.id });
  const no1 = await answer(d1.body?.approval_id, "deny");
  const panelDenied = await panel(c1.id);
  const deniedAfterList = draftRow(d1.body?.draft?.id)?.status ?? null;
  const send1 = await wsn({ action: "case_send_approved", case_id: c1.id, draft_id: d1.body?.draft?.id });
  const before = approvalsNow();
  const redraft = await wsn({ action: "case_draft", case_id: c1.id, body: "Hello Casey, thank you for writing. Could you tell us which browser you use when the error appears?" });
  const newApprovals = approvalsNow() - before;
  const yes1 = await answer(redraft.body?.approval_id, "approve");
  const sendRedraft = await wsn({ action: "case_send_approved", case_id: c1.id, draft_id: redraft.body?.draft?.id });
  const resendDenied = await wsn({ action: "case_send_approved", case_id: c1.id, draft_id: d1.body?.draft?.id });
  const close1 = await wsn({ action: "case_close", case_id: c1.id });

  /* (b) the user says no, and closes the case without another reply — the close
   * is the first thing to read them no. */
  const c2 = await manualCase();
  const d2 = await wsn({ action: "case_draft", case_id: c2.id });
  await answer(d2.body?.approval_id, "deny");
  const draftStatusBeforeClose = draftRow(d2.body?.draft?.id)?.status ?? null;
  const close2 = await wsn({ action: "case_close", case_id: c2.id });

  /* (b2) the user says no, and the next draft is the first thing to read it. */
  const c2b = await manualCase();
  const d2b = await wsn({ action: "case_draft", case_id: c2b.id });
  await answer(d2b.body?.approval_id, "deny");
  const redraft2b = await wsn({ action: "case_draft", case_id: c2b.id });

  /* (c) a machine answers the question (A's own service token, mission:answer). */
  const c3 = await manualCase();
  const d3 = await wsn({ action: "case_draft", case_id: c3.id });
  const machine = await svcAnswer(d3.body?.approval_id, "approve");
  const machineRow = dump("approvals").find((r) => r.id === d3.body?.approval_id) || null;
  const herLateAnswer = await answer(d3.body?.approval_id, "approve");
  const send3 = await wsn({ action: "case_send_approved", case_id: c3.id, draft_id: d3.body?.draft?.id });
  const redraft3 = await wsn({ action: "case_draft", case_id: c3.id });
  const panelMachine = await panel(c3.id);
  const close3 = await wsn({ action: "case_close", case_id: c3.id });
  const oldStatus3 = draftRow(d3.body?.draft?.id)?.status ?? null;

  /* (c1b) a machine answers deny: still not theirs, so it is not them no either. */
  const c3d = await manualCase();
  const d3d = await wsn({ action: "case_draft", case_id: c3d.id });
  const machineNo = await svcAnswer(d3d.body?.approval_id, "deny");
  const panelMachineNo = await panel(c3d.id);
  const send3d = await wsn({ action: "case_send_approved", case_id: c3d.id, draft_id: d3d.body?.draft?.id });
  const redraft3d = await wsn({ action: "case_draft", case_id: c3d.id });
  const close3d = await wsn({ action: "case_close", case_id: c3d.id });
  const oldStatus3d = draftRow(d3d.body?.draft?.id)?.status ?? null;

  /* (c2) the question is gone from Needs You. */
  const c3b = await manualCase();
  const d3b = await wsn({ action: "case_draft", case_id: c3b.id });
  await sr.from("approvals").delete().eq("id", d3b.body?.approval_id);
  const panelGone = await panel(c3b.id);
  const send3b = await wsn({ action: "case_send_approved", case_id: c3b.id, draft_id: d3b.body?.draft?.id });
  const redraft3b = await wsn({ action: "case_draft", case_id: c3b.id });
  const close3b = await wsn({ action: "case_close", case_id: c3b.id });
  const oldStatus3b = draftRow(d3b.body?.draft?.id)?.status ?? null;

  /* (d) the connector throws: the reply may have gone out. */
  const c4 = await manualCase();
  const d4 = await wsn({ action: "case_draft", case_id: c4.id });
  await answer(d4.body?.approval_id, "approve");
  installSupportConnector({
    name: "fake://throws",
    listInbound: async () => ({ ok: true, messages: [] }),
    send: async () => { throw new Error("socket hang up"); },
  });
  const thrown = await wsn({ action: "case_send_approved", case_id: c4.id, draft_id: d4.body?.draft?.id });
  installSupportConnector(fake);
  const afterThrow = draftRow(d4.body?.draft?.id);
  const resendThrown = await wsn({ action: "case_send_approved", case_id: c4.id, draft_id: d4.body?.draft?.id });
  const redraft4 = await wsn({ action: "case_draft", case_id: c4.id });
  const panelThrown = await panel(c4.id);
  const close4 = await wsn({ action: "case_close", case_id: c4.id });

  /* (e) a send in flight right now holds the case; one long past does not. */
  const c5 = await manualCase();
  const d5 = await wsn({ action: "case_draft", case_id: c5.id });
  await answer(d5.body?.approval_id, "approve");
  await sr.from("case_drafts").update({ status: "sending", updated_at: new Date().toISOString() }).eq("id", d5.body?.draft?.id);
  const closeInFlight = await wsn({ action: "case_close", case_id: c5.id });
  const draftInFlight = await wsn({ action: "case_draft", case_id: c5.id });
  const sendInFlight = await wsn({ action: "case_send_approved", case_id: c5.id, draft_id: d5.body?.draft?.id });
  await sr.from("case_drafts").update({ updated_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() }).eq("id", d5.body?.draft?.id);
  const closeStale = await wsn({ action: "case_close", case_id: c5.id });

  results.afterNo = {
    denied: {
      draft: brief(d1),
      answer: brief(no1),
      panel: panelDenied,
      statusAfterList: deniedAfterList,
      send: brief(send1),
      redraft: { ...brief(redraft), checkVerdict: redraft.body?.check?.verdict ?? null },
      newApprovals,
      deniedStatus: draftRow(d1.body?.draft?.id)?.status ?? null,
      yes: brief(yes1),
      sendRedraft: { ...brief(sendRedraft), sent: sendRedraft.body?.sent ?? null },
      resendDenied: { ...brief(resendDenied), sent: resendDenied.body?.sent ?? null },
      close: { ...brief(close1), verdict: close1.body?.case?.verdict ?? null },
    },
    deniedThenClosed: {
      draftStatusBeforeClose,
      close: { ...brief(close2), verdict: close2.body?.case?.verdict ?? null, verdictReason: close2.body?.case?.verdict_reason ?? null },
      draftStatus: draftRow(d2.body?.draft?.id)?.status ?? null,
      panel: await panel(c2.id),
    },
    deniedThenRedrafted: {
      redraft: brief(redraft2b),
      oldStatus: draftRow(d2b.body?.draft?.id)?.status ?? null,
    },
    machineYes: {
      answer: brief(machine),
      answeredBy: machineRow ? machineRow.answered_by ?? null : "no row",
      herLateAnswer: brief(herLateAnswer),
      send: brief(send3),
      redraft: brief(redraft3),
      panel: panelMachine,
      close: { ...brief(close3), verdict: close3.body?.case?.verdict ?? null, verdictReason: close3.body?.case?.verdict_reason ?? null },
      oldStatus: oldStatus3,
    },
    machineNo: {
      answer: brief(machineNo),
      panel: panelMachineNo,
      send: brief(send3d),
      redraft: brief(redraft3d),
      close: { ...brief(close3d), verdict: close3d.body?.case?.verdict ?? null, verdictReason: close3d.body?.case?.verdict_reason ?? null },
      oldStatus: oldStatus3d,
    },
    approvalGone: {
      panel: panelGone,
      send: brief(send3b),
      redraft: brief(redraft3b),
      close: { ...brief(close3b), verdict: close3b.body?.case?.verdict ?? null, verdictReason: close3b.body?.case?.verdict_reason ?? null },
      oldStatus: oldStatus3b,
    },
    thrown: {
      send: brief(thrown),
      statusAfter: afterThrow?.status ?? null,
      sendErrorRecorded: Boolean(afterThrow?.send_error),
      resend: brief(resendThrown),
      redraft: brief(redraft4),
      panel: panelThrown,
      close: { ...brief(close4), verdict: close4.body?.case?.verdict ?? null, verdictReason: close4.body?.case?.verdict_reason ?? null },
    },
    inFlight: {
      close: brief(closeInFlight),
      draft: brief(draftInFlight),
      send: brief(sendInFlight),
      staleClose: { ...brief(closeStale), verdict: closeStale.body?.case?.verdict ?? null },
    },
    sent: fake.sent.length,
    sentToRedraft: fake.sent.filter((m) => m.draft_id === redraft.body?.draft?.id).length,
    sentToRefused: fake.sent.filter((m) => [d1, d2, d2b, d3, d3d, d3b].some((d) => m.draft_id === d.body?.draft?.id)).length,
  };
}

/* ── 7. an approved reply with no connector does not hold the case ───────── */
{
  await plane({ connector: false });
  const c = await manualCase();
  const d = await wsn({ action: "case_draft", case_id: c.id });
  await answer(d.body?.approval_id, "approve");
  const send = await wsn({ action: "case_send_approved", case_id: c.id, draft_id: d.body?.draft?.id });
  const redraft = await wsn({ action: "case_draft", case_id: c.id });
  const close = await wsn({ action: "case_close", case_id: c.id });
  const statusAfterClose = draftRow(d.body?.draft?.id)?.status ?? null;
  /* A connector arrives after the case closed: the approved reply still does not leave. */
  const late = createFakeConnector();
  installSupportConnector(late);
  const lateSend = await wsn({ action: "case_send_approved", case_id: c.id, draft_id: d.body?.draft?.id });
  results.approvedNoConnector = {
    send: brief(send),
    redraft: brief(redraft),
    close: { ...brief(close), verdict: close.body?.case?.verdict ?? null, verdictReason: close.body?.case?.verdict_reason ?? null },
    statusAfterClose,
    panel: await panel(c.id),
    lateSend: { ...brief(lateSend), sent: lateSend.body?.sent ?? null },
    lateSent: late.sent.length,
    lateAttempts: late.attempts.length,
  };
}

/* ── 8 and 9. the module itself, called directly ─────────────────────────
 *
 * On a tree without the module (sessiontwin main before this lane) the parts
 * above already answer `unknown action`; these record why they could not run. */
if (edge.importError) {
  results.unreadable = { notMeasured: edge.importError };
  results.crossed = { notMeasured: edge.importError };
  results.faults = { notMeasured: edge.importError };
  results.checkDoor = { notMeasured: edge.importError };
  results.oddSendAnswer = { notMeasured: edge.importError };
  results.moduleImported = false;
} else {
  results.moduleImported = true;
  const { caseSendApproved, caseClose, caseDraft, caseList, caseIntake, caseVerdictFromRows } = edge;
  const direct = (r) => { if (r?.body?.reason) seenReasons.add(String(r.body.reason)); return r; };

  /** A client whose awaited writes call `after(table, patch)` once they land. */
  const hookedClient = (after) => ({
    from(table) {
      const inner = sr.from(table);
      let patch = null;
      const wrap = (t) => new Proxy(t, {
        get(target, prop) {
          if (prop === "then") {
            return (ok, bad) => target.then(async (v) => { if (patch) await after(table, patch); return v; }).then(ok, bad);
          }
          const val = target[prop];
          if (typeof val !== "function") return val;
          return (...args) => {
            if (prop === "update") patch = args[0];
            const out = val.apply(target, args);
            return out && typeof out === "object" ? wrap(out) : out;
          };
        },
      });
      return wrap(inner);
    },
  });

  /* ── 8. a close and a send that cross ─────────────────────────────────
   * The fake runs one statement at a time, so a race is staged: the client
   * runs a hook the moment a chosen write has landed, before the handler's
   * next statement — the window two real requests could interleave in. */
  const { a, fake } = await plane();
  const ctx = { workspaceId: a.id, email: A_OWNER };
  const c1 = await manualCase();
  const d1 = await wsn({ action: "case_draft", case_id: c1.id });
  await answer(d1.body?.approval_id, "approve");
  let closedUnderSend = false;
  const sendClient = hookedClient(async (table, patch) => {
    if (closedUnderSend || table !== "case_drafts" || patch?.status !== "sending") return;
    closedUnderSend = true;
    const now = new Date().toISOString();
    await sr.from("customer_cases")
      .update({ status: "closed", verdict: "FAIL", verdict_reason: "closed by the staged race", closed_at: now, closed_by_email: A_OWNER, updated_at: now })
      .eq("id", c1.id);
  });
  const crossedSend = direct(await caseSendApproved(sendClient, ctx, { case_id: c1.id, draft_id: d1.body?.draft?.id }));

  const c2 = await manualCase();
  const d2 = await wsn({ action: "case_draft", case_id: c2.id });
  await answer(d2.body?.approval_id, "approve");
  let claimedUnderClose = false;
  const closeClient = hookedClient(async (table, patch) => {
    if (claimedUnderClose || table !== "customer_cases" || patch?.status !== "closed") return;
    claimedUnderClose = true;
    await sr.from("case_drafts")
      .update({ status: "sending", updated_at: new Date().toISOString() })
      .eq("id", d2.body?.draft?.id);
  });
  const crossedClose = direct(await caseClose(closeClient, ctx, { case_id: c2.id }));
  const c2Row = caseRow(c2.id);

  results.crossed = {
    sendUnderClose: {
      staged: closedUnderSend,
      status: crossedSend.status,
      reason: crossedSend.body?.reason ?? null,
      sent: crossedSend.body?.sent ?? null,
      outbox: fake.sent.length,
      attempts: fake.attempts.length,
      draftStatus: draftRow(d1.body?.draft?.id)?.status ?? null,
    },
    closeUnderSend: {
      staged: claimedUnderClose,
      status: crossedClose.status,
      reason: crossedClose.body?.reason ?? null,
      caseStatus: c2Row?.status ?? null,
      verdict: c2Row?.verdict ?? null,
      closedAt: c2Row?.closed_at ?? null,
    },
  };

  /* ── 9. every read or write that fails is refused by name ───────────── */

  const FAULT = { code: "XX000", message: "staged failure" };
  /**
   * A client where the chain on `table` whose FIRST call is `op` (select,
   * insert, update, delete) resolves to `{ data: null, error }` — or, with
   * `rows`, to `{ data: rows, error: null }` — whatever else was chained.
   */
  const staged = (table, op, { error = FAULT, rows = null } = {}) => ({
    from(t) {
      const inner = sr.from(t);
      if (t !== table) return inner;
      let first = null;
      const answerNow = () => (rows ? { data: rows, error: null } : { data: null, error });
      const wrap = (target) => new Proxy(target, {
        get(tg, prop) {
          if (prop === "then" && first === op) {
            return (ok, bad) => Promise.resolve(answerNow()).then(ok, bad);
          }
          if ((prop === "maybeSingle" || prop === "single") && first === op) {
            return async () => answerNow();
          }
          const val = tg[prop];
          if (typeof val !== "function") return val;
          return (...args) => {
            if (first === null) first = String(prop);
            const out = val.apply(tg, args);
            return out && typeof out === "object" ? wrap(out) : out;
          };
        },
      });
      return wrap(inner);
    },
  });
  const R = (r) => ({ status: r.status, reason: r.body?.reason ?? null });

  await plane();
  const f = {};
  const open = await manualCase();
  const openId = open.id;

  f.listCasesRead = R(direct(await caseList(staged("customer_cases", "select"), ctx2(), {})));
  f.listNotDeployed = R(direct(await caseList(staged("customer_cases", "select", { error: { code: "42P01", message: "relation \"customer_cases\" does not exist" } }), ctx2(), {})));
  f.listMessagesRead = R(direct(await caseList(staged("case_messages", "select"), ctx2(), {})));
  f.listDraftsRead = R(direct(await caseList(staged("case_drafts", "select"), ctx2(), {})));
  f.listMessagesOverCap = R(direct(await caseList(staged("case_messages", "select", { rows: Array.from({ length: edge.MESSAGES_CAP + 1 }, (_, i) => ({ id: `m${i}`, case_id: openId, direction: "inbound" })) }), ctx2(), {})));
  f.listDraftsOverCap = R(direct(await caseList(staged("case_drafts", "select", { rows: Array.from({ length: edge.DRAFTS_CAP + 1 }, (_, i) => ({ id: `d${i}`, case_id: openId, status: "refused" })) }), ctx2(), {})));
  f.caseRead = R(direct(await caseDraft(staged("customer_cases", "select"), ctx2(), { case_id: openId })));
  f.openFailed = R(direct(await caseIntake(staged("customer_cases", "insert"), ctx2(), { customer_email: CUSTOMER, subject: "s", body: "b" })));
  f.agentsRead = R(direct(await caseDraft(staged("agents", "select"), ctx2(), { case_id: openId })));
  f.inboundRead = R(direct(await caseDraft(staged("case_messages", "select"), ctx2(), { case_id: openId })));
  f.approvalCreate = R(direct(await caseDraft(staged("approvals", "insert"), ctx2(), { case_id: openId })));
  f.draftWrite = R(direct(await caseDraft(staged("case_drafts", "insert"), ctx2(), { case_id: openId })));
  /* The draft insert failed after its question was written: the question is taken back. */
  f.orphanApprovals = caseReplyApprovals(ctx2().workspaceId).length;

  /* The last reply cannot be read: unread is not "none", so neither a new
   * draft nor a close goes ahead on a guess. */
  const blindDraft = direct(await caseDraft(staged("case_drafts", "select"), ctx2(), { case_id: openId }));
  const blindClose = direct(await caseClose(staged("case_drafts", "select"), ctx2(), { case_id: openId }));
  results.unreadable = {
    draft: { status: blindDraft.status, reason: blindDraft.body?.reason ?? null },
    close: { status: blindClose.status, reason: blindClose.body?.reason ?? null },
    newApprovals: caseReplyApprovals(ctx2().workspaceId).length,
    caseStatus: caseRow(openId)?.status ?? null,
  };

  /* A draft waiting on them, then the approvals row cannot be read. */
  const waiting = await wsn({ action: "case_draft", case_id: openId });
  f.approvalReadOnDraft = R(direct(await caseDraft(staged("approvals", "select"), ctx2(), { case_id: openId })));
  f.approvalReadOnSend = R(direct(await caseSendApproved(staged("approvals", "select"), ctx2(), { case_id: openId, draft_id: waiting.body?.draft?.id })));
  f.draftReadOnSend = R(direct(await caseSendApproved(staged("case_drafts", "select"), ctx2(), { case_id: openId, draft_id: waiting.body?.draft?.id })));
  /* Them no, and writing it down fails: neither the draft nor the close goes ahead. */
  await answer(waiting.body?.approval_id, "deny");
  f.denyWriteOnDraft = R(direct(await caseDraft(staged("case_drafts", "update"), ctx2(), { case_id: openId })));
  f.denyWriteOnClose = R(direct(await caseClose(staged("case_drafts", "update"), ctx2(), { case_id: openId })));
  f.statusAfterFailedDenyWrite = draftRow(waiting.body?.draft?.id)?.status ?? null;

  const ready = await manualCase();
  const readyDraft = await wsn({ action: "case_draft", case_id: ready.id });
  await answer(readyDraft.body?.approval_id, "approve");
  f.claimFailed = R(direct(await caseSendApproved(staged("case_drafts", "update"), ctx2(), { case_id: ready.id, draft_id: readyDraft.body?.draft?.id })));
  f.closeFailed = R(direct(await caseClose(staged("customer_cases", "update"), ctx2(), { case_id: ready.id })));
  f.closeDraftsOverCap = R(direct(await caseClose(staged("case_drafts", "select", { rows: Array.from({ length: edge.DRAFTS_CAP + 1 }, (_, i) => ({ id: `d${i}`, status: "refused" })) }), ctx2(), { case_id: ready.id })));
  f.closeOutboundRead = R(direct(await caseClose(staged("case_messages", "select"), ctx2(), { case_id: ready.id })));
  f.closeOutboundOverCap = R(direct(await caseClose(staged("case_messages", "select", { rows: Array.from({ length: edge.MESSAGES_CAP + 1 }, (_, i) => ({ id: `m${i}`, draft_id: null })) }), ctx2(), { case_id: ready.id })));
  f.readyStillOpen = caseRow(ready.id)?.status ?? null;
  f.sentByFaults = 0;

  /* Malformed requests, and states no send starts from. */
  f.unknownSource = R(await wsn({ action: "case_intake", source: "imap" }));
  f.invalidCase = R(await wsn({ action: "case_intake", customer_email: "not-an-address", subject: "s", body: "b" }));
  f.invalidBody = R(direct(await caseDraft(sr, ctx2(), { case_id: (await manualCase()).id, body: 42 })));
  f.invalidNote = R(await wsn({ action: "case_close", case_id: ready.id, note: 42 }));
  f.draftNotFound = R(await wsn({ action: "case_send_approved", case_id: ready.id, draft_id: crypto.randomUUID() }));
  f.caseNotFound = R(await wsn({ action: "case_list", case_id: crypto.randomUUID() }));
  /* A reply that fits a draft (at most 700 characters) but, with a long
   * customer address, not a Needs You question (at most 1000). */
  const longAddress = `${"c".repeat(300)}@customer.example`;
  const tooLong = await wsn({ action: "case_intake", customer_email: longAddress, customer_name: "Casey", subject: "I cannot sign in", body: "Hi, I cannot sign in. Can you help?" });
  f.tooLongToAsk = R(await wsn({ action: "case_draft", case_id: tooLong.body?.opened?.[0]?.id, body: `Hello Casey, thank you for writing. ${"Could you tell us which browser you use when the error appears? ".repeat(10)}`.trim() }));
  const odd = await manualCase();
  const oddDraft = await wsn({ action: "case_draft", case_id: odd.id });
  await answer(oddDraft.body?.approval_id, "approve");
  await sr.from("case_drafts").update({ status: "archived" }).eq("id", oddDraft.body?.draft?.id);
  f.notSendable = R(await wsn({ action: "case_send_approved", case_id: odd.id, draft_id: oddDraft.body?.draft?.id }));
  const refusedSend = await manualCase();
  const refusedDraft = await wsn({ action: "case_draft", case_id: refusedSend.id, body: "Hello Casey, we fixed it. You will be refunded within 2 hours." });
  f.sendRefusedDraft = R(await wsn({ action: "case_send_approved", case_id: refusedSend.id, draft_id: refusedDraft.body?.draft?.id }));
  const noApproval = await manualCase();
  const noApprovalDraft = await wsn({ action: "case_draft", case_id: noApproval.id });
  await sr.from("case_drafts").update({ approval_id: null }).eq("id", noApprovalDraft.body?.draft?.id);
  f.sendNoApprovalId = R(await wsn({ action: "case_send_approved", case_id: noApproval.id, draft_id: noApprovalDraft.body?.draft?.id }));
  f.closeNoApprovalId = { ...R(await wsn({ action: "case_close", case_id: noApproval.id })), verdict: caseRow(noApproval.id)?.verdict ?? null };

  /* Nobody in Customer Operations. */
  for (const row of dump("agents")) await sr.from("agents").update({ status: "retired" }).eq("id", row.id);
  f.noSupportEmployee = R(await wsn({ action: "case_draft", case_id: (await manualCase()).id }));

  /* The connector cannot read its inbox: thrown, and { ok: false }. */
  installSupportConnector({ name: "fake://inbox-throws", listInbound: async () => { throw new Error("imap down"); }, send: async () => ({ ok: false, error: "x" }) });
  f.inboxThrows = R(await wsn({ action: "case_intake", source: "connector" }));
  installSupportConnector({ name: "fake://inbox-refuses", listInbound: async () => ({ ok: false, error: "auth expired" }), send: async () => ({ ok: false, error: "x" }) });
  f.inboxRefuses = R(await wsn({ action: "case_intake", source: "connector" }));
  uninstallSupportConnector();

  results.faults = f;

  /* ── 10. the verdict function on rows the walk above cannot reach ────── */
  const now = Date.now();
  results.verdicts = {
    sentWithoutOutbound: caseVerdictFromRows([{ id: "d1", status: "sent" }], []),
    outboundWithoutSent: caseVerdictFromRows([{ id: "d1", status: "send_failed" }], [{ draft_id: "d1" }]),
    sentAndOutbound: caseVerdictFromRows([{ id: "d1", status: "sent" }], [{ draft_id: "d1", external_id: "x" }]),
    passBesideUnknown: caseVerdictFromRows(
      [{ id: "d1", status: "sent" }, { id: "d2", status: "sending", send_error: "lost", updated_at: new Date(now).toISOString() }],
      [{ draft_id: "d1" }],
    ),
    freshSending: caseVerdictFromRows([{ id: "d1", status: "sending", updated_at: new Date(now).toISOString() }], [], { nowMs: now }),
    none: caseVerdictFromRows([], []),
    refused: caseVerdictFromRows([{ id: "d1", status: "refused", created_at: "2026-01-01" }], []),
    denied: caseVerdictFromRows([{ id: "d1", status: "denied", created_at: "2026-01-01" }], []),
    sendFailed: caseVerdictFromRows([{ id: "d1", status: "send_failed", send_error: "mailbox full", created_at: "2026-01-01" }], []),
    approvedUnsent: caseVerdictFromRows([{ id: "d1", status: "awaiting_approval", created_at: "2026-01-01" }], [], { latestUnsentWhy: "approved_unsent" }),
    notHuman: caseVerdictFromRows([{ id: "d1", status: "awaiting_approval", created_at: "2026-01-01" }], [], { latestUnsentWhy: "not_human" }),
    approvalMissing: caseVerdictFromRows([{ id: "d1", status: "awaiting_approval", created_at: "2026-01-01" }], [], { latestUnsentWhy: "approval_missing" }),
  };

  /* ── 11. the door the check comes through ─────────────────────────────
   * Nothing installed, a check that throws, a template that throws or gives
   * no text, and answers this module cannot read: each refuses the draft by
   * name, with no draft row, no Needs You question and nothing sent. */
  {
    const { a, fake } = await plane({ check: false });
    const draftsOf = () => dump("case_drafts").filter((d) => d.workspace_id === a.id).length;
    const c = await manualCase();
    const door = {};
    const attempt = async (label, check, body) => {
      edge.uninstallReplyCheck();
      if (check) edge.installReplyCheck(check);
      const r = await wsn({ action: "case_draft", case_id: c.id, ...(body === undefined ? {} : { body }) });
      const has = (k) => Object.prototype.hasOwnProperty.call(r.body || {}, k);
      door[label] = { ...brief(r), draft: has("draft") ? r.body.draft : "absent", check: has("check") ? r.body.check : "absent" };
    };
    const pass = STAND_IN_CHECK.checkReplyDraft;
    const tpl = STAND_IN_CHECK.draftReplyFromTemplate;
    await attempt("notInstalled", null);
    await attempt("notInstalledWithHerText", null, "Hello Casey, thank you for writing.");
    await attempt("checkThrows", { name: "throws", draftReplyFromTemplate: tpl, checkReplyDraft: () => { throw new Error("rules file missing"); } });
    await attempt("templateThrows", { name: "tpl-throws", draftReplyFromTemplate: () => { throw new Error("no template"); }, checkReplyDraft: pass });
    await attempt("templateNotText", { name: "tpl-odd", draftReplyFromTemplate: () => 42, checkReplyDraft: pass });
    await attempt("verdictUnknownWord", { name: "odd-word", draftReplyFromTemplate: tpl, checkReplyDraft: () => ({ verdict: "OK", findings: [] }) });
    await attempt("findingsMissing", { name: "no-findings", draftReplyFromTemplate: tpl, checkReplyDraft: () => ({ verdict: "PASS" }) });
    await attempt("passWithFinding", { name: "pass-and-finding", draftReplyFromTemplate: tpl, checkReplyDraft: () => ({ verdict: "PASS", findings: [{ rule: "H1" }] }) });
    await attempt("answerNull", { name: "null", draftReplyFromTemplate: tpl, checkReplyDraft: () => null });
    door.draftRows = draftsOf();
    door.questions = caseReplyApprovals(a.id).length;
    door.sent = fake.sent.length;
    door.caseStatus = caseRow(c.id)?.status ?? null;
    /* An UNVERIFIED answer is read, and refused like a FAIL. */
    await attempt("unverified", { name: "unverified", draftReplyFromTemplate: tpl, checkReplyDraft: () => ({ verdict: "UNVERIFIED", findings: [{ rule: "H2", why: "nothing to ground it in" }] }) });
    door.draftRowsAfterUnverified = draftsOf();
    door.questionsAfterUnverified = caseReplyApprovals(a.id).length;
    /* Installing something that is not a check throws and keeps what was there. */
    edge.installReplyCheck(STAND_IN_CHECK);
    const badInstalls = [null, {}, { name: "", draftReplyFromTemplate: tpl, checkReplyDraft: pass }, { name: "x", draftReplyFromTemplate: tpl }, { name: "x", checkReplyDraft: pass }];
    door.badInstallsThrew = badInstalls.map((bad) => {
      try { edge.installReplyCheck(bad); return false; } catch (e) { return e instanceof TypeError; }
    });
    door.stillInstalled = edge.resolveReplyCheck() === STAND_IN_CHECK;
    /* With the check back, the same case drafts and asks their once. */
    const ok = await wsn({ action: "case_draft", case_id: c.id });
    door.withCheck = { ...brief(ok), checkVerdict: ok.body?.check?.verdict ?? null, questions: caseReplyApprovals(a.id).length };
    results.checkDoor = door;
  }

  /* ── 12. a connector that answers neither { ok: true } nor { ok: false } ─
   * Nothing says the reply did not go out, so it is read like a throw: the
   * draft stays `sending` with the outcome written, 502 send_outcome_unknown,
   * and it is never retried. */
  {
    await plane();
    const odd = {};
    for (const [label, answerWith] of [["null", null], ["undefined", undefined], ["noOk", { external_id: "x" }], ["okString", { ok: "true", external_id: "x" }]]) {
      const c = await manualCase();
      const d = await wsn({ action: "case_draft", case_id: c.id });
      await answer(d.body?.approval_id, "approve");
      let calls = 0;
      installSupportConnector({
        name: `fake://odd-${label}`,
        listInbound: async () => ({ ok: true, messages: [] }),
        send: async () => { calls += 1; return answerWith; },
      });
      const first = await wsn({ action: "case_send_approved", case_id: c.id, draft_id: d.body?.draft?.id });
      const row = draftRow(d.body?.draft?.id);
      const again = await wsn({ action: "case_send_approved", case_id: c.id, draft_id: d.body?.draft?.id });
      const p = await panel(c.id);
      const close = await wsn({ action: "case_close", case_id: c.id });
      odd[label] = {
        first: brief(first),
        statusAfter: row?.status ?? null,
        sendErrorRecorded: Boolean(row?.send_error),
        again: brief(again),
        calls,
        outbound: dump("case_messages").filter((m) => m.case_id === c.id && m.direction === "outbound").length,
        panel: p,
        close: { ...brief(close), verdict: close.body?.case?.verdict ?? null },
      };
    }
    results.oddSendAnswer = odd;
  }
}

function ctx2() {
  const a = dump("workspaces").find((w) => w.owner_email === A_OWNER);
  return { workspaceId: a.id, email: A_OWNER, ownerEmail: A_OWNER, memberEmails: [A_OWNER, A_MEMBER] };
}

results.seenReasons = [...seenReasons].sort();

uninstallSupportConnector();
if (!edge.importError) edge.uninstallReplyCheck();
globalThis.fetch = realFetch;
printResult(JSON.stringify(results));
