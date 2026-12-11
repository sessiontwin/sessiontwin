/**
 * A PAYMENT IS REDEEMED ONCE, AND A KEY NAMES ITS COMPANY.
 *
 * Four revenue holes, measured live on 2026-09-06 against the real modules
 * under Deno (docs/open/DECISIONS-2026-09-06.md #6), and decided:
 *
 *   1. `confirm_checkout` was replayable — a cancelled customer re-opening them
 *      bookmarked /billing-success was Pro again. 200/pro three times in a row.
 *   2. `validLicenseKey` was an HMAC shape check over 32 hex characters that
 *      named no workspace and no date. One key upgraded three workspaces.
 *   3. Neither ingest path read amount_total, currency, mode or the price
 *      against STRIPE_PRICE_ID. A signed 50-cent one-time charge was accepted
 *      as a subscription.
 *   4. (held in stripe-webhook.test.mjs) a payment-link customer's
 *      cancellation resolved to no workspace and was discarded.
 *
 * Everything below EXECUTES `_shared/stripe-checkout.ts` — the module the
 * `billing` handler calls — with the Stripe fetch, the workspace updater and
 * the two ledgers injected. No network, no clock, no database: a ledger stub
 * answers exactly what Postgres would (a row, no row, 23505, an error), and
 * every refusal is asserted by its NAME so the plane-wide enumerator can hold
 * it. The last section pins the migration and the billing wiring by source,
 * and says that is weaker than execution.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const sc = await import(pathToFileURL(join(ROOT, "functions/_shared/stripe-checkout.ts")).href);

const MIGRATION = "20260917100000_a_payment_is_redeemed_once_and_a_key_names_its_company.sql";
const SQL = read(`migrations/${MIGRATION}`);
const BILLING = read("functions/billing/index.ts");
const SHARED = read("functions/_shared/stripe-checkout.ts");

const WS = "ws-42";
const PRICE_ID = "price_" + "unittest0001";
const ENV = { secretKey: "sk_" + "unit_test_not_a_real_key", priceId: PRICE_ID, siteUrl: "https://sessiontwin.example" };
const CREATED = 1_760_000_000;
const CREATED_ISO = new Date(CREATED * 1000).toISOString();

const PRICE = { id: PRICE_ID, unit_amount: 2900, currency: "usd", recurring: { interval: "month" } };

function session(over = {}) {
  return {
    id: "cs_test_session",
    created: CREATED,
    mode: "subscription",
    payment_status: "paid",
    amount_total: 2900,
    currency: "usd",
    client_reference_id: WS,
    metadata: { workspace_id: WS },
    customer: "cus_test",
    subscription: { id: "sub_test", status: "active" },
    line_items: { data: [{ price: { id: PRICE_ID } }] },
    ...over,
  };
}

function fetchFor(sess, price = PRICE) {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    const body = String(url).includes("/prices/") ? price : sess;
    return { ok: true, status: 200, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

function updater(results = [{ data: { id: WS, plan: "pro" }, error: null }]) {
  const patches = [];
  const queue = [...results];
  const fn = async (patch) => {
    patches.push(patch);
    return queue.length > 1 ? queue.shift() : queue[0];
  };
  fn.patches = patches;
  return fn;
}

function refusingUpdater() {
  const fn = async (patch) => { throw new Error(`the plan must not be written: ${JSON.stringify(patch)}`); };
  fn.patches = [];
  return fn;
}

/** Records every call in order so "record BEFORE apply" can be asserted, not assumed. */
function ledger({ existing = null, revoked = [], recordError = null, findError = null, revokedError = null } = {}) {
  const rows = [];
  const order = [];
  return {
    rows,
    order,
    find: async (sessionId, workspaceId) => {
      order.push("find");
      if (findError) return { data: null, error: findError };
      const row = existing ?? rows.find((r) => r.session_id === sessionId && r.workspace_id === workspaceId) ?? null;
      return { data: row, error: null };
    },
    record: async (row) => {
      order.push("record");
      if (recordError) return { data: null, error: recordError };
      rows.push(row);
      return { data: { id: `red-${rows.length}` }, error: null };
    },
    revokedSince: async (workspaceId, sinceIso) => {
      order.push(`revokedSince:${sinceIso}`);
      if (revokedError) return { data: null, error: revokedError };
      return { data: revoked, error: null };
    },
  };
}

