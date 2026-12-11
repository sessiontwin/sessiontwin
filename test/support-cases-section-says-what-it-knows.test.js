/**
 * THE SUPPORT CASES SECTION SAYS WHAT IT KNOWS, AND NOTHING IT DOES NOT.
 *
 * Stage 1 of the Company OS road (docs/loop/COMPANY-OS-PLAN.md): a customer
 * writes, a case opens, the support employee drafts a reply, a check reads it,
 * the founder approves it in Needs You, the connector sends it, and the case
 * closes with a verdict the server decides. This file holds the client half.
 *
 *   1. `supportCasesState` — a failed read, a reply with no `cases` key, or a
 *      `cases` that is not a list is UNKNOWN with a reason. Only `cases: []`
 *      is empty. (§38: an empty inbox may not stand in for a failed read.)
 *   2. `replyStageFor` — a latest draft maps onto exactly one stage, and only
 *      an approved draft whose check verdict is PASS is ready to send.
 *   3. `SupportCasesSection` — rendered for real (vite transformWithOxc +
 *      react-dom/server, the construction of
 *      test/a-connect-step-names-the-pairing-door.test.js) across the unknown,
 *      empty, refused, waiting, approved, sent and closed fixtures:
 *        - Unknown says so and why, and never "No cases";
 *        - empty says "No customer has written yet", never "No open cases"
 *          (the Cases door's deferred block forbids that string —
 *          test/customer-ops-panel-honesty.test.js);
 *        - a Send button exists only for approved-ready-to-send;
 *        - nothing says "sent" unless the stage is `sent`;
 *        - nothing is styled ok/green except a case verdict of PASS;
 *        - the Close button's copy says the verdict is decided, not chosen.
 *   4. `customerOpsStats` (src/lib/departments.js) — the Supabase payload is
 *      `{ cases }` with no stats. Reading `stats?.open ?? 0` off it printed
 *      "0 open" for a company with two open cases. Counted from the rows now;
 *      no payload at all is null, never zeros.
 *
 * Red on main: the two new files do not exist, and the departments
 * derivation gives 0 for `{ cases: [open, open, closed] }`.
 */
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const TMP = mkdtempSync(join(tmpdir(), "support-cases-section-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const api = () => import("../src/lib/support-cases-api.js");

/* ── fixtures ─────────────────────────────────────────────────────────── */

const inbound = {
  id: "t1",
  direction: "inbound",
  author: "dana@customer.example",
  body: "My verifier run shows INCONCLUSIVE and I do not know why.",
  created_at: "2026-10-11T09:00:00Z",
};

function caseRow(over = {}) {
  return {
    id: "case-1",
    case_number: "CS-0001",
    customer_email: "dana@customer.example",
    customer_name: "Dana Customer",
    subject: "Verifier says INCONCLUSIVE",
    channel: "email",
    status: "open",
    verdict: null,
    verdict_reason: null,
    created_at: "2026-10-11T09:00:00Z",
    closed_at: null,
    timeline: [inbound],
    latest_draft: null,
    ...over,
  };
}

function draft(over = {}) {
  return {
    id: "draft-1",
    status: "awaiting_approval",
    check_verdict: "PASS",
    check_findings: [],
    body: "Hi Dana, INCONCLUSIVE means no grader ran on that mission. Here is how to add one.",
    body_sha256: "a".repeat(64),
    approval_id: "appr-1",
    approval_state: "pending",
    draft_source: "agent",
    drafted_by: { agent_id: "agent-support", name: "Support employee" },
    ...over,
  };
}

const refusedDraft = draft({
  status: "refused_by_check",
  check_verdict: "REFUSED",
  check_findings: [
    { rule: "no-promise-the-product-does-not-keep", excerpt: "we guarantee a fix by Friday", why: "No mission or approval backs a Friday date." },
    { rule: "no-invented-fact", excerpt: "99.9% of runs pass", why: "No measurement in the record says 99.9%." },
  ],
  approval_id: null,
  approval_state: null,
});

const FIXTURES = {
  refused: { state: "loaded", truncated: false, cases: [caseRow({ latest_draft: refusedDraft })] },
  waiting: { state: "loaded", truncated: false, cases: [caseRow({ latest_draft: draft() })] },
  approved: { state: "loaded", truncated: false, cases: [caseRow({ latest_draft: draft({ approval_state: "approved" }) })] },
  sent: {
    state: "loaded",
    truncated: false,
    cases: [caseRow({
      latest_draft: draft({ status: "sent", approval_state: "approved" }),
      timeline: [inbound, { id: "t2", direction: "outbound", author: "Support employee", body: "Hi Dana, INCONCLUSIVE means no grader ran.", created_at: "2026-10-11T10:00:00Z" }],
    })],
  },
  closedPass: {
    state: "loaded",
    truncated: false,
    cases: [caseRow({
      status: "closed",
      verdict: "PASS",
      verdict_reason: "One approved reply left through the connector and the customer was answered.",
      closed_at: "2026-10-11T11:00:00Z",
      latest_draft: draft({ status: "sent", approval_state: "approved" }),
    })],
  },
  closedFail: {
    state: "loaded",
    truncated: false,
    cases: [caseRow({
      status: "closed",
      verdict: "FAIL",
      verdict_reason: "Closed with no reply approved or delivered.",
      closed_at: "2026-10-11T11:00:00Z",
      latest_draft: draft({ approval_state: "denied" }),
    })],
  },
};

/* ── the render ───────────────────────────────────────────────────────── */

let compiled = null;
async function loadSection() {
  if (compiled) return compiled;
  const { transformWithOxc } = await import("vite");
  const src = (await import("node:fs")).readFileSync(join(ROOT, "src/components/SupportCasesSection.jsx"), "utf8");
  const out = await transformWithOxc(src, "SupportCasesSection.jsx", { jsx: { runtime: "automatic" } });
  const href = (p) => pathToFileURL(p).href;
  const code = out.code
    .replace(/from "react\/jsx-runtime"/g, `from "${href(require.resolve("react/jsx-runtime"))}"`)
    .replace(/from "react"/g, `from "${href(require.resolve("react"))}"`)
    .replace(/from "\.\.\/lib\/([^"]+)"/g, (_, f) => `from "${href(join(ROOT, "src/lib", f))}"`);
  const file = join(TMP, "SupportCasesSection.mjs");
  writeFileSync(file, code);
  compiled = (await import(pathToFileURL(file).href)).default;
  return compiled;
}

async function render(listState, extra = {}) {
  const Section = await loadSection();
  const { renderToStaticMarkup } = require("react-dom/server");
  const React = require("react");
  const noop = () => {};
  const selectedId = listState?.cases?.[0]?.id ?? null;
  return renderToStaticMarkup(React.createElement(Section, {
    listState,
    selectedId,
    onSelect: noop,
    onDraft: noop,
    onSend: noop,
    onClose: noop,
    onIntake: noop,
    busy: false,
    ...extra,
  }));
}

const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const SENT = /\bsent\b/i;
const sendButtons = (html) => html.match(/<button[^>]*>Send the approved reply<\/button>/g) || [];
/** Every class token that would paint something ok / green / success. */
function okTokens(html) {
  const tokens = [];
  for (const [, cls] of html.matchAll(/class="([^"]*)"/g)) {
    for (const t of cls.split(/\s+/)) {
      if (/^(ok|success|green|pass|good)$|[-_](ok|success|green|pass|good)$/i.test(t)) tokens.push(t);
    }
  }
  return tokens;
}

