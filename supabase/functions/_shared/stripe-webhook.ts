/**
 * Stripe webhook for the Supabase plane — verification and plan effects.
 *
 * ── WHY THIS FILE EXISTS ──────────────────────────────────────────────────
 * `_shared/stripe-checkout.ts` documents its own hole: `confirm_checkout` is a
 * PULL from /billing-success. A customer who closes the tab before the redirect
 * stays un-upgraded, and nothing at all ingests renewals, cancellations, or
 * failed payments — so `workspaces.plan` drifts away from what Stripe actually
 * knows, silently. This module is the PUSH half: Stripe tells us, we verify
 * that it was really Stripe, and only then does a plan move.
 *
 * It does not re-implement the checkout. Everything already written there —
 * how a session names its workspace, what "paid" means, the constant-time
 * compare, the missing-column detector — is imported, not copied.
 *
 * ── WHAT IS VERIFIED, AND WHAT THAT IS WORTH ──────────────────────────────
 * The `Stripe-Signature` header carries `t=<unix>,v1=<hex hmac>` (more than one
 * `v1` during a secret rotation). The mac is HMAC-SHA256 over the literal string
 * `t.rawBody` keyed with STRIPE_WEBHOOK_SECRET. Three things must hold before a
 * single byte of the body is believed:
 *
 *   1. The secret exists. Absent ⇒ 503, and NOTHING is processed. A webhook that
 *      cannot authenticate its caller is an open plan-changing endpoint; the
 *      only honest answer is to refuse and name the missing variable (§38).
 *   2. The mac matches, compared in constant time.
 *   3. `t` is within ±WEBHOOK_TOLERANCE_SEC of now. Without this a captured
 *      request stays valid forever — its signature never expires on its own.
 *
 * The body is parsed AFTER all three pass. An unverified body is never JSON,
 * never an event, never a plan change.
 *
 * ── WHAT IT STILL DOES NOT KNOW ───────────────────────────────────────────
 * Stripe does not guarantee event ORDER. A stale `customer.subscription.updated`
 * arriving after a `deleted` would otherwise resurrect a lapsed customer, so an
 * event older than the last one applied to that workspace is skipped — but only
 * when `workspaces.stripe_event_at` exists on the tip. If the migration has not
 * been applied the guard cannot run, and the response says `ordering_guard:
 * false` rather than implying a protection that is not there.
 *
 * THERE IS A REPLAY LEDGER since 2026-09-17 (DECISIONS-2026-09-06 #6). Every
 * plan change claims `stripe_event:<event id>` on `idempotency_keys` BEFORE
 * the write, so a redelivery is `duplicate_event` and a failed write releases
 * the claim for Stripe's retry. An upgrade from `checkout.session.completed`
 * is additionally RE-READ from Stripe's API and verified — mode, currency,
 * amount_total, price against STRIPE_PRICE_ID, subscription live — and
 * recorded once in `checkout_redemptions`, the same ledger the pull path
 * writes. An upgrade from a subscription event is RE-READ too: the
 * subscription must be live on the configured Price in Stripe's own record
 * NOW, because a late retry of an old `active` event is still signed (F188).
 * A subscription event that names only a customer is resolved to the
 * workspace that redeemed a session with that customer; one that resolves to
 * nothing is recorded UNRESOLVED in `stripe_events` and counted on /health.
 *
 * ── ENVIRONMENT (Supabase → Project → Edge Functions → Secrets) ───────────
 *   STRIPE_WEBHOOK_SECRET   required. From Stripe Dashboard → Developers →
 *                           Webhooks → your endpoint → Signing secret.
 *
 * No secret is read at module load, and none is in this file. There is no
 * `process.env` fallback: under `node --test` this module must resolve to "not
 * configured" rather than picking up a developer's shell.
 */
import { internalError, logInternalError } from "./client-error.ts";
import {
  customerIdFromSession,
  defaultEnvGet,
  expectedChargeForSession,
  isMissingColumnError,
  isUniqueViolation,
  looksLikePriceId,
  looksLikeSecretKey,
  retrieveCheckoutSession,
  retrieveSubscription,
  sessionCreatedIso,
  sessionIsPaid,
  subscriptionIdFromSession,
  subscriptionIsLive,
  subscriptionStatusFromSession,
  timingSafeEqualStr,
  verifyPurchase,
  workspaceIdFromSession,
  workspaceIdSetByServer,
  type EnvGet,
  type FetchLike,
  type LedgerError,
  type RedemptionLedger,
  type RedemptionRow,
  type StripeEnv,
  type UpdateResult,
} from "./stripe-checkout.ts";

/** Every environment name this module will ever read. Documentation, not values. */
export const STRIPE_WEBHOOK_ENV_KEYS = Object.freeze({
  webhookSecret: "STRIPE_WEBHOOK_SECRET",
});

/** Stripe's own default. A captured request is valid for at most this long. */
export const WEBHOOK_TOLERANCE_SEC = 300;

/** The two plan words this plane already uses. `founder` is internal, not sold. */
export const PLAN_PRO = "pro";
export const PLAN_FREE = "free";

export function readWebhookSecret(getenv: EnvGet = defaultEnvGet): string | undefined {
  const v = String(getenv(STRIPE_WEBHOOK_ENV_KEYS.webhookSecret) ?? "").trim();
  return v ? v : undefined;
}

/**
 * Shape only. A signing secret is `whsec_` + opaque characters; "changeme" is
 * not a secret and must not be allowed to flip this endpoint into claiming it
 * can authenticate Stripe.
 */
export function looksLikeWebhookSecret(value: unknown): boolean {
  return /^whsec_[A-Za-z0-9_+/=-]{8,}$/.test(String(value ?? "").trim());
}

export type WebhookReadiness = {
  configured: boolean;
  missing: string[];
  malformed: string[];
  why: string;
};

