/**
 * stripe-webhook — the push half of billing on the Supabase plane.
 *
 * WHY IT EXISTS. `billing` can start a checkout and, from /billing-success,
 * pull the answer back. That pull is the only thing that ever moved `plan`, so:
 * a customer who closed the tab stayed un-upgraded, a cancellation never
 * arrived, a failed renewal never arrived, and `workspaces.plan` drifted away
 * from Stripe's truth with nothing on either side saying so. This endpoint is
 * Stripe telling us, and it is the only path that ingests a DOWNgrade.
 *
 * THIS ENDPOINT HAS NO USER AUTH — the signature IS the authentication.
 * Therefore, in strict order and with nothing skipped:
 *   1. STRIPE_WEBHOOK_SECRET must be set. Absent ⇒ 503 and NOTHING is read as
 *      an event. An unauthenticatable plan-changing endpoint is worse than a
 *      missing one (THE-COMPANY.md §38).
 *   2. The raw body is verified against the `Stripe-Signature` header
 *      (HMAC-SHA256 over `t.payload`, constant-time compare, ±300s so a
 *      captured request cannot be replayed forever).
 *   3. Only then is the body parsed, and only then can a plan move — on the one
 *      workspace the event itself names, which must already exist.
 * `req.json()` is never called here; the body is taken as text so the bytes
 * that were signed are the bytes that are verified.
 *
 * DEPLOY (the founder does this — this file cannot):
 *   npx supabase functions deploy stripe-webhook --no-verify-jwt
 *     Stripe sends no Supabase JWT. Without this flag the platform gate rejects
 *     every delivery before this code runs.
 *   Stripe → Developers → Webhooks → Add endpoint:
 *     https://<project-ref>.supabase.co/functions/v1/stripe-webhook
 *     Events: checkout.session.completed · customer.subscription.updated ·
 *             customer.subscription.deleted · invoice.payment_failed
 *     (customer.subscription.created is also understood if selected.)
 *   Copy that endpoint's signing secret into Supabase → Project → Edge
 *   Functions → Secrets as STRIPE_WEBHOOK_SECRET.
 *
 * NOT SOLVED HERE (do not read this as done):
 *  - `billing` status still reports `webhook: false`. Deploying this function
 *    does not make that true, and registering the endpoint in Stripe is a
 *    dashboard action nobody in this repo can perform or observe. Until the
 *    founder does both, `false` is the honest answer.
 *  - No delivery has ever been received. This is code, not a proven loop.
 *  - Column-dependent guards (`stripe_ids_persisted`, `ordering_guard`) report
 *    false until the accompanying migration is applied.
 *  - A payment-link-only deployment (no STRIPE_SECRET_KEY / STRIPE_PRICE_ID)
 *    cannot verify what a checkout session bought, so since 2026-09-17 an
 *    upgrade from `checkout.session.completed` is REFUSED there by name
 *    (`purchase_unverifiable` / `price_not_configured`) rather than applied
 *    on the event body's word. Downgrades still apply. Set the two secrets.
 */
import { corsPreflight, json, serviceClient } from "../_shared/auth.ts";
import { isUniqueViolation, readStripeEnv } from "../_shared/stripe-checkout.ts";
import {
  readWebhookSecret,
  runStripeWebhook,
  STRIPE_WEBHOOK_ENV_KEYS,
  webhookReadiness,
  webhookSetupInstruction,
} from "../_shared/stripe-webhook.ts";
import { logged } from "../_shared/log.ts";
/* A server failure names no table: the client gets a code and a sentence,
 * the function log gets the database's own words. See `_shared/client-error.ts`. */
import { internalError } from "../_shared/client-error.ts";

