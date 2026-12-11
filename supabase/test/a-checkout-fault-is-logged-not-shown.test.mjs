/**
 * A CHECKOUT FAULT IS LOGGED, NOT SHOWN.
 *
 * Billing is the first paying moment. Until this test, two catches in
 * `_shared/stripe-checkout.ts` answered a failed Stripe call with Stripe's own
 * sentence interpolated into the 502 body:
 *
 *   create_checkout   error: `Stripe checkout failed: ${e.message}`
 *   confirm_checkout  error: `Could not read the payment session: ${e.message}`
 *
 * A Stripe 401 reads "Invalid API Key provided: sk_live_****abcd" — the tail
 * of the founder's secret key, handed to the buyer — and a 400 names the
 * price id. And neither catch wrote a line to the function log, so the
 * founder, who is the one person who can fix a misconfigured key, was left
 * with nothing to read.
 *
 * Five ledger refusals had the opposite half of the same defect: the body was
 * already clean (a `reason` word), but the database error was dropped, so a
 * refused confirm or licence activation left no cause in any log:
 *
 *   redemption_ledger_unreadable · revocations_unreadable ·
 *   redemption_write_failed (non-unique) · license_ledger_unreadable ·
 *   license_write_failed (non-unique)
 *
 * The rule, the plane's rule (`_shared/client-error.ts`): the buyer gets a
 * sentence this repository wrote and a stable `reason`; the cause goes to
 * stderr, under a stage name, as one JSON line. Measured here by driving the
 * real module with a planted marker and capturing console.error.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const sc = await import(pathToFileURL(join(ROOT, "functions/_shared/stripe-checkout.ts")).href);

const MARKER = "mkr_c3b2_stripe_internals_7f3a";
const WS = "ws-42";
const PRICE_ID = "price_" + "unittest0001";
// portalUrl: a checkout needs an online way to cancel (legal audit L-05, 2026-11-16).
const ENV = { secretKey: "sk_" + "unit_test_not_a_real_key", priceId: PRICE_ID, siteUrl: "https://sessiontwin.example", portalUrl: "https://billing.stripe.example/p/login/test_portal" };
const PRICE = { id: PRICE_ID, unit_amount: 2900, currency: "usd", recurring: { interval: "month" } };
const SESSION = {
  id: "cs_test_session", created: 1_760_000_000, mode: "subscription", payment_status: "paid",
  amount_total: 2900, currency: "usd", client_reference_id: WS, metadata: { workspace_id: WS },
  customer: "cus_test", subscription: { id: "sub_test", status: "active" },
  line_items: { data: [{ price: { id: PRICE_ID } }] },
};
const SECRET = "license-secret-for-c3b2-tests";
const A = "11111111-2222-4333-8444-555555555555";
const TODAY = "2026-09-15";

/** console.error captured for the length of one call. */
async function withLog(fn) {
  const logged = [];
  const real = console.error;
  console.error = (...a) => { logged.push(a.map(String).join(" ")); };
  try {
    return { out: await fn(), logged };
  } finally {
    console.error = real;
  }
}

/** Stripe answering 401 the way it does, with the marker where the key tail would be. */
const stripe401 = async () => ({
  ok: false,
  status: 401,
  json: async () => ({ error: { type: "invalid_request_error", message: `Invalid API Key provided: sk_live_****${MARKER}` } }),
});

const stripeOk = async (url) => ({ ok: true, status: 200, json: async () => (String(url).includes("/prices/") ? PRICE : SESSION) });

const refusingUpdater = async (patch) => { throw new Error(`the plan must not be written: ${JSON.stringify(patch)}`); };

function ledger({ findError = null, revokedError = null, recordError = null } = {}) {
  return {
    find: async () => (findError ? { data: null, error: findError } : { data: null, error: null }),
    revokedSince: async () => (revokedError ? { data: null, error: revokedError } : { data: [], error: null }),
    record: async () => (recordError ? { data: null, error: recordError } : { data: { id: "red-1" }, error: null }),
  };
}

