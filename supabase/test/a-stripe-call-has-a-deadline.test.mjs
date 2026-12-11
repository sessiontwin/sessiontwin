/**
 * A STRIPE CALL HAS A DEADLINE.
 *
 * `stripeApi` in `_shared/stripe-checkout.ts` is the one door to the Stripe
 * REST API (`employee-seats.ts` reaches it through `stripeRequest`). It called
 * `fetch` with no signal and default redirect handling, so a Stripe call that
 * never answered never settled. At the paying moment that is the seat gate:
 * `seatGateBeforeHire` takes a company-wide lease for SEAT_LEASE_TTL_SECONDS
 * and calls `setSeatQuantity`. A hung write outlives the lease, the next hire
 * takes the lease and counts the team again, and the hung write can still
 * land later — a seat billed for nobody, with no refusal and no reconcile.
 *
 * The rule now: every Stripe call carries `AbortSignal.timeout(
 * STRIPE_TIMEOUT_MS)` and `redirect: "manual"`, and a timeout THROWS like any
 * other Stripe failure, so `setSeatQuantity` answers `ok: false` and the
 * existing `!sync.ok` refusal and reconcile path runs. STRIPE_TIMEOUT_MS is
 * chosen so the longest sequential path inside `setSeatQuantity` — read,
 * write, re-read after a lost create race, write, read-back: five calls —
 * fits inside the lease.
 *
 * Executed against the real modules with an injected fetch that NEVER
 * resolves and only honours the abort signal. No network and no keys.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const sc = await import(pathToFileURL(join(ROOT, "functions/_shared/stripe-checkout.ts")).href);
const seats = await import(pathToFileURL(join(ROOT, "functions/_shared/employee-seats.ts")).href);

const ENV = {
  secretKey: "sk_" + "unit_test_not_a_real_key",
  priceId: "price_" + "unittest0001",
  siteUrl: "https://sessiontwin.example",
  // A checkout needs an online way to cancel (legal audit L-05, 2026-11-16).
  portalUrl: "https://billing.stripe.example/p/login/test_portal",
};
const SEAT_PRICE = "price_" + "unittestseat";

/** The longest run of sequential Stripe calls inside setSeatQuantity. */
const SET_SEAT_QUANTITY_MAX_CALLS = 5;

/** Used only to bound the wait when the module has no deadline at all (main). */
const FALLBACK_TIMEOUT_MS = 5000;
const SLACK_MS = 2000;
const timeoutMs = () => (Number.isInteger(sc.STRIPE_TIMEOUT_MS) && sc.STRIPE_TIMEOUT_MS > 0 ? sc.STRIPE_TIMEOUT_MS : FALLBACK_TIMEOUT_MS);

/** A fetch that never answers. It settles ONLY by honouring init.signal. */
function hangingFetch() {
  const inits = [];
  const fn = (url, init = {}) => {
    inits.push({ url: String(url), init });
    return new Promise((_resolve, reject) => {
      const signal = init.signal;
      if (!signal) return; // no deadline: never settles
      if (signal.aborted) return reject(signal.reason ?? new Error("aborted"));
      signal.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")), { once: true });
    });
  };
  fn.inits = inits;
  return fn;
}

/** Headers arrive at once; the BODY never does, except through the abort signal. */
function hangingBodyFetch() {
  const fn = (url, init = {}) => Promise.resolve({
    ok: true,
    status: 200,
    json: () => new Promise((_resolve, reject) => {
      const signal = init.signal;
      if (!signal) return;
      if (signal.aborted) return reject(signal.reason ?? new Error("aborted"));
      signal.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")), { once: true });
    }),
  });
  return fn;
}

const NOT_SETTLED = Symbol("not settled");

