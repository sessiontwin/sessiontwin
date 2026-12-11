/**
 * DO TWO ADVANCE TICKS IN FLIGHT AT ONCE ADMIT ONE APPROVED CARD TWICE?
 *
 * `advance` has more than one driver per workspace: pg_cron every five
 * minutes, and `morning watch`'s management tick on each linked Mac, whose
 * lease claims nothing about other machines. The Twin's ADMIT step reads
 * answered cards with `objective_id` null, creates an objective, then links
 * it. If nothing claims the approval, two overlapping ticks both read it, both
 * create an objective, and the second link overwrites the first — an orphan
 * objective that the next tick enqueues beside the linked one, so the work the user
 * approved once runs twice and spends two run reservations (audit F26).
 *
 * Driven through the REAL `workspace/index.ts` with `Deno.serve` intercepted,
 * the same way `workspace-handler-admit-past-declined-probe.mjs` beside it is.
 * The fake serialises nothing between awaits, which is what Postgres does for
 * two transactions that take no row claim.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling Node suite must treat as NOT_MEASURED, never a pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-handler-double-admit-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedAgent, seedApproval, seedRepository, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => {
  throw new Error(`double-admit-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=double-admit-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";

const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed };
};

resetSupabaseFake();
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
seedAgent(ws.id, { display_name: "Writer", department_id: "content" });
seedRepository(ws.id, "acme/app");
const approved = seedApproval(ws.id, {
  pattern: "twin-subscription:product_changed:content:v-1",
  raised_by: "twin-subscription",
  kind: "judgment",
  options: ["approve", "deny"],
  answered: true,
  answer: "approve",
  answered_by: "human",
  answered_at: new Date().toISOString(),
  proposal: {
    kind: "department_subscription",
    department_id: "content",
    on_delta: "product_changed",
    subject_id: "v-1",
    title: "Write up v-1",
    goal: "Document verdict v-1",
  },
});

// Two ticks in flight at once: the five-minute cron and a Mac's own tick.
const [a, b] = await Promise.all([
  call({ action: "advance", workspace_id: ws.id }),
  call({ action: "advance", workspace_id: ws.id }),
]);
// And one more afterwards, which is the tick that would enqueue an orphan.
const c = await call({ action: "advance", workspace_id: ws.id });

const tick = (t) => ({
  status: t.status,
  admitted: (t.body?.twin?.admitted || []).map((x) => x.objective_id),
  refused: (t.body?.twin?.admit_refused || []).map((r) => r.reason),
  admit_error: t.body?.twin?.admit_error ?? null,
});

const objectives = dump("objectives");
console.log(JSON.stringify({
  ticks: [tick(a), tick(b), tick(c)],
  approval_objective_id: dump("approvals").find((x) => x.id === approved.id)?.objective_id ?? null,
  objective_ids: objectives.map((o) => o.id),
  objectives: objectives.map((o) => ({
    id: o.id,
    status: o.status,
    outcome_summary: o.outcome_summary ?? null,
    outcome_reason: o.outcome_evidence?.reason ?? null,
    outcome_approval_id: o.outcome_evidence?.approval_id ?? null,
  })),
  approval_id: approved.id,
  missions: dump("missions").map((m) => ({ id: m.id, objective_id: m.objective_id ?? null })),
}));