export function webhookReadiness(secret: string | undefined): WebhookReadiness {
  const s = String(secret ?? "").trim();
  if (!s) {
    return {
      configured: false,
      missing: [STRIPE_WEBHOOK_ENV_KEYS.webhookSecret],
      malformed: [],
      why: `${STRIPE_WEBHOOK_ENV_KEYS.webhookSecret} is not set on this deployment`,
    };
  }
  if (!looksLikeWebhookSecret(s)) {
    return {
      configured: false,
      missing: [],
      malformed: [STRIPE_WEBHOOK_ENV_KEYS.webhookSecret],
      why: `${STRIPE_WEBHOOK_ENV_KEYS.webhookSecret} is set but is not a Stripe signing secret`,
    };
  }
  return { configured: true, missing: [], malformed: [], why: "Stripe webhook signature verification is configured" };
}

export function webhookSetupInstruction(readiness: WebhookReadiness): string {
  const names = (readiness.malformed.length ? readiness.malformed : readiness.missing).join(" + ")
    || STRIPE_WEBHOOK_ENV_KEYS.webhookSecret;
  return (
    `Add the endpoint in Stripe → Developers → Webhooks, copy its signing secret, and set ${names} ` +
    `in Supabase → Project → Edge Functions → Secrets. No code change is required.`
  );
}

// ── Signature ──────────────────────────────────────────────────────────────

export type ParsedSignatureHeader = {
  /** Unix seconds Stripe signed at, or null when absent/unparseable. */
  timestamp: number | null;
  /** Every v1 mac in the header — Stripe sends two while a secret is rotating. */
  v1: string[];
};

/** `t=1699999999,v1=abc…,v1=def…` — unknown schemes (v0) are ignored, not trusted. */
export function parseSignatureHeader(header: string | null | undefined): ParsedSignatureHeader {
  const out: ParsedSignatureHeader = { timestamp: null, v1: [] };
  const raw = String(header ?? "").trim();
  if (!raw) return out;
  for (const part of raw.split(",")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!value) continue;
    if (key === "t") {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) out.timestamp = Math.floor(n);
    } else if (key === "v1") {
      out.v1.push(value);
    }
  }
  return out;
}

/**
 * Local HMAC. `stripe-checkout.ts` keeps its own copy private (it is not
 * exported), and that file is not ours to edit in this slice — so this is a
 * second call site of WebCrypto, not a second signature scheme.
 */
async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type SignatureVerdict = { ok: boolean; reason: string };

/**
 * The gate. Every failure has a name, because "invalid signature" hides the
 * difference between an attacker, a rotated secret, and a clock 40 minutes off.
 */
export async function verifyStripeSignature(input: {
  payload: string;
  header?: string | null;
  secret?: string;
  toleranceSec?: number;
  nowSec?: number;
}): Promise<SignatureVerdict> {
  const secret = String(input.secret ?? "").trim();
  if (!secret) return { ok: false, reason: "not_configured" };

  const parsed = parseSignatureHeader(input.header);
  if (!input.header || String(input.header).trim() === "") {
    return { ok: false, reason: "no_signature_header" };
  }
  if (parsed.timestamp == null || parsed.v1.length === 0) {
    return { ok: false, reason: "malformed_signature_header" };
  }

  const tolerance = Number.isFinite(input.toleranceSec as number)
    ? Number(input.toleranceSec)
    : WEBHOOK_TOLERANCE_SEC;
  const now = Number.isFinite(input.nowSec as number)
    ? Number(input.nowSec)
    : Math.floor(Date.now() / 1000);
  // Absolute skew: a request signed far in the FUTURE is as wrong as an old one.
  if (Math.abs(now - parsed.timestamp) > tolerance) {
    return { ok: false, reason: "timestamp_out_of_tolerance" };
  }

  const expected = await hmacSha256Hex(secret, `${parsed.timestamp}.${String(input.payload ?? "")}`);
  for (const candidate of parsed.v1) {
    if (timingSafeEqualStr(expected, candidate)) return { ok: true, reason: "verified" };
  }
  return { ok: false, reason: "signature_mismatch" };
}

// ── Event → plan ───────────────────────────────────────────────────────────

export type PlanWord = typeof PLAN_PRO | typeof PLAN_FREE;

export type WebhookEffect = {
  /** Do we act on this event type at all? */
  handled: boolean;
  type: string;
  event_id: string | null;
  /** Stripe's `created`, unix seconds — the ordering key. */
  event_created: number | null;
  workspace_id: string | null;
  /** null = no plan change follows from this event. */
  plan: PlanWord | null;
  customer_id: string | null;
  subscription_id: string | null;
  reason: string;
};

/**
 * Stripe's subscription status, mapped honestly.
 *
 * `past_due` and `unpaid` go back to free: nobody specified a grace period, and
 * inventing one would keep a non-paying customer on Pro. `incomplete` is not a
 * lapse — the first payment has not resolved yet — so it yields NO change
 * rather than a guess in either direction.
 */
export function planForSubscriptionStatus(status: unknown): PlanWord | null {
  switch (String(status ?? "").trim()) {
    case "active":
    case "trialing":
      return PLAN_PRO;
    case "past_due":
    case "unpaid":
    case "canceled":
    case "incomplete_expired":
    case "paused":
      return PLAN_FREE;
    default:
      return null;
  }
}

function str(v: unknown): string | null {
  const s = String(v ?? "").trim();
  return s ? s : null;
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" ? v as Record<string, unknown> : null;
}

/** A subscription object names its workspace only through the metadata we set. */
export function workspaceIdFromSubscription(subscription: unknown): string | null {
  const s = obj(subscription);
  if (!s) return null;
  const meta = obj(s.metadata);
  return str(meta?.workspace_id);
}

/**
 * An invoice carries the subscription's metadata in different places depending
 * on the API version pinned on the account, so all the known shapes are read.
 * None of them is a fallback to "the current workspace" — absent stays absent.
 */
