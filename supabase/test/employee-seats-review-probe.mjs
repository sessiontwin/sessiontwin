/**
 * EMPLOYEE SEATS — THE 2026-10-04 REVIEW FINDINGS, THROUGH THE REAL HANDLERS.
 *
 * Beside employee-seats-handler-probe.mjs. The
 * unmodified `workspace` handler under Deno, `Deno.serve` intercepted, against
 * test/harness/supabase-plane/supabase-fake.js (imported, never edited) and an
 * in-memory Stripe that REPLAYS a reused Idempotency-Key for 24 hours, the way
 * Stripe does.
 *
 * The tree under test is the one this file lives in. Caller:
 *   supabase/test/employee-seats-review-through-the-real-handlers.test.mjs
 *   deno run -A --config test/harness/supabase-plane/deno.json \
 *     supabase/test/employee-seats-review-probe.mjs
 * Prints one JSON line; a throw is a harness failure, never a pass.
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
const SUB_ID = "sub_" + "review01";
const OWNER = "founder@example.com";

/* ── Stripe, in memory, with the idempotency cache ─────────────────────── */
const stripe = { calls: [], items: [], fail: null, nextItem: 1, cache: new Map(), replays: 0 };
function resetStripe({ seatQuantity = 0, fail = null } = {}) {
  Object.assign(stripe, { calls: [], fail, nextItem: 1, cache: new Map(), replays: 0 });
  stripe.items = [{ id: "si_base", price: { id: BASE_PRICE }, quantity: 1 }];
  if (seatQuantity > 0) stripe.items.push({ id: "si_seat", price: { id: SEAT_PRICE }, quantity: seatQuantity });
}
const seatQuantity = () => stripe.items.find((i) => i.price.id === SEAT_PRICE)?.quantity ?? 0;
const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function route(method, path, form) {
  let m;
  if (method === "GET" && (m = /^\/prices\/([^?]+)/.exec(path))) {
    const id = decodeURIComponent(m[1]);
    return [200, { id, unit_amount: id === SEAT_PRICE ? 1000 : 2900, currency: "usd", recurring: { interval: "month" } }];
  }
  if (method === "GET" && (m = /^\/subscriptions\/([^?]+)/.exec(path))) {
    if (decodeURIComponent(m[1]) !== SUB_ID) return [404, { error: { message: "no such subscription" } }];
    return [200, { id: SUB_ID, status: "active", items: { data: stripe.items.map((i) => ({ ...i })) } }];
  }
  if (method === "POST" && path === "/subscription_items") {
    if (stripe.items.some((i) => i.price.id === form.price)) return [400, { error: { message: "duplicate price" } }];
    const it = { id: `si_new${stripe.nextItem++}`, price: { id: form.price }, quantity: Number(form.quantity) };
    stripe.items.push(it);
    return [200, { ...it }];
  }
  if (method === "POST" && (m = /^\/subscription_items\/([^?]+)/.exec(path))) {
    const it = stripe.items.find((i) => i.id === decodeURIComponent(m[1]));
    if (!it) return [404, { error: { message: "no such item" } }];
    it.quantity = Number(form.quantity);
    return [200, { ...it }];
  }
  if (method === "DELETE" && (m = /^\/subscription_items\/([^?]+)/.exec(path))) {
    const at = stripe.items.findIndex((i) => i.id === decodeURIComponent(m[1]));
    if (at < 0) return [404, { error: { message: "no such item" } }];
    stripe.items.splice(at, 1);
    return [200, { deleted: true }];
  }
  return [404, { error: { message: `no route ${method} ${path}` } }];
}
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (!url.startsWith("https://api.stripe.com/v1")) throw new Error(`review-probe: unexpected real fetch — ${url}`);
  const method = String(init.method || "GET").toUpperCase();
  const path = url.replace("https://api.stripe.com/v1", "");
  const body = String(init.body || "");
  const form = Object.fromEntries(new URLSearchParams(body));
  const key = init.headers?.["Idempotency-Key"] ?? null;
  stripe.calls.push({ method, path, form, idempotencyKey: key });
  if (stripe.fail && stripe.fail({ method, path })) return answer(500, { error: { message: "stripe is down (probe)" } });
  if (key && stripe.cache.has(key)) {
    const hit = stripe.cache.get(key);
    if (hit.method !== method || hit.path !== path || hit.body !== body) {
      return answer(400, { error: { type: "idempotency_error", message: "same key, different parameters" } });
    }
    stripe.replays += 1;
    return answer(hit.status, hit.response);
  }
  const [status, response] = route(method, path, form);
  if (key && method === "POST") stripe.cache.set(key, { method, path, body, status, response });
  return answer(status, response);
};