Deno.serve(logged("stripe-webhook", async (req) => {
  if (req.method === "OPTIONS") return corsPreflight();
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  // Read from the environment at call time. No secret, and no default, in source.
  const secret = readWebhookSecret();
  const readiness = webhookReadiness(secret);
  if (!readiness.configured) {
    return json({
      ok: false,
      received: false,
      verified: false,
      processed: false,
      error: "Stripe webhook is not configured",
      reason: "stripe_webhook_not_configured",
      blocked: {
        missing: STRIPE_WEBHOOK_ENV_KEYS.webhookSecret,
        why: readiness.why,
        do: webhookSetupInstruction(readiness),
      },
    }, 503);
  }

  let sr;
  try {
    sr = serviceClient();
  } catch (e) {
    // 5xx: Stripe retries. Losing a cancellation to a cold start would leave a
    // lapsed customer on Pro.
    return json({
      ok: false,
      received: true,
      verified: false,
      processed: false,
      ...internalError("stripe-webhook.service_client", e, "the control plane is unavailable"),
      reason: "control_plane_unavailable",
    }, 503);
  }

  /* Bounded before it gets here (D3): `logged()` has already refused a body
   * past MAX_REQUEST_BODY_BYTES with 413, and hands this handler the bytes it
   * read. Taken as text, never `req.json()`, so the signature is checked over
   * exactly the bytes Stripe signed. */
  const rawBody = await req.text();
  const signatureHeader = req.headers.get("stripe-signature")
    || req.headers.get("Stripe-Signature");

  const out = await runStripeWebhook({
    rawBody,
    signatureHeader,
    secret,
    loadWorkspace: async (workspaceId: string) => {
      // select("*") on purpose: the stripe_* columns may not exist on this tip,
      // and naming a missing column would fail the whole lookup.
      const { data, error } = await sr
        .from("workspaces")
        .select("*")
        .eq("id", workspaceId)
        .maybeSingle();
      return { data, error };
    },
    updateWorkspace: async (workspaceId: string, patch: Record<string, unknown>) => {
      const { data, error } = await sr
        .from("workspaces")
        .update(patch)
        .eq("id", workspaceId)
        .select("id, plan")
        .maybeSingle();
      return { data, error };
    },
    /* Read at call time, never at module load, and never echoed: the secret
     * key re-reads a checkout session from Stripe's own API and the price id
     * is what the purchase must match (DECISIONS-2026-09-06 #6, hole 3). */
    env: readStripeEnv(),
    /* The same two ledgers `billing` binds (20260917100000). */
    ledger: {
      find: async (sessionId: string, wsId: string) => {
        const { data, error } = await sr.from("checkout_redemptions")
          .select("id, redeemed_at, source")
          .eq("workspace_id", wsId)
          .eq("session_id", sessionId)
          .maybeSingle();
        return { data, error };
      },
      record: async (row) => {
        const { data, error } = await sr.from("checkout_redemptions")
          .insert({ ...row, workspace_id: row.workspace_id })
          .select("id")
          .maybeSingle();
        return { data, error };
      },
      revokedSince: async (wsId: string, sinceIso: string | null) => {
        let q = sr.from("stripe_events")
          .select("event_id, event_type, event_created_at")
          .eq("workspace_id", wsId)
          .eq("resolution", "applied")
          .eq("plan", "free");
        if (sinceIso) q = q.gte("event_created_at", sinceIso);
        const { data, error } = await q.order("event_created_at", { ascending: false }).limit(5);
        return { data, error };
      },
    },
    /* Once per event id, claimed BEFORE the plan write on the existing
     * idempotency_keys table; released only when the write failed. */
    idempotency: {
      claim: async (workspaceId: string, key: string) => {
        const { error } = await sr.from("idempotency_keys").insert({ workspace_id: workspaceId, key });
        if (!error) return { ok: true, duplicate: false };
        if (isUniqueViolation(error)) return { ok: false, duplicate: true };
        return { ok: false, duplicate: false, error };
      },
      release: async (workspaceId: string, key: string) => {
        const { error } = await sr.from("idempotency_keys").delete().eq("workspace_id", workspaceId).eq("key", key);
        return { error };
      },
    },
    /* Hole 4: a customer id → the workspace that redeemed a session with it,
     * then the one an earlier upgrade stamped on workspaces. Cross-workspace
     * by design — it is the step that DECIDES the tenant — and it returns
     * one id and nothing else. */
    resolveByCustomer: async (customerId: string) => {
      const redeemed = await sr.from("checkout_redemptions")
        .select("workspace_id")
        .eq("stripe_customer_id", customerId)
        .order("redeemed_at", { ascending: false })
        .limit(1);
      if (redeemed.error) return { data: null, error: redeemed.error };
      const fromLedger = redeemed.data?.[0]?.workspace_id;
      if (fromLedger) return { data: String(fromLedger), error: null };
      const stamped = await sr.from("workspaces")
        .select("id")
        .eq("stripe_customer_id", customerId)
        .limit(1);
      if (stamped.error) return { data: null, error: stamped.error };
      const fromWorkspace = stamped.data?.[0]?.id;
      return { data: fromWorkspace ? String(fromWorkspace) : null, error: null };
    },
    /* The terminal record. `workspace_id` NULL here is UNKNOWN, on purpose. */
    events: {
      record: async (row) => {
        const { error } = await sr.from("stripe_events").insert({ ...row, workspace_id: row.workspace_id });
        return { error };
      },
      /* Tells a finished event from a claim a failed delivery left behind.
       * Scoped to the workspace that holds the claim (F189 rework). */
      find: async (eventId: string, workspaceId: string) => {
        const { data, error } = await sr.from("stripe_events")
          .select("event_id, resolution")
          .eq("event_id", eventId)
          .eq("workspace_id", workspaceId)
          .maybeSingle();
        return { data, error };
      },
    },
  });

  return json(out.body, out.status);
}));
