/**
 * A SUBSCRIPTION THAT IS ACCEPTED CAN FIRE — driven through the REAL
 * `workspace/index.ts`, `Deno.serve` intercepted the way every probe beside
 * this one works.
 *
 * `department_subscription_create` bounded goal_template at 4000 UTF-16
 * units, but the card `advance` raises from it stores the goal in
 * `approvals.proposal`, whose CHECK (approvals_proposal_bounded) is 8192
 * BYTES of UTF-8. A long Hebrew or CJK goal was accepted here and then failed
 * that CHECK on every propose, forever (F33). The fake enforces no CHECK, so
 * this probe records what the create door accepted and returns the stored
 * row; the suite renders the card from it and measures the bytes.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling suite treats as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/subscription-template-bytes-probe.mjs
 */
import { dump, resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => {
  throw new Error(`subscription-template-bytes-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=subscription-template-bytes-probe");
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
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 300) }; }
  return { status: res.status, body: parsed };
};

const GOALS = {
  hebrew_3900: "ש".repeat(3900),
  cjk_4000: "字".repeat(4000),
  emoji_2000: "🚀".repeat(2000),
  ascii_4000: "a".repeat(4000),
  hebrew_2900: "ש".repeat(2900),
};

const results = {};
for (const [name, goal] of Object.entries(GOALS)) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const res = await call({
    action: "department_subscription_create", workspace_id: ws.id,
    on_delta: "product_changed", department_id: "content",
    title_template: "כ".repeat(200), goal_template: goal, done_when: "proof-note",
  });
  const stored = dump("department_subscriptions").find((s) => s.workspace_id === ws.id) || null;
  results[name] = {
    status: res.status,
    reason: res.body?.reason ?? null,
    error: typeof res.body?.error === "string" ? res.body.error.slice(0, 300) : null,
    stored: stored
      ? {
        id: stored.id, on_delta: stored.on_delta, department_id: stored.department_id, status: stored.status,
        title_template: stored.title_template, goal_template: stored.goal_template, done_when: stored.done_when,
      }
      : null,
  };
}

console.log(JSON.stringify(results));