/* ── 1. supportCasesState ─────────────────────────────────────────────── */

describe("supportCasesState — a failed read is Unknown, never an empty inbox", () => {
  it("an error, a missing cases key, a non-array and no reply are all unknown with a why", async () => {
    const { supportCasesState } = await api();
    const cases = [
      { error: "workspace failed (500)", reason: null, status: 500 },
      { error: "forbidden", reason: "not_a_member", status: 403 },
      { ok: true },
      { ok: true, cases: null },
      { ok: true, cases: { length: 0 } },
      null,
      undefined,
      "nope",
      { ok: false },
    ];
    for (const input of cases) {
      const out = supportCasesState(input);
      assert.equal(out.state, "unknown", `${JSON.stringify(input)} was ${out.state}`);
      assert.ok(typeof out.why === "string" && out.why.length > 0, `${JSON.stringify(input)} gave no why`);
      assert.ok(!("cases" in out), "an unknown state carried a cases list");
    }
    assert.match(supportCasesState({ error: "forbidden", reason: "not_a_member", status: 403 }).why, /not_a_member/);
    assert.match(supportCasesState({ error: "forbidden", reason: "not_a_member", status: 403 }).why, /403/);
    assert.match(supportCasesState({ ok: true }).why, /no cases field/, "a reply without cases is not named as one");
  });

  it("cases: [] is empty, and only that", async () => {
    const { supportCasesState } = await api();
    assert.deepEqual(supportCasesState({ ok: true, cases: [], truncated: false }), { state: "empty" });
  });

  it("rows are loaded, with truncated carried through", async () => {
    const { supportCasesState } = await api();
    const rows = [caseRow()];
    assert.deepEqual(supportCasesState({ ok: true, cases: rows, truncated: true }), { state: "loaded", cases: rows, truncated: true });
    assert.equal(supportCasesState({ ok: true, cases: rows }).truncated, false);
  });
});