async function confirm(over = {}) {
  const led = over.ledger === undefined ? ledger() : over.ledger;
  const upd = over.updateWorkspace || updater();
  const out = await sc.runStripeAction({
    action: "confirm_checkout",
    workspaceId: WS,
    sessionId: "cs_test_session",
    env: ENV,
    fetchImpl: over.fetchImpl || fetchFor(over.session || session()),
    updateWorkspace: upd,
    ...(led === null ? {} : { ledger: led }),
  });
  return { out, ledger: led, update: upd };
}

// ── 1. The same session moves a plan once ───────────────────────────────────

describe("hole 1: a checkout session is redeemed once", () => {
  it("the first confirm records the redemption BEFORE it moves the plan", async () => {
    const { out, ledger: led, update } = await confirm();
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.redeemed, true);
    assert.equal(led.rows.length, 1);
    assert.equal(led.rows[0].session_id, "cs_test_session");
    assert.equal(led.rows[0].stripe_customer_id, "cus_test", "hole 4 needs the customer on the row");
    assert.equal(led.rows[0].session_created_at, CREATED_ISO);
    // Order is the guard against two concurrent confirms: the ledger write is
    // where the database says no; the plan write must come after it.
    assert.deepEqual(led.order, ["find", `revokedSince:${CREATED_ISO}`, "record"]);
    assert.equal(update.patches.length, 1);
  });

  it("the second confirm of the same session is 409 session_already_redeemed and writes nothing", async () => {
    const shared = ledger();
    const first = await confirm({ ledger: shared });
    assert.equal(first.out.status, 200);
    const second = await confirm({ ledger: shared, updateWorkspace: refusingUpdater() });
    assert.equal(second.out.status, 409);
    assert.equal(second.out.body.reason, "session_already_redeemed");
    assert.equal(second.out.body.plan_changed, false);
    assert.equal(shared.rows.length, 1, "no second ledger row");
    // Third time, same answer — this is the measured "200/pro three times".
    const third = await confirm({ ledger: shared, updateWorkspace: refusingUpdater() });
    assert.equal(third.out.status, 409);
  });

  it("a race the read missed is caught by the database's 23505 and is the same 409", async () => {
    const led = ledger({ recordError: { code: "23505", message: 'duplicate key value violates unique constraint "checkout_redemptions_session_id_key"' } });
    const { out } = await confirm({ ledger: led, updateWorkspace: refusingUpdater() });
    assert.equal(out.status, 409);
    assert.equal(out.body.reason, "session_already_redeemed");
    assert.equal(sc.isUniqueViolation({ code: "23505" }), true);
    assert.equal(sc.isUniqueViolation({ message: "duplicate key value violates unique constraint x" }), true);
    assert.equal(sc.isUniqueViolation({ code: "42501", message: "permission denied" }), false);
    assert.equal(sc.isUniqueViolation(null), false);
  });

  it("a downgrade applied after the session was created refuses the replay (the cancelled customer)", async () => {
    const led = ledger({ revoked: [{ event_id: "evt_del", event_type: "customer.subscription.deleted", event_created_at: "2026-09-10T00:00:00.000Z" }] });
    const { out } = await confirm({ ledger: led, updateWorkspace: refusingUpdater() });
    assert.equal(out.status, 409);
    assert.equal(out.body.reason, "plan_revoked_since_session");
    assert.equal(out.body.revoked_by.event_id, "evt_del");
    assert.equal(out.body.session_created_at, CREATED_ISO);
    assert.equal(led.rows.length, 0, "a refused redemption leaves no ledger row");
  });

  it("a session with no `created` asks for EVERY revocation — UNKNOWN widens, never narrows", async () => {
    const led = ledger();
    const { out } = await confirm({ ledger: led, session: session({ created: undefined }) });
    assert.equal(out.status, 200);
    assert.ok(led.order.includes("revokedSince:null"), led.order.join(","));
    assert.equal(led.rows[0].session_created_at, null);
  });

  it("Stripe's own subscription status is asked, and anything but live refuses", async () => {
    for (const status of ["canceled", "past_due", "unpaid", "incomplete", "incomplete_expired", "paused"]) {
      const { out, ledger: led } = await confirm({ session: session({ subscription: { id: "sub_test", status } }), updateWorkspace: refusingUpdater() });
      assert.equal(out.status, 409, status);
      assert.equal(out.body.reason, "subscription_not_live", status);
      assert.equal(out.body.subscription_status, status);
      assert.equal(led.rows.length, 0);
    }
    const trial = await confirm({ session: session({ subscription: { id: "sub_test", status: "trialing" } }) });
    assert.equal(trial.out.status, 200);
  });

  it("a subscription whose status Stripe did not send is UNKNOWN and refuses", async () => {
    const bare = await confirm({ session: session({ subscription: "sub_test" }), updateWorkspace: refusingUpdater() });
    assert.equal(bare.out.status, 409);
    assert.equal(bare.out.body.reason, "subscription_status_unknown");
    assert.equal(sc.subscriptionStatusFromSession({ subscription: "sub_x" }), null);
    assert.equal(sc.subscriptionStatusFromSession({ subscription: { id: "sub_x", status: "active" } }), "active");
    assert.equal(sc.subscriptionIsLive("active"), true);
    assert.equal(sc.subscriptionIsLive("trialing"), true);
    assert.equal(sc.subscriptionIsLive("canceled"), false);
    assert.equal(sc.subscriptionIsLive(null), false);
  });

  it("no ledger, an unreadable ledger, an unreadable revocation list, a failed write: each refuses by name", async () => {
    const none = await confirm({ ledger: null, updateWorkspace: refusingUpdater() });
    assert.equal(none.out.status, 503);
    assert.equal(none.out.body.reason, "redemption_ledger_unavailable");

    const unreadable = await confirm({ ledger: ledger({ findError: { message: "relation does not exist" } }), updateWorkspace: refusingUpdater() });
    assert.equal(unreadable.out.status, 503);
    assert.equal(unreadable.out.body.reason, "redemption_ledger_unreadable");

    const rev = await confirm({ ledger: ledger({ revokedError: { message: "timeout" } }), updateWorkspace: refusingUpdater() });
    assert.equal(rev.out.status, 503);
    assert.equal(rev.out.body.reason, "revocations_unreadable");

    const wf = await confirm({ ledger: ledger({ recordError: { code: "42501", message: "permission denied" } }), updateWorkspace: refusingUpdater() });
    assert.equal(wf.out.status, 503);
    assert.equal(wf.out.body.reason, "redemption_write_failed");
  });

  it("a plan write that fails AFTER the record says so by name — it does not undo the ledger", async () => {
    const led = ledger();
    const { out } = await confirm({ ledger: led, updateWorkspace: updater([{ error: { code: "42501", message: "permission denied" } }]) });
    assert.equal(out.status, 500);
    assert.equal(out.body.reason, "plan_write_failed_after_redemption");
    assert.equal(out.body.redeemed, true);
    assert.equal(out.body.plan_changed, false);
    assert.equal(led.rows.length, 1, "the append-only row stays; an operator reconciles");
  });
});

