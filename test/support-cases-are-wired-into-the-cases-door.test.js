/**
 * SUPPORT CASES ARE WIRED INTO THE CASES DOOR.
 *
 * Stage 1 of the Company OS road (docs/loop/COMPANY-OS-PLAN.md). Wave 1 built
 * `SupportCasesSection` and the `support-cases-api.js` wrappers and wired them
 * to nothing, so on the live plane the Cases door could only say "Not on tip".
 * This file holds the wiring:
 *
 *   1. CustomerOpsPanel takes a `support` prop and renders the section in the
 *      DEFERRED branch too — Gmail not being on Edge says nothing about whether
 *      a customer case exists — while that branch still says "No inbox scan"
 *      and never "No open cases" / "Sync Gmail". Rendered for real (vite
 *      transformWithOxc + react-dom/server), not read as text.
 *   2. OS.runtime imports the five wrappers from ../lib/support-cases-api.js
 *      and calls each one with the client and the company.
 *   3. No handler sends without first reading the server's answer: every
 *      action awaits its reply and toasts the server's own words
 *      (`supportToast`, evaluated here) before the list is re-read, and the
 *      Send handler re-asks the list as last read whether the draft is
 *      approved-ready-to-send before it calls the send wrapper.
 *   4. The Send handler is reachable only through the section's approved
 *      state: OS.runtime hands it to nothing but `support.onSend`, and the
 *      rendered panel shows a Send button for an approved draft and none for
 *      a pending one.
 *
 * Red on main: CustomerOpsPanel has no `support` prop and OS.runtime does not
 * import support-cases-api.js.
 */
