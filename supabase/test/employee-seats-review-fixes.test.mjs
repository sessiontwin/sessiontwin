/**
 * EMPLOYEE SEATS — THE 2026-10-04 REVIEW FINDINGS, AT THE MODULE.
 *
 * Drafted by edge-hand, adopted by plane-test-mender. The tree under test is
 * the one this file lives in (supabase/), like every sibling suite; copy the
 * file into a checkout of 7248dc7 and it runs red there, green at 55fdd93.
 * Finding 5 (the office Price found by id once disarmed) is graded in
 * an-employee-beyond-the-plan-is-billed-only-when-armed.test.mjs, section 7½.
 *
 * The fake Stripe here models what the first fake did not: IDEMPOTENT REPLAY.
 * A reused Idempotency-Key is answered from a cache for 24 hours with the
 * first response, whatever the subscription holds now; reused with different
 * parameters it is a 400. That is the behaviour the finding rests on.
 *
 * PASS here is PASS (participant-executed).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const mod = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
/* Loaded per test, not at the top: a missing export fails that case by name. */
const seats = () => mod("functions/_shared/employee-seats.ts");

const BASE_PRICE = "price_" + "companybase01";
const SEAT_PRICE = "price_" + "employeeseat01";
const SUB_ID = "sub_" + "review01";
const UNARMED = { secretKey: "sk_" + "unit_test_not_a_real_key", priceId: BASE_PRICE, siteUrl: "https://sessiontwin.example" };
const armed = (included = "3", extra = {}) => ({ ...UNARMED, employeePriceId: SEAT_PRICE, includedEmployees: included, ...extra });
const PRO = { id: "ws-pro", plan: "pro", stripe_subscription_id: SUB_ID };
const live = (n) => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, status: "active", hire_phase: "ready" }));

/**
 * Stripe with a 24-hour idempotency cache. `lie` makes matching writes answer
 * 200 without applying — the shape of a replay seen from outside.
 */
function replayingStripe({ seatQuantity = 0, fail = null, lie = null, applyThenFail = null } = {}) {
  const calls = [];
  const cache = new Map();
  let nextItem = 1;
  const items = [{ id: "si_base", price: { id: BASE_PRICE }, quantity: 1 }];
  if (seatQuantity > 0) items.push({ id: "si_seat", price: { id: SEAT_PRICE }, quantity: seatQuantity });
  const answer = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const apply = (method, path, form) => {
    let m;
    if (method === "GET" && (m = /^\/subscriptions\/([^?]+)/.exec(path))) {
      if (decodeURIComponent(m[1]) !== SUB_ID) return [404, { error: { message: "no such subscription" } }];
      return [200, { id: SUB_ID, status: "active", items: { data: items.map((i) => ({ ...i })) } }];
    }
    if (method === "POST" && path === "/subscription_items") {
      if (items.some((i) => i.price.id === form.price)) return [400, { error: { message: "already has this price" } }];
      const it = { id: `si_new${nextItem++}`, price: { id: form.price }, quantity: Number(form.quantity) };
      items.push(it);
      return [200, { ...it }];
    }
    if (method === "POST" && (m = /^\/subscription_items\/([^?]+)/.exec(path))) {
      const it = items.find((i) => i.id === decodeURIComponent(m[1]));
      if (!it) return [404, { error: { message: "no such item" } }];
      it.quantity = Number(form.quantity);
      return [200, { ...it }];
    }
    if (method === "DELETE" && (m = /^\/subscription_items\/([^?]+)/.exec(path))) {
      const at = items.findIndex((i) => i.id === decodeURIComponent(m[1]));
      if (at < 0) return [404, { error: { message: "no such item" } }];
      items.splice(at, 1);
      return [200, { id: m[1], deleted: true }];
    }
    return [404, { error: { message: `no route ${method} ${path}` } }];
  };
  const fn = async (url, init = {}) => {
    const method = String(init.method || "GET").toUpperCase();
    const path = String(url).replace("https://api.stripe.com/v1", "");
    const body = String(init.body || "");
    const form = Object.fromEntries(new URLSearchParams(body));
    const key = init.headers?.["Idempotency-Key"] ?? null;
    calls.push({ method, path, form, idempotencyKey: key });
    if (fail && fail({ method, path })) return answer(500, { error: { message: "stripe is down (fake)" } });
    if (key) {
      const hit = cache.get(key);
      if (hit) {
        if (hit.method !== method || hit.path !== path || hit.body !== body) {
          return answer(400, { error: { type: "idempotency_error", message: "Keys for idempotent requests can only be used with the same parameters" } });
        }
        fn.replays += 1;
        return answer(hit.status, structuredClone(hit.response));
      }
    }
    if (lie && lie({ method, path })) {
      const fake = [200, { id: "si_ghost", price: { id: form.price || SEAT_PRICE }, quantity: Number(form.quantity) }];
      if (key) cache.set(key, { method, path, body, status: fake[0], response: fake[1] });
      return answer(...fake);
    }
    const [status, response] = apply(method, path, form);
    if (applyThenFail && applyThenFail({ method, path })) return answer(500, { error: { message: "applied, then lost (fake)" } });
    if (key && method === "POST") cache.set(key, { method, path, body, status, response });
    return answer(status, response);
  };
  fn.replays = 0;
  fn.calls = calls;
  fn.seatQuantity = () => items.find((i) => i.price.id === SEAT_PRICE)?.quantity ?? 0;
  fn.writes = () => calls.filter((c) => c.method !== "GET");
  return fn;
}