// ── 3. What was bought is verified, field by field ──────────────────────────

describe("hole 3: mode, currency, amount and price are verified against the Price Stripe describes", () => {
  const expected = { price_id: PRICE_ID, unit_amount: 2900, currency: "usd" };

  it("the signed 50-cent one-time charge with the right metadata is refused, not upgraded", async () => {
    const charge = session({ mode: "payment", amount_total: 50, currency: "usd", line_items: { data: [{ price: { id: "price_" + "fiftycents" } }] } });
    const { out, ledger: led } = await confirm({ session: charge, updateWorkspace: refusingUpdater() });
    assert.equal(out.status, 409);
    assert.equal(out.body.reason, "mode_not_subscription");
    assert.deepEqual(out.body.observed, { amount_total: 50, currency: "usd", mode: "payment", price_id: "price_" + "fiftycents" });
    assert.deepEqual(out.body.expected, expected);
    assert.equal(led.rows.length, 0);
  });

  it("each field has its own refusal, in a fixed order, and absence is UNKNOWN", () => {
    const cases = [
      [{ mode: undefined }, "mode_unknown"],
      [{ mode: "payment" }, "mode_not_subscription"],
      [{ currency: undefined }, "currency_unknown"],
      [{ currency: "eur" }, "currency_mismatch"],
      [{ amount_total: undefined }, "amount_unknown"],
      [{ amount_total: null }, "amount_unknown"],
      [{ amount_total: "2900" }, "amount_unknown"],
      [{ amount_total: 50 }, "amount_mismatch"],
      [{ amount_total: 0 }, "amount_mismatch"],
      [{ line_items: undefined, subscription: { id: "sub_test", status: "active" } }, "price_unknown"],
      [{ line_items: { data: [{ price: { id: "price_" + "other" } }] } }, "price_mismatch"],
      [{}, "purchase_verified"],
    ];
    for (const [over, reason] of cases) {
      const v = sc.verifyPurchase(session(over), expected);
      assert.equal(v.reason, reason, JSON.stringify(over));
      assert.equal(v.ok, reason === "purchase_verified");
    }
    // Currency is compared case-insensitively — Stripe sends lowercase, but
    // a fixture or a future API version might not.
    assert.equal(sc.verifyPurchase(session({ currency: "USD" }), expected).ok, true);
  });

  it("the price can be read off the expanded subscription when line_items are absent", () => {
    const s = session({ line_items: undefined, subscription: { id: "sub_test", status: "active", items: { data: [{ price: { id: PRICE_ID } }] } } });
    assert.equal(sc.priceIdFromSession(s), PRICE_ID);
    assert.equal(sc.priceIdFromSession({ line_items: { data: [{ price: "price_str" }] } }), "price_str");
    assert.equal(sc.priceIdFromSession({}), null);
    assert.equal(sc.priceIdFromSession(null), null);
  });

  it("a verified refusal is a 409 with the field's name, observed and expected", async () => {
    for (const [over, reason] of [
      [{ currency: "eur" }, "currency_mismatch"],
      [{ amount_total: 2800 }, "amount_mismatch"],
      [{ line_items: { data: [{ price: { id: "price_" + "other" } }] } }, "price_mismatch"],
      [{ amount_total: undefined }, "amount_unknown"],
    ]) {
      const { out } = await confirm({ session: session(over), updateWorkspace: refusingUpdater() });
      assert.equal(out.status, 409, reason);
      assert.equal(out.body.reason, reason);
      assert.ok(out.body.observed);
      assert.deepEqual(out.body.expected, expected);
    }
  });

  it("the expected charge comes from Stripe or not at all: unconfigured, unreadable, not recurring", async () => {
    assert.deepEqual(await sc.expectedCharge({}, fetchFor(session())), { ok: false, reason: "price_not_configured" });

    const failing = async () => ({ ok: false, status: 500, json: async () => ({ error: { message: "down" } }) });
    assert.deepEqual(await sc.expectedCharge(ENV, failing), { ok: false, reason: "price_unreadable" });

    const noAmount = fetchFor(session(), { id: PRICE_ID, currency: "usd", recurring: { interval: "month" } });
    assert.deepEqual(await sc.expectedCharge(ENV, noAmount), { ok: false, reason: "price_unreadable" });

    const oneTime = fetchFor(session(), { id: PRICE_ID, unit_amount: 2900, currency: "usd" });
    assert.deepEqual(await sc.expectedCharge(ENV, oneTime), { ok: false, reason: "price_not_recurring" });

    const ok = await sc.expectedCharge(ENV, fetchFor(session()));
    assert.deepEqual(ok, { ok: true, expected });

    // And through the whole flow, an unreadable price is a 502 that writes nothing.
    const { out, ledger: led } = await confirm({ fetchImpl: async (url) => (String(url).includes("/prices/") ? failing() : fetchFor(session())(url)), updateWorkspace: refusingUpdater() });
    assert.equal(out.status, 502);
    assert.equal(out.body.reason, "price_unreadable");
    assert.equal(led.rows.length, 0);
  });

  it("the session read expands both subscription and line_items — the two things verified", () => {
    assert.match(SHARED, /expand\[\]=subscription&expand\[\]=line_items/);
  });
});

