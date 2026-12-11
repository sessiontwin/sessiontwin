/**
 * A CLAIM THAT OUTLIVES A FAILED PLAN WRITE DOES NOT SEAL THE EVENT (audit F189).
 *
 * `stripe_event:<id>` is claimed on `idempotency_keys` BEFORE the plan write,
 * and released when the write fails so Stripe's retry can apply. The release
 * is a DELETE, and a DELETE can fail too. Its result was discarded, so a
 * cancellation whose plan write timed out and whose release failed left the
 * claim held. Stripe retried on the 500, the retry found the claim, answered
 * 200 `duplicate_event`, recorded the event `skipped` — and Stripe stopped
 * retrying. The plan stayed `pro` for good, and because the event was not
 * `unresolved`, `/health` did not count it. The same hole lost an upgrade
 * (the redemption row is written only after the plan moves), and an isolate
 * that died between the claim and the write left the same orphan.
 *
 * Measured before the repair, against the real module:
 *   delivery 1 → 500 plan_write_failed · claim still held
 *   delivery 2 → 200 duplicate_event · plan still pro ·
 *                stripe_events = [evt_del, skipped, duplicate_event]
 *
 * The rule now: a held claim is a redelivery only when the terminal record
 * (`stripe_events`) says an earlier delivery of that event id finished. A
 * claim with no terminal record is an orphan and the event is applied. A
 * release that fails is said in the 500 body and written to the log.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const wh = await import(pathToFileURL(join(ROOT, "functions/_shared/stripe-webhook.ts")).href);

const SECRET = "whsec_" + "unit_test_not_a_real_secret";
const NOW = 1_760_000_000;
const PRICE_ID = "price_" + "unittest0001";
const LIVE_ENV = { secretKey: "sk_" + "unit_test_not_a_real_key", priceId: PRICE_ID };
const WS = "ws-A";

async function signHeader(payload, ts = NOW) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${payload}`));
  return `t=${ts},v1=${[...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** One workspace, one idempotency table, one stripe_events ledger — across deliveries. */
function plane(plan = "pro") {
  const row = { id: WS, plan, stripe_customer_id: "cus_A", stripe_subscription_id: "sub_A", stripe_event_at: null };
  const keys = new Set();
  const events = [];
  const writes = [];
  const finds = [];
  let failUpdates = 0;
  let failReleases = 0;
  /* Stripe's API, faked. An upgrade from a customer.subscription.* event
   * re-reads the subscription (F188); nothing here may reach the network, so
   * any other URL throws. `stripeDown` makes every read fail like an outage. */
  const stripeReads = [];
  const stripe = { down: false };
  const fetchImpl = async (url) => {
    const u = String(url);
    if (!u.includes("/subscriptions/")) throw new Error(`unexpected Stripe call in this fixture: ${u}`);
    stripeReads.push(u);
    if (stripe.down) return { ok: false, status: 503, json: async () => ({ error: { message: "stripe is down" } }) };
    const id = decodeURIComponent(u.split("/subscriptions/")[1].split("?")[0]);
    return { ok: true, status: 200, json: async () => ({ id, status: "active", customer: "cus_A", items: { data: [{ price: { id: PRICE_ID } }] } }) };
  };
  return {
    row, keys, events, writes, finds, stripeReads, stripe,
    failNextUpdate() { failUpdates = 1; },
    failNextRelease() { failReleases = 1; },
    input: (over = {}) => ({
      fetchImpl,
      loadWorkspace: async () => ({ data: { ...row }, error: null }),
      updateWorkspace: async (_id, patch) => {
        if (failUpdates > 0) { failUpdates -= 1; return { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }; }
        writes.push(patch);
        Object.assign(row, patch);
        return { data: { id: WS, plan: row.plan }, error: null };
      },
      env: LIVE_ENV,
      idempotency: {
        claim: async (w, k) => {
          if (keys.has(`${w}|${k}`)) return { ok: false, duplicate: true };
          keys.add(`${w}|${k}`);
          return { ok: true, duplicate: false };
        },
        release: async (w, k) => {
          if (failReleases > 0) { failReleases -= 1; return { error: { code: "08006", message: "connection failure" } }; }
          keys.delete(`${w}|${k}`);
          return {};
        },
      },
      resolveByCustomer: async () => ({ data: null, error: null }),
      events: {
        record: async (r) => {
          if (events.some((e) => e.event_id === r.event_id)) return { error: { code: "23505", message: "dup" } };
          events.push(r);
          return {};
        },
        find: async (eventId, workspaceId) => {
          finds.push([eventId, workspaceId]);
          return { data: events.find((e) => e.event_id === eventId && e.workspace_id === workspaceId) ?? null, error: null };
        },
      },
      ...over,
    }),
  };
}

const deleted = () => ({
  id: "evt_del2", type: "customer.subscription.deleted", created: NOW,
  data: { object: { id: "sub_A", status: "canceled", customer: "cus_A", metadata: { workspace_id: WS } } },
});

const updated = () => ({
  id: "evt_upd2", type: "customer.subscription.updated", created: NOW,
  data: { object: { id: "sub_A", status: "active", customer: "cus_A", metadata: { workspace_id: WS }, items: { data: [{ price: { id: PRICE_ID } }] } } },
});

async function deliver(p, event, over) {
  const rawBody = JSON.stringify(event);
  return await wh.runStripeWebhook({ rawBody, signatureHeader: await signHeader(rawBody), secret: SECRET, nowSec: NOW, ...p.input(over) });
}

