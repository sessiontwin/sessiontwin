/**
 * EMPLOYEES BEYOND THE PLAN — the REAL `workspace` and `billing` handlers,
 * `Deno.serve` intercepted the way every probe in
 * `test/harness/supabase-plane/` works, against that directory's supabase fake
 * (imported, never edited) and an in-memory Stripe.
 *
 * A PROBE: prints one JSON line of named results and exits 0. A throw is a
 * harness failure (exit 1), which the calling suite reads as a failure — never
 * as a quiet pass. Caller:
 *   supabase/test/employee-seats-through-the-real-handlers.test.mjs
 *
 *   deno run -A --config test/harness/supabase-plane/deno.json \
 *     supabase/test/employee-seats-handler-probe.mjs
 */
import {
  createClient,
  dump,
  resetSupabaseFake,
  seedAgent,
  seedWorkspace,
} from "../../test/harness/supabase-plane/supabase-fake.js";

const ROOT = new URL("../", import.meta.url); // supabase/

const BASE_PRICE = "price_" + "companybase01";
const SEAT_PRICE = "price_" + "employeeseat01";
const SUB_ID = "sub_" + "probe01";
const OWNER = "founder@example.com";

/* ── Stripe, in memory ─────────────────────────────────────────────────── */
const stripe = { calls: [], items: [], fail: null, nextItem: 1 };
function resetStripe({ seatQuantity = 0, fail = null } = {}) {
  stripe.calls = [];
  stripe.fail = fail;
  stripe.nextItem = 1;
  stripe.items = [{ id: "si_base", price: { id: BASE_PRICE }, quantity: 1 }];
  if (seatQuantity > 0) stripe.items.push({ id: "si_seat", price: { id: SEAT_PRICE }, quantity: seatQuantity });
}
const seatQuantity = () => stripe.items.find((i) => i.price.id === SEAT_PRICE)?.quantity ?? 0;
const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (!url.startsWith("https://api.stripe.com/v1")) {
    throw new Error(`employee-seats-handler-probe: unexpected real fetch — ${url}`);
  }
  const method = String(init.method || "GET").toUpperCase();
  const path = url.replace("https://api.stripe.com/v1", "");
  const form = Object.fromEntries(new URLSearchParams(String(init.body || "")));
  stripe.calls.push({ method, path, form, idempotencyKey: init.headers?.["Idempotency-Key"] ?? null });
  if (stripe.fail && stripe.fail({ method, path })) return answer(500, { error: { message: "stripe is down (probe)" } });
  let m;
  if (method === "GET" && (m = /^\/prices\/([^?]+)/.exec(path))) {
    const id = decodeURIComponent(m[1]);
    const unit = id === SEAT_PRICE ? 1000 : 2900;
    return answer(200, { id, unit_amount: unit, currency: "usd", recurring: { interval: "month" } });
  }
  if (method === "POST" && path === "/checkout/sessions") {
    return answer(200, { id: "cs_probe", url: "https://checkout.stripe.example/c/cs_probe" });
  }
  if (method === "GET" && (m = /^\/subscriptions\/([^?]+)/.exec(path))) {
    if (decodeURIComponent(m[1]) !== SUB_ID) return answer(404, { error: { message: "no such subscription" } });
    return answer(200, { id: SUB_ID, status: "active", items: { data: stripe.items.map((i) => ({ ...i })) } });
  }
  if (method === "POST" && path === "/subscription_items") {
    if (stripe.items.some((i) => i.price.id === form.price)) return answer(400, { error: { message: "duplicate price" } });
    const it = { id: `si_new${stripe.nextItem++}`, price: { id: form.price }, quantity: Number(form.quantity) };
    stripe.items.push(it);
    return answer(200, it);
  }
  if (method === "POST" && (m = /^\/subscription_items\/([^?]+)/.exec(path))) {
    const it = stripe.items.find((i) => i.id === decodeURIComponent(m[1]));
    if (!it) return answer(404, { error: { message: "no such item" } });
    it.quantity = Number(form.quantity);
    return answer(200, { ...it });
  }
  if (method === "DELETE" && (m = /^\/subscription_items\/([^?]+)/.exec(path))) {
    const at = stripe.items.findIndex((i) => i.id === decodeURIComponent(m[1]));
    if (at < 0) return answer(404, { error: { message: "no such item" } });
    stripe.items.splice(at, 1);
    return answer(200, { deleted: true });
  }
  return answer(404, { error: { message: `no route ${method} ${path}` } });
};

