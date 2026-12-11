/**
 * BILLING, FAIL-CLOSED, AND ONE STRIPE DELIVERY APPLIED ONCE — executed
 * through the two handlers that ship (`supabase/functions/billing/index.ts`,
 * `supabase/functions/stripe-webhook/index.ts`), unmodified, with
 * `Deno.serve` intercepted the way `billing-handler-probe.mjs` does it.
 *
 * Why a probe and not another module test: `runStripeWebhook` is exercised by
 * `supabase/test/stripe-webhook.test.mjs` with STUBBED ledgers, so the
 * handler's own wiring of "once per event id" — the insert into
 * `idempotency_keys`, the 23505 it reads as a duplicate, the `stripe_events`
 * lookup that tells a finished event from an orphan claim — had never run.
 * `handler-gate-probe.mjs` executes the webhook's REFUSALS only; nothing
 * executed a valid delivery, or a replay of one, through the handler.
 *
 * A PROBE: prints one JSON object of named results and exits 0 when every
 * call completed; a throw is a harness failure (exit 1), which the calling
 * test reads as NOT_MEASURED, never as a quiet pass. No network: every fetch
 * is either the fake Stripe API below or a thrown error that is COUNTED.
 *
 *   deno run -A test/harness/supabase-plane/stripe-billing-lane-probe.mjs
 *
 * Caller: supabase/test/billing-fails-closed-and-a-stripe-event-lands-once.test.mjs
 */
