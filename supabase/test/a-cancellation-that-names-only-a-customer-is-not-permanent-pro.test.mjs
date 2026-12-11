/**
 * A CANCELLATION THAT NAMES ONLY A CUSTOMER IS NOT PERMANENT PRO.
 *
 * DECISIONS-2026-09-06 #6, the push half, executed against the real
 * `_shared/stripe-webhook.ts` with every dependency injected:
 *
 *   hole 4  `workspaceIdFromSubscription` read only `metadata.workspace_id`,
 *           which the payment-link path never sets, so every payment-link
 *           customer's `customer.subscription.deleted` resolved to no
 *           workspace and was discarded — permanent Pro after one payment.
 *           Now: customer → the workspace that redeemed a session with that
 *           customer, then metadata; a deletion that resolves to nothing is
 *           RECORDED as unresolved (workspace_id NULL = UNKNOWN) and counted
 *           on /health, never dropped.
 *   hole 3  the push path accepted a signed 50-cent one-time charge as a
 *           subscription. Now a checkout.session.completed is re-read from
 *           Stripe's API and verified — mode, currency, amount, price against
 *           STRIPE_PRICE_ID, subscription live — before the same redemption
 *           ledger the pull path writes; a subscription upgrade event must
 *           carry the configured Price.
 *   plus    event-id idempotency on `idempotency_keys`, claimed BEFORE the
 *           plan write and released when the write fails.
 *
 * Every refusal is asserted by name. No network, no clock, no database.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const wh = await import(pathToFileURL(join(ROOT, "functions/_shared/stripe-webhook.ts")).href);
const FN_SRC = read("functions/stripe-webhook/index.ts");
const SHARED_SRC = read("functions/_shared/stripe-webhook.ts");

const SECRET = "whsec_" + "unit_test_not_a_real_secret";
const NOW = 1_760_000_000;
const PRICE_ID = "price_" + "unittest0001";
const LIVE_ENV = { secretKey: "sk_" + "unit_test_not_a_real_key", priceId: PRICE_ID };
const PRICE = { id: PRICE_ID, unit_amount: 2900, currency: "usd", recurring: { interval: "month" } };
const WS = "ws-42";

async function signHeader(payload, ts = NOW) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${payload}`));
  return `t=${ts},v1=${[...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function loader(row) {
  const calls = [];
  const fn = async (id) => { calls.push(id); return typeof row === "function" ? row(id) : { data: row ?? null, error: null }; };
  fn.calls = calls;
  return fn;
}
function updater(results = [{ data: { id: WS, plan: "pro" }, error: null }]) {
  const writes = [];
  const queue = [...results];
  const fn = async (workspaceId, patch) => { writes.push({ workspaceId, patch }); return queue.length > 1 ? queue.shift() : queue[0]; };
  fn.writes = writes;
  return fn;
}
function refusingUpdater() {
  const fn = async (id, patch) => { throw new Error(`no plan may be written: ${id} ${JSON.stringify(patch)}`); };
  fn.writes = [];
  return fn;
}

function apiSession(over = {}) {
  return {
    id: "cs_test_session", created: NOW, mode: "subscription", payment_status: "paid",
    amount_total: 2900, currency: "usd", client_reference_id: WS, metadata: { workspace_id: WS },
    customer: "cus_test", subscription: { id: "sub_live", status: "active" },
    line_items: { data: [{ price: { id: PRICE_ID } }] },
    ...over,
  };
}
function stripeApi(session = apiSession(), price = PRICE) {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    if (session instanceof Error) throw session;
    const u = String(url);
    // A subscription upgrade re-reads the subscription (F188): Stripe's record
    // of it is live on the configured Price unless a case says otherwise.
    const body = u.includes("/prices/")
      ? price
      : u.includes("/subscriptions/")
        ? { id: decodeURIComponent(u.split("/subscriptions/")[1].split("?")[0]), status: "active", customer: "cus_test", items: { data: [{ price: { id: PRICE_ID } }] } }
        : session;
    return { ok: true, status: 200, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}
function ledger({ existing = null, revoked = [], recordError = null, findError = null } = {}) {
  const rows = [];
  return {
    rows,
    find: async (sid, ws) => (findError ? { data: null, error: findError } : { data: existing ?? rows.find((r) => r.session_id === sid && r.workspace_id === ws) ?? null, error: null }),
    record: async (row) => { if (recordError) return { data: null, error: recordError }; rows.push(row); return { data: { id: "red" }, error: null }; },
    revokedSince: async () => ({ data: revoked, error: null }),
  };
}
function idempotency({ claimed = [], claimError = null } = {}) {
  const keys = new Set(claimed);
  const released = [];
  const claims = [];
  return {
    keys, released, claims,
    claim: async (ws, key) => {
      claims.push(`${ws}|${key}`);
      if (claimError) return { ok: false, duplicate: false, error: claimError };
      if (keys.has(`${ws}|${key}`)) return { ok: false, duplicate: true };
      keys.add(`${ws}|${key}`);
      return { ok: true, duplicate: false };
    },
    release: async (ws, key) => { released.push(`${ws}|${key}`); keys.delete(`${ws}|${key}`); return {}; },
  };
}
function events() {
  const rows = [];
  return { rows, record: async (row) => { rows.push(row); return {}; } };
}

/** A payment-link customer: a subscription with NO metadata. */
function deletedEvent(over = {}) {
  return { id: "evt_del", type: "customer.subscription.deleted", created: NOW, data: { object: { id: "sub_live", status: "canceled", customer: "cus_link", metadata: {}, ...over } } };
}
function updatedEvent(over = {}) {
  return { id: "evt_upd", type: "customer.subscription.updated", created: NOW, data: { object: { id: "sub_live", status: "active", customer: "cus_test", metadata: { workspace_id: WS }, items: { data: [{ price: { id: PRICE_ID } }] }, ...over } } };
}
function checkoutEvent(over = {}) {
  return { id: "evt_checkout", type: "checkout.session.completed", created: NOW, data: { object: { id: "cs_test_session", payment_status: "paid", client_reference_id: WS, metadata: { workspace_id: WS }, customer: "cus_test", subscription: "sub_live", mode: "subscription", amount_total: 2900, currency: "usd", ...over } } };
}
const PRO_WS = { id: WS, plan: "pro", stripe_subscription_id: "sub_live", stripe_event_at: null };