function activations({ findError = null, recordError = null } = {}) {
  return {
    find: async () => (findError ? { data: null, error: findError } : { data: null, error: null }),
    record: async () => (recordError ? { data: null, error: recordError } : { data: { key_fingerprint: "fp" }, error: null }),
  };
}

const confirm = (over) => withLog(() => sc.runStripeAction({
  action: "confirm_checkout",
  workspaceId: WS,
  sessionId: "cs_test_session",
  env: ENV,
  fetchImpl: stripeOk,
  updateWorkspace: refusingUpdater,
  ledger: ledger(),
  ...over,
}));

async function activate(acts) {
  const key = await sc.mintLicenseKey(SECRET, A, "2026-09-01");
  return withLog(() => sc.runLicenseActivation({
    action: "activate_pro",
    workspaceId: A,
    licenseKey: key,
    env: { licenseSecret: SECRET },
    updateWorkspace: refusingUpdater,
    todayIso: TODAY,
    activations: acts,
  }));
}

/** The marker reached the log under this stage, and did not reach the body. */
function loggedNotShown({ out, logged }, stage) {
  const body = JSON.stringify(out.body);
  assert.ok(!body.includes(MARKER), `the cause reached the buyer: ${body}`);
  const line = logged.find((l) => l.includes(MARKER));
  assert.ok(line, `the cause reached no log line; logged: ${JSON.stringify(logged)}`);
  const parsed = JSON.parse(line);
  assert.equal(parsed.level, "error");
  assert.equal(parsed.where, stage, `logged under the wrong stage: ${line}`);
}

describe("executed: a Stripe call that fails names nothing of Stripe's to the buyer", () => {
  it("create_checkout: Stripe 401 → 502 stripe_checkout_failed, an authored sentence, the cause in the log only", async () => {
    const r = await withLog(() => sc.runStripeAction({
      action: "create_checkout",
      workspaceId: WS,
      email: "buyer@example.test",
      env: ENV,
      fetchImpl: stripe401,
      updateWorkspace: refusingUpdater,
    }));
    assert.equal(r.out.status, 502);
    assert.equal(r.out.body.ok, false);
    assert.equal(r.out.body.reason, "stripe_checkout_failed");
    assert.equal(r.out.body.code, "internal_error");
    assert.equal(r.out.body.stripe_configured, true);
    assert.equal(r.out.body.checkout_url, null);
    assert.equal(typeof r.out.body.error, "string");
    assert.ok(!/Invalid API Key|sk_live/i.test(r.out.body.error), r.out.body.error);
    assert.match(r.out.body.error, /nothing was charged/i);
    loggedNotShown(r, "billing.create_checkout.stripe");
  });

  it("create_checkout: Stripe's 'No such price' is named by class in an authored sentence; the price id stays in the log", async () => {
    /* Stripe's real sentence is "No such price: 'price_…'". The class is the
     * founder's configuration fault and is worth saying (and
     * stripe-checkout.test.mjs pins it); the id after the colon is not. */
    const r = await withLog(() => sc.runStripeAction({
      action: "create_checkout",
      workspaceId: WS,
      env: ENV,
      fetchImpl: async () => ({
        ok: false,
        status: 400,
        json: async () => ({ error: { type: "invalid_request_error", code: "resource_missing", message: `No such price: 'price_${MARKER}'` } }),
      }),
      updateWorkspace: refusingUpdater,
    }));
    assert.equal(r.out.status, 502);
    assert.equal(r.out.body.reason, "stripe_checkout_failed");
    assert.equal(r.out.body.code, "internal_error");
    assert.equal(r.out.body.checkout_url, null);
    assert.match(r.out.body.error, /No such price/);
    assert.match(r.out.body.error, /nothing was charged/i);
    assert.ok(!/price_/.test(r.out.body.error), r.out.body.error);
    loggedNotShown(r, "billing.create_checkout.stripe");
  });

  it("create_checkout: a message that merely contains 'No such price' later is not the class", async () => {
    const r = await withLog(() => sc.runStripeAction({
      action: "create_checkout",
      workspaceId: WS,
      env: ENV,
      fetchImpl: async () => ({
        ok: false,
        status: 401,
        json: async () => ({ error: { message: `Invalid API Key provided: sk_live_****${MARKER} (No such price)` } }),
      }),
      updateWorkspace: refusingUpdater,
    }));
    assert.equal(r.out.body.reason, "stripe_checkout_failed");
    assert.doesNotMatch(r.out.body.error, /No such price/);
    loggedNotShown(r, "billing.create_checkout.stripe");
  });

  it("confirm_checkout: Stripe 401 on the session read → 502 stripe_session_read_failed, the plan unmoved, the cause in the log only", async () => {
    const r = await confirm({ fetchImpl: stripe401 });
    assert.equal(r.out.status, 502);
    assert.equal(r.out.body.ok, false);
    assert.equal(r.out.body.reason, "stripe_session_read_failed");
    assert.equal(r.out.body.code, "internal_error");
    assert.equal(r.out.body.stripe_configured, true);
    assert.equal(r.out.body.plan_changed, false);
    assert.ok(!/Invalid API Key|sk_live/i.test(r.out.body.error), r.out.body.error);
    loggedNotShown(r, "billing.confirm_checkout.session_read");
  });
});