export function workspaceIdFromInvoice(invoice: unknown): string | null {
  const inv = obj(invoice);
  if (!inv) return null;
  const direct = str(obj(inv.metadata)?.workspace_id);
  if (direct) return direct;
  const details = obj(inv.subscription_details);
  const fromDetails = str(obj(details?.metadata)?.workspace_id);
  if (fromDetails) return fromDetails;
  const parentDetails = obj(obj(inv.parent)?.subscription_details);
  const fromParent = str(obj(parentDetails?.metadata)?.workspace_id);
  if (fromParent) return fromParent;
  const lines = obj(inv.lines);
  const first = Array.isArray(lines?.data) ? obj((lines?.data as unknown[])[0]) : null;
  return str(obj(first?.metadata)?.workspace_id);
}

function subscriptionIdFrom(value: unknown): string | null {
  if (typeof value === "string") return str(value);
  return str(obj(value)?.id);
}

export function subscriptionIdFromInvoice(invoice: unknown): string | null {
  const inv = obj(invoice);
  if (!inv) return null;
  const direct = subscriptionIdFrom(inv.subscription);
  if (direct) return direct;
  const parentDetails = obj(obj(inv.parent)?.subscription_details);
  return subscriptionIdFrom(parentDetails?.subscription);
}

function customerIdFrom(value: unknown): string | null {
  if (typeof value === "string") return str(value);
  return str(obj(value)?.id);
}

/**
 * The reason a plan-bearing event carries once a workspace is attributed to
 * it — by its own metadata, or later by the customer lookup. Kept apart from
 * `no_workspace_named` so an event the lookup resolved is not recorded under
 * the word for one nobody could attribute (F193).
 */
export function attributedReason(event: unknown): string {
  const e = obj(event);
  const type = String(e?.type ?? "").trim();
  const object = obj(obj(e?.data)?.object);
  if (type === "checkout.session.completed") return "checkout_paid";
  if (type === "invoice.payment_failed") return "invoice_payment_failed";
  if (type === "customer.subscription.deleted") return "subscription_deleted";
  const status = String(object?.status ?? "unknown");
  return planForSubscriptionStatus(object?.status)
    ? `subscription_${status}`
    : `subscription_status_not_actionable:${status}`;
}

/**
 * The whole decision, as a pure function of the event. No database, no clock,
 * no environment — so a test can hold every branch without a network.
 */
export function decideWebhookEffect(event: unknown): WebhookEffect {
  const e = obj(event);
  const type = String(e?.type ?? "").trim();
  const created = Number(e?.created);
  const data = obj(e?.data);
  const object = obj(data?.object);
  const base: WebhookEffect = {
    handled: false,
    type,
    event_id: str(e?.id),
    event_created: Number.isFinite(created) && created > 0 ? Math.floor(created) : null,
    workspace_id: null,
    plan: null,
    customer_id: null,
    subscription_id: null,
    reason: "ignored_event_type",
  };

  if (!object) {
    return { ...base, handled: false, reason: type ? "event_has_no_object" : "not_an_event" };
  }

  if (type === "checkout.session.completed") {
    const workspaceId = workspaceIdFromSession(object);
    const customerId = customerIdFromSession(object);
    const subscriptionId = subscriptionIdFromSession(object);
    // Stripe's own word, exactly as confirm_checkout requires it. `status:
    // "complete"` is not payment.
    if (!sessionIsPaid(object)) {
      return {
        ...base,
        handled: true,
        workspace_id: workspaceId,
        customer_id: customerId,
        subscription_id: subscriptionId,
        reason: "session_not_paid",
      };
    }
    // `plan` is what the event IMPLIES; whose plan is a separate question
    // (`resolveWorkspace` below). Until 2026-09-17 a missing workspace
    // zeroed the plan here too, and a paid session nobody could attribute
    // vanished as "no_workspace_named" with nothing recorded anywhere.
    return {
      ...base,
      handled: true,
      workspace_id: workspaceId,
      plan: PLAN_PRO,
      customer_id: customerId,
      subscription_id: subscriptionId,
      reason: workspaceId ? attributedReason(event) : "no_workspace_named",
    };
  }

  if (
    type === "customer.subscription.created"
    || type === "customer.subscription.updated"
    || type === "customer.subscription.deleted"
  ) {
    const workspaceId = workspaceIdFromSubscription(object);
    const customerId = customerIdFrom(object.customer);
    const subscriptionId = str(object.id);
    const deleted = type === "customer.subscription.deleted";
    const plan = deleted ? PLAN_FREE : planForSubscriptionStatus(object.status);
    const reason = !workspaceId ? "no_workspace_named" : attributedReason(event);
    return {
      ...base,
      handled: true,
      workspace_id: workspaceId,
      // What the event implies, whether or not it could be attributed yet.
      // The payment-link cancellation carries no metadata; its plan is still
      // `free`, and dropping that here was hole 4 (DECISIONS-2026-09-06 #6).
      plan,
      customer_id: customerId,
      subscription_id: subscriptionId,
      reason,
    };
  }

  if (type === "invoice.payment_failed") {
    const workspaceId = workspaceIdFromInvoice(object);
    return {
      ...base,
      handled: true,
      workspace_id: workspaceId,
      plan: PLAN_FREE,
      customer_id: customerIdFrom(object.customer),
      subscription_id: subscriptionIdFromInvoice(object),
      reason: workspaceId ? attributedReason(event) : "no_workspace_named",
    };
  }

  return base;
}

// ── Guards that keep one tenant's event on one tenant's row ────────────────

/**
 * Stripe does not promise ordering. `stripe_event_at` is the last event we
 * applied to this workspace; anything older is a straggler and must not undo a
 * newer truth. Equal timestamps are NOT stale — a redelivery of the same event
 * re-applies the same plan, which is a no-op.
 */
export function isStaleEvent(lastAppliedAt: unknown, eventCreatedSec: number | null): boolean {
  if (eventCreatedSec == null) return false;
  const raw = lastAppliedAt == null ? "" : String(lastAppliedAt);
  if (!raw) return false;
  const last = Date.parse(raw);
  if (!Number.isFinite(last)) return false;
  return eventCreatedSec * 1000 < last;
}