async function deliver(event, opts = {}) {
  const rawBody = JSON.stringify(event);
  return await wh.runStripeWebhook({
    rawBody,
    signatureHeader: await signHeader(rawBody),
    secret: SECRET,
    nowSec: NOW,
    loadWorkspace: opts.loadWorkspace ?? loader(PRO_WS),
    updateWorkspace: opts.updateWorkspace ?? updater(),
    env: "env" in opts ? opts.env : LIVE_ENV,
    fetchImpl: opts.fetchImpl ?? stripeApi(),
    ledger: "ledger" in opts ? opts.ledger : ledger(),
    idempotency: "idempotency" in opts ? opts.idempotency : idempotency(),
    resolveByCustomer: "resolveByCustomer" in opts ? opts.resolveByCustomer : async () => ({ data: null, error: null }),
    events: "events" in opts ? opts.events : events(),
  });
}

// ── hole 4 ──────────────────────────────────────────────────────────────────

describe("hole 4: a deletion naming only a customer finds the workspace that paid", () => {
  it("the payment-link cancellation downgrades the workspace that redeemed a session with that customer", async () => {
    const update = updater([{ data: { id: WS, plan: "free" }, error: null }]);
    const ev = events();
    const asked = [];
    const out = await deliver(deletedEvent(), {
      resolveByCustomer: async (cus) => { asked.push(cus); return { data: cus === "cus_link" ? WS : null, error: null }; },
      updateWorkspace: update,
      events: ev,
    });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.processed, true);
    assert.equal(out.body.plan, "free");
    assert.equal(out.body.workspace_id, WS);
    assert.equal(out.body.resolved_by, "customer");
    assert.deepEqual(asked, ["cus_link"]);
    assert.equal(update.writes[0].workspaceId, WS);
    assert.equal(update.writes[0].patch.plan, "free");
    assert.equal(ev.rows.length, 1);
    assert.equal(ev.rows[0].resolution, "applied");
    assert.equal(ev.rows[0].workspace_id, WS);
    assert.equal(ev.rows[0].plan, "free");
  });

  it("the customer is asked FIRST; metadata is the fallback, and it still works", async () => {
    const update = updater([{ data: { id: WS, plan: "free" }, error: null }]);
    const withMeta = await deliver(deletedEvent({ metadata: { workspace_id: WS } }), {
      resolveByCustomer: async () => ({ data: WS, error: null }),
      updateWorkspace: update,
    });
    assert.equal(withMeta.body.resolved_by, "customer");
    const metaOnly = await deliver(deletedEvent({ metadata: { workspace_id: WS } }), { updateWorkspace: updater([{ data: { id: WS, plan: "free" }, error: null }]) });
    assert.equal(metaOnly.status, 200);
    assert.equal(metaOnly.body.processed, true);
    assert.equal(metaOnly.body.resolved_by, "metadata");
  });

  it("a deletion that resolves to nothing is recorded UNRESOLVED — never dropped, never a workspace", async () => {
    const ev = events();
    const out = await deliver(deletedEvent(), { updateWorkspace: refusingUpdater(), loadWorkspace: loader(() => { throw new Error("must not load"); }), events: ev });
    assert.equal(out.status, 200, "Stripe must stop retrying what no retry can fix");
    assert.equal(out.body.processed, false);
    assert.equal(out.body.reason, "no_workspace_named");
    assert.equal(out.body.unresolved, true);
    assert.equal(out.body.event_recorded, true);
    assert.equal(ev.rows.length, 1);
    assert.equal(ev.rows[0].resolution, "unresolved");
    assert.equal(ev.rows[0].workspace_id, null, "NULL is UNKNOWN");
    assert.equal(ev.rows[0].plan, "free", "what the event implied is kept even though nobody could be found");
    assert.equal(ev.rows[0].stripe_customer_id, "cus_link");
    assert.equal(ev.rows[0].event_id, "evt_del");
    // The effect itself no longer zeroes the plan on a missing workspace.
    assert.equal(wh.decideWebhookEffect(deletedEvent()).plan, "free");
  });

  it("a paid checkout nobody can attribute is recorded unresolved too — money arrived, company unknown", async () => {
    const ev = events();
    const out = await deliver(checkoutEvent({ metadata: {}, client_reference_id: null }), { updateWorkspace: refusingUpdater(), events: ev });
    assert.equal(out.body.reason, "no_workspace_named");
    assert.equal(ev.rows[0].resolution, "unresolved");
    assert.equal(ev.rows[0].plan, "pro");
  });

  it("a customer lookup that FAILS is 500 so Stripe retries — not unresolved, not applied", async () => {
    const ev = events();
    const out = await deliver(deletedEvent(), { resolveByCustomer: async () => ({ data: null, error: { message: "timeout" } }), updateWorkspace: refusingUpdater(), events: ev });
    assert.equal(out.status, 500);
    assert.equal(out.body.reason, "customer_lookup_failed");
    assert.equal(ev.rows.length, 0);
  });

  it("two of our own records disagreeing is refused by name, and both ids are in the answer", async () => {
    const ev = events();
    const out = await deliver(deletedEvent({ metadata: { workspace_id: "ws-meta" } }), {
      resolveByCustomer: async () => ({ data: "ws-ledger", error: null }),
      updateWorkspace: refusingUpdater(),
      events: ev,
    });
    assert.equal(out.status, 200);
    assert.equal(out.body.reason, "workspace_conflict");
    assert.equal(out.body.by_customer, "ws-ledger");
    assert.equal(out.body.by_metadata, "ws-meta");
    assert.equal(ev.rows[0].resolution, "refused");
  });

  it("a checkout session's own workspace is authoritative; the customer is not consulted for it", async () => {
    const asked = [];
    const out = await deliver(checkoutEvent(), { loadWorkspace: loader({ id: WS, plan: "free" }), resolveByCustomer: async (c) => { asked.push(c); return { data: "ws-other", error: null }; } });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.processed, true);
    assert.equal(out.body.resolved_by, "session");
    assert.deepEqual(asked, []);
  });
});