/* ── the real handler ──────────────────────────────────────────────────── */
const captured = [];
const realServe = Deno.serve;
Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=seat-review");
Deno.serve = realServe;
if (captured.length !== 1) throw new Error(`expected one handler, got ${captured.length}`);
const [workspaceFn] = captured;
const client = createClient();
const realFrom = client.from;

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
console.error = () => {};

function setEnv({ armed = false, included = "3" } = {}) {
  for (const k of ["STRIPE_SECRET_KEY", "STRIPE_PRICE_ID", "STRIPE_EMPLOYEE_PRICE_ID", "SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES"]) Deno.env.delete(k);
  Deno.env.set("STRIPE_SECRET_KEY", "sk_" + "probe_not_a_real_key");
  Deno.env.set("STRIPE_PRICE_ID", BASE_PRICE);
  if (armed) {
    Deno.env.set("STRIPE_EMPLOYEE_PRICE_ID", SEAT_PRICE);
    Deno.env.set("SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES", included);
  }
}

/**
 * Make one database call fail. `method` is the builder verb that marks the
 * call (`insert`, `update`, `eq`); `when(args)` picks which one. `applied`:
 * the write goes through and the ANSWER is the error — a response lost after
 * the commit.
 */
function failOn(table, method, when = () => true, { applied = false, message = null } = {}) {
  client.from = (name) => {
    const b = realFrom(name);
    if (name !== table) return b;
    let hit = false;
    const orig = b[method];
    b[method] = (...args) => { if (when(args)) hit = true; orig.apply(b, args); return b; };
    const err = { data: null, error: { message: message ?? `${table} ${method} failed (probe)` } };
    const ms = b.maybeSingle;
    const th = b.then;
    b.maybeSingle = async () => {
      if (!hit) return ms.call(b);
      if (applied) await ms.call(b);
      return err;
    };
    b.then = (ok, ko) => {
      if (!hit) return th.call(b, ok, ko);
      return (applied ? th.call(b, (x) => x) : Promise.resolve()).then(() => err).then(ok, ko);
    };
    return b;
  };
}
const healDb = () => { client.from = realFrom; };

async function call(body) {
  const res = await workspaceFn(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body),
  }));
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* text */ }
  return { status: res.status, json, text };
}
const hire = (name, extra = {}) => call({ action: "hire_agent", display_name: name, ...extra });

