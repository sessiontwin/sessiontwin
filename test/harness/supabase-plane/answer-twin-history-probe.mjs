/**
 * THE TWIN REPORT `answer` RETURNS, OVER A LONG ANSWER HISTORY — driven
 * through the REAL `answer/index.ts` with `Deno.serve` intercepted.
 *
 * WHY THIS EXISTS (audit F245, 2026-09-29). The history the Twin folds was an
 * UNORDERED `.limit(80)` read of their answered approvals. With more than 80,
 * the slice was arbitrary: it could hold three old approves of a question and
 * neither their newer deny of it nor the row just written, and the response said
 * `confident: true` — "you answered "approve" the last 3 times this came up,
 * and never otherwise" — which was false. The fake returns insertion order for
 * an unordered read; real Postgres heap order is UNKNOWN, arbitrary either way.
 *
 *   deno run -A test/harness/supabase-plane/answer-twin-history-probe.mjs
 */
import { resetSupabaseFake, seedApproval, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`answer-twin-history-probe: unexpected real fetch — ${args[0]}`); };

const captured = [];
const realServe = Deno.serve;
Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
await import(new URL("functions/answer/index.ts", ROOT).href + "?v=answer-twin-history-probe");
Deno.serve = realServe;
if (!captured.length) throw new Error("answer never called Deno.serve");
const answer = captured[0];

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const Q = "Run the database migration on staging?";
const t0 = Date.parse("2026-06-01T00:00:00.000Z");
let tick = 0;
const at = () => new Date(t0 + (tick++) * 3_600_000).toISOString();

function answered(wsId, question, ans) {
  const ts = at();
  seedApproval(wsId, {
    kind: "judgment", risk: "low", question, answered: true, answer: ans,
    answered_by: "human", answered_at: ts, created_at: ts, updated_at: ts,
  });
}
/* An answered row whose `answered_at` was never stamped — the column is
 * nullable (20260813020000_approvals.sql). PostgreSQL sorts it FIRST under a
 * bare `desc`, i.e. as the newest answer the user ever gave (F245 review). */
function unstamped(wsId, n) {
  for (let i = 0; i < n; i++) {
    const ts = at();
    seedApproval(wsId, {
      kind: "judgment", risk: "low", question: `Archive old thread ${i} of the inbox?`, answered: true,
      answer: "approve", answered_by: "human", answered_at: null, created_at: ts, updated_at: ts,
    });
  }
}
const others = (wsId, n) => { for (let i = 0; i < n; i++) answered(wsId, `Ship release note ${String.fromCharCode(97 + (i % 26))}${Math.floor(i / 26)} to the blog?`, "approve"); };

async function run(seed) {
  resetSupabaseFake();
  tick = 0;
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seed(ws.id);
  const open = seedApproval(ws.id, { kind: "judgment", risk: "low", question: Q });
  const res = await answer(new Request("http://fn/answer", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify({ approval_id: open.id, answer: "approve" }),
  }));
  const body = await res.json();
  return { status: res.status, twin: body.twin ?? null };
}

console.log(JSON.stringify({
  /* Control: a short history, three prior approves — the Twin may say it. */
  short: await run((ws) => { for (let i = 0; i < 3; i++) answered(ws, Q, "approve"); }),
  /* The audit's case: 3 old approves, 77 others, then a newer DENY. */
  newerDeny: await run((ws) => { for (let i = 0; i < 3; i++) answered(ws, Q, "approve"); others(ws, 77); answered(ws, Q, "deny"); }),
  /* An old DENY, 80 others, then 3 recent approves: the window holds only the approves. */
  olderDenyCut: await run((ws) => { answered(ws, Q, "deny"); others(ws, 80); for (let i = 0; i < 3; i++) answered(ws, Q, "approve"); }),
  /* 3 approves, then a newer DENY, then 80 answered rows with a NULL
   * answered_at. A bare `desc` reads the 80 NULLs as the newest and cuts the
   * deny out of the window; `desc nulls last` reads the dated answers first. */
  unstampedCrowd: await run((ws) => { for (let i = 0; i < 3; i++) answered(ws, Q, "approve"); answered(ws, Q, "deny"); unstamped(ws, 80); }),
}));
