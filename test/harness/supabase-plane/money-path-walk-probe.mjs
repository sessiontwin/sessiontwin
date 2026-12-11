/**
 * THE MONEY PATH, WALKED ONCE FROM END TO END — invite → company → three free
 * runs → the 402 → Checkout → a signed webhook → plan = pro → the fourth run.
 *
 * Every step already had a probe of its own: `stripe-billing-lane-probe.mjs`
 * delivers a signed subscription event to the webhook, `lifetime-cap-probe.mjs`
 * and `reserved-run-probe.mjs` drive `reserve_mission_run` through the
 * workspace handler. What none of them did was hand one step's output to the
 * next. The checkout here is the one `billing` created for THIS company, the
 * webhook carries the session Stripe would hold for it, and the run that comes
 * back after the upgrade is the same `start_machine_mission` call that was
 * refused — so a step that works alone and breaks in sequence shows up here
 * and nowhere else.
 *
 * Three handlers, loaded unmodified behind an intercepted `Deno.serve`
 * (`workspace`, `billing`, `stripe-webhook`), sharing one `supabase-fake.js`
 * store. Stripe is a fake that answers only the four reads and one write the
 * handlers make; GitHub (the repository observation `register_repo` attempts)
 * answers 404. Any other fetch is counted and thrown.
 *
 * A PROBE: prints one JSON object of named results and exits 0 when every
 * call completed; a throw is a harness failure (exit 1), which the calling
 * test reads as NOT_MEASURED, never as a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/money-path-walk-probe.mjs
 *
 * Caller: supabase/test/the-money-path-walks-from-an-invite-to-a-paid-fourth-run.test.mjs
 */