const ctx = (env, rows, fetchImpl, requestKey = "req-1") => ({
  env, workspace: PRO, fetchImpl, requestKey,
  readTeam: typeof rows === "function" ? rows : async () => ({ rows, error: null }),
});

// ── 1. A caller-chosen key cannot make a hire free ──────────────────────

describe("1 · a caller's idempotency_key cannot make a hire silently free", () => {
  it("the fake replays: the same key with the same body is answered from the cache", async () => {
    const stripe = replayingStripe();
    const init = { method: "POST", headers: { "Idempotency-Key": "k" }, body: new URLSearchParams({ subscription: SUB_ID, price: SEAT_PRICE, quantity: "1" }).toString() };
    await stripe("https://api.stripe.com/v1/subscription_items", init);
    await stripe("https://api.stripe.com/v1/subscription_items/si_new1", { method: "DELETE" });
    const again = await (await stripe("https://api.stripe.com/v1/subscription_items", init)).json();
    assert.equal(stripe.replays, 1);
    assert.equal(again.id, "si_new1", "the cached item, which no longer exists");
    assert.equal(stripe.seatQuantity(), 0);
  });

  it("hire → retire → hire with ONE key, N=3: the second hire's seat is on the subscription", async () => {
    const s = await seats();
    const stripe = replayingStripe();
    const env = armed("3");
    const first = await s.seatGateBeforeHire(ctx(env, live(3), stripe, "k"));
    assert.equal(first.kind, "billed");
    assert.equal(stripe.seatQuantity(), 1);
    // The fourth employee is retired: back to three live, the seat item leaves.
    const down = await s.seatReconcile(ctx(env, live(3), stripe, "k"));
    assert.equal(down.synced, true);
    assert.equal(stripe.seatQuantity(), 0);
    // Hired again within the day, the client resending the same key.
    const second = await s.seatGateBeforeHire(ctx(env, live(3), stripe, "k"));
    assert.equal(second.kind, "billed", JSON.stringify(second));
    assert.equal(stripe.seatQuantity(), 1, "billed on the gate's word, and Stripe holds no seat: silently free");
    assert.equal(stripe.replays, 0, "no write was answered from the cache");
  });

  it("two writes of the same transition for the same caller key carry different Stripe keys", async () => {
    const s = await seats();
    const a = replayingStripe();
    await s.seatGateBeforeHire(ctx(armed("3"), live(3), a, "same"));
    const b = replayingStripe();
    await s.seatGateBeforeHire(ctx(armed("3"), live(3), b, "same"));
    const ka = a.writes()[0].idempotencyKey;
    const kb = b.writes()[0].idempotencyKey;
    assert.ok(ka && kb && ka.length <= 255 && kb.length <= 255);
    assert.notEqual(ka, kb, "a key made only of caller input and the transition is replayable");
  });

  it("the key fits Stripe's 255 even with a long subscription id and the longest caller key", async () => {
    const s = await seats();
    const key = s.seatIdempotencyKey({
      subscriptionId: "sub_" + "x".repeat(60), itemId: "si_" + "y".repeat(40), from: 999, to: 1000,
      requestKey: "z".repeat(128), nonce: "00000000-0000-4000-8000-000000000000",
    });
    assert.ok(key.length <= 255, String(key.length));
  });

  it("READ BACK: a write Stripe answers 200 but does not hold is a refused hire, not a billed one", async () => {
    const s = await seats();
    const stripe = replayingStripe({ lie: ({ method }) => method === "POST" });
    const gate = await s.seatGateBeforeHire(ctx(armed("3"), live(3), stripe));
    assert.equal(gate.kind, "refuse", JSON.stringify(gate));
    assert.equal(gate.body.reason, "employee_seat_sync_failed");
    assert.equal(gate.body.hired, false);
    assert.equal(gate.body.charged, false, "Stripe was read holding what the team says");
    assert.equal(stripe.seatQuantity(), 0);
  });

  it("a gate write Stripe APPLIED then failed to answer, and a put-back that fails too: charged is UNKNOWN, never false", async () => {
    const s = await seats();
    const stripe = replayingStripe({ seatQuantity: 1, applyThenFail: ({ method }) => method === "POST" });
    const gate = await s.seatGateBeforeHire(ctx(armed("3"), live(4), stripe));
    assert.equal(gate.kind, "refuse", JSON.stringify(gate));
    assert.equal(gate.body.reason, "employee_seat_sync_failed");
    assert.equal(gate.body.charged, null, "nothing confirmed the subscription is back where the team is");
  });

  it("READ BACK on a dismiss too: a lowering Stripe did not apply is flagged, not synced", async () => {
    const s = await seats();
    const stripe = replayingStripe({ seatQuantity: 2, lie: ({ method }) => method === "POST" });
    const report = await s.seatReconcile(ctx(armed("3"), live(4), stripe));
    assert.equal(report.synced, false, JSON.stringify(report));
    assert.equal(report.reason, "employee_seat_sync_failed");
  });
});