// ── hole 3, push path ───────────────────────────────────────────────────────

describe("hole 3: an upgrade from a webhook is verified against Stripe's own record", () => {
  it("the paid session is re-read from Stripe's API with both expansions, verified, and recorded once", async () => {
    const fetchImpl = stripeApi();
    const led = ledger();
    const ev = events();
    const out = await deliver(checkoutEvent(), { loadWorkspace: loader({ id: WS, plan: "free" }), fetchImpl, ledger: led, events: ev });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.processed, true);
    assert.equal(out.body.reason, "checkout_paid");
    assert.deepEqual(out.body.verified_purchase, { amount_total: 2900, currency: "usd", mode: "subscription", price_id: PRICE_ID });
    assert.ok(fetchImpl.calls.some((u) => u.includes("/checkout/sessions/cs_test_session") && u.includes("expand[]=subscription") && u.includes("expand[]=line_items")));
    assert.ok(fetchImpl.calls.some((u) => u.includes(`/prices/${PRICE_ID}`)));
    assert.equal(led.rows.length, 1);
    assert.equal(led.rows[0].source, "stripe_webhook");
    assert.equal(led.rows[0].stripe_customer_id, "cus_test");
    assert.equal(ev.rows[0].resolution, "applied");
  });

  it("the signed 50-cent one-time charge is refused even though the body says paid and names the workspace", async () => {
    // The BODY claims a subscription; Stripe's API says a 50-cent payment.
    const fiftyCents = apiSession({ mode: "payment", amount_total: 50, line_items: { data: [{ price: { id: "price_" + "fiftycents" } }] } });
    const led = ledger();
    const ev = events();
    const out = await deliver(checkoutEvent(), { loadWorkspace: loader({ id: WS, plan: "free" }), fetchImpl: stripeApi(fiftyCents), ledger: led, updateWorkspace: refusingUpdater(), events: ev });
    assert.equal(out.status, 200);
    assert.equal(out.body.processed, false);
    assert.equal(out.body.reason, "mode_not_subscription");
    assert.deepEqual(out.body.observed, { amount_total: 50, currency: "usd", mode: "payment", price_id: "price_" + "fiftycents" });
    assert.equal(led.rows.length, 0);
    assert.equal(ev.rows[0].resolution, "refused");
    assert.equal(ev.rows[0].reason, "mode_not_subscription");
  });

  it("each field refuses by its own name, and absence is UNKNOWN", async () => {
    for (const [over, reason] of [
      [{ currency: "eur" }, "currency_mismatch"],
      [{ amount_total: 2800 }, "amount_mismatch"],
      [{ amount_total: undefined }, "amount_unknown"],
      [{ line_items: { data: [{ price: { id: "price_" + "other" } }] } }, "price_mismatch"],
      [{ line_items: undefined }, "price_unknown"],
      [{ subscription: "sub_live" }, "subscription_status_unknown"],
      [{ subscription: { id: "sub_live", status: "canceled" } }, "subscription_not_live"],
      [{ payment_status: "unpaid" }, "session_not_paid"],
      [{ metadata: { workspace_id: "ws-other" }, client_reference_id: "ws-other" }, "session_workspace_mismatch"],
    ]) {
      const out = await deliver(checkoutEvent(), { loadWorkspace: loader({ id: WS, plan: "free" }), fetchImpl: stripeApi(apiSession(over)), updateWorkspace: refusingUpdater() });
      assert.equal(out.status, 200, reason);
      assert.equal(out.body.reason, reason);
      assert.equal(out.body.processed, false);
    }
  });

  it("without STRIPE_SECRET_KEY or STRIPE_PRICE_ID nothing can be verified, and UNKNOWN refuses by name", async () => {
    const noKey = await deliver(checkoutEvent(), { env: { priceId: PRICE_ID }, loadWorkspace: loader({ id: WS, plan: "free" }), updateWorkspace: refusingUpdater() });
    assert.equal(noKey.body.reason, "purchase_unverifiable");
    const noPrice = await deliver(checkoutEvent(), { env: { secretKey: LIVE_ENV.secretKey }, loadWorkspace: loader({ id: WS, plan: "free" }), updateWorkspace: refusingUpdater() });
    assert.equal(noPrice.body.reason, "price_not_configured");
    const none = await deliver(checkoutEvent(), { env: undefined, loadWorkspace: loader({ id: WS, plan: "free" }), updateWorkspace: refusingUpdater() });
    assert.equal(none.body.reason, "price_not_configured");
    // A DOWNGRADE needs no verification and still applies on such a deployment.
    const down = await deliver(deletedEvent({ metadata: { workspace_id: WS } }), { env: undefined, updateWorkspace: updater([{ data: { id: WS, plan: "free" }, error: null }]) });
    assert.equal(down.body.processed, true);
  });

  it("Stripe's API being down is 500 so the delivery is retried, not refused", async () => {
    const out = await deliver(checkoutEvent(), { loadWorkspace: loader({ id: WS, plan: "free" }), fetchImpl: stripeApi(new Error("ECONNRESET")), updateWorkspace: refusingUpdater() });
    assert.equal(out.status, 500);
    assert.equal(out.body.reason, "session_reread_failed");
    const priceDown = async (url) => (String(url).includes("/prices/") ? { ok: false, status: 500, json: async () => ({ error: { message: "down" } }) } : stripeApi()(url));
    const p = await deliver(checkoutEvent(), { loadWorkspace: loader({ id: WS, plan: "free" }), fetchImpl: priceDown, updateWorkspace: refusingUpdater() });
    assert.equal(p.status, 500);
    assert.equal(p.body.reason, "price_unreadable");
  });

  it("the redemption ledger is shared with the pull path: already redeemed is skipped, revoked is refused, missing is 500", async () => {
    const already = await deliver(checkoutEvent(), { loadWorkspace: loader({ id: WS, plan: "pro" }), ledger: ledger({ existing: { id: "red-1" } }), updateWorkspace: refusingUpdater() });
    assert.equal(already.status, 200);
    assert.equal(already.body.reason, "session_already_redeemed");
    assert.equal(already.body.processed, false);

    const revoked = await deliver(checkoutEvent(), { loadWorkspace: loader({ id: WS, plan: "free" }), ledger: ledger({ revoked: [{ event_id: "evt_d", event_type: "customer.subscription.deleted", event_created_at: "2026-09-10T00:00:00.000Z" }] }), updateWorkspace: refusingUpdater() });
    assert.equal(revoked.body.reason, "plan_revoked_since_session");
    assert.equal(revoked.body.revoked_by.event_id, "evt_d");

    /* RE-ANCHORED 2026-09-17. These two drove the ledger WRITE, and the write
     * moved: it happens after the plan patch now, because writing it first let
     * one transient database error strand a paying customer on `free` for ever
     * (stripe-webhook.test.mjs §13 reproduces that). So a write failure can no
     * longer refuse the delivery — the plan has already moved, and answering
     * 500 would tell Stripe to retry a delivery that APPLIED. What each error
     * means moved with it, and both are still asserted, by name:
     *   23505  → another delivery or the pull path recorded this session first;
     *            the plan is what was paid for, so the response says so.
     *   42501  → the plan moved and the ledger did not take the row. NOT a
     *            failure of the delivery, and NOT silence: NOT_RECORDED with
     *            the database's own message.
     * The pre-write skip on an EXISTING row is unchanged and is asserted by
     * `already` above — that is the guard that stops a second redemption. */
    const raced = await deliver(checkoutEvent(), { loadWorkspace: loader({ id: WS, plan: "free" }), ledger: ledger({ recordError: { code: "23505", message: "duplicate key" } }) });
    assert.equal(raced.status, 200, JSON.stringify(raced.body));
    assert.equal(raced.body.plan, "pro");
    assert.equal(raced.body.redemption_recorded, "already_recorded_by_another_path");

    const none = await deliver(checkoutEvent(), { loadWorkspace: loader({ id: WS, plan: "free" }), ledger: undefined, updateWorkspace: refusingUpdater() });
    assert.equal(none.status, 500);
    assert.equal(none.body.reason, "redemption_ledger_unavailable");
    const unreadable = await deliver(checkoutEvent(), { loadWorkspace: loader({ id: WS, plan: "free" }), ledger: ledger({ findError: { message: "relation missing" } }), updateWorkspace: refusingUpdater() });
    assert.equal(unreadable.status, 500);
    assert.equal(unreadable.body.reason, "redemption_ledger_unreadable");
    /* RE-ANCHORED 2026-09-28 (a-server-failure-names-no-table-in-any-handler):
     * the database's own message moved from the response body to the function
     * log, so the "not dropped" assertion reads it where it now goes, and the
     * body is held to carry none of it. */
    const wfLogged = [];
    const realConsoleError = console.error;
    console.error = (...a) => { wfLogged.push(a.map(String).join(" ")); };
    let wf;
    try {
      wf = await deliver(checkoutEvent(), { loadWorkspace: loader({ id: WS, plan: "free" }), ledger: ledger({ recordError: { code: "42501", message: "denied" } }) });
    } finally {
      console.error = realConsoleError;
    }
    assert.equal(wf.status, 200, JSON.stringify(wf.body));
    assert.equal(wf.body.plan, "pro", "the plan write is what decides this delivery, and it succeeded");
    assert.match(String(wf.body.redemption_recorded), /^NOT_RECORDED: /,
      "a ledger write that failed after the plan moved was reported as if it had been recorded");
    assert.ok(wfLogged.some((l) => /denied/.test(l)), "the database's own message is dropped");
    assert.doesNotMatch(String(wf.body.redemption_recorded), /denied/, "the database's own message reached the response body");
  });

  it("a subscription upgrade event must carry the configured Price", async () => {
    const ok = await deliver(updatedEvent(), { loadWorkspace: loader({ id: WS, plan: "free" }) });
    assert.equal(ok.body.processed, true, JSON.stringify(ok.body));
    assert.deepEqual(ok.body.verified_purchase, { price_id: PRICE_ID });

    const other = await deliver(updatedEvent({ items: { data: [{ price: { id: "price_" + "other" } }] } }), { loadWorkspace: loader({ id: WS, plan: "free" }), updateWorkspace: refusingUpdater() });
    assert.equal(other.body.reason, "price_mismatch");
    assert.equal(other.body.processed, false);

    const none = await deliver(updatedEvent({ items: undefined }), { loadWorkspace: loader({ id: WS, plan: "free" }), updateWorkspace: refusingUpdater() });
    assert.equal(none.body.reason, "price_unknown");

    // The legacy `plan` field is read when `items` is absent.
    assert.equal(wh.priceIdFromSubscription({ plan: { id: "price_x" } }), "price_x");
    assert.equal(wh.priceIdFromSubscription({ items: { data: [{ price: "price_s" }] } }), "price_s");
    assert.equal(wh.priceIdFromSubscription({}), null);
  });
});

