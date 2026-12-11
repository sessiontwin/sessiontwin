/**
 * AN APPLIED EVENT IS NOT CALLED UNATTRIBUTABLE (audit F193).
 *
 * `decideWebhookEffect` fixes the reason from the event's own metadata,
 * before the customer lookup runs. A payment-link `subscription.deleted` or
 * `invoice.payment_failed` carries no metadata, so its reason was
 * `no_workspace_named` — and it stayed that word after the lookup found the
 * workspace (resolved_by=customer) and the plan moved to free. The 200 body
 * said so, and so did the append-only `stripe_events` row, which
 * money_ledger_guard will never let anyone correct: every successful
 * payment-link downgrade was filed under the word for an event nobody could
 * attribute.
 *
 * Measured before the repair, against the real module:
 *   applied cancellation → reason=no_workspace_named, resolved_by=customer,
 *   stripe_events = [applied, no_workspace_named]
 *
 * The rule now: `no_workspace_named` is kept for the event that stays
 * unresolved. An event the lookup attributed carries the reason it would
 * have carried had it named the workspace itself.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const wh = await import(pathToFileURL(join(ROOT, "functions/_shared/stripe-webhook.ts")).href);

const SECRET = "whsec_" + "unit_test_not_a_real_secret";
const NOW = 1_760_000_000;
const WS = "ws-42";

async function signHeader(payload, ts = NOW) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${payload}`));
  return `t=${ts},v1=${[...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

async function deliver(event, { found = WS } = {}) {
  const rows = [];
  const rawBody = JSON.stringify(event);
  const out = await wh.runStripeWebhook({
    rawBody,
    signatureHeader: await signHeader(rawBody),
    secret: SECRET,
    nowSec: NOW,
    loadWorkspace: async () => ({ data: { id: WS, plan: "pro", stripe_subscription_id: "sub_link", stripe_event_at: null }, error: null }),
    updateWorkspace: async () => ({ data: { id: WS, plan: "free" }, error: null }),
    env: {},
    idempotency: { claim: async () => ({ ok: true, duplicate: false }), release: async () => ({}) },
    resolveByCustomer: async () => ({ data: found, error: null }),
    events: { record: async (row) => { rows.push(row); return {}; }, find: async () => ({ data: null, error: null }) },
  });
  return { out, rows };
}

/** Payment-link shapes: a customer, no metadata anywhere. */
const deleted = { id: "evt_del_link", type: "customer.subscription.deleted", created: NOW, data: { object: { id: "sub_link", status: "canceled", customer: "cus_link", metadata: {} } } };
const failed = { id: "evt_inv_link", type: "invoice.payment_failed", created: NOW, data: { object: { id: "in_1", customer: "cus_link", subscription: "sub_link" } } };

describe("a payment-link event the customer lookup attributed carries its own reason", () => {
  for (const [event, reason] of [[deleted, "subscription_deleted"], [failed, "invoice_payment_failed"]]) {
    it(`${event.type}: applied, and recorded as ${reason}, not no_workspace_named`, async () => {
      const { out, rows } = await deliver(event);
      assert.equal(out.status, 200, JSON.stringify(out.body));
      assert.equal(out.body.processed, true);
      assert.equal(out.body.resolved_by, "customer");
      assert.equal(out.body.plan, "free");
      assert.equal(out.body.reason, reason,
        `an applied, attributed ${event.type} was answered reason=${out.body.reason}`);
      assert.deepEqual(rows.map((r) => [r.resolution, r.reason]), [["applied", reason]],
        "the append-only stripe_events row files a successful downgrade under the word for an unattributable event");
    });
  }

  it("CONTROL — an event the lookup could not attribute is still no_workspace_named, unresolved", async () => {
    const { out, rows } = await deliver(deleted, { found: null });
    assert.equal(out.body.reason, "no_workspace_named");
    assert.equal(out.body.unresolved, true);
    assert.deepEqual(rows.map((r) => [r.resolution, r.reason]), [["unresolved", "no_workspace_named"]]);
  });

  it("the pure decision is unchanged: before the lookup, an unattributed event names nobody", () => {
    assert.equal(wh.decideWebhookEffect(deleted).reason, "no_workspace_named");
    assert.equal(wh.attributedReason(deleted), "subscription_deleted");
    assert.equal(wh.attributedReason(failed), "invoice_payment_failed");
  });
});
