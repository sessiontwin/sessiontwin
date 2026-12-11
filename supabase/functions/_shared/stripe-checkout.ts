/**
 * Stripe Checkout for the Supabase plane — real code, no keys.
 *
 * ── WHY THIS FILE EXISTS ──────────────────────────────────────────────────
 * Until now `supabase/functions/billing/index.ts` carried a hardcoded
 * `stripeKeysConfigured() { return false }` and answered every checkout action
 * with 501. That was honest about the *stub*, but it also meant that the day
 * the founder pastes real secrets into the project, nothing would happen:
 * somebody would still have to write the checkout. This module is that
 * checkout, written ahead of the secrets, so the only remaining step is
 * configuration — not code (THE-COMPANY.md §38: Unknown means UNKNOWN, and
 * "not configured" is a fact about the environment, not about the software).
 *
 * ── WHAT IT DOES NOT DO ───────────────────────────────────────────────────
 * There are NO keys, price ids, payment links, or secrets in this file, and
 * there never may be. Every value is read from the Edge runtime environment at
 * call time. With the environment empty, `stripeReadiness().configured` is
 * false and the caller must refuse — it must NOT invent a checkout_url, and it
 * must NOT report `stripe_configured: true`.
 *
 * It is also NOT a webhook. `confirm_checkout` asks Stripe directly whether the
 * session was paid, which is a pull, not a push: if the customer closes the tab
 * before the redirect, the plan is not upgraded until someone calls confirm
 * again. A `stripe-webhook` function (as the Base44 plane has) is the durable
 * half and is deliberately not in this slice.
 *
 * ── ENVIRONMENT (Supabase → Project → Edge Functions → Secrets) ───────────
 *   STRIPE_SECRET_KEY       required for API checkout + confirm  (sk_… / rk_…)
 *   STRIPE_PRICE_ID         required for API checkout            (price_…)
 *   STRIPE_PRICE_LABEL      optional; what the customer is told they pay.
 *                           If unset we ASK STRIPE for the price and format it,
 *                           rather than printing a number from a strategy doc.
 *   STRIPE_PAYMENT_LINK_URL fallback checkout when no secret key is set.
 *                           A payment link can start a purchase but cannot
 *                           confirm one — confirm needs the secret key.
 *   STRIPE_PORTAL_URL       customer portal base — the online way to cancel.
 *                           REQUIRED for any checkout: without it Settings →
 *                           Plan offers no Subscribe, billing `status` hands
 *                           out no payment link, and `create_checkout` refuses
 *                           (`cancel_portal_not_configured`) — no subscription
 *                           starts that cannot be cancelled online (legal audit
 *                           L-05; `portalConfigured`).
 *   SITE_URL                origin for success / cancel redirects.
 *
 *   STRIPE_EMPLOYEE_PRICE_ID              } per-employee billing (docs/NOW.md §2,
 *   SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES} founder 2026-08-29). DARK UNTIL BOTH
 *                           are set and valid: the recurring Price charged for
 *                           each employee beyond N, and N itself — the number
 *                           of employees the Company plan includes. "The
 *                           recommended employees" has no fixed count in code,
 *                           so N is theirs to set, never ours to guess. With
 *                           either unset or malformed every checkout, confirm
 *                           and hire is exactly what it was before they
 *                           existed. See `employeeSeatArming` and
 *                           `_shared/employee-seats.ts`.
 *
 * None of these are read at module load. `defaultEnvGet` touches `Deno.env`
 * inside a try/catch so this module also imports cleanly under `node --test`,
 * where the tests inject a fake environment instead of a real one.
 */
/* A server failure names no table: the client gets a code and a sentence,
 * the function log gets the database's own words. See `client-error.ts`. */
import { internalError, logInternalError } from "./client-error.ts";
import { configuredSiteOrigin, SITE_URL_NOT_CONFIGURED } from "./site-origin.ts";

/* What the buyer reads when Stripe refuses to start a checkout. Stripe's own
 * sentence goes to the log only; the body gets one of these, which this
 * repository wrote. One class is named because it is the commonest setup
 * fault and the founder must recognise it from a buyer's screenshot: Stripe
 * answers a missing or mistyped price with "No such price: 'price_…'", and
 * the authored sentence keeps the class and drops the id. Anything else gets
 * the general sentence. */
const CHECKOUT_FAILED_SENTENCE =
  "Stripe did not start the checkout, so nothing was charged. The cause was written to the function log.";
const CHECKOUT_NO_SUCH_PRICE_SENTENCE =
  "Stripe did not start the checkout: No such price is set up for this plan in Stripe, so nothing was charged. The cause was written to the function log.";

/** The authored 502 sentence for a failed checkout start. Never echoes Stripe's text. */
export function checkoutFailureSentence(err: unknown): string {
  const message = String((err as { message?: unknown } | null)?.message ?? "");
  return /^No such price\b/.test(message) ? CHECKOUT_NO_SUCH_PRICE_SENTENCE : CHECKOUT_FAILED_SENTENCE;
}

/** Every environment name this module will ever read. Documentation, not values. */
export const STRIPE_ENV_KEYS = Object.freeze({
  secretKey: "STRIPE_SECRET_KEY",
  priceId: "STRIPE_PRICE_ID",
  priceLabel: "STRIPE_PRICE_LABEL",
  paymentLink: "STRIPE_PAYMENT_LINK_URL",
  portal: "STRIPE_PORTAL_URL",
  site: "SITE_URL",
  licenseSecret: "LICENSE_SIGNING_SECRET",
  /**
   * Optional, YYYY-MM-DD. A license key whose bound issue date is before this
   * is refused by name. This is how a batch of keys is revoked WITHOUT
   * rotating LICENSE_SIGNING_SECRET, which would kill every key sold.
   */
  licenseNotBefore: "LICENSE_ISSUED_NOT_BEFORE",
  /** The recurring Price charged per employee beyond the Company plan's N. */
  employeePriceId: "STRIPE_EMPLOYEE_PRICE_ID",
  /** N — how many live employees the Company plan includes. An integer the founder sets. */
  includedEmployees: "SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES",
});

export type EnvGet = (key: string) => string | undefined;

/**
 * Deno-only reader. No `process.env` fallback on purpose: under `node --test`
 * this must resolve to "nothing is configured" rather than silently picking up
 * a developer's real shell secrets and turning a unit test into a live charge.
 */
export function defaultEnvGet(key: string): string | undefined {
  try {
    // deno-lint-ignore no-explicit-any
    const env = (globalThis as any).Deno?.env;
    if (env && typeof env.get === "function") {
      const v = env.get(key);
      return v == null || v === "" ? undefined : String(v);
    }
  } catch {
    // Deno.env.get throws without --allow-env; absent permission is absent config.
  }
  return undefined;
}

export type StripeEnv = {
  secretKey?: string;
  priceId?: string;
  priceLabel?: string;
  paymentLinkUrl?: string;
  portalUrl?: string;
  siteUrl?: string;
  licenseSecret?: string;
  licenseNotBefore?: string;
  employeePriceId?: string;
  includedEmployees?: string;
};

function clean(v: string | undefined): string | undefined {
  const s = String(v ?? "").trim();
  return s ? s : undefined;
}

export function readStripeEnv(getenv: EnvGet = defaultEnvGet): StripeEnv {
  return {
    secretKey: clean(getenv(STRIPE_ENV_KEYS.secretKey)),
    priceId: clean(getenv(STRIPE_ENV_KEYS.priceId)),
    priceLabel: clean(getenv(STRIPE_ENV_KEYS.priceLabel)),
    paymentLinkUrl: clean(getenv(STRIPE_ENV_KEYS.paymentLink)),
    portalUrl: clean(getenv(STRIPE_ENV_KEYS.portal)),
    siteUrl: clean(getenv(STRIPE_ENV_KEYS.site)),
    licenseSecret: clean(getenv(STRIPE_ENV_KEYS.licenseSecret)),
    licenseNotBefore: clean(getenv(STRIPE_ENV_KEYS.licenseNotBefore)),
    employeePriceId: clean(getenv(STRIPE_ENV_KEYS.employeePriceId)),
    includedEmployees: clean(getenv(STRIPE_ENV_KEYS.includedEmployees)),
  };
}

/**
 * A Stripe restricted or secret key. Shape only — we cannot tell a live key
 * from a revoked one without spending a round trip, and a placeholder like
 * "changeme" must not be allowed to flip the endpoint into claiming it is
 * configured.
 */