// ── 4. The wording names the condition ──────────────────────────────────

describe("4 · employee_seat_billing_unavailable says the key is missing or malformed", () => {
  for (const secretKey of [undefined, "not-a-stripe-key"]) {
    it(`secretKey ${JSON.stringify(secretKey)}`, async () => {
      const s = await seats();
      const stripe = replayingStripe();
      const gate = await s.seatGateBeforeHire(ctx(armed("3", { secretKey }), live(3), stripe));
      assert.equal(gate.body.reason, "employee_seat_billing_unavailable");
      assert.doesNotMatch(gate.body.error, /cannot be reached/i, "nothing was tried, so nothing failed to reach");
      assert.match(gate.body.error, /missing or malformed/i);
      assert.match(gate.body.blocked.why, /missing or malformed/i);
      assert.equal(stripe.calls.length, 0);
    });
  }
});

// ── 6. Two hires at N ───────────────────────────────────────────────────

describe("6 · two hires at N: both pass the gate, and Stripe ends where the rows are", () => {
  it("a reconcile that read the team before the other hire landed does not leave the bill one short", async () => {
    const s = await seats();
    const stripe = replayingStripe({ seatQuantity: 1 });
    // Hire B's reconcile reads N+1 (its own row), then hire A's row lands.
    let reads = 0;
    const team = async () => ({ rows: live(++reads === 1 ? 4 : 5), error: null });
    // Stripe holds 1, what both gates put on; B's stale read would leave it there.
    stripe.calls.length = 0;
    const report = await s.seatReconcile(ctx(armed("3"), team, stripe));
    assert.equal(stripe.seatQuantity(), 2, `five live with N=3 is two seats; got ${stripe.seatQuantity()}`);
    assert.equal(report.synced, true, JSON.stringify(report));
    assert.equal(report.seats, 2);
  });

  it("a gate that read a stale team never lowers the seats another hire put on", async () => {
    const s = await seats();
    // Stripe holds 2 (two hires past N landed); this gate read 3 live → wants 1.
    const stripe = replayingStripe({ seatQuantity: 2 });
    const gate = await s.seatGateBeforeHire(ctx(armed("3"), live(3), stripe));
    assert.equal(gate.kind, "billed");
    assert.equal(stripe.seatQuantity(), 2, "a hire took a seat away");
  });

  it("a team that keeps moving is flagged by name after a bounded number of rounds", async () => {
    const s = await seats();
    const stripe = replayingStripe();
    let n = 3;
    const team = async () => ({ rows: live(++n), error: null });
    const report = await s.seatReconcile(ctx(armed("3"), team, stripe));
    assert.equal(report.synced, false);
    assert.equal(report.reason, "employee_seat_sync_failed");
    assert.ok(n <= 3 + 2 * s.SEAT_CONVERGE_ROUNDS + 1, `bounded: ${n} team reads`);
  });
});

