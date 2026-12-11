/**
 * Stripe webhook — public endpoint (no user auth). Upgrades workspace.plan on payment.
 * Signature + ±300s skew; upgrade only when payment_status === "paid".
 *
 * Stripe Dashboard → Developers → Webhooks → Add endpoint:
 *   https://app.base44.com/api/apps/6a67eb677d268c9b2fc9b23e/functions/stripe-webhook
 * Events: checkout.session.completed, customer.subscription.deleted, invoice.payment_failed
 */
import { createClientFromRequest } from "npm:@base44/sdk";
import { verifyWebhookSignature, applyStripeEvent } from "./shared/stripe.js";

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return Response.json({ error: "method not allowed" }, { status: 405 });
  }

  const secret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
  if (!secret) {
    return Response.json({ error: "webhook not configured" }, { status: 503 });
  }

  const raw = await req.text();
  const sig = req.headers.get("stripe-signature") || req.headers.get("Stripe-Signature");
  const valid = await verifyWebhookSignature(raw, sig, secret);
  if (!valid) {
    return Response.json({ error: "invalid signature" }, { status: 400 });
  }

  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return Response.json({ error: "invalid json" }, { status: 400 });
  }

  try {
    const base44 = createClientFromRequest(req);
    const result = await applyStripeEvent(event, base44.asServiceRole);
    return Response.json({ received: true, ...result });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
