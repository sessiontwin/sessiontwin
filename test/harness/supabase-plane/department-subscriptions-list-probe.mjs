/**
 * THE SUBSCRIPTION LIST SHOWS WHAT IS FIRING — driven through the REAL
 * `workspace/index.ts`, `Deno.serve` intercepted the way every probe beside
 * this one works.
 *
 * `department_subscriptions` listed the TWIN_SUBSCRIPTION_CAP (50) newest
 * rows of any status and said nothing about the cut (F247). One active
 * subscription followed by 50 newer retired ones came back as 50 retired
 * rows: the list showed nothing active while `advance` kept raising cards
 * from it, and gave them no id to retire it with.
 *
 * Seeded: one active subscription, then N newer retired ones, for N = 49
 * (the list fits) and N = 50 (it does not).
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling suite treats as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/department-subscriptions-list-probe.mjs
 */
import { resetSupabaseFake, seedTenantRow, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => {
  throw new Error(`department-subscriptions-list-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=department-subscriptions-list-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const T0 = Date.parse("2026-09-01T00:00:00.000Z");
const at = (i) => new Date(T0 + i * 60_000).toISOString();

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

const results = {};
for (const retired of [49, 50]) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const active = seedTenantRow("department_subscriptions", ws.id, {
    on_delta: "verdict_landed", department_id: "content", status: "active",
    title_template: "t", goal_template: "g", created_at: at(0),
  });
  for (let i = 0; i < retired; i += 1) {
    seedTenantRow("department_subscriptions", ws.id, {
      on_delta: "verdict_landed", department_id: "marketing", status: "retired", retired_at: at(100 + i),
      title_template: "t", goal_template: "g", created_at: at(1 + i),
    });
  }
  const res = await call({ action: "department_subscriptions", workspace_id: ws.id });
  const subs = Array.isArray(res.body?.subscriptions) ? res.body.subscriptions : [];
  results[`retired_${retired}`] = {
    status: res.status,
    listed: subs.length,
    active_id_present: subs.some((s) => s.id === active.id),
    first_status: subs[0]?.status ?? null,
    capped: res.body?.capped,
    keys: Object.keys(res.body || {}).sort(),
  };
}

console.log(JSON.stringify(results));
