/**
 * A BUYER DOES NOT NAME WHOSE WORKSPACE THE USER PAID FOR (audit F190).
 *
 * `client_reference_id` on a payment link is a query parameter the buyer can
 * edit. The webhook re-read the session from Stripe, found no metadata (a
 * payment link sets none), and `workspaceIdFromSession` fell through to
 * `client_reference_id` — so a stranger who put another company's workspace
 * id there and paid once had the upgrade verified and applied to THAT
 * workspace, overwriting its stripe_customer_id and stripe_subscription_id
 * with the stranger's. The stranger then cancelled; the cancellation resolved
 * by customer to the victim, the recorded subscription id now matched, and a
 * company paying for its own Pro dropped to free.
 *
 * Measured before the repair, against the real module:
 *   VICTIM DOWNGRADED while their own sub_victim is live: checkout
 *   reply=checkout_paid/true, cancel reply=no_workspace_named/customer
 *
 * The rule now: the webhook applies an upgrade only to a workspace named by
 * metadata THIS server set when it created the session (`metadata` or the
 * subscription's `metadata`, both written by `checkoutSessionBody`). A
 * session named only by `client_reference_id` is refused
 * `workspace_named_by_buyer` and recorded for an operator. And `billing
 * status` stops handing the payment link out when the API checkout is
 * configured — `create_checkout` is the door there.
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
const PRICE = { id: PRICE_ID, unit_amount: 2900, currency: "usd", recurring: { interval: "month" } };

async function signHeader(payload, ts = NOW) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${payload}`));
  return `t=${ts},v1=${[...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Workspaces, redemptions, claims and the terminal ledger, as index.ts binds them. */
function plane(workspaces) {
  const ws = new Map(workspaces.map((w) => [w.id, { ...w }]));
  const keys = new Set();
  const redemptions = [];
  const events = [];
  let session = null;
  return {
    ws, redemptions, events,
    setSession(s) { session = s; },
    input: () => ({
      loadWorkspace: async (id) => ({ data: ws.has(id) ? { ...ws.get(id) } : null, error: null }),
      updateWorkspace: async (id, patch) => {
        const row = ws.get(id);
        if (!row) return { data: null, error: null };
        Object.assign(row, patch);
        return { data: { id, plan: row.plan }, error: null };
      },
      env: LIVE_ENV,
      fetchImpl: async (url) => ({ ok: true, status: 200, json: async () => (String(url).includes("/prices/") ? PRICE : session) }),
      ledger: {
        find: async (sid, wsId) => ({ data: redemptions.find((r) => r.session_id === sid && r.workspace_id === wsId) ?? null, error: null }),
        record: async (row) => { redemptions.push({ ...row }); return { data: { id: "r" }, error: null }; },
        revokedSince: async () => ({ data: [], error: null }),
      },
      idempotency: {
        claim: async (w, k) => {
          if (keys.has(`${w}|${k}`)) return { ok: false, duplicate: true };
          keys.add(`${w}|${k}`);
          return { ok: true, duplicate: false };
        },
        release: async (w, k) => { keys.delete(`${w}|${k}`); return {}; },
      },
      // Same order as index.ts: newest redemption by this customer, then workspaces.stripe_customer_id.
      resolveByCustomer: async (cus) => {
        const r = [...redemptions].reverse().find((x) => x.stripe_customer_id === cus);
        if (r) return { data: r.workspace_id, error: null };
        const w = [...ws.values()].find((x) => x.stripe_customer_id === cus);
        return { data: w ? w.id : null, error: null };
      },
      events: {
        record: async (row) => { events.push(row); return {}; },
        find: async (id) => ({ data: events.find((e) => e.event_id === id) ?? null, error: null }),
      },
    }),
  };
}

async function deliver(p, event) {
  const rawBody = JSON.stringify(event);
  return await wh.runStripeWebhook({ rawBody, signatureHeader: await signHeader(rawBody), secret: SECRET, nowSec: NOW, ...p.input() });
}

function session(over = {}) {
  return {
    id: "cs_x", created: NOW - 120, mode: "subscription", payment_status: "paid", amount_total: 2900, currency: "usd",
    line_items: { data: [{ price: { id: PRICE_ID } }] },
    ...over,
  };
}