// ── 2. A license key names its company and its date ─────────────────────────

describe("hole 2: a license key is bound to one workspace and one issue date", () => {
  const SECRET = "unit-test-signing-secret";
  const A = "0b6b6c1e-2d0f-4f8e-9c0a-6d9d1f0f4a42";
  const B = "5d3e9a7c-1b2a-4c3d-8e4f-0a1b2c3d4e5f";
  const TODAY = "2026-09-17";

  function activations(existing = [], { findError = null, recordError = null } = {}) {
    const rows = [...existing];
    return {
      rows,
      find: async (fp) => (findError ? { data: null, error: findError } : { data: rows.find((r) => r.key_fingerprint === fp) ?? null, error: null }),
      record: async (row) => {
        if (recordError) return { data: null, error: recordError };
        rows.push(row);
        return { data: { key_fingerprint: row.key_fingerprint }, error: null };
      },
    };
  }

  async function activate(key, workspaceId, over = {}) {
    const acts = over.activations === undefined ? activations() : over.activations;
    const upd = over.updateWorkspace || updater([{ data: { id: workspaceId, plan: "pro" }, error: null }]);
    const out = await sc.runLicenseActivation({
      action: "activate_pro",
      workspaceId,
      licenseKey: key,
      env: { licenseSecret: SECRET, ...(over.env || {}) },
      updateWorkspace: upd,
      todayIso: TODAY,
      ...(acts === null ? {} : { activations: acts }),
    });
    return { out, activations: acts, update: upd };
  }

  it("the old format is refused BY NAME, and no secret rotation is involved", async () => {
    // A v1 key correctly signed with THIS secret — the shape that used to activate.
    const body = "0".repeat(32);
    const keyMat = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("HMAC", keyMat, new TextEncoder().encode(`morning-v1:${body}`));
    const mac = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
    const v1 = `morn_${body}${mac}`;
    const v = await sc.checkLicenseKey(v1, SECRET, { workspaceId: A });
    assert.equal(v.ok, false);
    assert.equal(v.reason, "legacy_key_format");
    const { out } = await activate(v1, A, { updateWorkspace: refusingUpdater() });
    assert.equal(out.status, 400);
    assert.equal(out.body.reason, "legacy_key_format");
    assert.match(String(out.body.error), /legacy key format/);
  });

  it("a key minted for A activates A and is refused on B by name — one key cannot upgrade three workspaces", async () => {
    const key = await sc.mintLicenseKey(SECRET, A, "2026-09-01");
    assert.match(key, /^morn2_20260901_0b6b6c1e-2d0f-4f8e-9c0a-6d9d1f0f4a42_[a-f0-9]{32}$/);
    const onB = await sc.checkLicenseKey(key, SECRET, { workspaceId: B, todayIso: TODAY });
    assert.equal(onB.reason, "key_names_another_workspace");
    assert.equal(onB.workspace_id, A, "the refusal says which company the key names");
    const refused = await activate(key, B, { updateWorkspace: refusingUpdater() });
    assert.equal(refused.out.status, 400);
    assert.equal(refused.out.body.reason, "key_names_another_workspace");

    const acts = activations();
    const ok = await activate(key, A, { activations: acts });
    assert.equal(ok.out.status, 200, JSON.stringify(ok.out.body));
    assert.equal(ok.out.body.already_activated, false);
    assert.equal(acts.rows.length, 1);
    assert.equal(acts.rows[0].workspace_id, A);
    assert.equal(acts.rows[0].issued_on, "2026-09-01");
    // The key is never in the ledger; its SHA-256 is.
    assert.ok(!JSON.stringify(acts.rows).includes(key));
  });

  it("the activation ledger refuses a second company even when the key's binding is somehow wrong", async () => {
    // Belt and braces: if a key's fingerprint is already recorded for another
    // workspace, the ledger says 409 regardless of what the mac says.
    const key = await sc.mintLicenseKey(SECRET, A, "2026-09-01");
    const fp = await sc.licenseKeyFingerprint(key);
    const acts = activations([{ key_fingerprint: fp, workspace_id: B, issued_on: "2026-09-01" }]);
    const { out } = await activate(key, A, { activations: acts, updateWorkspace: refusingUpdater() });
    assert.equal(out.status, 409);
    assert.equal(out.body.reason, "license_already_activated");

    // And the race the read missed: the database's 23505 is the same 409.
    const raced = await activate(key, A, { activations: activations([], { recordError: { code: "23505", message: "duplicate key" } }), updateWorkspace: refusingUpdater() });
    assert.equal(raced.out.status, 409);
    assert.equal(raced.out.body.reason, "license_already_activated");
  });

  it("the same key on the same company again is a no-op, not a second sale", async () => {
    const key = await sc.mintLicenseKey(SECRET, A, "2026-09-01");
    const acts = activations();
    await activate(key, A, { activations: acts });
    const again = await activate(key, A, { activations: acts });
    assert.equal(again.out.status, 200);
    assert.equal(again.out.body.already_activated, true);
    assert.equal(acts.rows.length, 1);
  });

  it("issue date: a future key, a malformed cutoff, and a key before the cutoff each refuse by name", async () => {
    const future = await sc.mintLicenseKey(SECRET, A, "2026-12-01");
    assert.equal((await sc.checkLicenseKey(future, SECRET, { workspaceId: A, todayIso: TODAY })).reason, "key_issued_in_future");

    const key = await sc.mintLicenseKey(SECRET, A, "2026-09-01");
    assert.equal((await sc.checkLicenseKey(key, SECRET, { workspaceId: A, todayIso: TODAY, notBeforeIso: "2026-09-02" })).reason, "key_issued_before_cutoff");
    assert.equal((await sc.checkLicenseKey(key, SECRET, { workspaceId: A, todayIso: TODAY, notBeforeIso: "2026-09-01" })).reason, "key_verified");
    assert.equal((await sc.checkLicenseKey(key, SECRET, { workspaceId: A, todayIso: TODAY, notBeforeIso: "not-a-date" })).reason, "license_cutoff_malformed");

    // Through the environment: LICENSE_ISSUED_NOT_BEFORE revokes a batch
    // without touching LICENSE_SIGNING_SECRET.
    const { out } = await activate(key, A, { env: { licenseNotBefore: "2026-09-10" }, updateWorkspace: refusingUpdater() });
    assert.equal(out.status, 400);
    assert.equal(out.body.reason, "key_issued_before_cutoff");
    assert.equal(sc.STRIPE_ENV_KEYS.licenseNotBefore, "LICENSE_ISSUED_NOT_BEFORE");
  });

  it("malformed keys, a forged mac and a missing secret each have a name", async () => {
    assert.equal((await sc.checkLicenseKey("morn2_nope", SECRET, { workspaceId: A })).reason, "malformed_key");
    assert.equal((await sc.checkLicenseKey(`morn2_20261301_${A}_${"a".repeat(32)}`, SECRET, { workspaceId: A })).reason, "malformed_key");
    const key = await sc.mintLicenseKey(SECRET, A, "2026-09-01");
    const forged = key.slice(0, -32) + "0".repeat(32);
    assert.equal((await sc.checkLicenseKey(forged, SECRET, { workspaceId: A })).reason, "invalid_signature");
    assert.equal((await sc.checkLicenseKey(key, undefined, { workspaceId: A })).reason, "license_not_configured");
    // A key signed with a different secret is a forgery too.
    const other = await sc.mintLicenseKey("some-other-secret", A, "2026-09-01");
    assert.equal((await sc.checkLicenseKey(other, SECRET, { workspaceId: A })).reason, "invalid_signature");
  });

  it("the minter refuses what it cannot later verify", async () => {
    await assert.rejects(() => sc.mintLicenseKey(SECRET, "ws-42", "2026-09-01"), /uuid/);
    await assert.rejects(() => sc.mintLicenseKey(SECRET, A, "2026-02-30"), /YYYY-MM-DD/);
    await assert.rejects(() => sc.mintLicenseKey("", A, "2026-09-01"), /LICENSE_SIGNING_SECRET/);
    assert.equal(sc.compactDate("2026-02-30"), null);
    assert.equal(sc.compactDate("2026-09-01"), "20260901");
    assert.equal(sc.expandDate("20260901"), "2026-09-01");
    assert.equal(sc.expandDate("20261301"), null);
  });

  it("no ledger, an unreadable ledger, a failed ledger write, a failed plan write: each by name", async () => {
    const key = await sc.mintLicenseKey(SECRET, A, "2026-09-01");
    const none = await activate(key, A, { activations: null, updateWorkspace: refusingUpdater() });
    assert.equal(none.out.status, 503);
    assert.equal(none.out.body.reason, "license_ledger_unavailable");

    const unreadable = await activate(key, A, { activations: activations([], { findError: { message: "relation missing" } }), updateWorkspace: refusingUpdater() });
    assert.equal(unreadable.out.status, 503);
    assert.equal(unreadable.out.body.reason, "license_ledger_unreadable");

    const wf = await activate(key, A, { activations: activations([], { recordError: { code: "42501", message: "denied" } }), updateWorkspace: refusingUpdater() });
    assert.equal(wf.out.status, 503);
    assert.equal(wf.out.body.reason, "license_write_failed");

    const pw = await activate(key, A, { updateWorkspace: updater([{ error: { code: "42501", message: "denied" } }]) });
    assert.equal(pw.out.status, 500);
    assert.equal(pw.out.body.reason, "plan_write_failed_after_activation");
  });
});