describe("executed: a ledger refusal keeps its reason word and writes its cause to the log", () => {
  const pg = (code = "42501") => ({ code, message: `permission denied for table ${MARKER}`, details: null, hint: null });

  it("redemption_ledger_unreadable: ledger.find failed", async () => {
    const r = await confirm({ ledger: ledger({ findError: pg() }) });
    assert.equal(r.out.status, 503);
    assert.equal(r.out.body.reason, "redemption_ledger_unreadable");
    assert.equal(r.out.body.plan_changed, false);
    loggedNotShown(r, "billing.confirm_checkout.redemption_read");
  });

  it("revocations_unreadable: ledger.revokedSince failed", async () => {
    const r = await confirm({ ledger: ledger({ revokedError: pg() }) });
    assert.equal(r.out.status, 503);
    assert.equal(r.out.body.reason, "revocations_unreadable");
    loggedNotShown(r, "billing.confirm_checkout.revocations_read");
  });

  it("redemption_write_failed: a non-unique write error is logged; a unique violation is the 409 and logs nothing", async () => {
    const r = await confirm({ ledger: ledger({ recordError: pg() }) });
    assert.equal(r.out.status, 503);
    assert.equal(r.out.body.reason, "redemption_write_failed");
    loggedNotShown(r, "billing.confirm_checkout.redemption_write");

    const race = await confirm({ ledger: ledger({ recordError: pg("23505") }) });
    assert.equal(race.out.status, 409);
    assert.equal(race.out.body.reason, "session_already_redeemed");
    assert.deepEqual(race.logged, [], "the database saying 'already there' is an answer, not a fault");
  });

  it("license_ledger_unreadable: activations.find failed", async () => {
    const r = await activate(activations({ findError: pg() }));
    assert.equal(r.out.status, 503);
    assert.equal(r.out.body.reason, "license_ledger_unreadable");
    assert.equal(r.out.body.plan_changed, false);
    loggedNotShown(r, "billing.activate_pro.license_read");
  });

  it("license_write_failed: a non-unique write error is logged; a unique violation is the 409 and logs nothing", async () => {
    const r = await activate(activations({ recordError: pg() }));
    assert.equal(r.out.status, 503);
    assert.equal(r.out.body.reason, "license_write_failed");
    loggedNotShown(r, "billing.activate_pro.license_write");

    const race = await activate(activations({ recordError: pg("23505") }));
    assert.equal(race.out.status, 409);
    assert.equal(race.out.body.reason, "license_already_activated");
    assert.deepEqual(race.logged, [], "the database saying 'already there' is an answer, not a fault");
  });
});
