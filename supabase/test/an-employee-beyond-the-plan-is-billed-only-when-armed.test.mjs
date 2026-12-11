/**
 * AN EMPLOYEE BEYOND THE PLAN IS BILLED — AND ONLY WHEN THE FOUNDER ARMS IT.
 *
 * The decision (docs/NOW.md §2, founder, 2026-08-29):
 *
 *     Free     office · full company map · 1 hired employee · 3 started runs   $0
 *     Company  office · the recommended employees · unlimited started runs     $29
 *     Each employee beyond those                                               $10/mo
 *
 * Until 2026-10-04 the third row did not exist in code: one STRIPE_PRICE_ID,
 * `line_items[0][quantity] = "1"`, no quantity, no meter. This suite is the
 * grader for the code that builds it, written before that code.
 *
 * WHAT IT HOLDS APART
 *   1. DARK UNTIL ARMED. Two secrets arm it — STRIPE_EMPLOYEE_PRICE_ID (the
 *      seat Price) and SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES (N, the founder's
 *      number: "the recommended employees" has no fixed count in code). With
 *      either one unset or malformed, every surface below is exactly today's:
 *      the same checkout body to the byte, no Stripe call, no team read.
 *   2. SEATS ARE DERIVED, NEVER STORED. seats = max(0, live − N), counted from
 *      `agents` rows at read time — the plan-limits.ts rule. Quantity is SET to
 *      that number, never incremented, so a retry cannot double it.
 *   3. FAIL CLOSED, BY NAME. Armed, a hire past N whose seat cannot be put on
 *      the subscription is REFUSED with a reason — never silently free, never
 *      silently charged. A dismiss whose sync fails is reported and flagged and
 *      never blocks the dismiss.
 *
 * No network: every Stripe call goes through an injected fetch (`stripeFake`),
 * which keeps a subscription in memory the way Stripe would.
 *
 * PASS here is PASS (participant-executed): the lane that wrote the code wrote
 * this file. It was shown red before the code existed.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const mod = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

/* Loaded per test, not at the top: before the code existed each case failed
 * on its own name instead of the file failing once at import. */
const checkout = () => mod("functions/_shared/stripe-checkout.ts");
const seats = () => mod("functions/_shared/employee-seats.ts");
const retire = () => mod("functions/_shared/agent-retire.ts");
const limits = () => mod("functions/_shared/plan-limits.ts");

const BASE_PRICE = "price_" + "companybase01";
const SEAT_PRICE = "price_" + "employeeseat01";
const SUB_ID = "sub_" + "unittest01";

/** Today's environment: the API checkout configured, seat billing NOT armed. */
const UNARMED = {
  secretKey: "sk_" + "unit_test_not_a_real_key",
  priceId: BASE_PRICE,
  siteUrl: "https://sessiontwin.example",
  // A checkout needs an online way to cancel (legal audit L-05, 2026-11-16).
  portalUrl: "https://billing.stripe.example/p/login/test_portal",
};
const armed = (included = "3", extra = {}) => ({
  ...UNARMED,
  employeePriceId: SEAT_PRICE,
  includedEmployees: included,
  ...extra,
});

const PRO = { id: "ws-pro", plan: "pro", stripe_subscription_id: SUB_ID, stripe_customer_id: "cus_unit" };
const FREE = { id: "ws-free", plan: "free" };
const FOUNDER = { id: "ws-founder" }; // no plan word → founder

const live = (n) => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, status: "active", hire_phase: "ready" }));
const team = (rows) => {
  const fn = async () => ({ rows, error: null });
  fn.calls = 0;
  const counted = async () => { fn.calls += 1; return { rows, error: null }; };
  counted.calls = () => fn.calls;
  return counted;
};

/**
 * Stripe, in memory: two prices, one subscription carrying the base item and
 * (when seats exist) a seat item. Records every call with its method, path,
 * form body and Idempotency-Key. `fail` makes matching calls answer 500.
 */