import { createClient, dump, resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

/* ── no real network, ever ─────────────────────────────────────────────── */
const fetches = { stripe: [], unexpected: [] };
const stripeSubscriptions = new Map();
globalThis.fetch = async (input) => {
  const url = String(input instanceof Request ? input.url : input);
  const m = url.match(/^https:\/\/api\.stripe\.com\/v1\/subscriptions\/([^/?#]+)/);
  if (m) {
    fetches.stripe.push(url);
    const sub = stripeSubscriptions.get(decodeURIComponent(m[1]));
    if (!sub) return new Response(JSON.stringify({ error: { message: "No such subscription" } }), { status: 404 });
    return new Response(JSON.stringify(sub), { status: 200, headers: { "content-type": "application/json" } });
  }
  fetches.unexpected.push(url);
  throw new Error(`stripe-billing-lane-probe: unexpected fetch — ${url}`);
};

/* ── the two handlers, loaded unmodified ───────────────────────────────── */
async function handlerOf(fn) {
  const captured = [];
  const realServe = Deno.serve;
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${fn}/index.ts`, ROOT).href + `?v=stripe-billing-lane-probe`);
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${fn} never called Deno.serve`);
  return captured[0];
}
const billing = await handlerOf("billing");
const webhook = await handlerOf("stripe-webhook");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
const STRIPE_ENV = ["STRIPE_SECRET_KEY", "STRIPE_PRICE_ID", "STRIPE_PRICE_LABEL", "STRIPE_PAYMENT_LINK_URL", "STRIPE_PORTAL_URL", "STRIPE_WEBHOOK_SECRET"];
const clearStripeEnv = () => { for (const k of STRIPE_ENV) Deno.env.delete(k); };

const logged = [];
console.error = (...args) => { logged.push(args.map(String).join(" ")); };

/* Count every write that reaches `workspaces`, by handler call. */
const client = createClient();
const realFrom = client.from;
const workspaceWrites = [];
client.from = (name) => {
  const b = realFrom(name);
  if (name === "workspaces") {
    const realUpdate = b.update;
    b.update = (patch) => { workspaceWrites.push({ ...patch }); return realUpdate(patch); };
  }
  return b;
};

async function read(res) {
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* the text is kept */ }
  return { status: res.status, body, text };
}

const OWNER = "founder@example.com";
const callBilling = async (body) => read(await billing(new Request("http://fn/billing", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
  body: JSON.stringify(body ?? {}),
})));

// Shaped-but-fake values. Split so no literal reads as a credential.
const WEBHOOK_SECRET = "whsec_" + "lane_probe_not_a_real_secret";
const FORGER_SECRET = "whsec_" + "somebody_elses_secret";
const SECRET_KEY = "sk_" + "lane_probe_not_a_real_key";
const PRICE_ID = "price_" + "laneprobe0001";

async function sign(payload, secret, ts) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${payload}`));
  return `t=${ts},v1=${[...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
const deliver = async (payload, signature) => {
  const headers = { "content-type": "application/json" };
  if (signature != null) headers["stripe-signature"] = signature;
  return read(await webhook(new Request("http://fn/stripe-webhook", { method: "POST", headers, body: payload })));
};
const nowSec = () => Math.floor(Date.now() / 1000);

const out = {};

/* ── A. nothing configured: the plane says so, and nothing pretends ───── */
resetSupabaseFake();
clearStripeEnv();
{
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "free", runs_limit: 3 });
  const pick = (r) => ({
    status: r.status,
    reason: r.body?.reason ?? null,
    ok: r.body?.ok ?? null,
    stripe_configured: r.body?.stripe_configured ?? null,
    checkout_url: r.body?.checkout_url ?? null,
    price_label: r.body?.price_label ?? null,
    missing_env: r.body?.blocked?.missing_env ?? r.body?.stripe?.missing ?? null,
    plan_after: dump("workspaces").find((w) => w.id === ws.id)?.plan ?? null,
  });
  out.unconfigured = {
    status: pick(await callBilling({ action: "status" })),
    create_checkout: pick(await callBilling({ action: "create_checkout" })),
    confirm_checkout: pick(await callBilling({ action: "confirm_checkout", session_id: "cs_test_lane_probe" })),
  };
  /* A key with no Price is not configured either: a Checkout with nothing to
   * sell is not a Checkout. */
  Deno.env.set("STRIPE_SECRET_KEY", SECRET_KEY);
  out.unconfigured.key_without_price = pick(await callBilling({ action: "create_checkout" }));
  Deno.env.delete("STRIPE_SECRET_KEY");
  Deno.env.set("STRIPE_PRICE_ID", PRICE_ID);
  out.unconfigured.price_without_key = pick(await callBilling({ action: "create_checkout" }));
  Deno.env.delete("STRIPE_PRICE_ID");

  /* The webhook with no signing secret: 503, and the body is never read —
   * even a correctly-shaped, would-be-valid upgrade moves nothing. */
  const body = JSON.stringify({
    id: "evt_lane_probe_unconfigured", type: "customer.subscription.updated", created: nowSec(),
    data: { object: { id: "sub_x", customer: "cus_x", status: "active", metadata: { workspace_id: ws.id }, items: { data: [{ price: { id: PRICE_ID } }] } } },
  });
  const r = await deliver(body, await sign(body, WEBHOOK_SECRET, nowSec()));
  out.unconfigured.webhook = {
    status: r.status,
    reason: r.body?.reason ?? null,
    processed: r.body?.processed ?? null,
    verified: r.body?.verified ?? null,
    plan_after: dump("workspaces").find((w) => w.id === ws.id)?.plan ?? null,
  };
  out.unconfigured.workspace_writes = workspaceWrites.length;
  out.unconfigured.stripe_events = dump("stripe_events").length;
  out.unconfigured.idempotency_keys = dump("idempotency_keys").length;
}
out.unconfigured_fetches = { stripe: fetches.stripe.length, unexpected: [...fetches.unexpected] };

/* ── B. configured: forged, stale, valid, replayed ─────────────────────── */
resetSupabaseFake();
clearStripeEnv();
workspaceWrites.length = 0;
fetches.stripe.length = 0;
Deno.env.set("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
Deno.env.set("STRIPE_SECRET_KEY", SECRET_KEY);
Deno.env.set("STRIPE_PRICE_ID", PRICE_ID);
{
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "free", runs_limit: 3, stripe_customer_id: "cus_lane_a" });
  const bystander = seedWorkspace({ owner_email: "other@example.com", member_emails: ["other@example.com"], plan: "free", runs_limit: 3, stripe_customer_id: "cus_lane_b" });
  stripeSubscriptions.set("sub_lane_a", {
    id: "sub_lane_a", object: "subscription", status: "active", customer: "cus_lane_a",
    metadata: { workspace_id: ws.id }, items: { data: [{ price: { id: PRICE_ID } }] },
  });
  const created = nowSec() - 5;
  const EVENT_ID = "evt_lane_probe_upgrade";
  const payload = JSON.stringify({
    id: EVENT_ID, object: "event", type: "customer.subscription.updated", created,
    data: { object: {
      id: "sub_lane_a", object: "subscription", status: "active", customer: "cus_lane_a",
      metadata: { workspace_id: ws.id }, items: { data: [{ price: { id: PRICE_ID } }] },
    } },
  });
  const snapshot = () => {
    const row = dump("workspaces").find((w) => w.id === ws.id) || {};
    return {
      plan: row.plan ?? null,
      stripe_customer_id: row.stripe_customer_id ?? null,
      stripe_subscription_id: row.stripe_subscription_id ?? null,
      stripe_event_at: row.stripe_event_at ?? null,
      bystander_plan: dump("workspaces").find((w) => w.id === bystander.id)?.plan ?? null,
      workspace_writes: workspaceWrites.length,
      stripe_reads: fetches.stripe.length,
      stripe_events: dump("stripe_events").map((e) => ({ event_id: e.event_id, workspace_id: e.workspace_id, resolution: e.resolution, plan: e.plan, reason: e.reason })),
      idempotency_keys: dump("idempotency_keys").map((k) => ({ workspace_id: k.workspace_id, key: k.key })),
    };
  };
  const pick = (r) => ({
    status: r.status,
    reason: r.body?.reason ?? null,
    processed: r.body?.processed ?? null,
    verified: r.body?.verified ?? null,
    plan_changed: r.body?.plan_changed ?? null,
  });

  out.workspace_id = ws.id;
  out.forged = { ...pick(await deliver(payload, await sign(payload, FORGER_SECRET, nowSec()))), after: snapshot() };
  /* Tampered: the right secret signed a DIFFERENT body. */
  const tampered = payload.replace('"status":"active"', '"status":"trialing"');
  out.tampered = { ...pick(await deliver(tampered, await sign(payload, WEBHOOK_SECRET, nowSec()))), after: snapshot() };
  out.stale = { ...pick(await deliver(payload, await sign(payload, WEBHOOK_SECRET, nowSec() - 400))), after: snapshot() };
  out.future = { ...pick(await deliver(payload, await sign(payload, WEBHOOK_SECRET, nowSec() + 400))), after: snapshot() };
  out.unsigned = { ...pick(await deliver(payload, null)), after: snapshot() };
  out.valid = { ...pick(await deliver(payload, await sign(payload, WEBHOOK_SECRET, nowSec()))), after: snapshot() };
  out.event_created_iso = new Date(created * 1000).toISOString();
  /* The same event id again, freshly signed — what Stripe does on a retry. */
  out.replay = { ...pick(await deliver(payload, await sign(payload, WEBHOOK_SECRET, nowSec()))), after: snapshot() };
  out.replay_again = { ...pick(await deliver(payload, await sign(payload, WEBHOOK_SECRET, nowSec()))), after: snapshot() };
}
out.configured_fetches = { unexpected: [...fetches.unexpected] };
clearStripeEnv();

console.log(JSON.stringify(out));