describe("a payment-link purchase cannot name another company's workspace", () => {
  it("a stranger's checkout + cancel does not downgrade a company paying for its own Pro", async () => {
    const p = plane([{ id: "ws-VICTIM", plan: "pro", stripe_customer_id: "cus_victim", stripe_subscription_id: "sub_victim", stripe_event_at: null }]);
    // The stranger edits ?client_reference_id=ws-VICTIM on the payment link and pays once.
    const s = session({ id: "cs_att", client_reference_id: "ws-VICTIM", metadata: {}, customer: "cus_att", subscription: { id: "sub_att", status: "active", metadata: {} } });
    p.setSession(s);
    const up = await deliver(p, { id: "evt_co_att", type: "checkout.session.completed", created: NOW - 60, data: { object: { ...s, subscription: "sub_att" } } });
    // Then cancels. A payment-link subscription carries no metadata.
    const del = await deliver(p, { id: "evt_del_att", type: "customer.subscription.deleted", created: NOW, data: { object: { id: "sub_att", status: "canceled", customer: "cus_att", metadata: {} } } });
    const v = p.ws.get("ws-VICTIM");
    assert.equal(v.plan, "pro",
      `VICTIM DOWNGRADED while their own sub_victim is live: checkout reply=${up.body.reason}/${up.body.processed}, ` +
      `cancel reply=${del.body.reason}/${del.body.resolved_by}; victim row now ${JSON.stringify(v)}`);
    assert.equal(v.stripe_customer_id, "cus_victim", "the stranger's customer id was written over theirs");
    assert.equal(v.stripe_subscription_id, "sub_victim", "the stranger's subscription id was written over theirs");
    assert.equal(up.body.processed, false);
    assert.equal(up.body.reason, "workspace_named_by_buyer");
    const refused = p.events.find((e) => e.event_id === "evt_co_att");
    assert.equal(refused?.resolution, "refused", "the refusal is recorded so an operator can see the stranger's payment");
    assert.equal(p.redemptions.length, 0);
  });

  it("CONTROL — a session this server created (metadata set) still upgrades its workspace", async () => {
    const p = plane([{ id: "ws-OWN", plan: "free", stripe_customer_id: null, stripe_subscription_id: null, stripe_event_at: null }]);
    const s = session({ id: "cs_own", client_reference_id: "ws-OWN", metadata: { workspace_id: "ws-OWN" }, customer: "cus_own", subscription: { id: "sub_own", status: "active", metadata: { workspace_id: "ws-OWN" } } });
    p.setSession(s);
    const up = await deliver(p, { id: "evt_co_own", type: "checkout.session.completed", created: NOW - 60, data: { object: { ...s, subscription: "sub_own" } } });
    assert.equal(up.body.processed, true, JSON.stringify(up.body));
    assert.equal(p.ws.get("ws-OWN").plan, "pro");
    assert.equal(p.redemptions.length, 1);
  });

  it("the subscription's own metadata is server-set too, and names the workspace", async () => {
    const p = plane([{ id: "ws-OWN", plan: "free", stripe_customer_id: null, stripe_subscription_id: null, stripe_event_at: null }]);
    const s = session({ id: "cs_sub", client_reference_id: null, metadata: {}, customer: "cus_own", subscription: { id: "sub_own", status: "active", metadata: { workspace_id: "ws-OWN" } } });
    p.setSession(s);
    const up = await deliver(p, { id: "evt_co_sub", type: "checkout.session.completed", created: NOW - 60, data: { object: { ...s, subscription: "sub_own", metadata: { workspace_id: "ws-OWN" } } } });
    assert.equal(up.body.processed, true, JSON.stringify(up.body));
    assert.equal(p.ws.get("ws-OWN").plan, "pro");
  });

  it("billing status hands out the payment link only when a payment link is the checkout", () => {
    const src = readFileSync(join(ROOT, "functions/billing/index.ts"), "utf8");
    const line = src.split("\n").find((l) => /const link = .*paymentLinkUrl\(/.test(l));
    assert.ok(line, "billing status no longer builds a payment link at all — re-read this test");
    assert.match(line, /readiness\.mode === "payment_link"/,
      `billing status hands every owner the payment link even when the API checkout is configured: ${line.trim()}`);
  });
});