function stripeFake({ seatQuantity = 0, fail = null, seatUnit = 1000, baseUnit = 2900 } = {}) {
  const calls = [];
  let nextItem = 1;
  const items = [{ id: "si_base", price: { id: BASE_PRICE }, quantity: 1 }];
  if (seatQuantity > 0) items.push({ id: "si_seat", price: { id: SEAT_PRICE }, quantity: seatQuantity });
  const prices = {
    [BASE_PRICE]: { id: BASE_PRICE, unit_amount: baseUnit, currency: "usd", recurring: { interval: "month" } },
    [SEAT_PRICE]: { id: SEAT_PRICE, unit_amount: seatUnit, currency: "usd", recurring: { interval: "month" } },
  };
  const answer = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const fn = async (url, init = {}) => {
    const method = String(init.method || "GET").toUpperCase();
    const path = String(url).replace("https://api.stripe.com/v1", "");
    const form = Object.fromEntries(new URLSearchParams(String(init.body || "")));
    const headers = init.headers || {};
    calls.push({ method, path, form, idempotencyKey: headers["Idempotency-Key"] ?? null, body: init.body ?? null });
    if (fail && fail({ method, path })) return answer(500, { error: { message: "stripe is down (fake)" } });
    let m;
    if (method === "GET" && (m = /^\/prices\/([^?]+)/.exec(path))) {
      const p = prices[decodeURIComponent(m[1])];
      return p ? answer(200, p) : answer(404, { error: { message: "no such price" } });
    }
    if (method === "POST" && path === "/checkout/sessions") {
      return answer(200, { id: "cs_unit_1", url: "https://checkout.stripe.example/c/cs_unit_1" });
    }
    if (method === "GET" && (m = /^\/subscriptions\/([^?]+)/.exec(path))) {
      if (decodeURIComponent(m[1]) !== SUB_ID) return answer(404, { error: { message: "no such subscription" } });
      return answer(200, { id: SUB_ID, status: "active", items: { data: items.map((i) => ({ ...i })) } });
    }
    if (method === "POST" && path === "/subscription_items") {
      if (items.some((i) => i.price.id === form.price)) {
        return answer(400, { error: { message: "already has an item with this price (fake)" } });
      }
      const it = { id: `si_new${nextItem++}`, price: { id: form.price }, quantity: Number(form.quantity) };
      items.push(it);
      return answer(200, it);
    }
    if (method === "POST" && (m = /^\/subscription_items\/([^?]+)/.exec(path))) {
      const it = items.find((i) => i.id === decodeURIComponent(m[1]));
      if (!it) return answer(404, { error: { message: "no such item" } });
      it.quantity = Number(form.quantity);
      return answer(200, { ...it });
    }
    if (method === "DELETE" && (m = /^\/subscription_items\/([^?]+)/.exec(path))) {
      const at = items.findIndex((i) => i.id === decodeURIComponent(m[1]));
      if (at < 0) return answer(404, { error: { message: "no such item" } });
      items.splice(at, 1);
      return answer(200, { id: m[1], deleted: true });
    }
    return answer(404, { error: { message: `fake has no route for ${method} ${path}` } });
  };
  fn.calls = calls;
  fn.seatQuantity = () => items.find((i) => i.price.id === SEAT_PRICE)?.quantity ?? 0;
  fn.writes = () => calls.filter((c) => c.method !== "GET");
  return fn;
}

const ctx = (env, workspace, rows, fetchImpl, requestKey = "req-1") => ({
  env,
  workspace,
  readTeam: team(rows),
  fetchImpl,
  requestKey,
});

/* The checkout body exactly as Stripe received it before this lane, in key
 * order — copied from `checkoutSessionBody` at 44e7750, plus ONE key added
 * 2026-11-13 by legal audit L-03/L-05: `consent_collection[terms_of_service]`.
 * Its absence was the defect (a subscription with no Terms consent), so the
 * pin moves with it; seat billing still adds nothing while unarmed. */
const OLD_BODY = (ws) => ({
  mode: "subscription",
  "line_items[0][price]": BASE_PRICE,
  "line_items[0][quantity]": "1",
  client_reference_id: ws,
  "metadata[workspace_id]": ws,
  "subscription_data[metadata][workspace_id]": ws,
  success_url: `https://sessiontwin.example/billing-success?session_id={CHECKOUT_SESSION_ID}&workspace_id=${ws}`,
  cancel_url: "https://sessiontwin.example/settings#billing",
  "consent_collection[terms_of_service]": "required",
  customer_email: "owner@example.com",
});

// ── 1. Arming ─────────────────────────────────────────────────────────────