// ── once per event id ───────────────────────────────────────────────────────

describe("an event id is applied once, and the claim is made before the write", () => {
  it("the claim is recorded BEFORE the plan write, on the workspace the event resolved to", async () => {
    const idem = idempotency();
    const update = updater([{ data: { id: WS, plan: "free" }, error: null }]);
    const out = await deliver(deletedEvent({ metadata: { workspace_id: WS } }), { idempotency: idem, updateWorkspace: update });
    assert.equal(out.body.processed, true);
    assert.deepEqual(idem.claims, [`${WS}|stripe_event:evt_del`]);
    assert.equal(wh.eventIdempotencyKey("evt_x"), "stripe_event:evt_x");
    assert.deepEqual(idem.released, []);
  });

  it("a redelivery is duplicate_event: no second write, recorded as skipped", async () => {
    const idem = idempotency();
    const ev = events();
    const first = await deliver(deletedEvent({ metadata: { workspace_id: WS } }), { idempotency: idem, updateWorkspace: updater([{ data: { id: WS, plan: "free" }, error: null }]) });
    assert.equal(first.body.processed, true);
    const second = await deliver(deletedEvent({ metadata: { workspace_id: WS } }), { idempotency: idem, updateWorkspace: refusingUpdater(), events: ev });
    assert.equal(second.status, 200);
    assert.equal(second.body.processed, false);
    assert.equal(second.body.reason, "duplicate_event");
    assert.equal(ev.rows[0].resolution, "skipped");
  });

  it("a failed plan write releases the claim so Stripe's retry can apply", async () => {
    const idem = idempotency();
    const out = await deliver(deletedEvent({ metadata: { workspace_id: WS } }), { idempotency: idem, updateWorkspace: updater([{ error: { code: "42501", message: "denied" } }]) });
    assert.equal(out.status, 500);
    assert.equal(out.body.reason, "plan_write_failed");
    assert.deepEqual(idem.released, [`${WS}|stripe_event:evt_del`]);
    assert.equal(idem.keys.size, 0);
    const retry = await deliver(deletedEvent({ metadata: { workspace_id: WS } }), { idempotency: idem, updateWorkspace: updater([{ data: { id: WS, plan: "free" }, error: null }]) });
    assert.equal(retry.body.processed, true);
  });

  it("no store, a failing claim, or an event with no id: each refuses by name and writes nothing", async () => {
    const none = await deliver(deletedEvent({ metadata: { workspace_id: WS } }), { idempotency: undefined, updateWorkspace: refusingUpdater() });
    assert.equal(none.status, 500);
    assert.equal(none.body.reason, "idempotency_store_unavailable");
    const failing = await deliver(deletedEvent({ metadata: { workspace_id: WS } }), { idempotency: idempotency({ claimError: { message: "timeout" } }), updateWorkspace: refusingUpdater() });
    assert.equal(failing.status, 500);
    assert.equal(failing.body.reason, "idempotency_claim_failed");
    const noId = await deliver({ ...deletedEvent({ metadata: { workspace_id: WS } }), id: undefined }, { updateWorkspace: refusingUpdater() });
    assert.equal(noId.status, 400);
    assert.equal(noId.body.reason, "event_id_missing");
  });

  it("the terminal record is written for every decision, and a record that could not land is said", async () => {
    const ev = events();
    await deliver(deletedEvent({ metadata: { workspace_id: WS } }), { loadWorkspace: loader({ id: WS, plan: "free" }), events: ev });
    assert.equal(ev.rows[0].resolution, "skipped");
    assert.equal(ev.rows[0].reason, "plan_not_pro");
    const failingEvents = { record: async () => ({ error: { message: "relation missing" } }) };
    const out = await deliver(deletedEvent({ metadata: { workspace_id: WS } }), { events: failingEvents, updateWorkspace: updater([{ data: { id: WS, plan: "free" }, error: null }]) });
    assert.equal(out.body.processed, true, "the plan moved; the audit row is reported, not load-bearing");
    assert.equal(out.body.event_recorded, false);
    const dupRow = { record: async () => ({ error: { code: "23505", message: "duplicate key" } }) };
    const again = await deliver(deletedEvent({ metadata: { workspace_id: WS } }), { events: dupRow, updateWorkspace: updater([{ data: { id: WS, plan: "free" }, error: null }]) });
    assert.equal(again.body.event_recorded, true, "the first record stands; 23505 is fine");
  });
});