/**
 * A cancellation for a subscription the workspace has already replaced must not
 * downgrade the subscription it is paying for now. Only downgrades are guarded:
 * an upgrade legitimately replaces the recorded id.
 */
export function subscriptionSuperseded(
  workspace: Record<string, unknown> | null | undefined,
  effect: WebhookEffect,
): boolean {
  if (effect.plan !== PLAN_FREE) return false;
  const known = str(workspace?.stripe_subscription_id);
  const incoming = str(effect.subscription_id);
  if (!known || !incoming) return false;
  return known !== incoming;
}

/** PostgREST could not coerce the metadata string to the id column's type. */
export function isInvalidIdError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (String(error.code || "") === "22P02") return true;
  return /invalid input syntax for type uuid/i.test(String(error.message || ""));
}

// ── Write ──────────────────────────────────────────────────────────────────

export type WorkspaceLoad = {
  data?: Record<string, unknown> | null;
  error?: { code?: string; message?: string } | null;
};
export type WorkspaceLoader = (workspaceId: string) => Promise<WorkspaceLoad>;
/** The id is a parameter, not a closure variable: every write names its tenant. */
export type ScopedWorkspaceUpdater = (
  workspaceId: string,
  patch: Record<string, unknown>,
) => Promise<UpdateResult>;

export type PatchOutcome = {
  ok: boolean;
  data?: Record<string, unknown> | null;
  /** The patch that actually landed. */
  applied: Record<string, unknown>;
  /** Columns this tip does not have. Reported, never swallowed. */
  dropped: string[];
  error?: string;
  /** The last error object the database returned — for the log, never a response. */
  fault?: unknown;
};

function omit(patch: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) if (!keys.includes(k)) out[k] = v;
  return out;
}

/**
 * Write the plan, degrading the patch — never the honesty — when the tip has no
 * stripe_* columns. `plan` is the only column guaranteed to exist, so it is the
 * last attempt; anything dropped comes back in `dropped`.
 */
export async function applyPlanPatch(
  update: ScopedWorkspaceUpdater,
  workspaceId: string,
  patch: Record<string, unknown>,
): Promise<PatchOutcome> {
  const attempts: Record<string, unknown>[] = [patch];
  const withoutClock = omit(patch, ["stripe_event_at"]);
  if (Object.keys(withoutClock).length !== Object.keys(patch).length) attempts.push(withoutClock);
  const planOnly = { plan: patch.plan };
  if (Object.keys(withoutClock).length > 1) attempts.push(planOnly);

  let last: { code?: string; message?: string } | null | undefined = null;
  for (const attempt of attempts) {
    const res = await update(workspaceId, attempt);
    if (!res.error) {
      const dropped = Object.keys(patch).filter((k) => !(k in attempt));
      return { ok: true, data: res.data ?? null, applied: attempt, dropped };
    }
    last = res.error;
    if (!isMissingColumnError(res.error)) break;
  }
  return {
    ok: false,
    applied: {},
    dropped: Object.keys(patch),
    error: "plan update failed",
    fault: last ?? undefined,
  };
}

/**
 * The ledger row did not land after the plan moved. Reported by name, never
 * as if recorded — and the database's reason goes to the function log, not
 * into a body Stripe's dashboard shows. See `client-error.ts`.
 */
export const REDEMPTION_NOT_RECORDED =
  "NOT_RECORDED: the redemption ledger did not take the row; the detail was written to the function log";

function notRecorded(error: unknown): string {
  logInternalError("stripe-webhook.redemption_record", error);
  return REDEMPTION_NOT_RECORDED;
}

// ── The ledgers this endpoint writes (DECISIONS-2026-09-06 #6) ─────────────
//
// All injected, like the workspace loader and updater, so the module runs
// under `node --test` with no client and every refusal can be driven by a
// stub answering what Postgres would.

/**
 * Event-id idempotency on the existing `idempotency_keys` table. `claim` is
 * an INSERT of (workspace_id, key) made BEFORE the plan write; the primary
 * key turns a redelivery into 23505 → duplicate. `release` removes the row
 * when the plan write failed, so Stripe's retry can apply — a claim that
 * outlives a failed apply would seal a cancellation out for ever.
 */
export type IdempotencyStore = {
  claim: (workspaceId: string, key: string) => Promise<{ ok: boolean; duplicate: boolean; error?: LedgerError }>;
  release: (workspaceId: string, key: string) => Promise<{ error?: LedgerError }>;
};

export function eventIdempotencyKey(eventId: string): string {
  return `stripe_event:${eventId}`;
}

/**
 * Hole 4. `customer.subscription.deleted` on the payment-link path names a
 * customer and no metadata. The workspace is the one that redeemed a session
 * with that customer (`checkout_redemptions.stripe_customer_id`), then the
 * one whose `workspaces.stripe_customer_id` an earlier upgrade recorded.
 * `data: null` means neither knows — UNKNOWN, which the caller records and
 * surfaces; it is never "no workspace".
 */
export type CustomerResolver = (customerId: string) => Promise<{ data?: string | null; error?: LedgerError }>;

export type EventResolution = "applied" | "unresolved" | "refused" | "skipped";

export type EventRow = {
  event_id: string;
  event_type: string;
  workspace_id: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  plan: PlanWord | null;
  resolution: EventResolution;
  reason: string;
  event_created_at: string | null;
};

/** The terminal record (`stripe_events`), written after the decision. */
export type EventLedger = {
  record: (row: EventRow) => Promise<{ error?: LedgerError }>;
  /** The terminal row for this event id in THIS workspace, if any. It is what
   * tells a finished event from a claim a failed delivery left behind (F189).
   * Scoped by workspace like every other tenant read: the claim it is asked
   * about is keyed by (workspace_id, key), and the applied or duplicate row a
   * finished delivery writes carries that same workspace_id. */
  find?: (eventId: string, workspaceId: string) => Promise<{ data?: unknown; error?: LedgerError }>;
};