function company({ live = 0, retired = 0, plan = "pro", retiredLead = null } = {}) {
  resetSupabaseFake();
  const row = seedWorkspace({
    owner_email: OWNER, member_emails: [OWNER], plan, runs_limit: null,
    stripe_subscription_id: SUB_ID, stripe_customer_id: "cus_probe",
  });
  const seeded = [];
  for (let i = 0; i < live; i++) {
    seeded.push(seedAgent(row.id, { display_name: `Live ${i}`, status: "active", hire_phase: "ready", executor_uri: "cli://claude-code" }));
  }
  for (let i = 0; i < retired; i++) {
    seeded.push(seedAgent(row.id, {
      display_name: `Gone ${i}`, status: "archived", hire_phase: "retired", executor_uri: "cli://claude-code",
      ...(retiredLead && i === 0 ? { outcome_owner: true, leads_department_id: retiredLead } : {}),
    }));
  }
  return { ws: row, seeded };
}
const isLive = (a) => String(a.status || "active") !== "archived" && String(a.hire_phase || "ready") !== "failed";
const liveCount = (id) => dump("agents").filter((a) => a.workspace_id === id && isLive(a)).length;
const sum = (r, id) => ({
  status: r.status,
  reason: r.json?.reason ?? null,
  rolled_back: r.json && "rolled_back" in r.json ? r.json.rolled_back : "absent",
  charged: r.json && "charged" in r.json ? r.json.charged : "absent",
  employee_seats: r.json && "employee_seats" in r.json ? r.json.employee_seats : "absent",
  live_after: liveCount(id),
  seat_quantity: seatQuantity(),
  replays: stripe.replays,
  stripe_calls: stripe.calls.length,
  keys: r.json ? Object.keys(r.json) : null,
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
const deleteFails = ({ method }) => method === "DELETE";
const goesLive = ([patch]) => patch && patch.status === "active";
const out = {};
const run = async (name, fn) => {
  try { out[name] = await fn(); } finally { healDb(); }
};

/* ── 1 · one caller key, hire → retire → hire ───────────────────────── */
await run("replay_hire_retire_hire", async () => {
  setEnv({ armed: true });
  resetStripe();
  const { ws } = company({ live: 3 });
  const first = await hire("Fourth", { idempotency_key: "k" });
  const firstQty = seatQuantity();
  const retired = await call({ action: "retire_agent", agent_id: first.json?.agent?.id, idempotency_key: "k" });
  const afterRetire = seatQuantity();
  const second = await hire("Fourth Again", { idempotency_key: "k" });
  return { first_status: first.status, first_qty: firstQty, retire_status: retired.status, after_retire_qty: afterRetire, second: sum(second, ws.id) };
});

/* ── 2 · a write that fails after a billed gate ──────────────────────── */
for (const [name, fail] of [["hire_insert_fails_delete_500", deleteFails], ["hire_insert_fails_stripe_ok", null]]) {
  await run(name, async () => {
    setEnv({ armed: true });
    resetStripe();
    const { ws } = company({ live: 3 });
    stripe.fail = fail;
    failOn("agents", "insert");
    return sum(await hire("Never Hired"), ws.id);
  });
}
for (const [name, fail] of [["create_write_fails_delete_500", deleteFails], ["create_write_fails_stripe_ok", null]]) {
  await run(name, async () => {
    setEnv({ armed: true });
    resetStripe();
    const { ws } = company({ live: 3 });
    stripe.fail = fail;
    failOn("skills", "insert");
    return sum(await call({ action: "employee_create", display_name: "Unmade", template: TEMPLATE }), ws.id);
  });
}
await run("create_commit_applied_then_fails", async () => {
  /* The flip landed and its answer was lost: the row is live until the
   * compensation archives it. A put-back read before that keeps the seat. */
  setEnv({ armed: true });
  resetStripe();
  const { ws } = company({ live: 3 });
  failOn("agents", "update", goesLive, { applied: true });
  return sum(await call({ action: "employee_create", display_name: "Half Made", template: TEMPLATE }), ws.id);
});
for (const [name, fail] of [["restore_write_fails_delete_500", deleteFails], ["restore_write_fails_stripe_ok", null]]) {
  await run(name, async () => {
    setEnv({ armed: true });
    resetStripe();
    const { ws, seeded } = company({ live: 3, retired: 1 });
    stripe.fail = fail;
    failOn("agents", "update", goesLive);
    return sum(await call({ action: "restore_agent", agent_id: seeded[3].id }), ws.id);
  });
}
for (const [name, fail] of [["restore_lead_read_fails_delete_500", deleteFails], ["restore_lead_read_fails_stripe_ok", null]]) {
  await run(name, async () => {
    setEnv({ armed: true });
    resetStripe();
    const { ws, seeded } = company({ live: 3, retired: 1, retiredLead: "engineering" });
    stripe.fail = fail;
    failOn("agents", "eq", ([col]) => col === "leads_department_id");
    return sum(await call({ action: "restore_agent", agent_id: seeded[3].id }), ws.id);
  });
}
for (const [name, fail] of [["restore_lead_conflict_delete_500", deleteFails], ["restore_lead_conflict_stripe_ok", null]]) {
  await run(name, async () => {
    setEnv({ armed: true });
    resetStripe();
    // Two plus the sitting lead is three live: the restore would be the fourth.
    const { ws, seeded } = company({ live: 2, retired: 1, retiredLead: "engineering" });
    // A live lead of the same department already holds the seat.
    seedAgent(ws.id, { display_name: "Sitting Lead", status: "active", hire_phase: "ready", executor_uri: "cli://claude-code", outcome_owner: true, leads_department_id: "engineering" });
    stripe.fail = fail;
    return sum(await call({ action: "restore_agent", agent_id: seeded[2].id }), ws.id);
  });
}

/* The free plan's trigger answering on a Company workspace (the plan word
 * changed under the request): the exit is the free cap's, after a billed gate. */
await run("hire_insert_free_cap_after_billed", async () => {
  setEnv({ armed: true }); resetStripe(); const { ws } = company({ live: 3 });
  failOn("agents", "insert", () => true, { message: "free_agent_cap" });
  return sum(await hire("Capped"), ws.id);
});
await run("restore_write_free_cap_after_billed", async () => {
  setEnv({ armed: true }); resetStripe(); const { ws, seeded } = company({ live: 3, retired: 1 });
  failOn("agents", "update", goesLive, { message: "free_agent_cap" });
  return sum(await call({ action: "restore_agent", agent_id: seeded[3].id }), ws.id);
});

/* ── 3 · a landed door says what was billed ──────────────────────────── */
await run("armed_hire_past_n", async () => {
  setEnv({ armed: true }); resetStripe(); const { ws } = company({ live: 3 });
  return sum(await hire("Fourth"), ws.id);
});
await run("armed_hire_within_n", async () => {
  setEnv({ armed: true }); resetStripe(); const { ws } = company({ live: 1 });
  return sum(await hire("Second"), ws.id);
});
await run("armed_create_past_n", async () => {
  setEnv({ armed: true }); resetStripe(); const { ws } = company({ live: 3 });
  return sum(await call({ action: "employee_create", display_name: "Made", template: TEMPLATE }), ws.id);
});
await run("armed_restore_past_n", async () => {
  setEnv({ armed: true }); resetStripe(); const { ws, seeded } = company({ live: 3, retired: 1 });
  return sum(await call({ action: "restore_agent", agent_id: seeded[3].id }), ws.id);
});
await run("armed_hire_post_write_sync_fails", async () => {
  /* The gate put the seat on; Stripe goes away before the post-write sync. */
  setEnv({ armed: true }); resetStripe(); const { ws } = company({ live: 3 });
  stripe.fail = () => liveCount(ws.id) >= 4; // down from the moment the row exists
  return sum(await hire("Fourth"), ws.id);
});

/* ── unarmed: the answers are what they were ─────────────────────────── */
const scrub = (v) => JSON.parse(JSON.stringify(v, (k, x) =>
  (typeof x === "string" && /^[0-9a-f-]{36}$/.test(x)) || /(_at|^created|^updated)$/.test(k) ? "<v>" : x));
await run("unarmed_hire", async () => {
  setEnv({ armed: false }); resetStripe(); const { ws } = company({ live: 5 });
  const r = await hire("Sixth");
  return { ...sum(r, ws.id), body: scrub(r.json) };
});
await run("unarmed_create", async () => {
  setEnv({ armed: false }); resetStripe(); const { ws } = company({ live: 5 });
  const r = await call({ action: "employee_create", display_name: "Made", template: TEMPLATE });
  return { ...sum(r, ws.id), body: scrub(r.json) };
});
await run("unarmed_create_write_fails", async () => {
  setEnv({ armed: false }); resetStripe(); const { ws } = company({ live: 5 });
  failOn("skills", "insert");
  const r = await call({ action: "employee_create", display_name: "Unmade", template: TEMPLATE });
  return { ...sum(r, ws.id), body: scrub(r.json) };
});
await run("unarmed_restore", async () => {
  setEnv({ armed: false }); resetStripe(); const { ws, seeded } = company({ live: 5, retired: 1 });
  const r = await call({ action: "restore_agent", agent_id: seeded[5].id });
  return { ...sum(r, ws.id), body: scrub(r.json) };
});
await run("unarmed_restore_write_fails", async () => {
  setEnv({ armed: false }); resetStripe(); const { ws, seeded } = company({ live: 5, retired: 1 });
  failOn("agents", "update", goesLive);
  const r = await call({ action: "restore_agent", agent_id: seeded[5].id });
  return { ...sum(r, ws.id), body: scrub(r.json) };
});

/* ── 6 · two hires at N, sent together ───────────────────────────────── */
await run("concurrent_hires_at_n", async () => {
  setEnv({ armed: true }); resetStripe(); const { ws } = company({ live: 3 });
  const [a, b] = await Promise.all([hire("Fourth A"), hire("Fourth B")]);
  return {
    statuses: [a.status, b.status],
    live_after: liveCount(ws.id),
    seat_quantity: seatQuantity(),
    seats: [a.json?.employee_seats ?? null, b.json?.employee_seats ?? null],
  };
});

console.log(JSON.stringify(out));