describe("seat billing is armed by two secrets, both valid, and by nothing else", () => {
  it("the two names are the ones the founder sets", async () => {
    const sc = await checkout();
    assert.equal(sc.STRIPE_ENV_KEYS.employeePriceId, "STRIPE_EMPLOYEE_PRICE_ID");
    assert.equal(sc.STRIPE_ENV_KEYS.includedEmployees, "SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES");
    const env = sc.readStripeEnv((k) => ({
      STRIPE_EMPLOYEE_PRICE_ID: SEAT_PRICE,
      SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES: " 4 ",
    })[k]);
    assert.equal(env.employeePriceId, SEAT_PRICE);
    assert.equal(env.includedEmployees, "4");
  });

  it("neither set, one set, or either malformed is NOT armed — and says which", async () => {
    const sc = await checkout();
    const off = [
      [{}, ["STRIPE_EMPLOYEE_PRICE_ID", "SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES"], []],
      [{ employeePriceId: SEAT_PRICE }, ["SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES"], []],
      [{ includedEmployees: "3" }, ["STRIPE_EMPLOYEE_PRICE_ID"], []],
      [{ employeePriceId: "ten-dollars", includedEmployees: "3" }, [], ["STRIPE_EMPLOYEE_PRICE_ID"]],
      [{ employeePriceId: SEAT_PRICE, includedEmployees: "three" }, [], ["SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES"]],
      [{ employeePriceId: SEAT_PRICE, includedEmployees: "-1" }, [], ["SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES"]],
      [{ employeePriceId: SEAT_PRICE, includedEmployees: "2.5" }, [], ["SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES"]],
      [{ employeePriceId: SEAT_PRICE, includedEmployees: "1e3" }, [], ["SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES"]],
      [{ employeePriceId: SEAT_PRICE, includedEmployees: "100000" }, [], ["SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES"]],
      /* The seat Price may not BE the Company Price: quantity on it would
       * re-price the office, not add an employee. */
      [{ employeePriceId: BASE_PRICE, includedEmployees: "3" }, [], ["STRIPE_EMPLOYEE_PRICE_ID"]],
    ];
    for (const [extra, missing, malformed] of off) {
      const a = sc.employeeSeatArming({ ...UNARMED, ...extra });
      assert.equal(a.armed, false, JSON.stringify(extra));
      assert.deepEqual(a.missing, missing, JSON.stringify(extra));
      assert.deepEqual(a.malformed, malformed, JSON.stringify(extra));
    }
  });

  it("both valid is armed, with N as a number — 0 included", async () => {
    const sc = await checkout();
    const a = sc.employeeSeatArming(armed("3"));
    assert.equal(a.armed, true);
    assert.equal(a.seat_price_id, SEAT_PRICE);
    assert.equal(a.included, 3);
    assert.equal(sc.employeeSeatArming(armed("0")).included, 0);
  });
});

// ── 2. Dark when unarmed: exactly today ──────────────────────────────────

describe("unarmed, every surface is exactly today's", () => {
  it("the checkout body is today's body to the byte", async () => {
    const sc = await checkout();
    const body = sc.checkoutSessionBody({
      priceId: BASE_PRICE,
      workspaceId: "ws-1",
      email: "owner@example.com",
      successUrl: sc.checkoutSuccessUrl(UNARMED, "ws-1"),
      cancelUrl: sc.checkoutCancelUrl(UNARMED),
    });
    assert.equal(JSON.stringify(body), JSON.stringify(OLD_BODY("ws-1")));
  });

  it("create_checkout unarmed never counts the team and sends today's body", async () => {
    const sc = await checkout();
    const stripe = stripeFake();
    let counted = 0;
    const out = await sc.runStripeAction({
      action: "create_checkout",
      workspaceId: "ws-1",
      email: "owner@example.com",
      env: UNARMED,
      fetchImpl: stripe,
      updateWorkspace: async () => ({}),
      countLiveEmployees: async () => { counted += 1; return { count: 9, error: null }; },
    });
    assert.equal(out.status, 200);
    assert.equal(counted, 0, "unarmed, the team is not even read");
    assert.equal(stripe.calls.length, 1);
    assert.equal(stripe.calls[0].body, new URLSearchParams(OLD_BODY("ws-1")).toString());
    assert.equal(stripe.calls[0].idempotencyKey, null);
  });

  it("the hire gate and the dismiss sync touch nothing — no Stripe call, no team read", async () => {
    const s = await seats();
    for (const env of [UNARMED, { ...UNARMED, employeePriceId: SEAT_PRICE }, { ...UNARMED, includedEmployees: "3" }]) {
      const stripe = stripeFake();
      const c = ctx(env, PRO, live(10), stripe);
      assert.deepEqual(await s.seatGateBeforeHire(c), { kind: "dark" });
      assert.equal(await s.seatReconcile(c), null);
      assert.equal(stripe.calls.length, 0);
      assert.equal(c.readTeam.calls(), 0);
    }
  });

  it("armed, a free or founder workspace is dark too — the free cap is the plan word's, not this", async () => {
    const s = await seats();
    for (const ws of [FREE, FOUNDER]) {
      const stripe = stripeFake();
      const c = ctx(armed("3"), ws, live(10), stripe);
      assert.deepEqual(await s.seatGateBeforeHire(c), { kind: "dark" });
      assert.equal(await s.seatReconcile(c), null);
      assert.equal(stripe.calls.length, 0);
      assert.equal(c.readTeam.calls(), 0);
    }
  });

  it("the purchase a confirm expects is today's object when unarmed", async () => {
    const sc = await checkout();
    const stripe = stripeFake();
    const session = { line_items: { data: [{ price: { id: BASE_PRICE }, quantity: 1 }, { price: { id: SEAT_PRICE }, quantity: 2 }] } };
    const before = await sc.expectedCharge(UNARMED, stripe);
    const now = await sc.expectedChargeForSession(UNARMED, session, stripe);
    assert.deepEqual(now, before);
    assert.deepEqual(now, { ok: true, expected: { price_id: BASE_PRICE, unit_amount: 2900, currency: "usd" } });
  });
});

// ── 3. Seat math ───────────────────────────────────────────────────────────