import { dump, resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

/* ── shaped-but-fake values, split so no literal reads as a credential ─── */
const WEBHOOK_SECRET = "whsec_" + "money_walk_not_a_real_secret";
const SECRET_KEY = "sk_" + "money_walk_not_a_real_key";
const PRICE_ID = "price_" + "moneywalk0001";
const PRICE = { id: PRICE_ID, object: "price", unit_amount: 4900, currency: "usd", recurring: { interval: "month" } };

/* ── the fake Stripe, and nothing else on the network ──────────────────── */
const net = { stripe: [], github: 0, unexpected: [] };
const sessions = new Map();
const subscriptions = new Map();
let sessionSeq = 0;

function stripeAnswer(method, path, form) {
  if (method === "POST" && path === "/checkout/sessions") {
    sessionSeq += 1;
    const id = `cs_test_moneywalk_${sessionSeq}`;
    const lines = [];
    for (let i = 0; form.get(`line_items[${i}][price]`); i += 1) {
      lines.push({ price: { id: form.get(`line_items[${i}][price]`) }, quantity: Number(form.get(`line_items[${i}][quantity]`)) });
    }
    const session = {
      id,
      object: "checkout.session",
      url: `https://checkout.stripe.com/c/pay/${id}`,
      mode: form.get("mode"),
      status: "open",
      payment_status: "unpaid",
      client_reference_id: form.get("client_reference_id"),
      customer_email: form.get("customer_email"),
      metadata: { workspace_id: form.get("metadata[workspace_id]") },
      subscription_metadata: { workspace_id: form.get("subscription_data[metadata][workspace_id]") },
      success_url: form.get("success_url"),
      line_items: { data: lines },
      amount_total: lines.reduce((n, l) => n + (l.price.id === PRICE_ID ? PRICE.unit_amount * l.quantity : 0), 0),
      currency: PRICE.currency,
      created: Math.floor(Date.now() / 1000) - 60,
      customer: null,
      subscription: null,
    };
    sessions.set(id, session);
    const { subscription_metadata: _m, ...wire } = session;
    return { status: 200, body: wire };
  }
  let m = path.match(/^\/checkout\/sessions\/([^/?]+)/);
  if (method === "GET" && m) {
    const s = sessions.get(decodeURIComponent(m[1]));
    if (!s) return { status: 404, body: { error: { message: "No such checkout.session" } } };
    const { subscription_metadata: _m, ...wire } = s;
    /* `?expand[]=subscription&expand[]=line_items` — the subscription comes
     * back as its object, which is what the webhook's re-read asks for. */
    return { status: 200, body: { ...wire, subscription: s.subscription ? subscriptions.get(s.subscription) : null } };
  }
  m = path.match(/^\/subscriptions\/([^/?]+)/);
  if (method === "GET" && m) {
    const sub = subscriptions.get(decodeURIComponent(m[1]));
    return sub ? { status: 200, body: sub } : { status: 404, body: { error: { message: "No such subscription" } } };
  }
  m = path.match(/^\/prices\/([^/?]+)/);
  if (method === "GET" && m) {
    return decodeURIComponent(m[1]) === PRICE_ID
      ? { status: 200, body: PRICE }
      : { status: 404, body: { error: { message: "No such price" } } };
  }
  return null;
}

globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  const method = String(init.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (url.startsWith("https://api.stripe.com/v1/")) {
    const path = url.slice("https://api.stripe.com/v1".length);
    const form = new URLSearchParams(typeof init.body === "string" ? init.body : "");
    net.stripe.push(`${method} ${path.split("?")[0]}`);
    const a = stripeAnswer(method, path, form);
    if (a) return new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  }
  if (url.startsWith("https://api.github.com/")) {
    net.github += 1;
    return new Response(JSON.stringify({ message: "Not Found" }), { status: 404, headers: { "content-type": "application/json" } });
  }
  net.unexpected.push(`${method} ${url}`);
  throw new Error(`money-path-walk-probe: unexpected fetch — ${method} ${url}`);
};

/* ── the three handlers, unmodified ────────────────────────────────────── */
async function handlerOf(fn) {
  const captured = [];
  const realServe = Deno.serve;
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${fn}/index.ts`, ROOT).href + "?v=money-path-walk-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${fn} never called Deno.serve`);
  return captured[0];
}
const H = {
  workspace: await handlerOf("workspace"),
  billing: await handlerOf("billing"),
  webhook: await handlerOf("stripe-webhook"),
};

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("SITE_URL", "https://sessiontwin.example");
Deno.env.delete("INVITE_ONLY"); // the default: invite-only
Deno.env.set("STRIPE_SECRET_KEY", SECRET_KEY);
Deno.env.set("STRIPE_PRICE_ID", PRICE_ID);
Deno.env.set("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
for (const k of ["STRIPE_PRICE_LABEL", "STRIPE_PAYMENT_LINK_URL", "STRIPE_PORTAL_URL", "STRIPE_EMPLOYEE_PRICE_ID", "SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES"]) {
  Deno.env.delete(k);
}
// A checkout needs an online way to cancel since 2026-11-16 (legal audit L-05,
// `cancel_portal_not_configured`); this deployment has one, so the doors below
// are graded on what they grade, not on the portal.
Deno.env.set("STRIPE_PORTAL_URL", "https://billing.stripe.example/p/login/probe_portal");

const ADMIN = "admin-founder@example.com";
const NEWCOMER = "first-customer@example.org";
const BYSTANDER = "someone-else@example.net";
Deno.env.set("SIGNUP_ADMIN_EMAILS", ADMIN);

/* The function log is captured, never printed: stdout is the result line. */
const log = [];
console.error = (...a) => { log.push(a.map(String).join(" ")); };
console.warn = (...a) => { log.push(a.map(String).join(" ")); };
const realLog = console.log;
console.log = (...a) => { log.push(a.map(String).join(" ")); };

async function read(res) {
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = { unparsed: text.slice(0, 200) }; }
  return { status: res.status, body };
}
const post = (fn, body, bearer) => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  return H[fn](new Request(`http://fn/${fn}`, { method: "POST", headers, body: JSON.stringify(body ?? {}) })).then(read);
};
async function sign(payload, ts) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(WEBHOOK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${payload}`));
  return `t=${ts},v1=${[...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
const deliver = async (payload) => read(await H.webhook(new Request("http://fn/stripe-webhook", {
  method: "POST",
  headers: { "content-type": "application/json", "stripe-signature": await sign(payload, Math.floor(Date.now() / 1000)) },
  body: payload,
})));

const row = (id) => dump("workspaces").find((w) => w.id === id) || null;
const missionsOf = (id) => dump("missions").filter((m) => m.workspace_id === id);
const pick = (r, keys) => {
  const out = { status: r.status };
  for (const k of keys) out[k] = r.body?.[k] ?? null;
  return out;
};

/* ── fixtures: the admin's own company, and a bystander that must not move ── */
resetSupabaseFake();
const adminCo = seedWorkspace({ name: "Admin Co", owner_email: ADMIN, member_emails: [ADMIN], plan: "founder", runs_limit: null });
const bystanderCo = seedWorkspace({ name: "Bystander Co", owner_email: BYSTANDER, member_emails: [BYSTANDER], plan: "free", runs_limit: 3 });

const out = { admin_workspace_id: adminCo.id, bystander_workspace_id: bystanderCo.id };

/* 0. Before any invite, the gate is shut for them. */
const shut = await post("workspace", { action: "ensure" }, NEWCOMER);
out.before_invite = { status: shut.status, invite_required: shut.body?.invite_required ?? null, workspaces_after: dump("workspaces").length };

/* 1. The invite. */
const invited = await post("workspace", { action: "invite_signup", email: NEWCOMER }, ADMIN);
out.invite = {
  ...pick(invited, ["ok", "created", "email", "error", "reason"]),
  invite_rows: dump("signup_invites").map((r) => ({ email: r.email, created_by: r.created_by, consumed_at: r.consumed_at ?? null, revoked_at: r.revoked_at ?? null })),
};

/* 2. Them first sign-in opens their company. */
const opened = await post("workspace", { action: "ensure" }, NEWCOMER);
const wsId = opened.body?.workspace?.id ?? null;
out.workspace = {
  status: opened.status,
  id: wsId,
  plan: wsId ? row(wsId)?.plan ?? null : null,
  runs_limit: wsId ? row(wsId)?.runs_limit ?? null : null,
  owner_email: wsId ? row(wsId)?.owner_email ?? null : null,
  invite_consumed: dump("signup_invites").filter((r) => r.email === NEWCOMER).every((r) => Boolean(r.consumed_at)),
};

/* 3. A repository to run against — through the door, not seeded. */
const repo = await post("workspace", { action: "register_repo", full_name: "first-customer/app" }, NEWCOMER);
out.register_repo = pick(repo, ["ok", "error", "reason"]);

/* 4. Three free runs. */
const start = () => post("workspace", { action: "start_machine_mission", goal: "Add a health check endpoint", repo: "first-customer/app" }, NEWCOMER);
out.free_runs = [];
for (let i = 0; i < 3; i += 1) {
  const r = await start();
  out.free_runs.push({ status: r.status, queued: r.body?.queued ?? null, plan: r.body?.plan ?? null, usage: r.body?.usage ?? null, error: r.body?.error ?? null });
}

/* 5. The fourth is refused with the plan's 402. */
const capped = await start();
out.fourth_refused = {
  status: capped.status,
  error: capped.body?.error ?? null,
  upgrade: capped.body?.upgrade ?? null,
  blocked: capped.body?.blocked ?? null,
  reason: capped.body?.reason ?? null,
  missions_after: wsId ? missionsOf(wsId).length : null,
  runs_used_after: wsId ? row(wsId)?.runs_used ?? null : null,
};

/* 6. What the bill says while the user is capped. */
const billBefore = await post("billing", { action: "status" }, NEWCOMER);
out.billing_before = { status: billBefore.status, plan: billBefore.body?.plan ?? null, usage: billBefore.body?.usage ?? null, stripe_configured: billBefore.body?.stripe_configured ?? null, mode: billBefore.body?.stripe?.mode ?? null };

/* 7. The user presses Subscribe. */
const checkout = await post("billing", { action: "create_checkout" }, NEWCOMER);
const sessionId = checkout.body?.session_id ?? null;
const stripeSaw = sessionId ? sessions.get(sessionId) : null;
out.checkout = {
  ...pick(checkout, ["ok", "mode", "checkout_url", "session_id", "error", "reason"]),
  stripe_received: stripeSaw ? {
    mode: stripeSaw.mode,
    price_ids: stripeSaw.line_items.data.map((l) => l.price.id),
    metadata_workspace_id: stripeSaw.metadata.workspace_id,
    client_reference_id: stripeSaw.client_reference_id,
    subscription_metadata_workspace_id: stripeSaw.subscription_metadata.workspace_id,
    customer_email: stripeSaw.customer_email,
    success_url: stripeSaw.success_url,
  } : null,
  plan_after: wsId ? row(wsId)?.plan ?? null : null,
};

/* 8. The user pays — Stripe's side of the world, played by the fake: the session
 * completes and a live subscription carrying the metadata the server wrote
 * now exists. Then Stripe delivers checkout.session.completed. */
let delivered = null;
let payload = null;
if (stripeSaw) {
  const subId = "sub_moneywalk_1";
  subscriptions.set(subId, {
    id: subId, object: "subscription", status: "active", customer: "cus_moneywalk_1",
    metadata: { ...stripeSaw.subscription_metadata },
    items: { data: [{ price: { id: PRICE_ID } }] },
  });
  Object.assign(stripeSaw, { status: "complete", payment_status: "paid", customer: "cus_moneywalk_1", subscription: subId });
  const { subscription_metadata: _m, ...asDelivered } = stripeSaw;
  payload = JSON.stringify({
    id: "evt_moneywalk_checkout_completed", object: "event", type: "checkout.session.completed",
    created: Math.floor(Date.now() / 1000) - 5,
    data: { object: asDelivered },
  });
  delivered = await deliver(payload);
}
out.webhook = delivered ? {
  ...pick(delivered, ["ok", "verified", "processed", "plan", "plan_changed", "previous_plan", "reason", "resolved_by", "redemption_recorded", "event_recorded"]),
  verified_purchase: delivered.body?.verified_purchase ?? null,
} : null;
out.after_webhook = wsId ? {
  plan: row(wsId)?.plan ?? null,
  stripe_customer_id: row(wsId)?.stripe_customer_id ?? null,
  stripe_subscription_id: row(wsId)?.stripe_subscription_id ?? null,
  redemptions: dump("checkout_redemptions").map((r) => ({ workspace_id: r.workspace_id, session_id: r.session_id, source: r.source })),
  stripe_events: dump("stripe_events").map((e) => ({ event_id: e.event_id, workspace_id: e.workspace_id, resolution: e.resolution, plan: e.plan })),
  bystander_plan: row(bystanderCo.id)?.plan ?? null,
  admin_plan: row(adminCo.id)?.plan ?? null,
} : null;

/* 9. The bill now. */
const billAfter = await post("billing", { action: "status" }, NEWCOMER);
out.billing_after = { status: billAfter.status, plan: billAfter.body?.plan ?? null, usage: billAfter.body?.usage ?? null };

/* 10. The fourth run, the same call that was refused. */
const fourth = await start();
out.fourth_after_upgrade = {
  status: fourth.status,
  queued: fourth.body?.queued ?? null,
  plan: fourth.body?.plan ?? null,
  usage: fourth.body?.usage ?? null,
  error: fourth.body?.error ?? null,
  missions_after: wsId ? missionsOf(wsId).length : null,
};

/* 11. The user lands on /billing-success with the same session, after the webhook
 * already applied it; and Stripe retries the same event. Neither may move the
 * plan twice or record the purchase twice. */
const writesBefore = { redemptions: dump("checkout_redemptions").length, events: dump("stripe_events").length };
const confirmed = sessionId ? await post("billing", { action: "confirm_checkout", session_id: sessionId }, NEWCOMER) : null;
const replay = payload ? await deliver(payload) : null;
out.after_return = {
  confirm: confirmed ? pick(confirmed, ["ok", "plan", "plan_changed", "reason", "already_redeemed", "error"]) : null,
  replay: replay ? pick(replay, ["ok", "processed", "plan_changed", "reason"]) : null,
  redemptions_added: dump("checkout_redemptions").length - writesBefore.redemptions,
  stripe_events_added: dump("stripe_events").length - writesBefore.events,
  plan: wsId ? row(wsId)?.plan ?? null : null,
};

out.network = { stripe: [...net.stripe], github: net.github, unexpected: [...net.unexpected] };
out.log_lines = log.length;

console.log = realLog;
console.log(JSON.stringify(out));