/** Settles with the promise's outcome, or NOT_SETTLED after `ms`. */
async function within(promise, ms) {
  let timer;
  const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve({ settled: false }), ms); });
  const outcome = promise.then(
    (value) => ({ settled: true, value }),
    (error) => ({ settled: true, error }),
  );
  try {
    return await Promise.race([outcome, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

describe("the deadline fits the seat lease", () => {
  it("STRIPE_TIMEOUT_MS is exported, positive, and five sequential calls fit inside SEAT_LEASE_TTL_SECONDS", () => {
    assert.equal(Number.isInteger(sc.STRIPE_TIMEOUT_MS), true, `STRIPE_TIMEOUT_MS is ${sc.STRIPE_TIMEOUT_MS}`);
    assert.ok(sc.STRIPE_TIMEOUT_MS > 0);
    assert.equal(seats.SEAT_LEASE_TTL_SECONDS, 30, "the lease this bound is sized against");
    assert.ok(
      SET_SEAT_QUANTITY_MAX_CALLS * sc.STRIPE_TIMEOUT_MS < seats.SEAT_LEASE_TTL_SECONDS * 1000,
      `${SET_SEAT_QUANTITY_MAX_CALLS} × ${sc.STRIPE_TIMEOUT_MS} ms must be under ${seats.SEAT_LEASE_TTL_SECONDS} s`,
    );
  });
});

describe("a hung Stripe call settles as a failure within the bound", { concurrency: true }, () => {
  it("every Stripe request carries an AbortSignal and redirect: manual", async () => {
    const seen = [];
    const fetchImpl = async (url, init = {}) => {
      seen.push(init);
      return { ok: true, status: 200, json: async () => ({ id: "cs_test_x", url: "https://checkout.stripe.com/c/x" }) };
    };
    await sc.createCheckoutSession(ENV, {
      workspaceId: "ws-1",
      successUrl: "https://sessiontwin.example/ok",
      cancelUrl: "https://sessiontwin.example/no",
    }, fetchImpl);
    await sc.stripeRequest(ENV, "/subscriptions/sub_x", { fetchImpl });
    assert.equal(seen.length, 2);
    for (const init of seen) {
      assert.ok(init.signal && typeof init.signal.aborted === "boolean", "a signal is passed");
      assert.equal(init.redirect, "manual");
    }
  });

  it("a redirect from the Stripe host is a failure, not a followed hop", async () => {
    const fetchImpl = async () => ({ ok: false, status: 302, json: async () => { throw new Error("no body"); } });
    await assert.rejects(sc.stripeRequest(ENV, "/subscriptions/sub_x", { fetchImpl }));
  });

  it("setSeatQuantity settles ok:false within the bound when Stripe never answers", async () => {
    const fetchImpl = hangingFetch();
    const bound = timeoutMs() + SLACK_MS;
    const started = Date.now();
    const r = await within(seats.setSeatQuantity(ENV, {
      subscriptionId: "sub_test",
      seatPriceId: SEAT_PRICE,
      quantity: 1,
      requestKey: "deadline-test",
      fetchImpl,
      atLeast: true,
    }), bound);
    const took = Date.now() - started;
    assert.equal(r.settled, true, `setSeatQuantity did not settle within ${bound} ms — a hung Stripe call holds the seat lease`);
    assert.equal(r.error, undefined, `setSeatQuantity must answer, not throw: ${r.error}`);
    assert.equal(r.value.ok, false);
    assert.equal(r.value.previous, null, "the first read hung, so the previous quantity is unknown");
    assert.ok(r.value.fault, "the fault is carried for the log");
    assert.ok(took < seats.SEAT_LEASE_TTL_SECONDS * 1000, `took ${took} ms`);
    assert.equal(fetchImpl.inits.length, 1, "nothing is written after a read that timed out");
  });

  it("createCheckoutSession rejects within the bound when Stripe never answers", async () => {
    const bound = timeoutMs() + SLACK_MS;
    const r = await within(sc.createCheckoutSession(ENV, {
      workspaceId: "ws-1",
      successUrl: "https://sessiontwin.example/ok",
      cancelUrl: "https://sessiontwin.example/no",
    }, hangingFetch()), bound);
    assert.equal(r.settled, true, `createCheckoutSession did not settle within ${bound} ms`);
    assert.ok(r.error instanceof Error || r.error, "it rejects");
    assert.equal(r.value, undefined);
  });

  it("create_checkout answers 502 within the bound, never a hung request", async () => {
    const bound = timeoutMs() + SLACK_MS;
    const r = await within(sc.runStripeAction({
      action: "create_checkout",
      workspaceId: "ws-1",
      env: ENV,
      fetchImpl: hangingFetch(),
      updateWorkspace: async () => { throw new Error("must not write"); },
    }), bound);
    assert.equal(r.settled, true, `create_checkout did not settle within ${bound} ms`);
    assert.equal(r.value?.status, 502, JSON.stringify(r.value ?? r.error?.message));
    assert.equal(r.value.body.ok, false);
    assert.equal(r.value.body.checkout_url, null);
  });

  it("a body that never arrives after a 200 is a failure too, not an empty success", async () => {
    const bound = timeoutMs() + SLACK_MS;
    const r = await within(sc.stripeRequest(ENV, "/subscriptions/sub_x", { fetchImpl: hangingBodyFetch() }), bound);
    assert.equal(r.settled, true, `a hung body did not settle within ${bound} ms`);
    assert.ok(r.error, `a timed-out body must reject; it resolved ${JSON.stringify(r.value)}`);
  });
});