describe("seats = max(0, live − N), at N−1, N, N+1 and N+3", () => {
  it("the arithmetic", async () => {
    const sc = await checkout();
    const N = 3;
    assert.equal(sc.seatsBeyondIncluded(N - 1, N), 0);
    assert.equal(sc.seatsBeyondIncluded(N, N), 0);
    assert.equal(sc.seatsBeyondIncluded(N + 1, N), 1);
    assert.equal(sc.seatsBeyondIncluded(N + 3, N), 3);
    assert.equal(sc.seatsBeyondIncluded(0, 0), 0);
    assert.equal(sc.seatsBeyondIncluded(2, 0), 2);
  });

  it("a count that is not a count throws — NaN is not zero seats", async () => {
    const sc = await checkout();
    for (const [a, n] of [[NaN, 3], [3, NaN], [-1, 3], [3, -1], [1.5, 3], [Infinity, 3], [undefined, 3]]) {
      assert.throws(() => sc.seatsBeyondIncluded(a, n), RangeError, `${a}, ${n}`);
    }
  });

  it("only a live row is counted: retired, provisioning and failed hires are not employees", async () => {
    const s = await seats();
    const rows = [
      ...live(2),
      { id: "r", status: "archived", hire_phase: "retired" },
      { id: "p", status: "archived", hire_phase: "provisioning" },
      { id: "f", status: "archived", hire_phase: "failed" },
      { id: "g", status: "active", hire_phase: "failed" },
    ];
    assert.equal(s.liveEmployeeCount(rows), 2);
  });

  it("a hire that lands at N−1 or N writes nothing to Stripe", async () => {
    const s = await seats();
    for (const before of [1, 2]) { // → N−1, N
      const stripe = stripeFake();
      const gate = await s.seatGateBeforeHire(ctx(armed("3"), PRO, live(before), stripe));
      assert.equal(gate.kind, "within_included", `live before ${before}`);
      assert.equal(gate.seats, 0);
      assert.equal(stripe.writes().length, 0);
    }
  });

  it("a hire that lands at N+1 puts one seat on the subscription; at N+3, three", async () => {
    const s = await seats();
    {
      const stripe = stripeFake();
      const gate = await s.seatGateBeforeHire(ctx(armed("3"), PRO, live(3), stripe));
      assert.equal(gate.kind, "billed");
      assert.equal(gate.seats, 1);
      assert.equal(stripe.seatQuantity(), 1);
      const create = stripe.writes()[0];
      assert.equal(create.path, "/subscription_items");
      assert.deepEqual(
        { subscription: create.form.subscription, price: create.form.price, quantity: create.form.quantity },
        { subscription: SUB_ID, price: SEAT_PRICE, quantity: "1" },
      );
    }
    {
      const stripe = stripeFake({ seatQuantity: 2 });
      const gate = await s.seatGateBeforeHire(ctx(armed("3"), PRO, live(5), stripe));
      assert.equal(gate.kind, "billed");
      assert.equal(gate.seats, 3);
      assert.equal(gate.previous, 2);
      assert.equal(stripe.seatQuantity(), 3);
      assert.equal(stripe.writes().length, 1);
      assert.equal(stripe.writes()[0].path, "/subscription_items/si_seat");
      assert.equal(stripe.writes()[0].form.quantity, "3");
    }
  });
});

// ── 4. Idempotent ─────────────────────────────────────────────────────────