// ── The database half and the wiring, by source ─────────────────────────────

describe("the migration and the billing wiring are what they claim (source shape — weaker than the executed cases above)", () => {
  it("the migration exists, sorts after workspaces, and its three ledgers are RLS deny-all and append-only", () => {
    const names = readdirSync(join(ROOT, "migrations")).filter((f) => f.endsWith(".sql")).sort();
    assert.ok(names.includes(MIGRATION));
    for (const dep of names.filter((n) => read(`migrations/${n}`).includes("create table if not exists public.workspaces"))) {
      assert.ok(dep < MIGRATION, `${MIGRATION} must sort after ${dep}`);
    }
    for (const t of ["checkout_redemptions", "license_activations", "stripe_events"]) {
      assert.match(SQL, new RegExp(`create table if not exists public\\.${t} \\(`));
      assert.match(SQL, new RegExp(`alter table public\\.${t} enable row level security`));
      assert.match(SQL, new RegExp(`create policy ${t}_anon_deny on public\\.${t}\\s+for all to anon using \\(false\\) with check \\(false\\)`));
      assert.match(SQL, new RegExp(`create policy ${t}_authenticated_deny on public\\.${t}\\s+for all to authenticated using \\(false\\) with check \\(false\\)`));
      assert.match(SQL, new RegExp(`create trigger ${t}_guard_trg\\s+before update or delete on public\\.${t}\\s+for each row execute function public\\.money_ledger_guard\\(\\)`));
      assert.match(SQL, new RegExp(`create trigger ${t}_no_truncate_trg\\s+before truncate on public\\.${t}\\s+for each statement execute function public\\.money_ledger_guard\\(\\)`));
    }
    assert.match(SQL, /session_id\s+text not null unique/, "the once-only guard is the database's");
    assert.match(SQL, /key_fingerprint text primary key/, "one key, one row");
    assert.match(SQL, /security definer\s+set search_path = ''/);
    assert.match(SQL, /old\.workspace_id is not null\s+and not exists/, "a row with no parent is never deletable");
    const code = SQL.replace(/^--.*$/gm, "");
    assert.doesNotMatch(code, /\bdrop table\b|\btruncate public\b|\bupdate public\./i);
  });

  it("billing binds both ledgers to their tables and records with workspace_id inline", () => {
    assert.match(BILLING, /ledger: \{/);
    assert.match(BILLING, /\.from\("checkout_redemptions"\)\s*\.select\([^)]*\)\s*\.eq\("workspace_id", wsId\)\s*\.eq\("session_id", sessionId\)/);
    assert.match(BILLING, /\.from\("checkout_redemptions"\)\s*\.insert\(\{ \.\.\.row, workspace_id: workspaceId \}\)/);
    assert.match(BILLING, /\.from\("stripe_events"\)[\s\S]{0,200}\.eq\("resolution", "applied"\)\s*\.eq\("plan", "free"\)/);
    assert.match(BILLING, /activations: \{/);
    assert.match(BILLING, /\.from\("license_activations"\)\s*\.select\([^)]*\)\s*\.eq\("key_fingerprint", fingerprint\)/);
    assert.match(BILLING, /\.from\("license_activations"\)\s*\.insert\(\{ \.\.\.row, workspace_id: workspaceId \}\)/);
  });

  it("every refusal this file relies on is a `reason:` literal the enumerator can see", () => {
    for (const code of [
      "session_already_redeemed", "plan_revoked_since_session", "subscription_status_unknown",
      "subscription_not_live", "redemption_ledger_unavailable", "redemption_ledger_unreadable",
      "revocations_unreadable", "redemption_write_failed", "plan_write_failed_after_redemption",
      "mode_unknown", "mode_not_subscription", "currency_unknown", "currency_mismatch",
      "amount_unknown", "amount_mismatch", "price_unknown", "price_mismatch", "purchase_verified",
      "price_not_configured", "price_unreadable", "price_not_recurring",
      "legacy_key_format", "malformed_key", "invalid_signature", "key_names_another_workspace",
      "key_issued_in_future", "key_issued_before_cutoff", "license_cutoff_malformed", "key_verified",
      "license_not_configured", "license_ledger_unavailable", "license_ledger_unreadable",
      "license_already_activated", "license_write_failed", "plan_write_failed_after_activation",
    ]) {
      assert.ok(SHARED.includes(`reason: "${code}"`) || SHARED.includes(`"${code}"`), `${code} is not emitted as a literal`);
    }
  });
});