import { it, after } from "node:test";
import { describe } from "./loud-describe.js";
import { blankComments } from "./tests-source-block.js";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const TMP = mkdtempSync(join(tmpdir(), "support-cases-wired-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const PANEL = join(ROOT, "src/components/CustomerOpsPanel.jsx");
const SECTION = join(ROOT, "src/components/SupportCasesSection.jsx");
const OS = join(ROOT, "src/pages/OS.runtime.jsx");

const panelSrc = readFileSync(PANEL, "utf8");
const sectionCode = blankComments(readFileSync(SECTION, "utf8"));
const osSrc = readFileSync(OS, "utf8");
/* Comments blanked (offsets kept), so a comment can never satisfy a match. */
const osCode = blankComments(osSrc);

/** The text of `const <name> = ...` up to the next top-level-ish declaration. */
function handlerSlice(code, name) {
  const start = code.indexOf(`const ${name} = `);
  assert.ok(start > -1, `OS.runtime must declare ${name}`);
  const rest = code.slice(start + 1);
  const next = rest.search(/\n {2}const [A-Za-z]+ = /);
  return next === -1 ? code.slice(start) : code.slice(start, start + 1 + next);
}

/* ── fixtures ─────────────────────────────────────────────────────────── */

function draft(over = {}) {
  return {
    id: "draft-1",
    status: "awaiting_approval",
    check_verdict: "PASS",
    check_findings: [],
    body: "Hi Dana, INCONCLUSIVE means no grader ran on that mission.",
    approval_id: "appr-1",
    approval_state: "pending",
    draft_source: "agent",
    drafted_by: { agent_id: "agent-support", name: "Support employee" },
    ...over,
  };
}

function caseRow(over = {}) {
  return {
    id: "case-1",
    case_number: "CS-0001",
    customer_email: "dana@customer.example",
    customer_name: "Dana Customer",
    subject: "Verifier says INCONCLUSIVE on my run",
    channel: "email",
    status: "open",
    verdict: null,
    verdict_reason: null,
    timeline: [{
      id: "t1", direction: "inbound", author: "dana@customer.example",
      body: "Why is my run INCONCLUSIVE?", created_at: "2026-10-11T09:00:00Z",
    }],
    latest_draft: draft(),
    ...over,
  };
}

const loaded = (row) => ({ state: "loaded", cases: [row], truncated: false });

/* ── the render ───────────────────────────────────────────────────────── */

/* The panel and the section, each compiled alone. The panel takes the section
 * as a prop (OS.runtime imports it and hands it down), so the two are wired
 * here exactly the way OS.runtime wires them. */
let compiled = null;
async function loadComponents() {
  if (compiled) return compiled;
  const { transformWithOxc } = await import("vite");
  const href = (p) => pathToFileURL(p).href;
  const rewrite = (code) => code
    .replace(/from "react\/jsx-runtime"/g, `from "${href(require.resolve("react/jsx-runtime"))}"`)
    .replace(/from "react"/g, `from "${href(require.resolve("react"))}"`)
    .replace(/from "\.\.\/lib\/([^"]+)"/g, (_, f) => `from "${href(join(ROOT, "src/lib", f))}"`);
  const out = {};
  for (const [src, name] of [[SECTION, "SupportCasesSection"], [PANEL, "CustomerOpsPanel"]]) {
    const t = await transformWithOxc(readFileSync(src, "utf8"), `${name}.jsx`, { jsx: { runtime: "automatic" } });
    writeFileSync(join(TMP, `${name}.mjs`), rewrite(t.code));
    out[name] = (await import(href(join(TMP, `${name}.mjs`)))).default;
  }
  compiled = out;
  return compiled;
}

async function renderPanel(props) {
  const { CustomerOpsPanel, SupportCasesSection } = await loadComponents();
  const { renderToStaticMarkup } = require("react-dom/server");
  const React = require("react");
  return renderToStaticMarkup(React.createElement(CustomerOpsPanel, { SupportCasesSection, ...props }));
}

const noop = () => {};
function support(listState, over = {}) {
  return {
    listState,
    selectedId: listState?.cases?.[0]?.id ?? null,
    onSelect: noop,
    onDraft: noop,
    onSend: noop,
    onClose: noop,
    onIntake: noop,
    busy: false,
    ...over,
  };
}

describe("CustomerOpsPanel renders SupportCasesSection when `support` is given", () => {
  it("in the deferred branch: the case subject appears together with No inbox scan", async () => {
    const html = await renderPanel({
      department: undefined,
      platform: "supabase",
      deferred: true,
      support: support(loaded(caseRow())),
    });
    assert.match(html, /Verifier says INCONCLUSIVE on my run/, "the case subject must render");
    assert.match(html, /No inbox scan/, "the deferred sentence stays");
    assert.match(html, /Gmail OAuth is not on Edge/);
    assert.doesNotMatch(html, /No open cases/);
    assert.doesNotMatch(html, /Sync Gmail/);
  });

  it("without `support` the deferred branch shows no case — the subject came from the prop", async () => {
    const html = await renderPanel({ department: undefined, platform: "supabase", deferred: true });
    assert.match(html, /No inbox scan/);
    assert.doesNotMatch(html, /Verifier says INCONCLUSIVE on my run/);
    assert.doesNotMatch(html, /Customer cases/);
  });

  it("an unreadable list in the deferred branch says Unknown, never an empty inbox", async () => {
    const html = await renderPanel({
      department: undefined,
      platform: "supabase",
      deferred: true,
      support: support({ state: "unknown", why: "workspace refused: status 500" }),
    });
    assert.match(html, /Unknown — the case list could not be read/);
    assert.match(html, /status 500/);
    assert.doesNotMatch(html, /No open cases/);
  });

  it("in the full branch too", async () => {
    const department = {
      stats: { open: 0, human_required: 0, founder_queue: 0, resolved: 0 },
      role_catalogue: [],
      cases: [],
      founder_queue: [],
    };
    const html = await renderPanel({ department, platform: "base44", support: support(loaded(caseRow())) });
    assert.match(html, /Verifier says INCONCLUSIVE on my run/);
    assert.match(html, /Universal inbox — cases/, "the full branch is still the full branch");
  });

  it("the deferred block still carries no No open cases / Sync Gmail, and does carry the section", () => {
    const block = panelSrc.slice(
      panelSrc.indexOf("if (deferred || honesty.deferred)"),
      panelSrc.indexOf("if (!department)"),
    );
    assert.ok(block.length > 0);
    assert.match(block, /support && SupportCasesSection \? <SupportCasesSection \{\.\.\.support\} \/>/);
    assert.match(block, /No inbox scan/);
    assert.doesNotMatch(block, /No open cases/);
    assert.doesNotMatch(block, /Sync Gmail/);
  });
});

describe("OS.runtime imports the five wrappers and calls each one", () => {
  const WRAPPERS = [
    "listSupportCases",
    "intakeSupportCase",
    "draftSupportReply",
    "sendApprovedSupportReply",
    "closeSupportCase",
  ];

  it("imports them from ../lib/support-cases-api.js", () => {
    const m = osCode.match(/import\s*\{([^}]*)\}\s*from\s*"\.\.\/lib\/support-cases-api\.js"/);
    assert.ok(m, "OS.runtime must import from ../lib/support-cases-api.js");
    const names = m[1].split(",").map((s) => s.trim()).filter(Boolean);
    for (const w of WRAPPERS) assert.ok(names.includes(w), `${w} must be imported`);
  });

  it("calls each with the client and the company", () => {
    for (const w of WRAPPERS) {
      assert.match(osCode, new RegExp(`\\b${w}\\(client, (workspaceId|wsId)\\b`), `${w} must be called`);
    }
  });

  it("hands the real SupportCasesSection to the panel", () => {
    assert.match(osCode, /import SupportCasesSection from "\.\.\/components\/SupportCasesSection\.jsx";/);
    assert.match(osCode, /SupportCasesSection=\{SupportCasesSection\}/);
  });

  it("intake is the connector pull", () => {
    assert.match(osCode, /intakeSupportCase\(client, workspaceId, \{ source: "connector" \}\)/);
  });

  it("the list is read when the Cases door opens on supabase, and folded by supportCasesState", () => {
    assert.match(osCode, /section !== "customers" \|\| supportPlatform !== "supabase"/);
    assert.match(osCode, /supportCasesState\(res\)/);
  });

  it("the case the user opened goes into the deep link, as the existing onSelect does", () => {
    const sup = osCode.slice(osCode.indexOf("const support = "), osCode.indexOf("const activeWs ="));
    assert.ok(sup.length > 0, "a `support` object must be built");
    assert.match(sup, /setSelectedCaseId\(caseId\)/);
    assert.match(sup, /writeDeepLink\("customers", caseId \|\| null\)/);
    assert.match(osCode, /support=\{support\}/);
  });

  it("keeps the pinned strings and the old reply path", () => {
    assert.match(osSrc, /cxHonesty\.showSync \? handleSyncGmail : null/);
    assert.match(osSrc, /cxHonesty\.deferred/);
    assert.match(osSrc, /No inbox scan/);
    for (const s of ["HirePanel", "DailyBriefView", "EmployeeChatView"]) assert.match(osSrc, new RegExp(s));
    assert.match(osCode, /closeCase\(client, workspaceId, \{ case_id: caseId, note, status \}\)/);
    assert.match(osCode, /approveCaseReply\(client, workspaceId, \{ case_id: caseId, body \}\)/);
    assert.match(osCode, /sendCaseReply\(client, workspaceId, \{ case_id: caseId, body, approval \}\)/);
  });
});