describe("a retried hire does not double-charge", () => {
  it("the same gate run twice sets the quantity once — it is SET, never incremented", async () => {
    const s = await seats();
    const stripe = stripeFake();
    const c = ctx(armed("3"), PRO, live(3), stripe, "hire-retry-key");
    const first = await s.seatGateBeforeHire(c);
    const again = await s.seatGateBeforeHire(c);
    assert.equal(first.seats, 1);
    assert.equal(again.seats, 1);
    assert.equal(stripe.seatQuantity(), 1, "two runs of one hire must not bill two seats");
    assert.equal(stripe.writes().length, 1, "the retry found the quantity already right and wrote nothing");
  });

  it("every Stripe write carries a key bound to the state it observed and to this write — the caller's key is only a label", async () => {
    const s = await seats();
    /* Same caller key, same observed state, same transition, three times. */
    const a = stripeFake({ seatQuantity: 1 });
    await s.seatGateBeforeHire(ctx(armed("3"), PRO, live(4), a, "req-A"));
    const b = stripeFake({ seatQuantity: 1 });
    await s.seatGateBeforeHire(ctx(armed("3"), PRO, live(4), b, "req-A"));
    const c = stripeFake({ seatQuantity: 1 });
    await s.seatGateBeforeHire(ctx(armed("3"), PRO, live(4), c, "req-B"));
    const ka = a.writes()[0].idempotencyKey;
    const kb = b.writes()[0].idempotencyKey;
    const kc = c.writes()[0].idempotencyKey;
    assert.ok(ka && kb && kc, "every write sends a key");
    assert.ok(ka.length <= 255 && kb.length <= 255 && kc.length <= 255, "Stripe's 255-character limit holds");
    /* THE 2026-10-04 FINDING. Stripe answers a reused key from its cache for
     * 24 hours. The old assertion here required the same caller key for the
     * same transition to give the SAME Stripe key; that is what let hire →
     * retire → hire with one idempotency_key replay a deleted item and bill
     * nothing. The key is now fresh per write, whatever the caller sent. */
    assert.notEqual(kb, ka, "the same caller key, the same transition, a second write: a different Stripe key");
    assert.notEqual(kc, ka, "a different caller key is a different Stripe key too");
    assert.ok(ka.includes("req-A") && kc.includes("req-B"), "the caller's key rides along as a trace, so the write can be found on Stripe's request list");

    /* What the key binds, with the per-write nonce held still: each part of
     * the observed state is part of the key. */
    const base = { subscriptionId: SUB_ID, itemId: "si_1", from: 1, to: 2, requestKey: "r", nonce: "n-1" };
    const key = (over) => s.seatIdempotencyKey({ ...base, ...over });
    assert.equal(key({}), key({}), "the key is a pure function of what it is given");
    for (const [what, over] of [
      ["the subscription", { subscriptionId: "sub_" + "other01" }],
      ["the observed item", { itemId: "si_2" }],
      ["no item observed (a create)", { itemId: null }],
      ["the quantity it was observed at", { from: 2, to: 2 }],
      ["the quantity it moves to", { to: 3 }],
      ["the per-write nonce", { nonce: "n-2" }],
      ["the caller's key", { requestKey: "r2" }],
    ]) {
      assert.notEqual(key(over), key({}), `the key does not bind ${what}`);
    }
    /* The replay trap this closes: 1→2, 2→1, 1→2 again, one caller key. */
    assert.notEqual(key({ nonce: "first" }), key({ nonce: "third" }));
  });

  it("a create that loses a race to another create reads again and sets, it does not add a second seat item", async () => {
    const s = await seats();
    const stripe = stripeFake();
    // Another request created the seat item between this one's read and write.
    const realRace = stripe;
    let raced = false;
    const racing = async (url, init = {}) => {
      if (!raced && String(init.method).toUpperCase() === "POST" && String(url).endsWith("/subscription_items")) {
        raced = true;
        await realRace(url, { ...init, body: new URLSearchParams({ subscription: SUB_ID, price: SEAT_PRICE, quantity: "1" }).toString() });
      }
      return realRace(url, init);
    };
    racing.calls = stripe.calls;
    const gate = await s.seatGateBeforeHire(ctx(armed("3"), PRO, live(4), racing));
    assert.equal(gate.kind, "billed");
    assert.equal(stripe.seatQuantity(), 2);
  });
});

// ── 5. Fail closed, by name ───────────────────────────────────────────────

describe("armed, a hire past N whose seat cannot be billed is refused by name", () => {
  it("Stripe refuses the write → refused, employee_seat_sync_failed, nothing charged", async () => {
    const s = await seats();
    const stripe = stripeFake({ seatQuantity: 1, fail: ({ method }) => method === "POST" });
    const gate = await s.seatGateBeforeHire(ctx(armed("3"), PRO, live(4), stripe));
    assert.equal(gate.kind, "refuse");
    assert.equal(gate.status, 502);
    assert.equal(gate.body.reason, "employee_seat_sync_failed");
    assert.equal(gate.body.hired, false);
    assert.equal(gate.body.charged, false, "the seat count read back unchanged, so this is known, not hoped");
    assert.equal(stripe.seatQuantity(), 1);
    assert.match(gate.body.error, /not hired/i);
    assert.doesNotMatch(JSON.stringify(gate.body), /\$\s?10|10\s?\/\s?mo/, "a refusal does not advertise the price");
  });

  it("Stripe cannot even be read → refused, and the charge is UNKNOWN rather than claimed", async () => {
    const s = await seats();
    const stripe = stripeFake({ fail: () => true });
    const gate = await s.seatGateBeforeHire(ctx(armed("3"), PRO, live(3), stripe));
    assert.equal(gate.kind, "refuse");
    assert.equal(gate.body.reason, "employee_seat_sync_failed");
    assert.equal(gate.body.hired, false);
    assert.equal(gate.body.charged, null, "nothing could confirm the seat count — null is UNKNOWN, never false");
  });

  it("no Stripe API key on an armed plane → employee_seat_billing_unavailable", async () => {
    const s = await seats();
    const stripe = stripeFake();
    const env = armed("3", { secretKey: undefined });
    const gate = await s.seatGateBeforeHire(ctx(env, PRO, live(3), stripe));
    assert.equal(gate.kind, "refuse");
    assert.equal(gate.status, 503);
    assert.equal(gate.body.reason, "employee_seat_billing_unavailable");
    assert.equal(stripe.calls.length, 0);
  });

  it("a Company workspace with no subscription to bill → employee_seat_no_subscription", async () => {
    const s = await seats();
    const stripe = stripeFake();
    const gate = await s.seatGateBeforeHire(ctx(armed("3"), { id: "ws-lic", plan: "pro" }, live(3), stripe));
    assert.equal(gate.kind, "refuse");
    assert.equal(gate.status, 402);
    assert.equal(gate.body.reason, "employee_seat_no_subscription");
    assert.equal(stripe.calls.length, 0);
    // Within N it is not a seat, and nothing is refused.
    const within = await s.seatGateBeforeHire(ctx(armed("3"), { id: "ws-lic", plan: "pro" }, live(1), stripe));
    assert.equal(within.kind, "within_included");
  });

  it("an unreadable team is not an empty one → employee_seat_check_unreadable", async () => {
    const s = await seats();
    for (const answer of [{ rows: null, error: { message: "boom" } }, { rows: null, error: null }]) {
      const stripe = stripeFake();
      const gate = await s.seatGateBeforeHire({
        env: armed("3"), workspace: PRO, fetchImpl: stripe, requestKey: "r",
        readTeam: async () => answer,
      });
      assert.equal(gate.kind, "refuse");
      assert.equal(gate.status, 500);
      assert.equal(gate.body.reason, "employee_seat_check_unreadable");
      assert.equal(stripe.calls.length, 0);
    }
  });
});