/** The Price on a subscription object: items[0].price, or the legacy `plan`. */
export function priceIdFromSubscription(subscription: unknown): string | null {
  const s = obj(subscription);
  if (!s) return null;
  const items = obj(s.items);
  const first = Array.isArray(items?.data) ? obj((items?.data as unknown[])[0]) : null;
  const fromItem = first ? (typeof first.price === "string" ? str(first.price) : str(obj(first.price)?.id)) : null;
  if (fromItem) return fromItem;
  const plan = s.plan;
  return typeof plan === "string" ? str(plan) : str(obj(plan)?.id);
}

/**
 * The Company Price as this plane reads it off a subscription: the configured
 * office Price when it is ANY item, found by id, never by position. A
 * subscription without it answers with whatever items[0] is (`priceIdFrom
 * Subscription`), and is refused `price_mismatch` as it always was; a
 * one-item subscription reads exactly as before.
 *
 * NOT GATED ON ARMING (2026-10-04 review). It was: unarmed read items[0]. But
 * a subscription bought while seat billing was armed keeps its seat item when
 * the founder disarms, Stripe does not promise the office is items[0], and a
 * seat-first subscription was then refused `price_mismatch`: an event that
 * should put a paying company on the Company plan (a subscription live again
 * after a lapse, say) moved nothing, because of a switch that was meant to
 * change nothing.
 */
export function companyPriceIdFromSubscription(subscription: unknown, env: StripeEnv): string | null {
  const first = priceIdFromSubscription(subscription);
  const items = obj(obj(subscription)?.items);
  const data = Array.isArray(items?.data) ? items?.data as unknown[] : [];
  for (const item of data) {
    const it = obj(item);
    const id = it ? (typeof it.price === "string" ? str(it.price) : str(obj(it.price)?.id)) : null;
    if (id && id === String(env.priceId)) return id;
  }
  return first;
}

// ── Orchestration ──────────────────────────────────────────────────────────

export type WebhookResult = { status: number; body: Record<string, unknown> };

export type WebhookInput = {
  rawBody: string;
  signatureHeader?: string | null;
  secret?: string;
  nowSec?: number;
  toleranceSec?: number;
  loadWorkspace: WorkspaceLoader;
  updateWorkspace: ScopedWorkspaceUpdater;
  /** STRIPE_SECRET_KEY + STRIPE_PRICE_ID, for re-reading a session and the Price it must match. */
  env?: StripeEnv;
  fetchImpl?: FetchLike;
  /** Required to apply an upgrade from checkout.session.completed. */
  ledger?: RedemptionLedger;
  /** Required to apply ANY plan change. */
  idempotency?: IdempotencyStore;
  resolveByCustomer?: CustomerResolver;
  events?: EventLedger;
};

function received(extra: Record<string, unknown>): Record<string, unknown> {
  return { ok: true, received: true, verified: true, processed: false, plan_changed: false, ...extra };
}

/**
 * The whole endpoint, minus the Deno server and the Supabase client. Verify,
 * then decide, then write exactly one row — in that order, with no step skipped
 * because the previous one "probably" passed.
 *
 * Status codes are chosen for Stripe's retry behaviour: 2xx = delivered, stop.
 * 4xx = this delivery will never work (bad signature, unattributable event).
 * 5xx = try again (our database was unreachable).
 */