export function looksLikeSecretKey(value: unknown): boolean {
  return /^(?:sk|rk)_[A-Za-z0-9_]{8,}$/.test(String(value ?? "").trim());
}

export function looksLikePriceId(value: unknown): boolean {
  return /^price_[A-Za-z0-9_]{4,}$/.test(String(value ?? "").trim());
}

export function looksLikeHttpsUrl(value: unknown): boolean {
  const s = String(value ?? "").trim();
  if (!/^https:\/\//i.test(s)) return false;
  try {
    new URL(s);
    return true;
  } catch {
    return false;
  }
}

export type StripeMode = "checkout_session" | "payment_link" | null;

export type StripeReadiness = {
  /** May this deployment start a real checkout at all? */
  configured: boolean;
  /** How it would start one. */
  mode: StripeMode;
  /** May `confirm_checkout` verify a payment? (payment links cannot.) */
  can_confirm: boolean;
  /** Env names that would have to be set for the full API path. */
  missing: string[];
  /** Env names that are set but malformed — worse than missing, so named. */
  malformed: string[];
  why: string;
};

/**
 * THE REAL CHECK. `configured` is derived only from the environment handed in.
 * There is no branch of this function that returns a constant.
 */
export function stripeReadiness(
  env: StripeEnv | EnvGet = defaultEnvGet,
): StripeReadiness {
  const e: StripeEnv = typeof env === "function" ? readStripeEnv(env) : env;
  const missing: string[] = [];
  const malformed: string[] = [];

  const secretOk = e.secretKey ? looksLikeSecretKey(e.secretKey) : false;
  const priceOk = e.priceId ? looksLikePriceId(e.priceId) : false;
  const linkOk = e.paymentLinkUrl ? looksLikeHttpsUrl(e.paymentLinkUrl) : false;

  if (!e.secretKey) missing.push(STRIPE_ENV_KEYS.secretKey);
  else if (!secretOk) malformed.push(STRIPE_ENV_KEYS.secretKey);
  if (!e.priceId) missing.push(STRIPE_ENV_KEYS.priceId);
  else if (!priceOk) malformed.push(STRIPE_ENV_KEYS.priceId);
  if (e.paymentLinkUrl && !linkOk) malformed.push(STRIPE_ENV_KEYS.paymentLink);

  if (secretOk && priceOk) {
    return {
      configured: true,
      mode: "checkout_session",
      can_confirm: true,
      missing: [],
      malformed,
      why: "Stripe API checkout is configured",
    };
  }
  if (linkOk) {
    return {
      configured: true,
      mode: "payment_link",
      can_confirm: false,
      missing,
      malformed,
      why:
        `${STRIPE_ENV_KEYS.paymentLink} is set, so checkout can start — but a payment link cannot be ` +
        `confirmed server-side. Set ${STRIPE_ENV_KEYS.secretKey} + ${STRIPE_ENV_KEYS.priceId} to activate Pro automatically.`,
    };
  }
  return {
    configured: false,
    mode: null,
    can_confirm: false,
    missing,
    malformed,
    why: malformed.length
      ? `Stripe environment is set but malformed: ${malformed.join(", ")}`
      : `Stripe secrets are not set on this deployment: ${missing.join(", ")}`,
  };
}

/** The one sentence a blocked caller is told to act on. Names no secret values. */
export function stripeSetupInstruction(readiness: StripeReadiness): string {
  const names = (readiness.malformed.length ? readiness.malformed : readiness.missing).join(" + ");
  return (
    `Set ${names || "the Stripe secrets"} in Supabase → Project → Edge Functions → Secrets, ` +
    `then retry. No code change is required.`
  );
}

// ── URLs ───────────────────────────────────────────────────────────────────

/**
 * The origin a paying customer is returned to: SITE_URL's, or null.
 *
 * There is no default origin any more (2026-10-24, `site-origin.ts`). It was
 * the hosted product's own, so a self-hosted plane without SITE_URL sent its
 * customers — mid-payment, with a checkout session id in the URL — to
 * somebody else's site. A checkout that would need it is refused by name
 * (`site_url_not_configured`) before Stripe is asked; billing/status reports
 * `site_url_configured: false` and `success_url: null`.
 */
export function siteOrigin(env: StripeEnv): string | null {
  return configuredSiteOrigin(clean(env.siteUrl));
}

/** Stripe substitutes {CHECKOUT_SESSION_ID}; it must survive un-encoded. null without SITE_URL. */
export function checkoutSuccessUrl(env: StripeEnv, workspaceId: string): string | null {
  const origin = siteOrigin(env);
  if (origin === null) return null;
  return `${origin}/billing-success?session_id={CHECKOUT_SESSION_ID}` +
    `&workspace_id=${encodeURIComponent(workspaceId)}`;
}

/** null without SITE_URL. */
export function checkoutCancelUrl(env: StripeEnv): string | null {
  const origin = siteOrigin(env);
  return origin === null ? null : `${origin}/settings#billing`;
}

/** Payment-link fallback. Returns null when no link is configured — never a guess. */
export function paymentLinkUrl(
  env: StripeEnv,
  workspaceId: string,
  email?: string,
): string | null {
  if (!env.paymentLinkUrl || !looksLikeHttpsUrl(env.paymentLinkUrl)) return null;
  try {
    const u = new URL(env.paymentLinkUrl);
    if (workspaceId) u.searchParams.set("client_reference_id", workspaceId);
    if (email) u.searchParams.set("prefilled_email", email);
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Is an online cancellation path configured at all — independent of whether
 * THIS workspace has a Stripe customer yet? `portalUrl` below needs a customer
 * id, which a free workspace that has never paid does not have, so it cannot
 * answer the question the Subscribe button asks before the first payment
 * (legal audit 2026-11-13, L-05: a recurring charge with no way to cancel
 * online). Same shape test as `portalUrl`, so the two never disagree about
 * what counts as configured.
 */
export function portalConfigured(env: StripeEnv): boolean {
  return Boolean(env.portalUrl && looksLikeHttpsUrl(env.portalUrl));
}

/** The refusal every checkout door gives when `portalConfigured` is false
 * (L-05): no subscription starts without an online way to cancel it. Names
 * the setting, never a value. A function, so no caller can mutate a shared body. */
export const CANCEL_PORTAL_NOT_CONFIGURED = "cancel_portal_not_configured" as const;
export function cancelPortalRefusal(): { status: 503; body: Record<string, unknown> } {
  return {
    status: 503,
    body: {
      ok: false,
      error:
        "No online way to cancel is configured on this deployment, so no subscription can be started. " +
        "No checkout was started. Nothing was charged.",
      reason: CANCEL_PORTAL_NOT_CONFIGURED,
      do:
        `Set ${STRIPE_ENV_KEYS.portal} (an https Stripe customer-portal link) in Supabase → Project → ` +
        "Edge Functions → Secrets, then retry. No code change is required.",
      stripe_configured: true,
      portal_configured: false,
      checkout_url: null,
    },
  };
}

export function portalUrl(env: StripeEnv, customerId?: string | null): string | null {
  if (!env.portalUrl || !looksLikeHttpsUrl(env.portalUrl)) return null;
  if (!customerId) return null;
  try {
    const u = new URL(env.portalUrl);
    u.searchParams.set("customer", String(customerId));
    return u.toString();
  } catch {
    return null;
  }
}

// ── Stripe REST (no SDK — Deno/Edge safe) ──────────────────────────────────

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function defaultFetch(): FetchLike {
  // deno-lint-ignore no-explicit-any
  const f = (globalThis as any).fetch;
  if (typeof f !== "function") throw new Error("fetch is unavailable in this runtime");
  return f.bind(globalThis) as FetchLike;
}

export const STRIPE_API_BASE = "https://api.stripe.com/v1";

/**
 * How long ONE Stripe call may take before it is a failure. A call with no
 * deadline never settles when Stripe never answers, and at the paying moment
 * that is the seat gate: `seatGateBeforeHire` (`employee-seats.ts`) holds a
 * company-wide lease for SEAT_LEASE_TTL_SECONDS = 30 while `setSeatQuantity`
 * runs. Its longest sequential path is five calls — read, write, re-read
 * after a lost create race, write, read-back — so 5 × 5000 ms = 25 s fits
 * inside the lease, and a hung call becomes a thrown error the existing
 * `!sync.ok` refusal and reconcile path already handles. Pinned by
 * `supabase/test/a-stripe-call-has-a-deadline.test.mjs`.
 */
export const STRIPE_TIMEOUT_MS = 5000;

async function stripeApi(
  env: StripeEnv,
  path: string,
  { method = "GET", body, fetchImpl, idempotencyKey }: {
    method?: string;
    body?: Record<string, string>;
    fetchImpl?: FetchLike;
    /** Sent as Stripe's `Idempotency-Key`. Absent ⇒ the header is absent, as it always was. */
    idempotencyKey?: string;
  } = {},
): Promise<Record<string, unknown>> {
  if (!looksLikeSecretKey(env.secretKey)) {
    throw new Error(`${STRIPE_ENV_KEYS.secretKey} is not set`);
  }
  const doFetch = fetchImpl || defaultFetch();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.secretKey}`,
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  /* A deadline on every call, the body included (the signal aborts a body
   * read too), and no followed redirects: Stripe's API never redirects, so a
   * 3xx is answered as the failure it is (`!res.ok`) rather than a hop that
   * would carry the Authorization header somewhere else. A timeout rejects
   * here and reaches the caller like any other Stripe failure. */
  const signal = AbortSignal.timeout(STRIPE_TIMEOUT_MS);
  const res = await doFetch(`${STRIPE_API_BASE}${path}`, {
    method,
    headers,
    body: body ? new URLSearchParams(body).toString() : undefined,
    signal,
    redirect: "manual",
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({})) as Record<string, unknown>;
    const err = data?.error as { message?: string } | undefined;
    throw new Error(err?.message || `Stripe ${res.status}`);
  }
  /* A 2xx whose body cannot be read (timed out mid-body, cut off, not JSON)
   * is NOT an empty success. It used to resolve as `{}`, so a seat write
   * whose body timed out returned as if it had answered; it now throws like
   * any other Stripe failure. */
  let data: Record<string, unknown>;
  try {
    data = await res.json() as Record<string, unknown>;
  } catch (e) {
    throw new Error(`Stripe ${res.status}: the response body could not be read (${(e as Error)?.message || "unknown"})`);
  }
  if (!data || typeof data !== "object") {
    throw new Error(`Stripe ${res.status}: the response body was not an object`);
  }
  return data;
}

/**
 * The one door to the Stripe REST API for a module beside this one —
 * `_shared/employee-seats.ts` reads and sets the seat item through it, so the
 * key, the base URL and the error shape stay in one place.
 */
export async function stripeRequest(
  env: StripeEnv,
  path: string,
  opts: { method?: string; body?: Record<string, string>; fetchImpl?: FetchLike; idempotencyKey?: string } = {},
): Promise<Record<string, unknown>> {
  return await stripeApi(env, path, opts);
}

// ── Per-employee billing: the arming, and the arithmetic ───────────────────
//
// docs/NOW.md §2 (founder, 2026-08-29): Free includes one hired employee, the
// Company plan includes "the recommended employees", and each employee beyond
// those is billed per month. Until 2026-10-04 that third row did not exist in
// code. It exists now and is DARK UNTIL ARMED: nothing below changes a single
// byte any caller sends or receives unless BOTH secrets are set and valid.

/** An N above this is a typo, not a plan. Refused as malformed rather than read. */
export const MAX_INCLUDED_EMPLOYEES = 1000;

export type EmployeeSeatArming =
  | { armed: false; missing: string[]; malformed: string[]; why: string }
  | { armed: true; seat_price_id: string; included: number; why: string };

/**
 * Is per-employee billing armed on this deployment? Derived from the
 * environment handed in, every time — there is no branch that returns a
 * constant. Both names must be present AND well-formed; a half-armed plane is
 * an unarmed one, named, so the founder sees which half is missing.
 *
 * The seat Price may not be the Company Price: quantity on THAT item would
 * re-price the office, not add an employee.
 */
export function employeeSeatArming(env: StripeEnv): EmployeeSeatArming {
  const missing: string[] = [];
  const malformed: string[] = [];
  const seat = clean(env.employeePriceId);
  const included = clean(env.includedEmployees);
  if (!seat) missing.push(STRIPE_ENV_KEYS.employeePriceId);
  else if (!looksLikePriceId(seat) || seat === clean(env.priceId)) malformed.push(STRIPE_ENV_KEYS.employeePriceId);
  let n = NaN;
  if (!included) missing.push(STRIPE_ENV_KEYS.includedEmployees);
  else if (!/^\d+$/.test(included) || (n = Number(included)) > MAX_INCLUDED_EMPLOYEES) {
    malformed.push(STRIPE_ENV_KEYS.includedEmployees);
  }
  if (missing.length || malformed.length) {
    return {
      armed: false,
      missing,
      malformed,
      why: malformed.length
        ? `Per-employee billing is set but malformed: ${malformed.join(", ")}`
        : `Per-employee billing is not armed on this deployment: ${missing.join(", ")}`,
    };
  }
  return { armed: true, seat_price_id: String(seat), included: n, why: "Per-employee billing is armed" };
}

/**
 * seats = max(0, live − included). Both must be non-negative integers: a NaN
 * here is not zero seats, it is a count nobody took, and `x >= NaN` is false —
 * the exact shape in which a cap stops existing. So it throws.
 */
export function seatsBeyondIncluded(live: number, included: number): number {
  for (const [name, v] of [["live", live], ["included", included]] as const) {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
      throw new RangeError(`seatsBeyondIncluded: ${name} must be a non-negative integer, got ${String(v)}`);
    }
  }
  return Math.max(0, live - included);
}

/** How many of the seat Price this session's line items carry (0 when none). */
export function seatQuantityFromSession(
  session: Record<string, unknown> | null | undefined,
  seatPriceId: string,
): number {
  const items = session?.line_items as Record<string, unknown> | undefined;
  const data = Array.isArray(items?.data) ? items?.data as Record<string, unknown>[] : [];
  let total = 0;
  for (const line of data) {
    if (idOf(line?.price) !== seatPriceId) continue;
    const q = Number(line?.quantity);
    // A seat line with no readable quantity is not "no seats" — it is UNKNOWN.
    if (!Number.isInteger(q) || q < 0) return NaN;
    total += q;
  }
  return total;
}

/**
 * The exact form body Stripe receives. Pure, so a test can read it without a network.
 *
 * `consent_collection[terms_of_service]=required` (legal audit 2026-11-13,
 * L-03/L-05): Stripe Checkout shows a terms-of-service checkbox and will not
 * complete the payment until it is ticked. STRIPE REFUSES TO CREATE THE
 * SESSION unless a Terms of Service URL is set in the Stripe Dashboard
 * (Settings → Business → Public details) — a founder step this code cannot
 * take; until it is done `create_checkout` answers with Stripe's refusal and
 * nothing is charged. Pinned by
 * test/a-checkout-asks-for-the-terms-and-names-the-way-out.test.js.
 */
export function checkoutSessionBody(opts: {
  priceId: string;
  workspaceId: string;
  email?: string;
  successUrl: string;
  cancelUrl: string;
  /** Armed only: employees beyond N, as a second line. Absent or 0 ⇒ today's body, to the byte. */
  seat?: { priceId: string; quantity: number } | null;
}): Record<string, string> {
  const body: Record<string, string> = {
    mode: "subscription",
    "line_items[0][price]": opts.priceId,
    "line_items[0][quantity]": "1",
    client_reference_id: opts.workspaceId,
    "metadata[workspace_id]": opts.workspaceId,
    "subscription_data[metadata][workspace_id]": opts.workspaceId,
    success_url: opts.successUrl,
    cancel_url: opts.cancelUrl,
    "consent_collection[terms_of_service]": "required",
  };
  if (opts.email) body.customer_email = opts.email;
  if (opts.seat && opts.seat.quantity > 0) {
    body["line_items[1][price]"] = opts.seat.priceId;
    body["line_items[1][quantity]"] = String(opts.seat.quantity);
  }
  return body;
}

export async function createCheckoutSession(
  env: StripeEnv,
  opts: {
    workspaceId: string;
    email?: string;
    successUrl: string;
    cancelUrl: string;
    seat?: { priceId: string; quantity: number } | null;
  },
  fetchImpl?: FetchLike,
): Promise<{ id: string; url: string }> {
  if (!looksLikePriceId(env.priceId)) {
    throw new Error(`${STRIPE_ENV_KEYS.priceId} is not set — create a recurring Price in Stripe first`);
  }
  const session = await stripeApi(env, "/checkout/sessions", {
    method: "POST",
    body: checkoutSessionBody({ ...opts, priceId: String(env.priceId) }),
    fetchImpl,
  });
  const url = typeof session.url === "string" ? session.url : "";
  if (!url) throw new Error("Stripe returned a session without a url");
  return { id: String(session.id || ""), url };
}

export async function retrieveCheckoutSession(
  env: StripeEnv,
  sessionId: string,
  fetchImpl?: FetchLike,
): Promise<Record<string, unknown>> {
  // `subscription` expanded for its `status` (a cancelled subscription cannot
  // re-upgrade), `line_items` for the price actually bought — neither is on a
  // bare session, and both are verified before a plan moves.
  return await stripeApi(
    env,
    `/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription&expand[]=line_items`,
    { fetchImpl },
  );
}

/**
 * Stripe's own record of a subscription, as it is NOW. A subscription event is
 * a snapshot from when it was created, and Stripe may deliver it after the
 * subscription was cancelled; only this read says whether it is still live.
 */
export async function retrieveSubscription(
  env: StripeEnv,
  subscriptionId: string,
  fetchImpl?: FetchLike,
): Promise<Record<string, unknown>> {
  return await stripeApi(env, `/subscriptions/${encodeURIComponent(subscriptionId)}`, { fetchImpl });
}

export async function retrievePrice(
  env: StripeEnv,
  priceId: string,
  fetchImpl?: FetchLike,
): Promise<Record<string, unknown>> {
  return await stripeApi(env, `/prices/${encodeURIComponent(priceId)}`, { fetchImpl });
}

/** A checkout session belongs to exactly one workspace. Never fall back to "the current one". */
export function workspaceIdFromSession(session: Record<string, unknown> | null | undefined): string | null {
  if (!session) return null;
  const meta = session.metadata as Record<string, unknown> | undefined;
  const sub = session.subscription as Record<string, unknown> | undefined;
  const subMeta = sub && typeof sub === "object" ? sub.metadata as Record<string, unknown> | undefined : undefined;
  const candidate = meta?.workspace_id ?? session.client_reference_id ?? subMeta?.workspace_id;
  const id = String(candidate ?? "").trim();
  return id || null;
}

/**
 * The workspace named by metadata THIS server wrote when it created the
 * session (`checkoutSessionBody` sets both). `client_reference_id` is left
 * out on purpose: on a payment link it is a query parameter the buyer can
 * edit, so it names whoever the buyer typed (audit F190).
 */
export function workspaceIdSetByServer(session: Record<string, unknown> | null | undefined): string | null {
  if (!session) return null;
  const meta = session.metadata as Record<string, unknown> | undefined;
  const sub = session.subscription as Record<string, unknown> | undefined;
  const subMeta = sub && typeof sub === "object" ? sub.metadata as Record<string, unknown> | undefined : undefined;
  const id = String(meta?.workspace_id ?? subMeta?.workspace_id ?? "").trim();
  return id || null;
}

/** Only Stripe's own word counts. `status: "complete"` is not payment. */
export function sessionIsPaid(session: Record<string, unknown> | null | undefined): boolean {
  return String(session?.payment_status ?? "") === "paid";
}

export function subscriptionIdFromSession(session: Record<string, unknown> | null | undefined): string | null {
  const sub = session?.subscription;
  if (typeof sub === "string") return sub || null;
  if (sub && typeof sub === "object") {
    const id = (sub as Record<string, unknown>).id;
    return id ? String(id) : null;
  }
  return null;
}

export function customerIdFromSession(session: Record<string, unknown> | null | undefined): string | null {
  const c = session?.customer;
  if (typeof c === "string") return c || null;
  if (c && typeof c === "object") {
    const id = (c as Record<string, unknown>).id;
    return id ? String(id) : null;
  }
  return null;
}

// ── Purchase verification (DECISIONS-2026-09-06 #6, hole 3) ────────────────
//
// Until 2026-09-17 neither ingest path read `amount_total`, `currency`, `mode`
// or the price against STRIPE_PRICE_ID, and a signed 50-cent one-time charge
// was accepted as a subscription purchase. Every field below is compared to
// what Stripe says the configured Price IS — never to a number in a document
// — and a field Stripe did not send is UNKNOWN, which refuses. Nothing here
// passes on absence.

export type ExpectedCharge = {
  price_id: string;
  /** What `amount_total` must equal: the office, plus each seat when armed. */
  unit_amount: number;
  currency: string;
  /** Armed and the session bought seats: how many, and what Stripe says one costs. */
  seat_quantity?: number;
  seat_unit_amount?: number;
};

export type ExpectedChargeResult =
  | { ok: true; expected: ExpectedCharge }
  | { ok: false; reason: "price_not_configured" | "price_unreadable" | "price_not_recurring" | "seat_price_unreadable" };

/** What the customer must have bought, asked of Stripe. Never a constant. */
export async function expectedCharge(
  env: StripeEnv,
  fetchImpl?: FetchLike,
): Promise<ExpectedChargeResult> {
  if (!looksLikePriceId(env.priceId)) return { ok: false, reason: "price_not_configured" };
  let price: Record<string, unknown>;
  try {
    price = await retrievePrice(env, String(env.priceId), fetchImpl);
  } catch {
    return { ok: false, reason: "price_unreadable" };
  }
  const amount = Number(price.unit_amount);
  const currency = String(price.currency ?? "").trim().toLowerCase();
  if (!Number.isFinite(amount) || amount <= 0 || !currency) return { ok: false, reason: "price_unreadable" };
  if (!price.recurring || typeof price.recurring !== "object") return { ok: false, reason: "price_not_recurring" };
  return { ok: true, expected: { price_id: String(env.priceId), unit_amount: amount, currency } };
}

/**
 * What THIS session must have cost. Unarmed, or armed with no seat line, it is
 * `expectedCharge` and nothing else — the same object, the same refusals. Armed
 * with seats on the session, the office plus each seat, every amount as Stripe
 * describes the Price — never a number from a document. A seat Price Stripe
 * cannot describe (or in another currency, or not recurring) refuses by name:
 * an amount we cannot compute is UNKNOWN, and UNKNOWN does not upgrade.
 */
export async function expectedChargeForSession(
  env: StripeEnv,
  session: Record<string, unknown> | null | undefined,
  fetchImpl?: FetchLike,
): Promise<ExpectedChargeResult> {
  const base = await expectedCharge(env, fetchImpl);
  if (!base.ok) return base;
  const arming = employeeSeatArming(env);
  if (!arming.armed) return base;
  const qty = seatQuantityFromSession(session, arming.seat_price_id);
  if (qty === 0) return base;
  if (!Number.isInteger(qty)) return { ok: false, reason: "seat_price_unreadable" };
  let price: Record<string, unknown>;
  try {
    price = await retrievePrice(env, arming.seat_price_id, fetchImpl);
  } catch {
    return { ok: false, reason: "seat_price_unreadable" };
  }
  const unit = Number(price.unit_amount);
  const currency = String(price.currency ?? "").trim().toLowerCase();
  if (!Number.isFinite(unit) || unit <= 0 || currency !== base.expected.currency) {
    return { ok: false, reason: "seat_price_unreadable" };
  }
  if (!price.recurring || typeof price.recurring !== "object") return { ok: false, reason: "seat_price_unreadable" };
  return {
    ok: true,
    expected: {
      ...base.expected,
      unit_amount: base.expected.unit_amount + unit * qty,
      seat_quantity: qty,
      seat_unit_amount: unit,
    },
  };
}

function idOf(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (value && typeof value === "object") {
    const id = (value as Record<string, unknown>).id;
    return id ? String(id) : null;
  }
  return null;
}

/**
 * The Price on the session. From `line_items` (expanded on the API read) or,
 * failing that, the expanded subscription's first item. Absent stays null —
 * the caller treats null as UNKNOWN and refuses; it never assumes the
 * configured price was the one bought.
 */
export function priceIdFromSession(session: Record<string, unknown> | null | undefined): string | null {
  if (!session) return null;
  const items = session.line_items as Record<string, unknown> | undefined;
  const first = Array.isArray(items?.data) ? (items?.data as unknown[])[0] as Record<string, unknown> | undefined : undefined;
  const fromLine = idOf(first?.price);
  if (fromLine) return fromLine;
  const sub = session.subscription;
  if (sub && typeof sub === "object") {
    const subItems = (sub as Record<string, unknown>).items as Record<string, unknown> | undefined;
    const item = Array.isArray(subItems?.data) ? (subItems?.data as unknown[])[0] as Record<string, unknown> | undefined : undefined;
    return idOf(item?.price);
  }
  return null;
}

/** The expanded subscription's own status word, or null when it was not sent. */
export function subscriptionStatusFromSession(session: Record<string, unknown> | null | undefined): string | null {
  const sub = session?.subscription;
  if (!sub || typeof sub !== "object") return null;
  const s = String((sub as Record<string, unknown>).status ?? "").trim();
  return s || null;
}

/** Only these two mean "paying for it now". `canceled`, `past_due`, `unpaid`, `incomplete*` and `paused` do not. */
export function subscriptionIsLive(status: string | null | undefined): boolean {
  return status === "active" || status === "trialing";
}

export type PurchaseObserved = {
  amount_total: number | null;
  currency: string | null;
  mode: string | null;
  price_id: string | null;
};

export type PurchaseVerdict = { ok: boolean; reason: string; observed: PurchaseObserved };

/** What the session says was bought, with absence kept as null rather than coerced. */
export function observePurchase(session: Record<string, unknown> | null | undefined): PurchaseObserved {
  const amount = session?.amount_total;
  const amountNum = typeof amount === "number" && Number.isFinite(amount) ? amount : null;
  const currency = typeof session?.currency === "string" && session.currency.trim()
    ? session.currency.trim().toLowerCase()
    : null;
  const mode = typeof session?.mode === "string" && session.mode.trim() ? session.mode.trim() : null;
  return { amount_total: amountNum, currency, mode, price_id: priceIdFromSession(session) };
}

/**
 * All four, in a fixed order, each with its own name. The first failure is
 * the reason — a refusal that says "mismatch" without saying WHICH field is
 * a refusal the operator cannot act on.
 */
export function verifyPurchase(
  session: Record<string, unknown> | null | undefined,
  expected: ExpectedCharge,
): PurchaseVerdict {
  const observed = observePurchase(session);
  if (observed.mode == null) return { ok: false, reason: "mode_unknown", observed };
  if (observed.mode !== "subscription") return { ok: false, reason: "mode_not_subscription", observed };
  if (observed.currency == null) return { ok: false, reason: "currency_unknown", observed };
  if (observed.currency !== expected.currency) return { ok: false, reason: "currency_mismatch", observed };
  if (observed.amount_total == null) return { ok: false, reason: "amount_unknown", observed };
  if (observed.amount_total !== expected.unit_amount) return { ok: false, reason: "amount_mismatch", observed };
  if (observed.price_id == null) return { ok: false, reason: "price_unknown", observed };
  if (observed.price_id !== expected.price_id) return { ok: false, reason: "price_mismatch", observed };
  return { ok: true, reason: "purchase_verified", observed };
}

/** Stripe's `created` on a session (unix seconds) as ISO, or null when absent. */
export function sessionCreatedIso(session: Record<string, unknown> | null | undefined): string | null {
  const n = Number(session?.created);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(Math.floor(n) * 1000).toISOString();
}

// ── Redemption ledger (hole 1) ─────────────────────────────────────────────
//
// Injected, like the workspace updater, so the module stays executable under
// `node --test` with no client. `billing/index.ts` binds these to the
// `checkout_redemptions` and `stripe_events` tables; the tests bind stubs and
// prove each refusal by making the stub answer the way the database would.

export type LedgerError = { code?: string; message?: string } | null | undefined;

export type RedemptionRow = {
  session_id: string;
  workspace_id: string;
  source: "confirm_checkout" | "stripe_webhook";
  amount_total: number;
  currency: string;
  mode: string;
  price_id: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  session_created_at: string | null;
};

export type RevocationRow = { event_id?: unknown; event_type?: unknown; event_created_at?: unknown };

export type RedemptionLedger = {
  /** The redemption row for this session in this workspace, or null. */
  find: (sessionId: string, workspaceId: string) => Promise<{ data?: Record<string, unknown> | null; error?: LedgerError }>;
  /** Append. A unique violation on session_id is the race the ledger exists for. */
  record: (row: RedemptionRow) => Promise<{ data?: Record<string, unknown> | null; error?: LedgerError }>;
  /**
   * Applied downgrade events for this workspace at or after `sinceIso`
   * (every one of them when `sinceIso` is null — an UNKNOWN session clock
   * widens the net, it never narrows it).
   */
  revokedSince: (workspaceId: string, sinceIso: string | null) => Promise<{ data?: RevocationRow[] | null; error?: LedgerError }>;
};

/** Postgres 23505 / PostgREST's rendering of it. The database said "already there". */
export function isUniqueViolation(error: LedgerError): boolean {
  if (!error) return false;
  if (String(error.code || "") === "23505") return true;
  return /duplicate key value violates unique constraint/i.test(String(error.message || ""));
}

// ── Price label ────────────────────────────────────────────────────────────

const CURRENCY_SYMBOL: Record<string, string> = {
  usd: "$",
  eur: "€",
  gbp: "£",
  ils: "₪",
};

const INTERVAL_SHORT: Record<string, string> = {
  day: "day",
  week: "wk",
  month: "mo",
  year: "yr",
};

/**
 * Format what Stripe says the customer will be charged.
 *
 * We do not carry a hardcoded "$29/mo" here. A label that disagrees with the
 * Price the customer is actually charged is a lie told by the checkout button,
 * so the number comes from Stripe or it does not come at all (null → the UI
 * renders Unknown and hides the CTA).
 */
export function formatPriceLabel(price: Record<string, unknown> | null | undefined): string | null {
  if (!price) return null;
  const amount = Number(price.unit_amount);
  if (!Number.isFinite(amount)) return null;
  const currency = String(price.currency || "").toLowerCase();
  const symbol = CURRENCY_SYMBOL[currency] || (currency ? `${currency.toUpperCase()} ` : "");
  const major = amount / 100;
  const shown = Number.isInteger(major) ? String(major) : major.toFixed(2);
  const recurring = price.recurring as Record<string, unknown> | undefined;
  if (!recurring) return `${symbol}${shown}`;
  const interval = String(recurring.interval || "");
  const count = Number(recurring.interval_count || 1);
  const short = INTERVAL_SHORT[interval] || interval;
  if (!short) return `${symbol}${shown}`;
  return count > 1 ? `${symbol}${shown}/${count} ${short}` : `${symbol}${shown}/${short}`;
}

/**
 * STRIPE_PRICE_LABEL wins (an operator override is cheaper than a round trip).
 * Otherwise ask Stripe. Any failure yields null — never a guessed price.
 */
export async function resolvePriceLabel(
  env: StripeEnv,
  fetchImpl?: FetchLike,
): Promise<string | null> {
  if (env.priceLabel) return env.priceLabel;
  if (!looksLikeSecretKey(env.secretKey) || !looksLikePriceId(env.priceId)) return null;
  try {
    const price = await retrievePrice(env, String(env.priceId), fetchImpl);
    return formatPriceLabel(price);
  } catch {
    return null;
  }
}

// ── Plan write ─────────────────────────────────────────────────────────────

export type UpdateResult = {
  data?: Record<string, unknown> | null;
  error?: { code?: string; message?: string } | null;
};
export type WorkspaceUpdater = (patch: Record<string, unknown>) => Promise<UpdateResult>;

/**
 * PostgREST schema-cache miss for a column that does not exist on this tip.
 * `workspaces` has no stripe_customer_id / stripe_subscription_id yet (no
 * migration in this slice), so the Stripe ids are written opportunistically
 * and their absence is reported rather than swallowed.
 */
export function isMissingColumnError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (String(error.code || "") === "PGRST204") return true;
  return /column .* (?:does not exist|of relation|in the schema cache)/i.test(String(error.message || ""))
    || /Could not find the '.*' column/i.test(String(error.message || ""));
}

export type UpgradeOutcome = {
  ok: boolean;
  workspace?: Record<string, unknown> | null;
  /** false when the tip has no stripe_* columns — the plan still moved. */
  stripe_ids_persisted: boolean;
  /** This repository's sentence, never the database's (audit F107). */
  error?: string;
  /** The error object the database returned — for the log, never a response. */
  fault?: unknown;
};

/**
 * Move the workspace to Pro. Tries to record the Stripe customer/subscription
 * so a later reconciliation can find them; if the columns are not on this tip,
 * retries with the plan alone and SAYS SO instead of pretending they landed.
 */
export async function upgradeWorkspaceToPro(
  update: WorkspaceUpdater,
  ids: { customerId?: string | null; subscriptionId?: string | null } = {},
): Promise<UpgradeOutcome> {
  const withIds: Record<string, unknown> = { plan: "pro" };
  if (ids.customerId) withIds.stripe_customer_id = ids.customerId;
  if (ids.subscriptionId) withIds.stripe_subscription_id = ids.subscriptionId;

  const hasIds = Object.keys(withIds).length > 1;
  const first = await update(withIds);
  if (!first.error) {
    return { ok: true, workspace: first.data ?? null, stripe_ids_persisted: hasIds };
  }
  if (!hasIds || !isMissingColumnError(first.error)) {
    return { ok: false, stripe_ids_persisted: false, error: "plan update failed", fault: first.error };
  }
  const retry = await update({ plan: "pro" });
  if (retry.error) {
    return { ok: false, stripe_ids_persisted: false, error: "plan update failed", fault: retry.error };
  }
  return { ok: true, workspace: retry.data ?? null, stripe_ids_persisted: false };
}

// ── License activation (not Stripe — the offline path) ─────────────────────

/** Constant-time compare for hex macs. Length difference is not secret. */
export function timingSafeEqualStr(a: string, b: string): boolean {
  const x = String(a ?? "");
  const y = String(b ?? "");
  if (x.length === 0 || y.length === 0) return false;
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

async function hmacHex(secret: string, message: string): Promise<string> {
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

/**
 * ── LICENSE KEYS ARE BOUND TO A COMPANY AND A DATE (hole 2) ───────────────
 *
 * The v1 format (`morn_` + 32 hex + 16 hex mac over `morning-v1:<body>`,
 * shared with `base44/shared/license.js`) named nothing: one key upgraded
 * three workspaces, and revoking it meant rotating the signing secret. It is
 * REFUSED here by name — `legacy_key_format` — not silently, and not by
 * rotating anything. A customer holding a v1 key gets a refusal that says
 * which format the user holds, and the operator mints them a v2 key for them
 * workspace with `mintLicenseKey`.
 *
 * v2:  morn2_<YYYYMMDD>_<workspace uuid>_<32 hex mac>
 *      mac = HMAC-SHA256(secret, "morning-v2:<workspace uuid>:<YYYYMMDD>")[0..32)
 *
 * The workspace id and the issue date are INSIDE the mac input, so a key is
 * good for exactly one company and carries when it was sold. Revocation
 * without rotation: LICENSE_ISSUED_NOT_BEFORE refuses every key issued before
 * a date; `license_activations` (primary key on the key's SHA-256) refuses
 * the second company to try any key.
 */

export const LICENSE_KEY_PREFIX_V2 = "morn2_";
const LICENSE_V1 = /^morn_[a-f0-9]{48}$/;
const LICENSE_V2 = /^morn2_(\d{8})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_([a-f0-9]{32})$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `YYYYMMDD` ↔ `YYYY-MM-DD`, refusing anything that is not a real calendar date. */
export function compactDate(isoDate: string): string | null {
  const m = ISO_DATE.exec(String(isoDate ?? "").trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return `${m[1]}${m[2]}${m[3]}`;
}

export function expandDate(compact: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(compact ?? ""));
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  return compactDate(iso) ? iso : null;
}

function licenseMessage(workspaceId: string, issuedOnIso: string): string {
  return `morning-v2:${workspaceId}:${issuedOnIso}`;
}

/**
 * The operator's minting call — the only writer of a v2 key. Refuses to mint
 * for a malformed workspace id or a date that is not a date, because a key
 * that cannot be verified is a support ticket, not a sale.
 */
export async function mintLicenseKey(
  secret: string,
  workspaceId: string,
  issuedOnIso: string,
): Promise<string> {
  if (!secret) throw new Error(`${STRIPE_ENV_KEYS.licenseSecret} is required to mint a key`);
  const ws = String(workspaceId ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(ws)) {
    throw new Error("workspace id must be a uuid");
  }
  const compact = compactDate(issuedOnIso);
  if (!compact) throw new Error("issue date must be YYYY-MM-DD");
  const mac = (await hmacHex(secret, licenseMessage(ws, issuedOnIso))).slice(0, 32);
  return `${LICENSE_KEY_PREFIX_V2}${compact}_${ws}_${mac}`;
}

/** SHA-256 hex of the key — what the activation ledger stores instead of the key. */
export async function licenseKeyFingerprint(key: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(key ?? "").trim()));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type LicenseVerdict = {
  ok: boolean;
  reason: string;
  /** Set only when the key parsed as v2 — what it claims, before the mac is checked. */
  workspace_id?: string;
  issued_on?: string;
};

/**
 * The whole decision, named. Checked in this order so the first refusal is
 * the one the caller can act on: format → signature → binding → date.
 */
export async function checkLicenseKey(
  key: unknown,
  secret: string | undefined,
  opts: { workspaceId: string; todayIso?: string; notBeforeIso?: string },
): Promise<LicenseVerdict> {
  if (!secret) return { ok: false, reason: "license_not_configured" };
  const raw = String(key ?? "").trim();
  if (LICENSE_V1.test(raw)) return { ok: false, reason: "legacy_key_format" };
  const m = LICENSE_V2.exec(raw);
  if (!m) return { ok: false, reason: "malformed_key" };
  const [, compact, ws, mac] = m;
  const issuedOn = expandDate(compact);
  if (!issuedOn) return { ok: false, reason: "malformed_key" };
  const claim = { workspace_id: ws, issued_on: issuedOn };
  const expected = (await hmacHex(secret, licenseMessage(ws, issuedOn))).slice(0, 32);
  if (!timingSafeEqualStr(expected, mac)) return { ok: false, reason: "invalid_signature", ...claim };
  if (ws !== String(opts.workspaceId ?? "").trim().toLowerCase()) {
    return { ok: false, reason: "key_names_another_workspace", ...claim };
  }
  const today = opts.todayIso ?? new Date().toISOString().slice(0, 10);
  if (issuedOn > today) return { ok: false, reason: "key_issued_in_future", ...claim };
  const notBefore = String(opts.notBeforeIso ?? "").trim();
  if (notBefore) {
    if (!compactDate(notBefore)) return { ok: false, reason: "license_cutoff_malformed", ...claim };
    if (issuedOn < notBefore) return { ok: false, reason: "key_issued_before_cutoff", ...claim };
  }
  return { ok: true, reason: "key_verified", ...claim };
}

/**
 * Boolean face of `checkLicenseKey`, kept for callers that only ask yes/no.
 * A v1 key answers false here — see the section header. No secret ⇒ false.
 */
export async function validLicenseKey(
  key: unknown,
  secret: string | undefined,
  opts: { workspaceId: string; todayIso?: string; notBeforeIso?: string },
): Promise<boolean> {
  return (await checkLicenseKey(key, secret, opts)).ok;
}

// ── Activation ledger (hole 2, the other half) ─────────────────────────────

export type ActivationRow = { key_fingerprint: string; workspace_id: string; issued_on: string };

export type ActivationLedger = {
  find: (fingerprint: string) => Promise<{ data?: Record<string, unknown> | null; error?: LedgerError }>;
  record: (row: ActivationRow) => Promise<{ data?: Record<string, unknown> | null; error?: LedgerError }>;
};

// ── Orchestration ──────────────────────────────────────────────────────────

export type StripeActionResult = { status: number; body: Record<string, unknown> };

export type StripeActionInput = {
  action: string;
  workspaceId: string;
  email?: string;
  sessionId?: string;
  licenseKey?: string;
  env?: StripeEnv;
  fetchImpl?: FetchLike;
  updateWorkspace: WorkspaceUpdater;
  /** Required for confirm_checkout. Absent ⇒ the confirm refuses; it cannot promise once-only. */
  ledger?: RedemptionLedger;
  /** Required for activate_pro. Absent ⇒ the activation refuses; one key could reach three companies. */
  activations?: ActivationLedger;
  /** Injected clock for the license date checks; defaults to today (UTC). */
  todayIso?: string;
  /**
   * Live employees in this workspace, counted from `agents` rows at read time.
   * Read ONLY when per-employee billing is armed. Armed and absent, failed, or
   * not a count ⇒ create_checkout refuses (`employee_seat_check_unreadable`):
   * a checkout that cannot say how many seats it sells would under-bill.
   */
  countLiveEmployees?: () => Promise<{ count: number | null; error?: unknown }>;
};

/**
 * The configured path. The caller (billing/index.ts) has already authenticated,
 * scoped the workspace, and refused when `stripeReadiness().configured` is
 * false — this function is only reached when the environment really carries
 * Stripe. It still re-reads readiness, because a payment link can start a
 * checkout it cannot confirm.
 */
export async function runStripeAction(input: StripeActionInput): Promise<StripeActionResult> {
  const env = input.env || readStripeEnv();
  const readiness = stripeReadiness(env);
  const workspaceId = String(input.workspaceId || "");

  if (!readiness.configured) {
    // Defensive: the caller owns the honest refusal, and it is not this shape.
    return {
      status: 501,
      body: {
        ok: false,
        error: "Stripe is not configured",
        reason: "stripe_not_configured",
        blocked: { missing: "stripe", why: readiness.why, do: stripeSetupInstruction(readiness) },
        stripe_configured: false,
        checkout_url: null,
      },
    };
  }

  if (input.action === "create_checkout") {
    /* NO WAY TO CANCEL ONLINE, NO SUBSCRIPTION (legal audit 2026-11-13,
     * L-05). A recurring charge must come with an online way to stop it.
     * Until 2026-11-16 only Settings → Plan enforced that (it renders no
     * Subscribe without `portal_configured`), so any client that called
     * this action directly — an old tab, a script — could still start one.
     * Refused here, first, for BOTH modes (an API session and a payment
     * link start the same subscription), before Stripe or the team is asked. */
    if (!portalConfigured(env)) return cancelPortalRefusal();

    /* PER-EMPLOYEE BILLING, ARMED ONLY. Unarmed this block reads nothing and
     * `seat` stays null, so the body below is today's to the byte. Armed, a
     * company already past N (a lapsed customer coming back keeps their team)
     * buys those seats with the office, as a second line item. */
    let seat: { priceId: string; quantity: number } | null = null;
    const seatArming = employeeSeatArming(env);
    if (seatArming.armed) {
      let live: number | null = null;
      try {
        const counted = input.countLiveEmployees ? await input.countLiveEmployees() : null;
        if (counted && !counted.error && Number.isInteger(counted.count) && Number(counted.count) >= 0) {
          live = Number(counted.count);
        }
      } catch {
        live = null;
      }
      if (live == null) {
        return {
          status: 503,
          body: {
            ok: false,
            error: "The team could not be counted, so no checkout was started. Nothing was charged.",
            reason: "employee_seat_check_unreadable",
            stripe_configured: true,
            checkout_url: null,
          },
        };
      }
      const quantity = seatsBeyondIncluded(live, seatArming.included);
      if (quantity > 0) {
        if (readiness.mode !== "checkout_session") {
          return {
            status: 503,
            body: {
              ok: false,
              error: "This company has more employees than the Company plan includes, and a payment link cannot bill them. No checkout was started.",
              reason: "employee_seat_billing_unavailable",
              stripe_configured: true,
              checkout_url: null,
            },
          };
        }
        seat = { priceId: seatArming.seat_price_id, quantity };
      }
    }
    if (readiness.mode === "checkout_session") {
      /* No site, no checkout: Stripe would return a paying customer to an
       * origin this plane does not own. Refused before Stripe is asked. */
      const successUrl = checkoutSuccessUrl(env, workspaceId);
      const cancelUrl = checkoutCancelUrl(env);
      if (successUrl === null || cancelUrl === null) {
        return {
          status: SITE_URL_NOT_CONFIGURED.status,
          body: {
            ok: false,
            error: `${SITE_URL_NOT_CONFIGURED.error} No checkout was started. Nothing was charged.`,
            reason: SITE_URL_NOT_CONFIGURED.reason,
            do: SITE_URL_NOT_CONFIGURED.do,
            stripe_configured: true,
            checkout_url: null,
          },
        };
      }
      try {
        const session = await createCheckoutSession(
          env,
          {
            workspaceId,
            email: input.email,
            successUrl,
            cancelUrl,
            seat,
          },
          input.fetchImpl,
        );
        return {
          status: 200,
          body: {
            ok: true,
            stripe_configured: true,
            mode: "checkout_session",
            checkout_url: session.url,
            session_id: session.id,
          },
        };
      } catch (e) {
        /* Stripe's own sentence stays in the log. A 401 reads "Invalid API
         * Key provided: sk_live_****abcd" and a 400 names the price id — the
         * founder's configuration, not the buyer's business — and until
         * 2026-10-11 it went into this body while no log line was written.
         * Pinned by `supabase/test/a-checkout-fault-is-logged-not-shown.test.mjs`. */
        return {
          status: 502,
          body: {
            ok: false,
            ...internalError("billing.create_checkout.stripe", e, checkoutFailureSentence(e)),
            reason: "stripe_checkout_failed",
            stripe_configured: true,
            checkout_url: null,
          },
        };
      }
    }

    const link = paymentLinkUrl(env, workspaceId, input.email);
    if (!link) {
      return {
        status: 501,
        body: {
          ok: false,
          error: "Stripe is not configured",
          reason: "stripe_not_configured",
          blocked: { missing: "stripe", why: readiness.why, do: stripeSetupInstruction(readiness) },
          stripe_configured: false,
          checkout_url: null,
        },
      };
    }
    return {
      status: 200,
      body: {
        ok: true,
        stripe_configured: true,
        mode: "payment_link",
        checkout_url: link,
        // A link cannot be confirmed server-side. Say so in the payload rather
        // than letting /billing-success discover it as a failure.
        confirm_available: false,
        note:
          `Payment link checkout. Pro activates only after ${STRIPE_ENV_KEYS.secretKey} + ` +
          `${STRIPE_ENV_KEYS.priceId} are set (or a Stripe webhook exists on this plane).`,
      },
    };
  }

  if (input.action === "confirm_checkout") {
    const sessionId = String(input.sessionId || "").trim();
    if (!sessionId) {
      return { status: 400, body: { ok: false, error: "session_id required", stripe_configured: true } };
    }
    if (!readiness.can_confirm) {
      return {
        status: 501,
        body: {
          ok: false,
          error: "Payment cannot be confirmed on this deployment",
          blocked: {
            missing: "stripe_api_key",
            why: readiness.why,
            do: stripeSetupInstruction(readiness),
          },
          stripe_configured: true,
          plan_changed: false,
        },
      };
    }

    let session: Record<string, unknown>;
    try {
      session = await retrieveCheckoutSession(env, sessionId, input.fetchImpl);
    } catch (e) {
      // Stripe's sentence to the log, the buyer gets ours (see create_checkout above).
      return {
        status: 502,
        body: {
          ok: false,
          ...internalError(
            "billing.confirm_checkout.session_read",
            e,
            "The payment could not be read from Stripe, so the plan did not change. The cause was written to the function log.",
          ),
          reason: "stripe_session_read_failed",
          stripe_configured: true,
          plan_changed: false,
        },
      };
    }

    // Workspace scoping: a session id from another tenant must never upgrade this one.
    const sessionWs = workspaceIdFromSession(session);
    if (!sessionWs || sessionWs !== workspaceId) {
      return {
        status: 403,
        body: {
          ok: false,
          error: "this payment belongs to a different workspace",
          stripe_configured: true,
          plan_changed: false,
        },
      };
    }
    /* And it must be named by metadata THIS server set, the webhook's rule
     * (F190). `workspaceIdFromSession` above falls through to
     * `client_reference_id`, which on a payment link is a query parameter the
     * buyer types: a stranger who paid once with this workspace's id there
     * would move its plan and write their customer id onto it. Refused before
     * anything is read or written; no ledger row, no patch. */
    if (workspaceIdSetByServer(session) !== workspaceId) {
      return {
        status: 409,
        body: {
          ok: false,
          error: "This payment was not started from this workspace, so it cannot be applied here. Nothing was changed.",
          reason: "workspace_named_by_buyer",
          stripe_configured: true,
          plan_changed: false,
        },
      };
    }
    if (!sessionIsPaid(session)) {
      return {
        status: 402,
        body: {
          ok: false,
          error: "payment not completed yet",
          payment_status: String(session.payment_status ?? "unknown"),
          stripe_configured: true,
          plan_changed: false,
        },
      };
    }

    /* ── THE FOUR HOLES, CLOSED IN A FIXED ORDER ──────────────────────────
     * Each step below refuses with its own name and touches nothing on
     * failure. The order is: what was bought (hole 3) → is it still live →
     * was this session already redeemed (hole 1) → was the plan revoked
     * since this session was created (hole 1, the cancelled customer) →
     * record → move the plan. The record comes BEFORE the plan write so two
     * concurrent confirms of one session cannot both pass a read. */
    // Every reason below is a `reason: "…"` LITERAL, not a positional string:
    // the plane-wide enumerator (`every-refusal-this-plane-can-emit-is-named-
    // somewhere`) scans for that exact shape, and a code it cannot see is a
    // code no test is held to.
    const refuse = (status: number, named: { reason: string }, extra: Record<string, unknown> = {}): StripeActionResult => ({
      status,
      body: { ok: false, error: named.reason.replace(/_/g, " "), ...named, stripe_configured: true, plan_changed: false, ...extra },
    });

    /* The office alone unless per-employee billing is armed AND this session
     * bought seats — then the office plus each seat, priced by Stripe. */
    const expected = await expectedChargeForSession(env, session, input.fetchImpl);
    if (!expected.ok) return refuse(502, { reason: expected.reason });
    const purchase = verifyPurchase(session, expected.expected);
    if (!purchase.ok) {
      return refuse(409, { reason: purchase.reason }, { observed: purchase.observed, expected: expected.expected });
    }

    // Stripe's own word on whether the thing bought is still being paid for.
    // Absent is UNKNOWN and refuses: a session whose subscription cannot be
    // read is not evidence of a live subscription.
    const subStatus = subscriptionStatusFromSession(session);
    if (subStatus == null) return refuse(409, { reason: "subscription_status_unknown" });
    if (!subscriptionIsLive(subStatus)) return refuse(409, { reason: "subscription_not_live" }, { subscription_status: subStatus });

    if (!input.ledger) return refuse(503, { reason: "redemption_ledger_unavailable" });
    const prior = await input.ledger.find(sessionId, workspaceId);
    /* Each ledger fault below keeps its reason word for the buyer and puts the
     * database's cause in the log — before 2026-10-11 the cause was dropped and
     * a refused confirm left the founder nothing to read. */
    if (prior.error) {
      logInternalError("billing.confirm_checkout.redemption_read", prior.error);
      return refuse(503, { reason: "redemption_ledger_unreadable" });
    }
    if (prior.data) {
      return refuse(409, { reason: "session_already_redeemed" }, { redeemed_at: prior.data.redeemed_at ?? null });
    }

    const createdIso = sessionCreatedIso(session);
    const revoked = await input.ledger.revokedSince(workspaceId, createdIso);
    if (revoked.error) {
      logInternalError("billing.confirm_checkout.revocations_read", revoked.error);
      return refuse(503, { reason: "revocations_unreadable" });
    }
    if (Array.isArray(revoked.data) && revoked.data.length > 0) {
      const first = revoked.data[0];
      return refuse(409, { reason: "plan_revoked_since_session" }, {
        revoked_by: { event_id: first.event_id ?? null, event_type: first.event_type ?? null, at: first.event_created_at ?? null },
        session_created_at: createdIso,
      });
    }

    const customerId = customerIdFromSession(session);
    const subscriptionId = subscriptionIdFromSession(session);
    const recorded = await input.ledger.record({
      session_id: sessionId,
      workspace_id: workspaceId,
      source: "confirm_checkout",
      amount_total: purchase.observed.amount_total as number,
      currency: purchase.observed.currency as string,
      mode: purchase.observed.mode as string,
      price_id: purchase.observed.price_id as string,
      stripe_customer_id: customerId,
      stripe_subscription_id: subscriptionId,
      session_created_at: createdIso,
    });
    if (recorded.error) {
      // The database refused the second row: another confirm of this very
      // session got there first. Same answer as the read above would give.
      if (isUniqueViolation(recorded.error)) return refuse(409, { reason: "session_already_redeemed" });
      logInternalError("billing.confirm_checkout.redemption_write", recorded.error);
      return refuse(503, { reason: "redemption_write_failed" });
    }

    const up = await upgradeWorkspaceToPro(input.updateWorkspace, { customerId, subscriptionId });
    if (!up.ok) {
      // The ledger row exists and the plan did not move. Said so by name:
      // a retry of this session is now refused as already redeemed, and an
      // operator has to reconcile — the ledger is append-only on purpose.
      return {
        status: 500,
        body: {
          ok: false,
          ...internalError("billing.confirm_checkout.plan_write", up.fault, up.error || "plan update failed"),
          reason: "plan_write_failed_after_redemption",
          stripe_configured: true,
          plan_changed: false,
          redeemed: true,
        },
      };
    }
    return {
      status: 200,
      body: {
        ok: true,
        stripe_configured: true,
        plan: "pro",
        plan_changed: true,
        redeemed: true,
        verified: purchase.observed,
        stripe_ids_persisted: up.stripe_ids_persisted,
        workspace: up.workspace ? { id: up.workspace.id, plan: up.workspace.plan } : { id: workspaceId, plan: "pro" },
      },
    };
  }

  return { status: 400, body: { ok: false, error: `unknown action: ${input.action}` } };
}

/**
 * `activate_pro` is the offline path — an HMAC license key, not a card. It is
 * deliberately NOT gated on Stripe readiness: a workspace can be granted Pro
 * without any payment processor existing, and conflating the two is how a
 * missing Stripe key would silently disable a working license.
 */
export async function runLicenseActivation(input: StripeActionInput): Promise<StripeActionResult> {
  const env = input.env || readStripeEnv();
  const workspaceId = String(input.workspaceId || "");
  if (!env.licenseSecret) {
    return {
      status: 501,
      body: {
        ok: false,
        error: "license activation is not configured",
        blocked: {
          missing: "license_secret",
          why: `${STRIPE_ENV_KEYS.licenseSecret} is not set on this deployment`,
          do: `Set ${STRIPE_ENV_KEYS.licenseSecret} in Supabase → Project → Edge Functions → Secrets.`,
        },
        plan_changed: false,
      },
    };
  }
  const verdict = await checkLicenseKey(input.licenseKey, env.licenseSecret, {
    workspaceId,
    todayIso: input.todayIso,
    notBeforeIso: env.licenseNotBefore,
  });
  if (!verdict.ok) {
    // Named, so the customer holding a v1 key learns the user holds a v1 key —
    // not "invalid", which is what the operator's own mistake would say too.
    return {
      status: 400,
      body: { ok: false, error: `invalid license key: ${verdict.reason.replace(/_/g, " ")}`, reason: verdict.reason, plan_changed: false },
    };
  }

  if (!input.activations) {
    return { status: 503, body: { ok: false, error: "license ledger unavailable", reason: "license_ledger_unavailable", plan_changed: false } };
  }
  const fingerprint = await licenseKeyFingerprint(input.licenseKey);
  const prior = await input.activations.find(fingerprint);
  if (prior.error) {
    logInternalError("billing.activate_pro.license_read", prior.error);
    return { status: 503, body: { ok: false, error: "license ledger unreadable", reason: "license_ledger_unreadable", plan_changed: false } };
  }
  let alreadyActivated = false;
  if (prior.data) {
    // The same key on the same company again is a no-op, not a second sale;
    // on ANY other company it is the hole this ledger exists to close.
    if (String(prior.data.workspace_id ?? "") !== workspaceId) {
      return { status: 409, body: { ok: false, error: "this license key has already been activated", reason: "license_already_activated", plan_changed: false } };
    }
    alreadyActivated = true;
  } else {
    const recorded = await input.activations.record({
      key_fingerprint: fingerprint,
      workspace_id: workspaceId,
      issued_on: String(verdict.issued_on),
    });
    if (recorded.error) {
      if (isUniqueViolation(recorded.error)) {
        return { status: 409, body: { ok: false, error: "this license key has already been activated", reason: "license_already_activated", plan_changed: false } };
      }
      logInternalError("billing.activate_pro.license_write", recorded.error);
      return { status: 503, body: { ok: false, error: "license ledger write failed", reason: "license_write_failed", plan_changed: false } };
    }
  }

  const up = await upgradeWorkspaceToPro(input.updateWorkspace);
  if (!up.ok) {
    return {
      status: 500,
      body: {
        ok: false,
        ...internalError("billing.activate_pro.plan_write", up.fault, up.error || "plan update failed"),
        reason: "plan_write_failed_after_activation",
        plan_changed: false,
      },
    };
  }
  return {
    status: 200,
    body: {
      ok: true,
      plan: "pro",
      plan_changed: true,
      already_activated: alreadyActivated,
      issued_on: verdict.issued_on,
      workspace: up.workspace ? { id: up.workspace.id, plan: up.workspace.plan } : { id: workspaceId, plan: "pro" },
    },
  };
}