// ── 6. Dismiss lowers the quantity, and its failure never blocks it ───────

describe("a dismiss lowers the seat quantity; a failed sync is flagged, not fatal", () => {
  it("5 live → 4 live with N=3: two seats become one", async () => {
    const s = await seats();
    const stripe = stripeFake({ seatQuantity: 2 });
    const report = await s.seatReconcile(ctx(armed("3"), PRO, live(4), stripe, "retire-1"));
    assert.equal(report.synced, true);
    assert.equal(report.seats, 1);
    assert.equal(report.previous, 2);
    assert.equal(stripe.seatQuantity(), 1);
  });

  it("back to N: the seat item leaves the subscription", async () => {
    const s = await seats();
    const stripe = stripeFake({ seatQuantity: 1 });
    const report = await s.seatReconcile(ctx(armed("3"), PRO, live(3), stripe));
    assert.equal(report.synced, true);
    assert.equal(report.seats, 0);
    assert.equal(stripe.seatQuantity(), 0);
    assert.equal(stripe.writes()[0].method, "DELETE");
  });

  it("Stripe down on a dismiss → reported and flagged, never thrown", async () => {
    const s = await seats();
    const stripe = stripeFake({ seatQuantity: 2, fail: () => true });
    const report = await s.seatReconcile(ctx(armed("3"), PRO, live(4), stripe));
    assert.equal(report.synced, false);
    assert.equal(report.flagged, true);
    assert.equal(report.reason, "employee_seat_sync_failed");
    assert.equal(report.seats, 1, "what SHOULD be billed is still said");
  });

  it("an unreadable team on a dismiss is flagged by name too", async () => {
    const s = await seats();
    const report = await s.seatReconcile({
      env: armed("3"), workspace: PRO, fetchImpl: stripeFake(), requestKey: "r",
      readTeam: async () => ({ rows: null, error: { message: "x" } }),
    });
    assert.equal(report.synced, false);
    assert.equal(report.reason, "employee_seat_check_unreadable");
    assert.equal(report.seats, null);
  });
});

// ── 7. Checkout and confirm, armed ────────────────────────────────────────