describe("a failed plan write whose release also fails does not seal the event", () => {
  it("the cancellation is applied on Stripe's retry, and the failed release is said", async () => {
    const p = plane();
    p.failNextUpdate();
    p.failNextRelease();
    const first = await deliver(p, deleted());
    assert.equal(first.status, 500, JSON.stringify(first.body));
    assert.equal(first.body.reason, "plan_write_failed");

    // Stripe retries on the 500. The database is healthy again.
    const retry = await deliver(p, deleted());
    assert.equal(p.row.plan, "free",
      `LOST FOR GOOD: retry answered ${retry.status} reason=${retry.body.reason}; plan still ${p.row.plan}; ` +
      `stripe_events=${JSON.stringify(p.events.map((e) => [e.event_id, e.resolution, e.reason]))}`);
    assert.equal(retry.status, 200);
    assert.equal(retry.body.processed, true);
    assert.deepEqual(p.events.map((e) => [e.event_id, e.resolution]), [["evt_del2", "applied"]]);
    assert.equal(first.body.claim_released, false,
      `a release that failed was reported as nothing: ${JSON.stringify(first.body)}`);
    assert.doesNotMatch(JSON.stringify(first.body), /connection failure|statement timeout/,
      "the database's own sentence reached the body Stripe's dashboard shows");
  });

  it("a released claim says so", async () => {
    const p = plane();
    p.failNextUpdate();
    const first = await deliver(p, deleted());
    assert.equal(first.status, 500);
    assert.equal(first.body.claim_released, true);
    assert.equal(p.keys.size, 0);
  });

  it("CONTROL — an event that finished is still a duplicate: no second write", async () => {
    /* Rule 11: a handler that ignored the claim altogether would pass the
     * test above. A redelivery of an event with a terminal record must still
     * be refused as duplicate_event and must not write. */
    const p = plane("free");
    const first = await deliver(p, updated());
    assert.equal(first.body.processed, true, JSON.stringify(first.body));
    assert.equal(p.row.plan, "pro");
    assert.equal(p.writes.length, 1);
    assert.equal(p.stripeReads.length, 1, "the first delivery of a late 'active' did not re-read Stripe (F188)");
    /* A finished event is answered from our own ledger BEFORE anything is
     * asked of Stripe again — so an outage now cannot turn it into a 500. */
    p.stripe.down = true;
    const again = await deliver(p, updated());
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.reason, "duplicate_event");
    assert.equal(p.stripeReads.length, 1, "a finished event re-read Stripe before it was called a duplicate");
    assert.equal(again.body.processed, false);
    assert.equal(p.writes.length, 1, "a finished event was applied a second time");
    assert.deepEqual(p.finds, [["evt_upd2", WS]],
      "the terminal record was not read in the workspace that holds the claim");
  });

  it("the claim is taken before the upgrade is verified, and given back when verification stops", async () => {
    /* The claim now precedes the Stripe re-read, so a finished event is a
     * duplicate without asking Stripe. It must still be held ONLY by an event
     * that reached the plan write: a re-read that fails is a 500 Stripe
     * retries, and that retry must be a fresh delivery, not an orphan. */
    const p = plane("free");
    p.stripe.down = true;
    const failed = await deliver(p, updated());
    assert.equal(failed.status, 500, JSON.stringify(failed.body));
    assert.equal(failed.body.reason, "subscription_reread_failed");
    assert.equal(p.keys.size, 0, "a verification that failed kept the event's claim");
    assert.equal(p.writes.length, 0);

    p.stripe.down = false;
    const retry = await deliver(p, updated());
    assert.equal(retry.body.processed, true, JSON.stringify(retry.body));
    assert.deepEqual(p.finds, [], "Stripe's retry after a released claim was read as a held one");
    assert.equal(p.row.plan, "pro");
  });

  it("a terminal ledger that cannot be read is a 500 Stripe retries, not a guess", async () => {
    const p = plane();
    p.keys.add(`${WS}|stripe_event:evt_del2`);
    const out = await deliver(p, deleted(), {
      events: { record: async () => ({}), find: async () => ({ data: null, error: { message: "timeout" } }) },
    });
    assert.equal(out.status, 500, JSON.stringify(out.body));
    assert.equal(out.body.reason, "event_ledger_unreadable");
    assert.equal(p.writes.length, 0);
  });

  it("the live binding reads the terminal record by event id, inside the claim's workspace", () => {
    const src = readFileSync(join(ROOT, "functions/stripe-webhook/index.ts"), "utf8");
    const events = src.slice(src.indexOf("events: {"));
    assert.match(events, /find:\s*async\s*\(eventId[^)]*\)\s*=>\s*\{[\s\S]*?from\("stripe_events"\)[\s\S]*?\.eq\("event_id",\s*eventId\)/,
      "stripe-webhook/index.ts does not bind events.find, so a held claim can never be told apart from a finished event");
    /* The first binding read stripe_events by event id alone, and the
     * cross-workspace isolation scan went red on it (review of F189). The
     * read is a tenant read like every other and carries its own predicate. */
    const find = events.slice(events.indexOf("find:"), events.indexOf("maybeSingle", events.indexOf("find:")));
    assert.match(find, /\.eq\("workspace_id",\s*workspaceId\)/,
      "events.find reads stripe_events with no workspace_id predicate");
  });
});