/* ── 2. replyStageFor ─────────────────────────────────────────────────── */

describe("replyStageFor — one stage per draft, and only approved+PASS is ready to send", () => {
  it("maps each record onto its stage", async () => {
    const { replyStageFor, REPLY_STAGES } = await api();
    const table = [
      [null, "none"],
      [undefined, "none"],
      [refusedDraft, "refused-by-check"],
      [draft({ check_verdict: "FAIL", status: "awaiting_approval" }), "refused-by-check"],
      [draft(), "waiting-for-you-in-needs-you"],
      [draft({ approval_state: "unknown" }), "waiting-for-you-in-needs-you"],
      [draft({ approval_state: null, approval_id: null }), "waiting-for-you-in-needs-you"],
      [draft({ approval_state: "approved" }), "approved-ready-to-send"],
      [draft({ approval_state: "denied" }), "denied"],
      [draft({ status: "sending", approval_state: "approved" }), "sending-outcome-unknown"],
      [draft({ status: "sent", approval_state: "approved" }), "sent"],
      [draft({ status: "send_failed", approval_state: "approved" }), "send-failed"],
    ];
    for (const [d, want] of table) {
      const got = replyStageFor(d);
      assert.equal(got, want, `${JSON.stringify(d)} → ${got}, want ${want}`);
      assert.ok(REPLY_STAGES.includes(got));
    }
  });

  it("an approval does not make a draft whose check did not pass ready to send", async () => {
    const { replyStageFor } = await api();
    assert.notEqual(replyStageFor(draft({ approval_state: "approved", check_verdict: "REFUSED" })), "approved-ready-to-send");
    assert.notEqual(replyStageFor(draft({ approval_state: "approved", check_verdict: null })), "approved-ready-to-send");
  });
});

/* ── the wrappers ─────────────────────────────────────────────────────── */

describe("the wrappers send the contract's shapes and turn a thrown refusal into a value", () => {
  function fakeClient(reply) {
    const calls = [];
    return {
      calls,
      functions: {
        async invoke(name, data) {
          calls.push({ name, data });
          if (reply instanceof Error) throw reply;
          return { data: reply };
        },
      },
    };
  }

  it("every action goes to workspace with its action name and workspace_id", async () => {
    const m = await api();
    const c = fakeClient({ ok: true, cases: [] });
    await m.listSupportCases(c, "ws-a", { caseId: "case-1" });
    await m.intakeSupportCase(c, "ws-a", { source: "connector" });
    await m.draftSupportReply(c, "ws-a", { caseId: "case-1", body: "my words" });
    await m.sendApprovedSupportReply(c, "ws-a", { caseId: "case-1", draftId: "draft-1" });
    await m.closeSupportCase(c, "ws-a", { caseId: "case-1", note: "done" });
    assert.deepEqual(c.calls.map((x) => x.name), Array(5).fill("workspace"));
    assert.deepEqual(c.calls.map((x) => x.data), [
      { action: "case_list", case_id: "case-1", workspace_id: "ws-a" },
      { action: "case_intake", source: "connector", workspace_id: "ws-a" },
      { action: "case_draft", case_id: "case-1", body: "my words", workspace_id: "ws-a" },
      { action: "case_send_approved", case_id: "case-1", draft_id: "draft-1", workspace_id: "ws-a" },
      { action: "case_close", case_id: "case-1", note: "done", workspace_id: "ws-a" },
    ]);
  });

  it("a 422 refusal comes back as { error, reason, status } with the draft and check", async () => {
    const m = await api();
    const err = new Error("refused");
    err.response = { data: { error: "refused", reason: "draft_refused_by_check", draft: refusedDraft, check: { verdict: "REFUSED" } }, status: 422 };
    const out = await m.draftSupportReply(fakeClient(err), "ws-a", { caseId: "case-1" });
    assert.equal(out.reason, "draft_refused_by_check");
    assert.equal(out.status, 422);
    assert.equal(typeof out.error, "string");
    assert.deepEqual(out.draft, refusedDraft);
  });

  it("a send refusal names its reason, and a failed list read is unknown", async () => {
    const m = await api();
    const err = new Error("approval_pending");
    err.response = { data: { error: "approval_pending", reason: "approval_pending" }, status: 409 };
    const out = await m.sendApprovedSupportReply(fakeClient(err), "ws-a", { caseId: "case-1", draftId: "draft-1" });
    assert.equal(out.reason, "approval_pending");
    assert.ok(m.SEND_REFUSAL_REASONS.includes(out.reason));
    const listErr = new Error("boom");
    listErr.response = { data: { error: "boom" }, status: 500 };
    const listed = await m.listSupportCases(fakeClient(listErr), "ws-a");
    assert.equal(m.supportCasesState(listed).state, "unknown");
  });
});