describe("armed, the checkout carries the seats and the confirm expects them", () => {
  const run = async (env, count, stripe) => (await checkout()).runStripeAction({
    action: "create_checkout",
    workspaceId: "ws-1",
    email: "owner@example.com",
    env,
    fetchImpl: stripe,
    updateWorkspace: async () => ({}),
    countLiveEmployees: async () => count,
  });

  it("5 live with N=3 → a second line item, the seat Price at quantity 2", async () => {
    const stripe = stripeFake();
    const out = await run(armed("3"), { count: 5, error: null }, stripe);
    assert.equal(out.status, 200);
    const form = stripe.calls.find((c) => c.path === "/checkout/sessions").form;
    assert.equal(form["line_items[0][price]"], BASE_PRICE);
    assert.equal(form["line_items[0][quantity]"], "1");
    assert.equal(form["line_items[1][price]"], SEAT_PRICE);
    assert.equal(form["line_items[1][quantity]"], "2");
  });

  it("at or under N the body is today's", async () => {
    const stripe = stripeFake();
    await run(armed("3"), { count: 3, error: null }, stripe);
    assert.equal(stripe.calls.find((c) => c.path === "/checkout/sessions").body, new URLSearchParams(OLD_BODY("ws-1")).toString());
  });

  it("a team that cannot be counted starts no checkout — it would under-bill", async () => {
    const stripe = stripeFake();
    const out = await run(armed("3"), { count: null, error: { message: "x" } }, stripe);
    assert.equal(out.status, 503);
    assert.equal(out.body.reason, "employee_seat_check_unreadable");
    assert.equal(out.body.checkout_url, null);
    assert.equal(stripe.calls.length, 0);
  });

  it("no counter handed in, armed → refused, never a seatless checkout", async () => {
    const sc = await checkout();
    const stripe = stripeFake();
    const out = await sc.runStripeAction({
      action: "create_checkout", workspaceId: "ws-1", env: armed("3"), fetchImpl: stripe, updateWorkspace: async () => ({}),
    });
    assert.equal(out.body.reason, "employee_seat_check_unreadable");
    assert.equal(stripe.calls.length, 0);
  });

  it("the confirm expects the office plus each seat bought, priced by Stripe", async () => {
    const sc = await checkout();
    const stripe = stripeFake();
    const session = { line_items: { data: [{ price: { id: BASE_PRICE }, quantity: 1 }, { price: { id: SEAT_PRICE }, quantity: 2 }] } };
    const out = await sc.expectedChargeForSession(armed("3"), session, stripe);
    assert.equal(out.ok, true);
    assert.equal(out.expected.price_id, BASE_PRICE);
    assert.equal(out.expected.unit_amount, 2900 + 2 * 1000);
    assert.equal(out.expected.currency, "usd");
    assert.equal(out.expected.seat_quantity, 2);
    // No seat line → the office alone, the same object as unarmed.
    const plain = await sc.expectedChargeForSession(armed("3"), { line_items: { data: [{ price: { id: BASE_PRICE }, quantity: 1 }] } }, stripe);
    assert.deepEqual(plain, { ok: true, expected: { price_id: BASE_PRICE, unit_amount: 2900, currency: "usd" } });
  });

  it("a seat Price Stripe cannot describe refuses the confirm by name", async () => {
    const sc = await checkout();
    const stripe = stripeFake({ fail: ({ path }) => path.startsWith(`/prices/${SEAT_PRICE}`) });
    const session = { line_items: { data: [{ price: { id: BASE_PRICE }, quantity: 1 }, { price: { id: SEAT_PRICE }, quantity: 1 }] } };
    const out = await sc.expectedChargeForSession(armed("3"), session, stripe);
    assert.deepEqual(out, { ok: false, reason: "seat_price_unreadable" });
  });

  it("confirm_checkout with two seats paid for upgrades; the office price alone with two seats on the session does not", async () => {
    const sc = await checkout();
    const paid = (amount) => ({
      id: "cs_seat", payment_status: "paid", mode: "subscription", currency: "usd", amount_total: amount,
      metadata: { workspace_id: "ws-1" }, created: 1_790_000_000,
      subscription: { id: SUB_ID, status: "active" }, customer: "cus_unit",
      line_items: { data: [{ price: { id: BASE_PRICE }, quantity: 1 }, { price: { id: SEAT_PRICE }, quantity: 2 }] },
    });
    const ledger = {
      find: async () => ({ data: null, error: null }),
      record: async () => ({ data: { id: 1 }, error: null }),
      revokedSince: async () => ({ data: [], error: null }),
    };
    for (const [amount, ok] of [[4900, true], [2900, false]]) {
      const base = stripeFake();
      const fetchImpl = async (url, init = {}) => {
        if (String(url).includes("/checkout/sessions/cs_seat")) {
          return { ok: true, status: 200, json: async () => paid(amount) };
        }
        return base(url, init);
      };
      const out = await sc.runStripeAction({
        action: "confirm_checkout", workspaceId: "ws-1", sessionId: "cs_seat", env: armed("3"), fetchImpl, ledger,
        updateWorkspace: async (patch) => ({ data: { id: "ws-1", ...patch }, error: null }),
      });
      assert.equal(out.body.ok, ok, `${amount}: ${JSON.stringify(out.body)}`);
      if (!ok) assert.equal(out.body.reason, "amount_mismatch");
    }
  });
});

// ── 7½. The webhook reads the office Price off a subscription with seats ──