// ── the wiring, by source ───────────────────────────────────────────────────

describe("the handler binds every ledger the module needs (source shape — weaker than the executed cases above)", () => {
  it("reads the Stripe env at call time and binds ledger, idempotency, resolver and events", () => {
    assert.match(FN_SRC, /env: readStripeEnv\(\)/);
    assert.match(FN_SRC, /ledger: \{/);
    assert.match(FN_SRC, /idempotency: \{/);
    assert.match(FN_SRC, /resolveByCustomer: async \(customerId: string\)/);
    assert.match(FN_SRC, /events: \{/);
    assert.match(FN_SRC, /\.from\("idempotency_keys"\)\.insert\(\{ workspace_id: workspaceId, key \}\)/);
    assert.match(FN_SRC, /\.from\("idempotency_keys"\)\.delete\(\)\.eq\("workspace_id", workspaceId\)\.eq\("key", key\)/);
    assert.match(FN_SRC, /\.from\("checkout_redemptions"\)\s*\.select\("workspace_id"\)\s*\.eq\("stripe_customer_id", customerId\)/);
    assert.match(FN_SRC, /\.from\("workspaces"\)\s*\.select\("id"\)\s*\.eq\("stripe_customer_id", customerId\)/);
    assert.match(FN_SRC, /\.from\("stripe_events"\)\.insert\(\{ \.\.\.row, workspace_id: row\.workspace_id \}\)/);
    // The secret key's VALUE is never in source and never echoed.
    assert.doesNotMatch(FN_SRC, /sk_live|sk_test|whsec_[A-Za-z0-9]/);
  });

  it("the module's header no longer claims there is no replay ledger", () => {
    assert.doesNotMatch(SHARED_SRC, /There is also no replay LEDGER/);
    assert.match(SHARED_SRC, /THERE IS A REPLAY LEDGER/);
  });

  it("every refusal this file relies on is a literal the enumerator can see", () => {
    for (const code of [
      "customer_lookup_failed", "workspace_conflict", "no_workspace_named", "purchase_unverifiable",
      "session_id_missing", "session_reread_failed", "session_workspace_mismatch", "session_not_paid",
      "event_id_missing", "idempotency_store_unavailable", "idempotency_claim_failed", "duplicate_event",
      "price_unknown", "price_mismatch", "price_not_configured", "plan_write_failed",
    ]) {
      assert.ok(SHARED_SRC.includes(`"${code}"`), `${code} is not emitted as a literal`);
    }
  });
});