/* ── 3. the section, rendered ─────────────────────────────────────────── */

describe("SupportCasesSection — rendered across every fixture", () => {
  it("unknown: says Unknown and why, never No cases", async () => {
    const { supportCasesState } = await api();
    const html = await render(supportCasesState({ error: "workspace failed (500)", status: 500 }));
    const t = text(html);
    assert.match(t, /Unknown — the case list could not be read/);
    assert.match(t, /workspace failed \(500\)/, "the why is not shown");
    assert.doesNotMatch(t, /No cases|No customer has written yet|No open cases/);
    assert.deepEqual(okTokens(html), []);
  });

  it("empty: No customer has written yet — never No open cases", async () => {
    const html = await render({ state: "empty" });
    const t = text(html);
    assert.match(t, /No customer has written yet/);
    assert.doesNotMatch(t, /No open cases/);
    assert.doesNotMatch(t, /Unknown/);
    assert.deepEqual(okTokens(html), []);
  });

  it("refused: the draft, its check verdict, and every finding's rule and why", async () => {
    const html = await render(FIXTURES.refused);
    const t = text(html);
    assert.match(t, /Check verdict: REFUSED/);
    assert.match(t, /The check refused this draft/);
    for (const f of refusedDraft.check_findings) {
      assert.ok(t.includes(f.rule), `finding rule ${f.rule} not shown`);
      assert.ok(t.includes(f.why), `finding why for ${f.rule} not shown`);
    }
    assert.match(t, /My verifier run shows INCONCLUSIVE/, "the timeline is not shown");
    assert.equal(sendButtons(html).length, 0, "a refused draft offered a Send button");
    assert.doesNotMatch(t, SENT);
    assert.deepEqual(okTokens(html), []);
  });

  it("waiting: says it waits for them in Needs You, with no Send button", async () => {
    const html = await render(FIXTURES.waiting);
    const t = text(html);
    assert.match(t, /Waiting for you in Needs You/);
    assert.match(t, /Check verdict: PASS/);
    assert.match(t, /Drafted by Support employee/);
    assert.equal(sendButtons(html).length, 0, "a draft waiting for approval offered a Send button");
    assert.doesNotMatch(t, SENT);
    assert.deepEqual(okTokens(html), [], "a check PASS is not a case verdict and may not be painted ok");
  });

  it("waiting with an unread approval says Unknown, not waiting", async () => {
    const html = await render({ ...FIXTURES.waiting, cases: [caseRow({ latest_draft: draft({ approval_state: "unknown" }) })] });
    const t = text(html);
    assert.match(t, /Unknown — the approval for this draft could not be read/);
    assert.equal(sendButtons(html).length, 0);
  });

  it("approved: exactly one Send button, and nothing says sent", async () => {
    const html = await render(FIXTURES.approved);
    const t = text(html);
    assert.equal(sendButtons(html).length, 1, "an approved, checked draft has no Send button");
    assert.match(t, /You approved this reply in Needs You/);
    assert.doesNotMatch(t, SENT, "an approved draft was described as sent before it left");
    assert.deepEqual(okTokens(html), []);
  });

  it("busy disables the Send button", async () => {
    const html = await render(FIXTURES.approved, { busy: true });
    const [btn] = sendButtons(html);
    assert.match(btn, /disabled=""/);
  });

  it("sent: says sent, offers no second Send", async () => {
    const html = await render(FIXTURES.sent);
    const t = text(html);
    assert.match(t, /\bSent\b/);
    assert.equal(sendButtons(html).length, 0, "a sent reply offered Send again");
    assert.deepEqual(okTokens(html), [], "an open case has no verdict, so nothing may be painted ok");
  });

  it("send-failed and sending-outcome-unknown never say sent and never offer Send", async () => {
    for (const status of ["send_failed", "sending"]) {
      const html = await render({ ...FIXTURES.sent, cases: [caseRow({ latest_draft: draft({ status, approval_state: "approved" }) })] });
      const t = text(html);
      assert.doesNotMatch(t, SENT, `${status}: the page said sent`);
      assert.equal(sendButtons(html).length, 0, `${status}: Send offered`);
    }
  });

  it("an open case: the Close button says the verdict is decided from the record, not chosen", async () => {
    const html = await render(FIXTURES.waiting);
    const t = text(html);
    assert.match(html, /<button[^>]*>Close the case<\/button>/);
    assert.match(t, /You do not choose the verdict\. The server decides it from the record/);
  });

  it("closed PASS: the verdict and reason as given, and the verdict alone is painted ok", async () => {
    const html = await render(FIXTURES.closedPass);
    const t = text(html);
    const c = FIXTURES.closedPass.cases[0];
    assert.match(t, /Verdict: PASS/);
    assert.ok(t.includes(c.verdict_reason), "the server's verdict_reason is not shown as given");
    assert.deepEqual(okTokens(html), ["ok"], "something other than the PASS verdict is painted ok");
    assert.match(html, /<p class="co-verdict ok">Verdict: <strong>PASS<\/strong><\/p>/);
    assert.doesNotMatch(html, /<button[^>]*>Close the case<\/button>/, "a closed case offered Close again");
    assert.equal(sendButtons(html).length, 0);
  });

  it("closed FAIL: the verdict and reason as given, and nothing painted ok", async () => {
    const html = await render(FIXTURES.closedFail);
    const t = text(html);
    const c = FIXTURES.closedFail.cases[0];
    assert.match(t, /Verdict: FAIL/);
    assert.ok(t.includes(c.verdict_reason));
    assert.deepEqual(okTokens(html), []);
    assert.doesNotMatch(t, SENT);
  });

  it("guards the guard: the sent and ok detectors fire on what they forbid", () => {
    assert.match(text("<p>Sent — the connector reported the reply left.</p>"), SENT);
    assert.doesNotMatch(text("<p>Send the approved reply</p>"), SENT);
    assert.deepEqual(okTokens('<p class="co-verdict ok"></p><span class="pill pill-ok"></span><b class="okay"></b>'), ["ok", "pill-ok"]);
    assert.equal(sendButtons("<button type=\"button\">Send the approved reply</button>").length, 1);
  });
});

