/** Stripe helpers — Checkout Sessions + webhook verification (no SDK, Deno-safe). */

import { timingSafeEqualStr } from "./constant-time.js";
export function stripeConfigured() {
  return Boolean(Deno.env.get("STRIPE_SECRET_KEY"));
}

function secretKey() {
  const k = Deno.env.get("STRIPE_SECRET_KEY");
  if (!k) throw new Error("STRIPE_SECRET_KEY is not set");
  return k;
}

async function stripe(path, { method = "GET", body } = {}) {
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey()}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body ? new URLSearchParams(body).toString() : undefined,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Stripe ${res.status}`);
  }
  return data;
}

/** @param {{ workspaceId: string, email: string, successUrl: string, cancelUrl: string }} opts */
export async function createCheckoutSession({ workspaceId, email, successUrl, cancelUrl }) {
  const priceId = Deno.env.get("STRIPE_PRICE_ID");
  if (!priceId) throw new Error("STRIPE_PRICE_ID is not set — create a recurring Price in Stripe first");

  const body = {
    mode: "subscription",
    "line_items[0][price]": priceId,
    "line_items[0][quantity]": "1",
    client_reference_id: workspaceId,
    "metadata[workspace_id]": workspaceId,
    success_url: successUrl,
    cancel_url: cancelUrl,
    customer_email: email,
    "subscription_data[metadata][workspace_id]": workspaceId,
  };

  const session = await stripe("/checkout/sessions", { method: "POST", body });
  return { url: session.url, id: session.id };
}

/** @param {string} sessionId */
export async function retrieveCheckoutSession(sessionId) {
  return stripe(`/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription`);
}

export function workspaceIdFromSession(session) {
  return session?.metadata?.workspace_id
    || session?.client_reference_id
    || session?.subscription?.metadata?.workspace_id
    || null;
}

/** Only treat as paid when Stripe says payment_status is paid. */
export function sessionIsPaid(session) {
  return session?.payment_status === "paid";
}

const WEBHOOK_TOLERANCE_SEC = 300;

/** Verify Stripe-Signature header (HMAC SHA256) + timestamp skew. */
export async function verifyWebhookSignature(rawBody, signatureHeader, secret) {
  if (!secret || !signatureHeader) return false;
  const parts = Object.fromEntries(
    signatureHeader.split(",").map((p) => {
      const [k, v] = p.split("=");
      return [k, v];
    }),
  );
  const ts = parts.t;
  const v1 = parts.v1;
  if (!ts || !v1) return false;

  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum)) return false;
  const skew = Math.abs(Math.floor(Date.now() / 1000) - tsNum);
  if (skew > WEBHOOK_TOLERANCE_SEC) return false;

  const payload = `${ts}.${rawBody}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  const expected = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");

  return timingSafeEqualStr(expected, v1);
}

/** @param {any} event @param {any} sr */
export async function applyStripeEvent(event, sr) {
  const type = event?.type;
  const obj = event?.data?.object;

  if (type === "checkout.session.completed") {
    const wsId = workspaceIdFromSession(obj);
    if (!wsId || !sessionIsPaid(obj)) return { ok: true, skipped: true };
    await sr.entities.Workspace.update(wsId, {
      plan: "pro",
      stripe_customer_id: obj.customer ?? undefined,
      stripe_subscription_id: typeof obj.subscription === "string" ? obj.subscription : obj.subscription?.id,
    });
    return { ok: true, workspace_id: wsId, plan: "pro" };
  }

  if (type === "customer.subscription.deleted") {
    const wsId = obj?.metadata?.workspace_id;
    if (wsId) await sr.entities.Workspace.update(wsId, { plan: "free" });
    return { ok: true, workspace_id: wsId, plan: "free" };
  }

  if (type === "invoice.payment_failed") {
    const wsId = obj?.subscription_details?.metadata?.workspace_id
      || obj?.lines?.data?.[0]?.metadata?.workspace_id;
    if (wsId) await sr.entities.Workspace.update(wsId, { plan: "free" });
    return { ok: true, workspace_id: wsId, plan: "free" };
  }

  return { ok: true, ignored: type };
}