export async function runStripeWebhook(input: WebhookInput): Promise<WebhookResult> {
  const readiness = webhookReadiness(input.secret);
  if (!readiness.configured) {
    // Fail closed. Nothing below this line runs, so an unverified body is never
    // parsed, never mapped to a plan, and never written.
    return {
      status: 503,
      body: {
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
      },
    };
  }

  const verdict = await verifyStripeSignature({
    payload: String(input.rawBody ?? ""),
    header: input.signatureHeader,
    secret: input.secret,
    toleranceSec: input.toleranceSec,
    nowSec: input.nowSec,
  });
  if (!verdict.ok) {
    return {
      status: 400,
      body: {
        ok: false,
        received: true,
        verified: false,
        processed: false,
        error: "invalid signature",
        reason: verdict.reason,
      },
    };
  }

  let event: unknown;
  try {
    event = JSON.parse(String(input.rawBody ?? ""));
  } catch {
    return {
      status: 400,
      body: { ok: false, received: true, verified: true, processed: false, error: "invalid json" },
    };
  }

  const effect = decideWebhookEffect(event);
  const head: Record<string, unknown> = { event_type: effect.type || null, event_id: effect.event_id, workspace_id: effect.workspace_id };

  if (!effect.handled) {
    return { status: 200, body: received({ ...head, reason: effect.reason }) };
  }
  if (!effect.plan) {
    return { status: 200, body: received({ ...head, reason: effect.reason }) };
  }

  /* THE TERMINAL RECORD. Written after every decision below that ends the
   * event's life here — applied, refused, skipped, unresolved — so the
   * `stripe_events` ledger holds what happened to every verified event, and
   * `/health` can count the unresolved ones. A redelivery hits 23505 on
   * event_id and that is fine: the first record stands. `event_recorded`
   * in the body says whether THIS delivery's row landed. */
  const record = async (resolution: EventResolution, reason: string, workspaceId: string | null): Promise<boolean> => {
    if (!input.events || !effect.event_id) return false;
    const r = await input.events.record({
      event_id: effect.event_id,
      event_type: effect.type,
      workspace_id: workspaceId,
      stripe_customer_id: effect.customer_id,
      stripe_subscription_id: effect.subscription_id,
      plan: effect.plan,
      resolution,
      reason,
      event_created_at: effect.event_created != null ? new Date(effect.event_created * 1000).toISOString() : null,
    });
    return !r.error || isUniqueViolation(r.error);
  };
  /* A 500 Stripe will retry. The body names the step by its reason word;
   * a database or Stripe API error that caused it goes to the function log
   * (`_shared/client-error.ts`), never into the body — the delivery log in
   * Stripe's dashboard is a client like any other. */
  const retry = (reason: string, fault?: unknown): WebhookResult => ({
    status: 500,
    body: {
      ok: false, received: true, verified: true, processed: false, plan_changed: false, ...head,
      ...internalError(`stripe-webhook.${reason}`, fault, reason.replace(/_/g, " ")),
      reason,
    },
  });

  /* ── WHOSE PLAN (hole 4) ──────────────────────────────────────────────────
   * A checkout session names its workspace itself (metadata or
   * client_reference_id — the payment link sets the latter). A subscription
   * or invoice event is resolved by CUSTOMER first — the workspace that
   * redeemed a session with that customer, then the one an earlier upgrade
   * stamped — and by its metadata only as the fallback, because the
   * payment-link path never sets metadata and that silence was permanent
   * Pro. A lookup that FAILS is 500 so Stripe retries; a lookup that finds
   * nothing is recorded UNRESOLVED and surfaced, never dropped. */
  let workspaceId: string | null = effect.workspace_id;
  let resolvedBy: "session" | "customer" | "metadata" | null = workspaceId ? (effect.type === "checkout.session.completed" ? "session" : "metadata") : null;
  const isCheckout = effect.type === "checkout.session.completed";
  if ((!workspaceId || !isCheckout) && effect.customer_id && input.resolveByCustomer) {
    const found = await input.resolveByCustomer(effect.customer_id);
    if (found.error) return retry("customer_lookup_failed", found.error);
    const byCustomer = str(found.data);
    if (byCustomer) {
      if (workspaceId && workspaceId !== byCustomer) {
        // Two of our own records disagree about whose customer this is.
        // Neither is trusted over the other; the event is refused by name
        // and recorded so an operator sees both ids.
        const recorded = await record("refused", "workspace_conflict", null);
        return { status: 200, body: received({ ...head, reason: "workspace_conflict", by_customer: byCustomer, by_metadata: workspaceId, event_recorded: recorded }) };
      }
      workspaceId = byCustomer;
      resolvedBy = "customer";
    }
  }
  head.workspace_id = workspaceId;
  head.resolved_by = resolvedBy;
  if (!workspaceId) {
    // Signed by Stripe, real, and nobody's as far as this plane can tell.
    // 200 so Stripe stops retrying something no retry can fix; recorded as
    // UNRESOLVED so it is a number on /health rather than a lost line.
    const recorded = await record("unresolved", "no_workspace_named", null);
    return { status: 200, body: received({ ...head, reason: "no_workspace_named", unresolved: true, event_recorded: recorded }) };
  }
  /* The effect's reason was fixed from the event's own metadata, before the
   * lookup above ran. A payment-link event that the customer resolved says
   * what happened to it, not `no_workspace_named` — the stripe_events row is
   * append-only and cannot be corrected later (F193). */
  const reason = effect.workspace_id ? effect.reason : attributedReason(event);

  const loaded = await input.loadWorkspace(workspaceId);
  if (loaded.error) {
    if (isInvalidIdError(loaded.error)) {
      const recorded = await record("refused", "workspace_id_unusable", null);
      return { status: 200, body: received({ ...head, reason: "workspace_id_unusable", event_recorded: recorded }) };
    }
    return retry("workspace_lookup_failed", loaded.error);
  }
  const ws = loaded.data || null;
  // The event names a workspace; that workspace must exist. There is no "the
  // current one" here — an unauthenticated push has no session to fall back to.
  if (!ws) {
    const recorded = await record("refused", "workspace_not_found", null);
    return { status: 200, body: received({ ...head, reason: "workspace_not_found", event_recorded: recorded }) };
  }

  const currentPlan = String(ws.plan ?? "");
  const skip = async (reason: string): Promise<WebhookResult> => {
    const recorded = await record("skipped", reason, workspaceId);
    return { status: 200, body: received({ ...head, plan: currentPlan, reason, event_recorded: recorded }) };
  };
  if (isStaleEvent(ws.stripe_event_at, effect.event_created)) return await skip("stale_event");
  if (subscriptionSuperseded(ws, effect)) return await skip("subscription_superseded");
  // A downgrade takes away Pro. It does not demote a workspace that never had
  // it — `founder` is this plane's internal unlimited plan, not a Stripe state.
  if (effect.plan === PLAN_FREE && currentPlan !== PLAN_PRO) {
    /* A no-op, and the ordering clock does not move either (F188 rework,
     * 2026-09-29). Moving it here once closed F188, but it moved on events
     * about an OLD subscription too: the skipped cancellation of sub_old
     * then stale-blocked a paid checkout for sub_new with a 200 Stripe never
     * retries. What stops a late `active` from resurrecting a deleted
     * subscription is the re-read below — Stripe's record, not our clock. */
    return await skip("plan_not_pro");
  }

  /* ── WHAT WAS BOUGHT (hole 3, the push path) ─────────────────────────────
   * An upgrade is applied only after the purchase is verified against the
   * Price Stripe describes. For a checkout session that means RE-READING
   * the session from Stripe's API with subscription and line_items expanded
   * — the event body is a claim, the API is Stripe's own record — and
   * running the same `verifyPurchase` the pull path runs, plus the same
   * redemption ledger. For a subscription event the Price is on the object,
 * and the subscription itself is re-read so its CURRENT status decides.
   * Without STRIPE_SECRET_KEY + STRIPE_PRICE_ID nothing can be verified,
   * and UNKNOWN refuses: a payment-link-only deployment cannot activate Pro
   * from a webhook until those two are set, and the response says so. */
  const refuse = async (reason: string, extra: Record<string, unknown> = {}): Promise<WebhookResult> => {
    const recorded = await record("refused", reason, workspaceId);
    return { status: 200, body: received({ ...head, plan: currentPlan, reason, ...extra, event_recorded: recorded }) };
  };
  let verified: Record<string, unknown> | null = null;
  /* Filled by the checkout-redemption branch, written only after the plan
   * write succeeds. See the block that fills it for why the order matters. */
  let pendingRedemption: RedemptionRow | null = null;
  /* ── ONCE PER EVENT ID ───────────────────────────────────────────────────
   * Claimed on `idempotency_keys` BEFORE the upgrade is verified and before
   * the plan write. A redelivery is `duplicate_event`; a plan write that
   * fails releases the claim so the retry Stripe will make can apply.
   *
   * BEFORE THE VERIFICATION, not after it (integration of F188 + F189,
   * 2026-09-29). The upgrade branch below re-reads Stripe's API. With the
   * claim after it, a redelivery of an event that already FINISHED re-read
   * Stripe first: an API outage turned a finished event into a 500 Stripe
   * retries, and a subscription cancelled since turned it into a 200
   * `subscription_not_live` for an event that had in fact been applied. A
   * finished event is answered as a duplicate from our own ledger, and
   * nothing about it is asked of Stripe again. */
  if (!effect.event_id) {
    return { status: 400, body: { ok: false, received: true, verified: true, processed: false, plan_changed: false, ...head, error: "event has no id", reason: "event_id_missing" } };
  }
  if (!input.idempotency) return retry("idempotency_store_unavailable");
  const key = eventIdempotencyKey(effect.event_id);
  const claim = await input.idempotency.claim(workspaceId, key);
  if (claim.error) return retry("idempotency_claim_failed", claim.error);
  if (claim.duplicate) {
    /* A held claim is a redelivery only when the terminal record says an
     * earlier delivery of this event FINISHED. A claim with no terminal row
     * is an orphan: the plan write failed and its release failed too, or the
     * isolate died between the claim and the write. Answering 200
     * `duplicate_event` to that sealed the event for ever — Stripe stops
     * retrying on a 2xx — and a cancellation stayed on pro (F189, 2026-09-29).
     * So the orphan is applied: the patch is the same patch, the ordering
     * guard above has already refused anything stale, and the redemption and
     * terminal ledgers are UNIQUE, so a racing second delivery lands nothing
     * twice. A ledger that cannot be read is a 500, never a guess. */
    if (!input.events?.find) return await skip("duplicate_event");
    const done = await input.events.find(effect.event_id, workspaceId);
    if (done.error) return retry("event_ledger_unreadable", done.error);
    if (done.data) return await skip("duplicate_event");
  }

  /* Every exit from the verification below that is not the plan write gives
   * the claim back, so the claim is still held only by an event that reached
   * the write — exactly what it meant when it was taken after verification.
   * A refused event can then be resent once the operator fixes what refused
   * it; a release that fails leaves an orphan the duplicate branch above
   * already applies, and is logged. */
  const releaseClaim = async (): Promise<void> => {
    const released = await input.idempotency!.release(workspaceId as string, key);
    if (released.error) logInternalError("stripe-webhook.claim_release_failed", released.error);
  };
  const refuseOuter = refuse, retryOuter = retry, skipOuter = skip;
  if (effect.plan === PLAN_PRO) {
    /* Inside this branch refuse / retry / skip give the claim back first. */
    const refuse = async (reason: string, extra: Record<string, unknown> = {}): Promise<WebhookResult> => {
      await releaseClaim();
      return await refuseOuter(reason, extra);
    };
    const retry = async (reason: string, fault?: unknown): Promise<WebhookResult> => {
      await releaseClaim();
      return retryOuter(reason, fault);
    };
    const skip = async (reason: string): Promise<WebhookResult> => {
      await releaseClaim();
      return await skipOuter(reason);
    };
    const env = input.env || {};
    if (!looksLikePriceId(env.priceId)) return await refuse("price_not_configured");
    if (isCheckout) {
      if (!looksLikeSecretKey(env.secretKey)) return await refuse("purchase_unverifiable");
      const sessionId = str(obj(obj(obj(event)?.data)?.object)?.id);
      if (!sessionId) return await refuse("session_id_missing");
      let session: Record<string, unknown>;
      try {
        session = await retrieveCheckoutSession(env, sessionId, input.fetchImpl);
      } catch (e) {
        return retry("session_reread_failed", e);
      }
      // Stripe's record must name the same workspace the signed body did.
      if (workspaceIdFromSession(session) !== workspaceId) return await refuse("session_workspace_mismatch");
      /* And it must be named by metadata this server set. A payment link
       * carries only `client_reference_id`, which the buyer can edit: a
       * stranger who typed another company's id and paid once overwrote that
       * company's Stripe ids, then cancelled and downgraded it (F190). The
       * refusal is recorded, so the payment is on the operator's list. */
      if (workspaceIdSetByServer(session) !== workspaceId) return await refuse("workspace_named_by_buyer");
      if (!sessionIsPaid(session)) return await refuse("session_not_paid");
      /* The office alone unless per-employee billing is armed and this
       * session bought seats (`expectedChargeForSession`). */
      const expected = await expectedChargeForSession(env, session, input.fetchImpl);
      if (!expected.ok) return retry(expected.reason);
      const purchase = verifyPurchase(session, expected.expected);
      if (!purchase.ok) return await refuse(purchase.reason, { observed: purchase.observed, expected: expected.expected });
      const subStatus = subscriptionStatusFromSession(session);
      if (subStatus == null) return await refuse("subscription_status_unknown");
      if (!subscriptionIsLive(subStatus)) return await refuse("subscription_not_live", { subscription_status: subStatus });

      if (!input.ledger) return retry("redemption_ledger_unavailable");
      const prior = await input.ledger.find(sessionId, workspaceId);
      if (prior.error) return retry("redemption_ledger_unreadable", prior.error);
      // The pull path got here first. Its plan write stands; this delivery
      // is not a second redemption.
      if (prior.data) return await skip("session_already_redeemed");
      const createdIso = sessionCreatedIso(session);
      const revoked = await input.ledger.revokedSince(workspaceId, createdIso);
      if (revoked.error) return retry("revocations_unreadable", revoked.error);
      if (Array.isArray(revoked.data) && revoked.data.length > 0) {
        const first = revoked.data[0];
        return await refuse("plan_revoked_since_session", {
          revoked_by: { event_id: first.event_id ?? null, event_type: first.event_type ?? null, at: first.event_created_at ?? null },
        });
      }
      /* THE ROW IS WRITTEN AFTER THE PLAN MOVES, NOT BEFORE (2026-09-17).
       *
       * It was written here, and one transient database error then stranded a
       * paying customer on `free` for ever. Measured against this module with
       * a Postgres-shaped stub: delivery 1 wrote the redemption row, the plan
       * write failed, the handler released the idempotency claim and returned
       * 500 so Stripe would retry — correct so far. But `checkout_redemptions`
       * is append-only (money_ledger_guard), so the row could not be undone,
       * and delivery 2 found it at `prior.data` and answered 200
       * `session_already_redeemed` with the plan still `free`. The pull path
       * refuses the same session with 409. Money taken, plan never moved, and
       * no code path on this plane could move it.
       *
       * Once-only does not depend on this ordering: the event id is claimed on
       * `idempotency_keys` before the plan write, and `session_id` is UNIQUE,
       * so a second redemption of the same session is refused by the database
       * even if two deliveries race. The row is a terminal record of a
       * redemption that HAPPENED — writing it before the thing happened is
       * what made it a lie. */
      pendingRedemption = {
        session_id: sessionId,
        workspace_id: workspaceId,
        source: "stripe_webhook",
        amount_total: purchase.observed.amount_total as number,
        currency: purchase.observed.currency as string,
        mode: purchase.observed.mode as string,
        price_id: purchase.observed.price_id as string,
        stripe_customer_id: effect.customer_id,
        stripe_subscription_id: effect.subscription_id,
        session_created_at: createdIso,
      };
      verified = purchase.observed;
    } else {
      const object = obj(obj(obj(event)?.data)?.object);
      const priceId = companyPriceIdFromSubscription(object, env);
      if (!priceId) return await refuse("price_unknown");
      if (priceId !== String(env.priceId)) return await refuse("price_mismatch", { observed: { price_id: priceId }, expected: { price_id: env.priceId } });
      /* F188. The event is a snapshot from when it was created, and Stripe
       * may deliver it after the subscription was deleted — a first delivery
       * that 500'd is retried hours later. `stripe_event_at` cannot see that
       * when the deletion was a no-op skip on an already-free workspace, so
       * the subscription is RE-READ from Stripe's API, as the checkout branch
       * re-reads its session, and Pro is applied only while Stripe says it is
       * live on the configured Price. */
      if (!looksLikeSecretKey(env.secretKey)) return await refuse("purchase_unverifiable");
      if (!effect.subscription_id) return await refuse("subscription_id_missing");
      let live: Record<string, unknown>;
      try {
        live = await retrieveSubscription(env, effect.subscription_id, input.fetchImpl);
      } catch (e) {
        return retry("subscription_reread_failed", e);
      }
      const liveStatus = str(live.status);
      if (!subscriptionIsLive(liveStatus)) return await refuse("subscription_not_live", { subscription_status: liveStatus });
      const livePrice = companyPriceIdFromSubscription(live, env);
      if (livePrice !== String(env.priceId)) return await refuse("price_mismatch", { observed: { price_id: livePrice }, expected: { price_id: env.priceId } });
      verified = { price_id: priceId };
    }
  }

  const patch: Record<string, unknown> = { plan: effect.plan };
  // Ids are recorded on the way up and KEPT on the way down: who they were is
  // not erased by a cancellation (and the portal link still needs the customer).
  if (effect.customer_id) patch.stripe_customer_id = effect.customer_id;
  if (effect.subscription_id) patch.stripe_subscription_id = effect.subscription_id;
  if (effect.event_created != null) {
    patch.stripe_event_at = new Date(effect.event_created * 1000).toISOString();
  }

  const out = await applyPlanPatch(input.updateWorkspace, workspaceId, patch);
  if (!out.ok) {
    /* A release that fails is said, not discarded: the claim is then held
     * with no terminal row, which the duplicate branch above reads as an
     * orphan and applies on Stripe's retry. */
    const released = await input.idempotency.release(workspaceId, key);
    if (released.error) logInternalError("stripe-webhook.claim_release_failed", released.error);
    return {
      status: 500,
      body: {
        ok: false,
        received: true,
        verified: true,
        processed: false,
        plan_changed: false,
        ...head,
        ...internalError("stripe-webhook.plan_write_failed", out.fault, "plan update failed"),
        reason: "plan_write_failed",
        claim_released: !released.error,
      },
    };
  }

  /* The redemption is recorded now that the plan has actually moved. A unique
   * violation here means another delivery or the pull path recorded the same
   * session first; the plan is already what this session paid for, so that is
   * `session_already_redeemed` as a FACT about the ledger, not a failure of
   * this delivery — and it is reported rather than swallowed. */
  let redemption_recorded: string | null = null;
  if (pendingRedemption && input.ledger) {
    const wrote = await input.ledger.record(pendingRedemption);
    redemption_recorded = wrote.error
      ? (isUniqueViolation(wrote.error) ? "already_recorded_by_another_path" : notRecorded(wrote.error))
      : "recorded";
  }

  const recorded = await record("applied", reason, workspaceId);
  return {
    status: 200,
    body: {
      ok: true,
      received: true,
      verified: true,
      processed: true,
      ...head,
      plan: effect.plan,
      plan_changed: currentPlan !== effect.plan,
      previous_plan: currentPlan || null,
      reason,
      verified_purchase: verified,
      event_recorded: recorded,
      /* null when this event was not a checkout redemption; "recorded" when
       * the ledger row was written after the plan moved; NOT_RECORDED with
       * the reason when the plan moved and the ledger did not take the row —
       * the founder's plan is correct and the record is UNKNOWN, which is a
       * different sentence from either half being wrong. */
      redemption_recorded,
      // Both of these are facts about the SCHEMA, not about the payment.
      stripe_ids_persisted: !out.dropped.includes("stripe_customer_id")
        && !out.dropped.includes("stripe_subscription_id"),
      ordering_guard: !out.dropped.includes("stripe_event_at") && effect.event_created != null,
    },
  };
}
