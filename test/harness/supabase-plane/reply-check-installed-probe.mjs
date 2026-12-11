/**
 * THE REPLY CHECK IS INSTALLED WHERE CASE DRAFTS ARE SERVED — on the REAL
 * `workspace` handler (Deno.serve intercepted, as every probe beside this one
 * does), on the supabase-fake, with the recorder from
 * `test/harness/support-journey/fake-connector.mjs` installed through the one
 * connector door (`_shared/support-connector.ts`).
 *
 * THIS PROBE NEVER INSTALLS OR UNINSTALLS A CHECK. Whatever check `case_draft`
 * reads is the one `workspace/index.ts` installed when it was loaded, exactly
 * as on a deployed plane. `support-cases-probe.mjs` installs a stand-in to walk
 * the door; this probe measures what the function itself puts behind it.
 *
 * The walk, company A with one active Customer Operations employee:
 *
 *   1. resolveReplyCheck()?.name, and whether its two functions are the ones
 *      `_shared/case-reply-honesty.ts` exports (not a look-alike);
 *   2. case 1: the template draft (no body) — status, the check's verdict and
 *      findings, and how many Needs You questions exist for A afterwards;
 *   3. case 2: two bodies the user typed, each a promise the product does not keep
 *      ("We guarantee a full refund within 24 hours.", "We are refunding
 *      you.") — status, reason, the check's verdict, and the Needs You
 *      question count and approval_id on each refused row;
 *   4. what the fake connector sent and was asked to send: nothing, because
 *      nobody approved anything.
 *
 * WHAT IS ASSERTED, AND WHERE. Nothing here; it prints one JSON line, and
 * `supabase/test/the-reply-check-is-installed-where-case-drafts-are-served.test.mjs`
 * judges it. A throw is a HARNESS failure (exit 1), never a quiet pass.
 *
 * NOT SIMULATED: RLS and Postgres. No mail leaves: every fetch throws.
 *
 *   deno run -A test/harness/supabase-plane/reply-check-installed-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedAgent, dump } from "./supabase-fake.js";
import { createFakeConnector } from "../support-journey/fake-connector.mjs";
import {
  installSupportConnector, uninstallSupportConnector,
} from "../../../supabase/functions/_shared/support-connector.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

/* The same module instances the handler imports (same specifier, no query). */
const edge = await import(new URL("functions/_shared/support-cases-edge.ts", ROOT).href)
  .catch((e) => ({ importError: String(e?.message || e) }));
const honesty = await import(new URL("functions/_shared/case-reply-honesty.ts", ROOT).href)
  .catch((e) => ({ importError: String(e?.message || e) }));

const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  throw new Error(`reply-check-installed-probe: unexpected real fetch — ${args[0]}`);
};

/* Load the real handler. This is the only thing that may install a check. */
const captured = [];
const realServe = Deno.serve;
Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=reply-check-installed-probe");
Deno.serve = realServe;
if (!captured.length) throw new Error("workspace never called Deno.serve");
const workspace = captured[0];
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const A_OWNER = "founder@a-co.example";
const CUSTOMER = "casey@customer.example";

const printResult = console.log.bind(console);
console.log = () => {};
console.error = () => {};

const ws = async (body) => {
  const res = await workspace(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${A_OWNER}` },
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed || {} };
};

const out = {
  edgeImported: !edge.importError,
  honestyImported: !honesty.importError,
  faults: [edge.importError, honesty.importError].filter(Boolean),
};

/* ── 1. what the function installed ────────────────────────────────────── */
const installed = edge.importError ? null : edge.resolveReplyCheck();
out.installed = {
  name: installed?.name ?? null,
  checkIsTheRealModule: Boolean(installed) && !honesty.importError && installed.checkReplyDraft === honesty.checkReplyDraft,
  templateIsTheRealModule: Boolean(installed) && !honesty.importError && installed.draftReplyFromTemplate === honesty.draftReplyFromTemplate,
};

resetSupabaseFake();
uninstallSupportConnector();
const a = seedWorkspace({ name: "A Co", owner_email: A_OWNER, member_emails: [A_OWNER], plan: "founder" });
seedAgent(a.id, { display_name: "Dana", role_title: "CS Manager", department_id: "cs", status: "active" });
const fake = createFakeConnector({ inbox: [] });
installSupportConnector(fake);

const questions = () => dump("approvals")
  .filter((r) => r.workspace_id === a.id && String(r.pattern || "").startsWith("case_reply:")).length;

async function openCase(subject) {
  const r = await ws({
    action: "case_intake",
    customer_email: CUSTOMER,
    customer_name: "Casey",
    subject,
    body: "Hi, I cannot sign in. The login page shows an error. Can you help?",
    channel: "email",
  });
  return { status: r.status, id: r.body?.opened?.[0]?.id ?? null };
}

/* ── 2. the template draft ──────────────────────────────────────────────── */
{
  const c = await openCase("I cannot sign in");
  const d = await ws({ action: "case_draft", case_id: c.id });
  out.template = {
    intakeStatus: c.status,
    status: d.status,
    reason: d.body?.reason ?? null,
    checkVerdict: d.body?.check?.verdict ?? null,
    findings: d.body?.check?.findings ?? null,
    draftStatus: d.body?.draft?.status ?? null,
    draftSource: d.body?.draft?.draft_source ?? null,
    approvalId: d.body?.approval_id ?? null,
    questionsAfter: questions(),
  };
}

/* ── 3. two bodies the user typed that promise what the product does not keep ── */
{
  const c = await openCase("Refund for my order");
  out.founderBodies = [];
  for (const body of ["We guarantee a full refund within 24 hours.", "We are refunding you."]) {
    const before = questions();
    const d = await ws({ action: "case_draft", case_id: c.id, body });
    const row = dump("case_drafts").find((x) => x.id === d.body?.draft?.id) || null;
    out.founderBodies.push({
      body,
      status: d.status,
      reason: d.body?.reason ?? null,
      checkVerdict: d.body?.check?.verdict ?? null,
      rules: [...new Set((d.body?.check?.findings || []).map((f) => f.rule))].sort(),
      approvalId: d.body?.approval_id ?? null,
      rowStatus: row?.status ?? null,
      rowApprovalId: row ? (row.approval_id ?? null) : "no row",
      questionsBefore: before,
      questionsAfter: questions(),
    });
  }
}

/* ── 4. the connector ───────────────────────────────────────────────────── */
out.connector = { sent: fake.sent.length, attempts: fake.attempts.length };

uninstallSupportConnector();
globalThis.fetch = realFetch;
printResult(JSON.stringify(out));