/* ── the two real handlers ─────────────────────────────────────────────── */
const captured = [];
const realServe = Deno.serve;
Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=employee-seats-probe");
await import(new URL("functions/billing/index.ts", ROOT).href + "?v=employee-seats-probe");
Deno.serve = realServe;
if (captured.length !== 2) throw new Error(`expected two handlers, got ${captured.length}`);
const [workspaceFn, billingFn] = captured;
createClient();

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
/* The plane has no built-in site (2026-10-24, _shared/site-origin.ts): unset, this door refuses site_url_not_configured. */
Deno.env.set("SITE_URL", "https://sessiontwin.example");
const logged = [];
console.error = (...args) => { logged.push(args.map(String).join(" ")); };

const SEAT_ENV = ["STRIPE_EMPLOYEE_PRICE_ID", "SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES"];
function setEnv({ armed = false, included = "3", secret = true, half = null } = {}) {
  for (const k of ["STRIPE_SECRET_KEY", "STRIPE_PRICE_ID", ...SEAT_ENV]) Deno.env.delete(k);
  if (secret) Deno.env.set("STRIPE_SECRET_KEY", "sk_" + "probe_not_a_real_key");
  Deno.env.set("STRIPE_PRICE_ID", BASE_PRICE);
  // L-05 (2026-11-16): no checkout without an online way to cancel.
  Deno.env.set("STRIPE_PORTAL_URL", "https://billing.stripe.example/p/login/probe_portal");
  if (armed) {
    Deno.env.set("STRIPE_EMPLOYEE_PRICE_ID", SEAT_PRICE);
    Deno.env.set("SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES", included);
  }
  if (half) Deno.env.set(half[0], half[1]);
}