// ── 2/3. The answer helpers ─────────────────────────────────────────────

describe("2/3 · after a billed gate every answer carries the seat outcome", () => {
  it("seatPutBack: charged false only when Stripe is read holding the team's number", async () => {
    const s = await seats();
    const stripe = replayingStripe();
    const gate = await s.seatGateBeforeHire(ctx(armed("3"), live(3), stripe));
    assert.equal(gate.kind, "billed");
    const back = await s.seatPutBack(gate, ctx(armed("3"), live(3), stripe));
    assert.equal(back.charged, false);
    assert.equal(back.employee_seats.synced, true);
    assert.equal(stripe.seatQuantity(), 0);
  });

  it("seatPutBack with Stripe DELETE failing: charged null, and the reason named", async () => {
    const s = await seats();
    const stripe = replayingStripe();
    const gate = await s.seatGateBeforeHire(ctx(armed("3"), live(3), stripe));
    const failing = replayingStripe({ seatQuantity: 1, fail: ({ method }) => method === "DELETE" });
    const back = await s.seatPutBack(gate, ctx(armed("3"), live(3), failing));
    assert.equal(back.charged, null);
    assert.equal(back.employee_seats.synced, false);
    assert.equal(back.employee_seats.reason, "employee_seat_sync_failed");
    assert.equal(failing.seatQuantity(), 1);
    assert.equal(s.seatPutBackConfirmed(back), false);
  });

  it("seatPutBack and seatAfterHire add nothing when the gate was dark", async () => {
    const s = await seats();
    const stripe = replayingStripe();
    const c = ctx(UNARMED, live(9), stripe);
    const gate = await s.seatGateBeforeHire(c);
    assert.deepEqual(await s.seatPutBack(gate, c), {});
    assert.deepEqual(await s.seatAfterHire(gate, c), {});
    assert.equal(s.seatPutBackConfirmed({}), true);
    assert.equal(stripe.calls.length, 0);
  });

  it("seatAfterHire on a billed hire says billed and how many seats", async () => {
    const s = await seats();
    const stripe = replayingStripe({ seatQuantity: 1 });
    const gate = await s.seatGateBeforeHire(ctx(armed("3"), live(4), stripe));
    const out = await s.seatAfterHire(gate, ctx(armed("3"), live(5), stripe));
    assert.deepEqual(out.employee_seats, { billed: true, seats: 2, included: 3, active: 5, synced: true });
  });

  it("seatAfterHire within what the plan includes says not billed", async () => {
    const s = await seats();
    const stripe = replayingStripe();
    const gate = await s.seatGateBeforeHire(ctx(armed("3"), live(1), stripe));
    const out = await s.seatAfterHire(gate, ctx(armed("3"), live(2), stripe));
    assert.deepEqual(out.employee_seats, { billed: false, seats: 0, included: 3, active: 2, synced: true });
  });

  it("seatAfterHire whose sync fails says so, by name — the hire stands", async () => {
    const s = await seats();
    const stripe = replayingStripe();
    const gate = await s.seatGateBeforeHire(ctx(armed("3"), live(3), stripe));
    const down = replayingStripe({ fail: () => true });
    const out = await s.seatAfterHire(gate, ctx(armed("3"), live(4), down));
    assert.equal(out.employee_seats.billed, true);
    assert.equal(out.employee_seats.synced, false);
    assert.equal(out.employee_seats.reason, "employee_seat_sync_failed");
    assert.equal(out.employee_seats.seats, 1, "what the gate put on");
  });
});
