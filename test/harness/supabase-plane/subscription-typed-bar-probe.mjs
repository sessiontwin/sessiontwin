/**
 * A TYPED BAR SENT TO A DEPARTMENT SUBSCRIPTION IS REFUSED BY NAME.
 *
 * `department_subscription_create` ran `String(body.done_when)` before the
 * gate, so `{"verifier":"path-exists","path":"docs/sales/OUTREACH-DRAFT.md"}`
 * reached `doneWhenGate` as the text "[object Object]" and came back
 * `done_when "[object Object]" is not a verifier name` — a sentence about a
 * value the user never sent. `department_subscriptions.done_when` is text, so a
 * parameterised bar has nowhere to live there yet; the refusal must say THAT,
 * the way `schedule_create` does for the same reason.
 *
 * Drives the real `workspace/index.ts` with `Deno.serve` intercepted. Prints
 * one JSON object and exits 0; a throw is a harness failure, which the calling
 * test reads as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/subscription-typed-bar-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`subscription-typed-bar-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=subscription-typed-bar-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
async function call(body) {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function scenario(departmentId, doneWhen) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const r = await call({
    action: "department_subscription_create", workspace_id: ws.id, department_id: departmentId,
    on_delta: "product_changed", title_template: "t", goal_template: "g",
    ...(doneWhen === undefined ? {} : { done_when: doneWhen }),
  });
  return {
    status: r.status,
    reason: r.body?.reason ?? null,
    error: r.body?.error ?? null,
    stored_done_when: r.body?.subscription?.done_when ?? null,
    rows: dump("department_subscriptions").length,
  };
}

console.log(JSON.stringify({
  name_bar: await scenario("sales", "npm-test"),
  typed_bar: await scenario("sales", { verifier: "path-exists", path: "docs/sales/OUTREACH-DRAFT.md" }),
  bad_typed_bar: await scenario("sales", { verifier: "path-exists", path: "../outside.md" }),
}));