async function call(fn, name, body) {
  const res = await fn(new Request(`http://fn/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body),
  }));
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* kept as text */ }
  return { status: res.status, json, text };
}
const ws = (fn) => (body) => call(workspaceFn, "workspace", body);
const hire = (name) => ws()({ action: "hire_agent", display_name: name });

function company({ plan = "pro", live = 0, retired = 0, subscription = true } = {}) {
  resetSupabaseFake();
  const row = seedWorkspace({
    owner_email: OWNER, member_emails: [OWNER], plan, runs_limit: plan === "free" ? 3 : null,
    ...(subscription ? { stripe_subscription_id: SUB_ID, stripe_customer_id: "cus_probe" } : {}),
  });
  const seeded = [];
  for (let i = 0; i < live; i++) {
    seeded.push(seedAgent(row.id, { display_name: `Live ${i}`, status: "active", hire_phase: "ready", executor_uri: "cli://claude-code" }));
  }
  for (let i = 0; i < retired; i++) {
    seeded.push(seedAgent(row.id, { display_name: `Gone ${i}`, status: "archived", hire_phase: "retired", executor_uri: "cli://claude-code" }));
  }
  return { ws: row, seeded };
}
const liveCount = (wsId) => dump("agents").filter((a) => a.workspace_id === wsId
  && String(a.status || "active") !== "archived" && String(a.hire_phase || "ready") !== "failed").length;
const rowCount = (wsId) => dump("agents").filter((a) => a.workspace_id === wsId).length;
const writes = () => stripe.calls.filter((c) => c.method !== "GET");
const sum = (r, wsId) => ({
  status: r.status,
  reason: r.json?.reason ?? null,
  hired: r.json?.hired ?? null,
  charged: r.json && "charged" in r.json ? r.json.charged : "absent",
  employee_seats: r.json?.employee_seats ?? null,
  live_after: liveCount(wsId),
  rows_after: rowCount(wsId),
  seat_quantity: seatQuantity(),
  stripe_calls: stripe.calls.length,
  stripe_writes: writes().length,
  keys: r.json ? Object.keys(r.json).sort() : null,
});

const TEMPLATE = {
  role: "engineer",
  standard: {
    title: "What good engineering looks like here",
    trigger: "Before you change code in this company",
    body: "Read the tests first. Change the least code that makes the failing test pass. Say what you did not check.",
  },
  skills: [],
};

const out = {};

/* ── dark: unarmed, and half-armed ─────────────────────────────────────── */
for (const [name, env] of [
  ["unarmed_hire_past_n", { armed: false }],
  ["half_armed_price_only", { armed: false, half: ["STRIPE_EMPLOYEE_PRICE_ID", SEAT_PRICE] }],
  ["half_armed_n_only", { armed: false, half: ["SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES", "3"] }],
  ["malformed_n", { armed: true, included: "three" }],
]) {
  setEnv(env);
  resetStripe();
  const { ws: w } = company({ live: 5 });
  out[name] = sum(await hire("Past N"), w.id);
}
{
  setEnv({ armed: false });
  resetStripe({ seatQuantity: 2 });
  const { ws: w, seeded } = company({ live: 5 });
  out.unarmed_retire = sum(await ws()({ action: "retire_agent", agent_id: seeded[0].id }), w.id);
}

/* ── armed, N = 3 ──────────────────────────────────────────────────────── */
{
  setEnv({ armed: true });
  resetStripe();
  const { ws: w } = company({ live: 2 });
  out.armed_hire_to_n = sum(await hire("Third"), w.id);
}
{
  setEnv({ armed: true });
  resetStripe();
  const { ws: w } = company({ live: 3 });
  out.armed_hire_to_n_plus_1 = sum(await hire("Fourth"), w.id);
}
{
  setEnv({ armed: true });
  resetStripe({ seatQuantity: 2 });
  const { ws: w } = company({ live: 5 });
  out.armed_hire_to_n_plus_3 = sum(await hire("Sixth"), w.id);
}
{
  setEnv({ armed: true });
  resetStripe({ seatQuantity: 1, fail: ({ method }) => method === "POST" });
  const { ws: w } = company({ live: 4 });
  out.armed_hire_stripe_refuses = sum(await hire("Refused"), w.id);
}
{
  setEnv({ armed: true });
  resetStripe({ fail: () => true });
  const { ws: w } = company({ live: 3 });
  out.armed_hire_stripe_unreachable = sum(await hire("Unknown"), w.id);
}
{
  setEnv({ armed: true });
  resetStripe();
  const { ws: w } = company({ live: 3, subscription: false });
  out.armed_hire_no_subscription = sum(await hire("Licensed"), w.id);
}
{
  setEnv({ armed: true, secret: false });
  resetStripe();
  const { ws: w } = company({ live: 3 });
  out.armed_hire_no_api_key = sum(await hire("Keyless"), w.id);
}
{
  /* A retried hire: the first attempt was refused (Stripe down), the retry
   * with the same idempotency_key goes through — one seat, not two. */
  setEnv({ armed: true });
  resetStripe({ fail: ({ method }) => method === "POST" });
  const { ws: w } = company({ live: 3 });
  const first = sum(await ws()({ action: "hire_agent", display_name: "Retried", idempotency_key: "hire-retry-1" }), w.id);
  stripe.fail = null;
  const again = await ws()({ action: "hire_agent", display_name: "Retried", idempotency_key: "hire-retry-1" });
  out.armed_hire_retried = { first, again: sum(again, w.id), keys: writes().map((c) => c.idempotencyKey) };
}
{
  setEnv({ armed: true });
  resetStripe({ seatQuantity: 2 });
  const { ws: w, seeded } = company({ live: 5 });
  out.armed_retire_lowers = sum(await ws()({ action: "retire_agent", agent_id: seeded[0].id }), w.id);
}
{
  setEnv({ armed: true });
  resetStripe({ seatQuantity: 1 });
  const { ws: w, seeded } = company({ live: 4 });
  out.armed_retire_to_n = sum(await ws()({ action: "retire_agent", agent_id: seeded[0].id }), w.id);
}
{
  setEnv({ armed: true });
  resetStripe({ seatQuantity: 2, fail: () => true });
  const { ws: w, seeded } = company({ live: 5 });
  out.armed_retire_stripe_down = sum(await ws()({ action: "retire_agent", agent_id: seeded[0].id }), w.id);
}
{
  setEnv({ armed: true });
  resetStripe();
  const { ws: w, seeded } = company({ live: 3, retired: 1 });
  out.armed_restore_past_n = sum(await ws()({ action: "restore_agent", agent_id: seeded[3].id }), w.id);
}
{
  setEnv({ armed: true });
  resetStripe({ fail: ({ method }) => method === "POST" });
  const { ws: w, seeded } = company({ live: 3, retired: 1 });
  out.armed_restore_stripe_refuses = sum(await ws()({ action: "restore_agent", agent_id: seeded[3].id }), w.id);
}
{
  setEnv({ armed: true });
  resetStripe();
  const { ws: w } = company({ live: 3 });
  out.armed_employee_create_past_n = sum(await ws()({ action: "employee_create", display_name: "Made", template: TEMPLATE }), w.id);
}
{
  setEnv({ armed: true });
  resetStripe({ fail: ({ method }) => method === "POST" });
  const { ws: w } = company({ live: 3 });
  out.armed_employee_create_stripe_refuses = sum(await ws()({ action: "employee_create", display_name: "Unmade", template: TEMPLATE }), w.id);
}
{
  /* employee_create refuses BEFORE its first write when this company's skills
   * cannot be read. A seat billed ahead of that refusal would be a charge for
   * an employee who was never made — the gate must sit after it. */
  setEnv({ armed: true });
  resetStripe();
  const { ws: w } = company({ live: 3 });
  const client = createClient();
  const realFrom = client.from;
  client.from = (name) => {
    const b = realFrom(name);
    if (name === "skills") b.then = (ok, ko) => Promise.resolve({ data: null, error: { message: "skills unreadable (probe)" } }).then(ok, ko);
    return b;
  };
  const r = await ws()({ action: "employee_create", display_name: "Never Made", template: TEMPLATE });
  client.from = realFrom;
  out.armed_employee_create_refused_before_write = sum(r, w.id);
}
{
  setEnv({ armed: true });
  resetStripe();
  const { ws: w } = company({ plan: "free", live: 1, subscription: false });
  out.armed_free_second_hire = sum(await hire("Second"), w.id);
}
{
  setEnv({ armed: true });
  resetStripe();
  const { ws: w } = company({ plan: "founder", live: 7, subscription: false });
  out.armed_founder_hire = sum(await hire("Eighth"), w.id);
}

/* ── billing: checkout and status ──────────────────────────────────────── */
const bill = (body) => call(billingFn, "billing", body);
const checkoutForm = () => stripe.calls.find((c) => c.path === "/checkout/sessions")?.form ?? null;
for (const [name, env] of [["unarmed", { armed: false }], ["armed", { armed: true }]]) {
  setEnv(env);
  resetStripe();
  company({ plan: "free", live: 5, subscription: false }); // a lapsed customer kept their team
  const r = await bill({ action: "create_checkout" });
  out[`checkout_${name}`] = { status: r.status, reason: r.json?.reason ?? null, form: checkoutForm() };
}
{
  setEnv({ armed: true });
  resetStripe();
  resetSupabaseFake();
  const row = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "free", runs_limit: 3 });
  const realFrom = createClient().from;
  const client = createClient();
  client.from = (name) => {
    const b = realFrom(name);
    if (name === "agents") b.then = (ok, ko) => Promise.resolve({ data: null, error: { message: "agents unreadable (probe)" } }).then(ok, ko);
    return b;
  };
  const r = await bill({ action: "create_checkout" });
  client.from = realFrom;
  out.checkout_armed_team_unreadable = { status: r.status, reason: r.json?.reason ?? null, stripe_calls: stripe.calls.length, ws: row.id ? true : false };
}
for (const [name, env, seat] of [["unarmed", { armed: false }, 2], ["armed_in_sync", { armed: true }, 2], ["armed_drift", { armed: true }, 1]]) {
  setEnv(env);
  resetStripe({ seatQuantity: seat });
  company({ live: 5 });
  const r = await bill({ action: "status" });
  out[`status_${name}`] = { status: r.status, has_key: r.json ? "employee_seats" in r.json : null, employee_seats: r.json?.employee_seats ?? null, keys: r.json ? Object.keys(r.json).sort() : null };
}

out.logged_seat_lines = logged.filter((l) => l.includes("employee_seats")).length;
console.log(JSON.stringify(out));