describe("no handler sends without first reading the server's answer", () => {
  function loadSupportToast() {
    const start = osSrc.indexOf("const SUPPORT_REFUSAL_WORDS");
    const end = osSrc.indexOf("function Toast(");
    assert.ok(start > -1 && end > start, "supportToast must sit before Toast in OS.runtime");
    return new Function(`${osSrc.slice(start, end)}\nreturn supportToast;`)();
  }
  const supportToast = loadSupportToast();

  it("a refusal is the reason in words, or the server's own sentence", () => {
    assert.equal(
      supportToast("send", { error: "approval pending", reason: "approval_pending", status: 409 }),
      "Waiting for your answer in Needs You.",
    );
    const sentence = "No mail connector is configured for this company. Connect one in Settings.";
    assert.equal(
      supportToast("send", { error: sentence, reason: "connector_not_configured", status: 409 }),
      sentence,
    );
    assert.equal(
      supportToast("draft", { error: "The check refused the draft.", reason: "draft_refused_by_check", status: 422 }),
      "The check refused the draft.",
    );
    assert.equal(supportToast("send", undefined), "Unknown — the server sent no reply.");
  });

  it("an answer repeats the server's next, else its hint — a sent:true never outranks a refusal", () => {
    assert.equal(supportToast("draft", { ok: true, next: "Approve it in Needs You." }), "Approve it in Needs You.");
    assert.equal(supportToast("close", { ok: true, hint: "Closed by the record." }), "Closed by the record.");
    assert.equal(
      supportToast("send", { error: "send failed at the connector", reason: "send_failed", sent: true }),
      "send failed at the connector",
    );
    assert.doesNotMatch(supportToast("send", { ok: true }), /sent/i, "no sent claim the server did not make");
  });

  it("every action awaits its reply and toasts it before re-reading the list", () => {
    const run = handlerSlice(osCode, "runSupportAction");
    const awaited = run.indexOf("const res = await call()");
    const toasted = run.indexOf("setToast(supportToast(action, res))");
    const reread = run.indexOf("await refreshSupportCases()");
    assert.ok(awaited > -1 && toasted > awaited && reread > toasted, "await → toast the answer → re-read");
    for (const h of ["handleSupportIntake", "handleSupportDraft", "handleSupportSend", "handleSupportClose"]) {
      assert.match(handlerSlice(osCode, h), /runSupportAction\(/, `${h} must go through runSupportAction`);
    }
  });

  it("only the Send handler calls the send wrapper, and only after it re-read the approval", () => {
    const calls = osCode.match(/sendApprovedSupportReply\(/g) || [];
    assert.equal(calls.length, 1, "the send wrapper is called in exactly one place");
    const send = handlerSlice(osCode, "handleSupportSend");
    const gate = send.indexOf('replyStageFor(draft) !== "approved-ready-to-send"');
    const call = send.indexOf("sendApprovedSupportReply(");
    assert.ok(gate > -1 && call > gate, "the approved-stage check precedes the send call");
    for (const h of ["handleSupportIntake", "handleSupportDraft", "handleSupportClose"]) {
      assert.doesNotMatch(handlerSlice(osCode, h), /sendApprovedSupportReply|handleSupportSend/);
    }
  });
});

describe("the Send handler is reachable only through the section's approved state", () => {
  it("OS.runtime hands handleSupportSend to support.onSend and nowhere else", () => {
    const uses = osCode.match(/handleSupportSend\b/g) || [];
    assert.equal(uses.length, 2, "one declaration, one use");
    assert.match(osCode, /onSend: handleSupportSend,/);
  });

  it("the section calls onSend only under approved-ready-to-send", () => {
    const calls = sectionCode.match(/onSend\(/g) || [];
    assert.equal(calls.length, 1);
    const before = sectionCode.slice(0, sectionCode.indexOf("onSend("));
    const gate = before.lastIndexOf('stage === "approved-ready-to-send"');
    assert.ok(gate > -1 && before.length - gate < 400, "the onSend call sits inside the approved-stage block");
  });

  it("rendered: a pending draft has no Send button, an approved PASS draft has one", async () => {
    const pending = await renderPanel({
      department: undefined, platform: "supabase", deferred: true,
      support: support(loaded(caseRow())),
    });
    assert.match(pending, /Waiting for you in Needs You/);
    assert.doesNotMatch(pending, /Send the approved reply/);

    const approved = await renderPanel({
      department: undefined, platform: "supabase", deferred: true,
      support: support(loaded(caseRow({ latest_draft: draft({ approval_state: "approved" }) }))),
    });
    assert.match(approved, /Send the approved reply/);

    const noHandler = await renderPanel({
      department: undefined, platform: "supabase", deferred: true,
      support: support(loaded(caseRow({ latest_draft: draft({ approval_state: "approved" }) })), { onSend: undefined }),
    });
    assert.doesNotMatch(noHandler, /Send the approved reply/);
  });
});