/* ── 4. the departments derivation ────────────────────────────────────── */

describe("Customer Operations counts come from the rows when the plane sends no stats", () => {
  const open = { id: "a", status: "open", latest_draft: { approval_state: "pending" } };
  const open2 = { id: "b", status: "open", latest_draft: null };
  const closed = { id: "c", status: "closed", verdict: "PASS" };

  it("{ cases: [open, open, closed] } with no stats is 2 open, 1 resolved", async () => {
    const { buildDepartments } = await import("../src/lib/departments.js");
    const result = buildDepartments({ missions: [], judgment: null, customerOps: { cases: [open, open2, closed] } });
    const cs = result.departments.find((d) => d.id === "cs");
    assert.equal(cs.customer_ops.open, 2, "the Supabase case rows were counted as zero open");
    assert.equal(cs.customer_ops.resolved, 1);
    assert.equal(cs.customer_ops.human_required, 1, "the open case waiting on their approval is not counted");
    assert.equal(cs.customer_ops.critical, null, "the rows carry no priority, so critical is not a number");
    assert.match(cs.headline, /2 open cases · 1 resolved/);
  });

  it("no stats and no cases is null, never zeros", async () => {
    const { buildDepartments, customerOpsStats } = await import("../src/lib/departments.js");
    assert.equal(customerOpsStats({}), null);
    assert.equal(customerOpsStats({ cases: null }), null);
    assert.equal(customerOpsStats(null), null);
    const result = buildDepartments({ missions: [], judgment: null, customerOps: { team: [] } });
    assert.equal(result.departments.find((d) => d.id === "cs").customer_ops, null);
  });

  it("stats, when sent, are still the source", async () => {
    const { customerOpsStats } = await import("../src/lib/departments.js");
    assert.deepEqual(
      customerOpsStats({ stats: { open: 3, human_required: 1, critical: 0, founder_queue: 0, resolved: 4 }, cases: [] }),
      { open: 3, human_required: 1, critical: 0, founder_queue: 0, resolved: 4 },
    );
  });
});