describe("a subscription carrying seats is still read as the Company subscription — armed or not", () => {
  const webhook = () => mod("functions/_shared/stripe-webhook.ts");
  const seatFirst = { items: { data: [{ price: { id: SEAT_PRICE }, quantity: 2 }, { price: { id: BASE_PRICE }, quantity: 1 }] } };

  /* 2026-10-04 review. The old assertion here required UNARMED to read items[0]
   * — a seat-first subscription "is not the office". But a subscription bought
   * while armed keeps its seat item when the founder disarms, and Stripe does
   * not promise the office is items[0]: the company paying for it was refused
   * `price_mismatch` by a switch that was meant to change nothing. */
  it("unarmed: the office Price is found by id on any item, not by position", async () => {
    const w = await webhook();
    assert.equal(w.companyPriceIdFromSubscription(seatFirst, UNARMED), BASE_PRICE);
    assert.equal(w.companyPriceIdFromSubscription(seatFirst, { ...UNARMED, employeePriceId: SEAT_PRICE }), BASE_PRICE, "half-armed too");
    assert.notEqual(w.priceIdFromSubscription(seatFirst), BASE_PRICE, "the fixture is seat-first: position would have answered the seat Price");
  });

  it("unarmed: a one-item subscription reads exactly as items[0] did, and a foreign Price is still refused as before", async () => {
    const w = await webhook();
    const one = { items: { data: [{ price: { id: BASE_PRICE }, quantity: 1 }] } };
    assert.equal(w.companyPriceIdFromSubscription(one, UNARMED), BASE_PRICE);
    assert.equal(w.companyPriceIdFromSubscription(one, UNARMED), w.priceIdFromSubscription(one));
    const foreign = { items: { data: [{ price: { id: "price_" + "somethingelse" }, quantity: 1 }] } };
    assert.equal(w.companyPriceIdFromSubscription(foreign, UNARMED), "price_somethingelse", "still a mismatch for the handler to refuse");
    assert.equal(w.companyPriceIdFromSubscription({ items: { data: [] } }, UNARMED), null);
    assert.equal(w.companyPriceIdFromSubscription({}, UNARMED), null);
  });

  it("armed: the office Price anywhere on the subscription is the office", async () => {
    const w = await webhook();
    assert.equal(w.companyPriceIdFromSubscription(seatFirst, armed("3")), BASE_PRICE);
  });

  it("armed or not: a subscription WITHOUT the office Price still answers items[0], and is refused as before", async () => {
    const w = await webhook();
    const seatsOnly = { items: { data: [{ price: { id: SEAT_PRICE }, quantity: 2 }] } };
    for (const env of [UNARMED, armed("3")]) {
      assert.equal(w.companyPriceIdFromSubscription(seatsOnly, env), SEAT_PRICE);
    }
  });

  it("the handler reads the office Price through it, on the event and on Stripe's re-read", () => {
    const src = read("functions/_shared/stripe-webhook.ts");
    assert.match(src, /const priceId = companyPriceIdFromSubscription\(object, env\);/);
    assert.match(src, /const livePrice = companyPriceIdFromSubscription\(live, env\);/);
    assert.match(src, /await expectedChargeForSession\(env, session, input\.fetchImpl\)/);
  });
});

// ── 8. The free plan's cap is the plan word's ─────────────────────────────

describe("the free plan's one hire is derived from the plan word, at read time", () => {
  it("the same row capped on `free`, uncapped the moment the word is `pro`", async () => {
    const { isFreePlan } = await limits();
    const { freeSeatRefusal } = await retire();
    const row = { id: "ws", plan: "free", runs_limit: 3 };
    assert.equal(isFreePlan(row), true);
    assert.equal(freeSeatRefusal(live(1))?.reason, "free_agent_cap");
    assert.equal(freeSeatRefusal([]), null);
    assert.equal(isFreePlan({ ...row, plan: "pro" }), false);
    assert.equal(isFreePlan({ ...row, plan: undefined }), false, "no plan word is the founder's own workspace");
  });

  it("every door that makes an employee live asks the plan word before it asks the team", () => {
    const src = read("functions/workspace/index.ts");
    for (const door of ["hire_agent", "employee_create", "restore_agent"]) {
      const start = src.indexOf(`if (action === "${door}")`);
      assert.ok(start > 0, door);
      const body = src.slice(start, src.indexOf("\n    if (action === ", start + 10));
      assert.match(body, /isFreePlan\(workspace\)/, `${door} reads the plan word`);
      assert.match(body, /freeSeatRefusal\(/, `${door} refuses the second seat`);
      assert.match(body, /seatGateBeforeHire\(/, `${door} runs the seat gate`);
    }
    const retireStart = src.indexOf(`if (action === "retire_agent")`);
    const retireBody = src.slice(retireStart, src.indexOf("\n    if (action === ", retireStart + 10));
    assert.match(retireBody, /seatReconcile\(/, "retire_agent lowers the seat count");
  });

  it("no limit on employees is stored in a column — not in a migration, not in a handler", () => {
    const mig = join(ROOT, "migrations");
    const sql = readdirSync(mig).map((f) => readFileSync(join(mig, f), "utf8")).join("\n");
    const fns = [read("functions/workspace/index.ts"), read("functions/_shared/employee-seats.ts"), read("functions/_shared/stripe-checkout.ts")].join("\n");
    for (const re of [/\bemployees?_limit\b/i, /\bseats?_limit\b/i, /\bagents?_limit\b/i, /\bincluded_employees\b/]) {
      assert.doesNotMatch(sql, re, `a migration stores ${re}`);
      assert.doesNotMatch(fns, re, `a handler reads ${re}`);
    }
  });
});
