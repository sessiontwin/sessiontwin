/**
 * billing — Settings Plan tab + Stripe Checkout on the Supabase plane.
 *
 * Honesty (THE-COMPANY.md §32 §38 §40): there are no keys, price ids, or
 * payment links in this file, and there never may be. Every Stripe value is
 * read from the Edge runtime environment by `_shared/stripe-checkout.ts` at
 * call time.
 *
 * WHAT CHANGED AND WHY. This endpoint used to answer every checkout action with
 * 501 because `stripeKeysConfigured()` was the literal `return false` — honest
 * about the stub, but it meant nobody could pay even after the founder held
 * real secrets, because the checkout itself had never been written. It is
 * written now. `stripeKeysConfigured()` is a real read of the environment, so:
 *
 *   env empty    → exactly the old behaviour: ok:false, blocked{}, 501,
 *                  stripe_configured:false, checkout_url:null. No fake success,
 *                  no invented URL, nothing pretends to be configured.
 *   env present  → a real Stripe Checkout Session (or the payment-link
 *                  fallback), and confirm upgrades the plan only when Stripe
 *                  itself says payment_status === "paid" AND the session names
 *                  THIS workspace AND (since 2026-09-17, DECISIONS-2026-09-06
 *                  #6) mode / currency / amount_total / price match the
 *                  configured Price as Stripe describes it, the subscription
 *                  is live, the session was never redeemed before, and no
 *                  downgrade was applied since it was created.
 *
 * Neither branch requires a code change to reach the other. That is the point.
 *
 * THE HEADER USED TO SAY "No `stripe-webhook` function on this plane." That was
 * true when it was written and stopped being true when
 * `supabase/functions/stripe-webhook/index.ts` landed — a real function, with
 * HMAC-SHA256 signature verification, a constant-time compare and a ±300s
 * replay window, named in `deploy:supabase` beside this one. It was corrected
 * on 2026-08-30. A status surface that under-reports is still a surface that
 * does not match the system, and a comment is a status surface.
 *
 * WHAT DID NOT CHANGE, AND WHY. `stripe.webhook` below still answers `false`,
 * and that is not the same staleness. `false` there does not mean "no such
 * function"; it means THIS PLANE HAS NEVER SEEN A DELIVERY. Registering the
 * endpoint in Stripe is a dashboard action nobody in this repository can
 * perform or observe, and deploying code is not registering an endpoint.
 * `stripe-webhook/index.ts` says so in its own header, and two suites pin the
 * literal (`supabase/test/stripe-webhook.test.mjs:778`,
 * `supabase/test/stripe-checkout.test.mjs:603`). Flipping it to `true` would be
 * inventing a live loop — §38, and `docs/GO.md`'s "do not invent LIVE". So the
 * boolean stays and `webhook_why` beside it now says what is actually true,
 * plus `webhook_function` naming the endpoint that exists.
 *
 * WHAT WAS TRIED AND PUT BACK. This first read the webhook's signing secret
 * through the shared webhook module's readiness helper, so the surface could
 * report the one webhook fact an Edge invocation CAN measure — whether that
 * secret is present in this deployment's environment. TWO graders refuse it,
 * both of them another lane's, and neither is edited here or routed around:
 * `supabase/test/stripe-webhook.test.mjs:733` forbids this file from naming
 * that module at all (a blast-radius assertion from the commit that added the
 * webhook — "the slice did not touch the checkout path" — since hardened into a
 * standing prohibition), and `test/settings-stripe-honesty.test.js:192` forbids
 * this file from naming any Stripe secret environment variable. The extra field
 * was dropped instead of the guards. Reported as a finding on 2026-08-30.
 *
 * NOT SOLVED HERE (do not read this as done):
 *  - `confirm_checkout` is a pull from /billing-success; a customer who closes
 *    the tab stays un-upgraded until someone confirms again. Until a delivery is
 *    observed, renewals and cancellations are not ingested as far as this
 *    surface can prove, so `plan` can drift from Stripe's truth.
 *  - `workspaces` has no stripe_customer_id / stripe_subscription_id columns on
 *    this tip. The ids are written opportunistically and their absence is
 *    reported as `stripe_ids_persisted:false` rather than swallowed.
 *  - `usage.verification_consulted` is still false: the meter counts started
 *    runs at enqueue, not what a verifier passed.
 */
import { resolveAuth, json, corsPreflight, workspaceForEmail, WorkspaceLookupFailed } from "../_shared/auth.ts";
import { isWorkerCredential, isWorkspaceOwner, requireScope } from "../_shared/iam.ts";
import { planHasUnlimitedRuns, planOf, runsAllowance, runsUsedThisPeriod } from "../_shared/plan-limits.ts";
import {
  paymentLinkUrl,
  portalUrl,
  portalConfigured,
  readStripeEnv,
  resolvePriceLabel,
  runLicenseActivation,
  runStripeAction,
  siteOrigin,
  stripeReadiness,
  stripeSetupInstruction,
} from "../_shared/stripe-checkout.ts";
import { liveEmployeeCount, seatStatus } from "../_shared/employee-seats.ts";
import { logged } from "../_shared/log.ts";
import { readJsonBody } from "../_shared/request-body.ts";
/* A server failure names no table: the client gets a code and a sentence,
 * the function log gets the database's own words. See `_shared/client-error.ts`. */
import { internalError } from "../_shared/client-error.ts";

/**
 * D5 is live Stripe + ≥2 pays. A REAL read of the deployment environment —
 * never a constant, in either direction. False here means the environment is
 * empty, not that the feature is unbuilt.
 */
function stripeKeysConfigured(): boolean {
  return stripeReadiness().configured;
}

/** Changing the plan or moving money is owner-only (Base44 IAM §3 billing:manage). */
const MANAGE_ACTIONS = ["create_checkout", "confirm_checkout", "activate_pro"];

Deno.serve(logged("billing", async (req) => {
  if (req.method === "OPTIONS") return corsPreflight();
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const read = await readJsonBody(req);
  if (!read.ok) return read.response;
  const body = read.body;
  const action = String(body.action || "status");

  const auth = await resolveAuth(req);
  /* Signed in, but their company could not be looked up (C4): a degraded
   * plane, not "who are you". Its own status and reason, so the SPA shows the
   * outage instead of an empty company or a sign-in wall. */
  if (auth.mode === "none" && auth.status) return json({ error: auth.error, reason: auth.reason }, auth.status);
  if (auth.mode === "none") return json({ error: auth.error || "Unauthorized" }, 401);
  let { sr, workspace, email } = auth;

  if (auth.mode === "user_jwt" && (!workspace?.id || workspace._pending_ensure)) {
    /* A failed lookup throws rather than answering "no company"; say so
     * instead of falling through to a "workspace_id required" that is false. */
    let existing;
    try {
      existing = await workspaceForEmail(sr, email);
    } catch (e) {
      if (!(e instanceof WorkspaceLookupFailed)) throw e;
      return json({
        error: "Your company could not be looked up just now — nothing is missing; try again in a moment.",
        reason: "workspace_read_failed",
      }, 503);
    }
    if (existing) workspace = existing;
  }

  const bodyWs = body.workspace_id ? String(body.workspace_id) : "";
  let workspaceId = String(workspace?.id || bodyWs || "");
  if (bodyWs && workspace?.id && bodyWs !== String(workspace.id)) {
    return json({ error: "workspace_id does not match token" }, 403);
  }
  if (!workspaceId && bodyWs) workspaceId = bodyWs;

  if (!workspaceId) return json({ error: "workspace_id required" }, 400);

  /* A failed read is not "no such company": answered 404, the bill page
   * tells them the company the user is signed into does not exist. */
  const { data: ws, error: wsErr } = await sr.from("workspaces").select("*").eq("id", workspaceId).maybeSingle();
  if (wsErr) {
    /* `detail` stays an explicit null so the SPA's Unknown state reads it;
     * the database's sentence goes to the log only (F107). */
    return json({
      ...internalError(
        "billing.workspace_read",
        wsErr,
        "Your company could not be looked up just now — nothing is missing; try again in a moment.",
      ),
      reason: "workspace_read_failed",
      detail: null,
    }, 503);
  }
  if (!ws) return json({ error: "workspace not found" }, 404);

  const who = String(email || "").toLowerCase();
  const members = Array.isArray(ws.member_emails)
    ? (ws.member_emails as string[]).map((e) => String(e).toLowerCase())
    : [];
  const owner = isWorkspaceOwner(ws, email);
  /* THE WORKER IS NOT A MEMBER OF THE COMPANY (2026-09-17, completing the
   * CLI-token scoping). `auth.mode === "cli_token"` stood in this list, so a
   * machine credential could READ the bill — the plan, the price label, the
   * quota — even after the manage actions were closed to it. iam.ts's
   * CLI_TOKEN_SCOPES carries no billing scope, and `morning` never calls this
   * function at all: `morning upgrade` prints a URL (bin/morning.js:252) and
   * nothing in lib/ posts here. A grant no caller uses is not a convenience,
   * it is the next session's surprise. Service tokens stay: they are the
   * governed integration principal, and the manage gate below still asks them
   * for billing:manage by scope. */
  /* THE WORKER IS NOT A MEMBER OF THE COMPANY, AND `owner` DOES NOT SAY SO.
   *
   * `auth.mode === "cli_token"` stood in the list below, and removing it
   * changed nothing — measured, not assumed: `resolveAuth` puts the OWNER's
   * email on a cli_token principal, so `owner` is already true and the machine
   * credential read the bill through that instead. The manage actions are
   * closed to it by scope (CLI_TOKEN_SCOPES carries no billing scope), but the
   * plan, the price label and the quota were readable by a token that lives on
   * a laptop. `morning` never calls this function at all — `morning upgrade`
   * prints a URL (bin/morning.js) and nothing in lib/ posts here — so this
   * closes a grant with no caller, which is the kind that surprises the next
   * session. The refusal is named for what is missing rather than for who is
   * asking, so it reads the same as every other scope refusal on this plane. */
  if (auth.mode === "cli_token") {
    return json({ error: "a machine credential may not read or change billing", reason: "scope_not_granted" }, 403);
  }
  /* The hosted worker's token is the Mac's worker on another host, and a
   * service_token BY MODE — so `auth.mode === "service_token"` below admitted
   * it as a reader of the bill the Mac cannot read (verifier, 2026-10-12).
   * Never wider than the Mac: the same refusal, by principal. */
  if (isWorkerCredential(auth)) {
    return json({ error: "a machine credential may not read or change billing", reason: "scope_not_granted" }, 403);
  }
  const memberOk = owner
    || members.includes(who)
    || auth.mode === "service_token";
  if (!memberOk) return json({ error: "forbidden", reason: "not_a_member" }, 403);

  /* Reading the bill is member-wide; changing it is not. A teammate who can see
   * the plan must not be able to start a subscription on the owner's card or
   * flip the workspace to Pro. Service tokens must additionally carry the scope
   * (requireScope fails closed on an unknown scope). */
  if (MANAGE_ACTIONS.includes(action)) {
    if (!owner) {
      return json({ error: "only owner can manage billing", reason: "owner_only" }, 403);
    }
    const scoped = requireScope(auth, "billing:manage");
    if (!scoped.ok) return json({ error: scoped.error, reason: scoped.reason }, scoped.status);
  }
  /* READING THE BILL IS A READ, AND A MACHINE ASKS FOR IT BY SCOPE (F106,
   * 2026-09-29). `requireReadScope` stood at the top of workspace/index.ts
   * only; `resolveAuth` puts the owner's email on a service token, so `owner`
   * was true here and a token minted with `scopes: []` read the plan, the
   * owner's prefilled checkout link and their Stripe customer id. A browser
   * session passes `requireScope` untouched. The owner-only links go to a
   * machine only with `billing:manage`, the scope that already gates changing
   * the bill. */
  if (action === "status") {
    const read = requireScope(auth, "workspace:read");
    if (!read.ok) return json({ error: read.error, reason: read.reason }, read.status);
  }
  const ownerLinks = owner && requireScope(auth, "billing:manage").ok;

  const plan = planOf(ws);
  /* SPENT IN THIS PERIOD, not since signup. `runs_used` is a raw counter and
   * `runs_month_key` says which month it counts (20260824140000). Between the
   * 1st and them first run of the month the stored counter still holds last
   * month's three, and a meter printing 3/3 over a workspace that has three runs
   * available is the same lie the reset was written to end. */
  const runsUsed = runsUsedThisPeriod(ws);
  const runsLimit = ws.runs_limit == null ? null : Number(ws.runs_limit);
  /* The same derivation the gate uses. This said `plan === "founder" || runsLimit
   * == null`, which called a paying customer capped while `usageDisplay` on them
   * screen called their unlimited and `reserve_mission_run` refused their outright —
   * three answers to one question. See _shared/plan-limits.ts. */
  const unlimited = planHasUnlimitedRuns(plan) || runsLimit == null;
  const env = readStripeEnv();
  const readiness = stripeReadiness(env);
  /* PER-EMPLOYEE BILLING reads the team from rows at the moment of asking —
   * never a stored count (docs/NOW.md §2, `_shared/employee-seats.ts`). Only
   * called while it is armed; unarmed, nothing here reads `agents`. A failed
   * read is `count: null`, which the checkout refuses rather than under-bills. */
  const readTeam = async () => {
    const { data, error } = await sr.from("agents").select("id, status, hire_phase").eq("workspace_id", workspaceId);
    return error ? { rows: null, error } : { rows: (data || []) as Record<string, unknown>[], error: null };
  };
  const countLiveEmployees = async () => {
    const team = await readTeam();
    return team.rows ? { count: liveEmployeeCount(team.rows), error: null } : { count: null, error: team.error };
  };

  if (action === "status") {
    /* checkout_url in `status` is only ever a configured payment link. With the
     * environment empty this is null, and price_label is null rather than a
     * number copied out of a strategy document. When the API checkout is
     * configured the link is not handed out at all: `create_checkout` is the
     * door there, and a link's editable client_reference_id is refused by the
     * webhook as `workspace_named_by_buyer` (F190). */
    /* And never without an online way to cancel (L-05): a payment link starts
     * the same subscription `create_checkout` refuses without a portal. */
    const link = readiness.mode === "payment_link" && ownerLinks && portalConfigured(env) ? paymentLinkUrl(env, workspaceId, email) : null;
    const priceLabel = readiness.configured ? await resolvePriceLabel(env) : null;
    /* Present only while armed on a Company workspace: the derived seat count
     * beside Stripe's, so a dismiss whose sync failed shows as drift
     * (`in_sync: false`) without a column remembering it. Unarmed the key is
     * absent and this answer is byte for byte what it was. */
    const employeeSeats = await seatStatus({ env, workspace: ws, readTeam, requestKey: "status" });
    return json({
      ok: true,
      platform: "supabase",
      plan,
      /* The one allowance object every surface reads — plan, spent-in-period,
       * limit (null when unlimited), remaining, and the period it belongs to. */
      usage: { ...runsAllowance(ws), verification_consulted: false },
      price_label: priceLabel,
      free_runs: unlimited ? null : runsLimit,
      billable_unit: "started_run",
      reconciliation: {
        available: false,
        why: "Verification reconciliation deferred on Supabase MVP",
      },
      stripe_configured: stripeKeysConfigured(),
      stripe: {
        mode: readiness.mode,
        can_confirm: readiness.can_confirm,
        missing: readiness.missing,
        malformed: readiness.malformed,
        why: readiness.why,
        /* STAYS FALSE, AND IT IS NOT THE STALE HALF. This is "no delivery has
         * ever been observed by this plane", not "no such function". The
         * function exists, verifies signatures and is deployed by the same
         * script as this one; whether Stripe has been pointed at it is a
         * dashboard fact no code here can read. `true` would be an invented
         * LIVE claim (§38). It moves when a delivery is recorded, not when a
         * file is committed. */
        webhook: false,
        /* The old string here said "No stripe-webhook function on the Supabase
         * plane", which was the actual lie: the function exists, verifies
         * signatures, and is deployed by the same script as this endpoint.
         * What is still unknown — and what the `false` above is about — is
         * whether Stripe has been pointed at it and whether anything has ever
         * arrived. Neither is readable from here. */
        webhook_function: "stripe-webhook",
        webhook_why: "stripe-webhook is deployed by the same script as this endpoint, but no delivery has ever been observed from this plane — until one is, renewals and cancellations are not ingested as far as this surface can prove",
      },
      checkout_url: link,
      portal_url: ownerLinks ? portalUrl(env, ws.stripe_customer_id as string | null) : null,
      /* Whether ANY online way to cancel is configured (STRIPE_PORTAL_URL),
       * before this workspace has a Stripe customer — `portal_url` above is
       * null for every company that has never paid, so it cannot answer the
       * Subscribe button's question. Settings → Plan renders no Subscribe
       * without it (legal audit L-05). A boolean about this deployment's
       * configuration, not a link: nothing here is owner-only. */
      portal_configured: portalConfigured(env),
      /* null, and site_url_configured false, when SITE_URL is unset: there
       * is no fallback origin (`_shared/site-origin.ts`), and a checkout is
       * refused as site_url_not_configured before Stripe is asked. */
      success_url: siteOrigin(env) === null ? null : `${siteOrigin(env)}/billing-success`,
      site_url_configured: siteOrigin(env) !== null,
      note: readiness.configured
        ? "Stripe Checkout is configured on this deployment"
        : "Founder unlimited on Supabase tip — Stripe Checkout is not configured on this deployment",
      ...(employeeSeats ? { employee_seats: employeeSeats } : {}),
    });
  }

  if (action === "create_checkout" || action === "confirm_checkout") {
    if (!stripeKeysConfigured()) {
      return json({
        ok: false,
        error: "Stripe is not configured",
        reason: "stripe_not_configured",
        blocked: {
          missing: "stripe",
          why: readiness.why,
          do: stripeSetupInstruction(readiness),
          missing_env: readiness.missing,
        },
        stripe_configured: false,
        checkout_url: null,
      }, 501);
    }
    const out = await runStripeAction({
      action,
      workspaceId,
      email,
      sessionId: body.session_id ? String(body.session_id) : "",
      env,
      countLiveEmployees,
      updateWorkspace: async (patch) => {
        const { data, error } = await sr.from("workspaces").update(patch).eq("id", workspaceId).select("*").maybeSingle();
        return { data, error };
      },
      /* THE REDEMPTION LEDGER (20260917100000). A session moves a plan once:
       * the row is written BEFORE the plan, `session_id` is unique in the
       * database, and a downgrade recorded in `stripe_events` after the
       * session was created refuses the bookmarked /billing-success that made
       * a cancelled customer Pro again (DECISIONS-2026-09-06 #6). */
      ledger: {
        find: async (sessionId, wsId) => {
          const { data, error } = await sr.from("checkout_redemptions")
            .select("id, redeemed_at, source")
            .eq("workspace_id", wsId)
            .eq("session_id", sessionId)
            .maybeSingle();
          return { data, error };
        },
        record: async (row) => {
          const { data, error } = await sr.from("checkout_redemptions")
            .insert({ ...row, workspace_id: workspaceId })
            .select("id, redeemed_at")
            .maybeSingle();
          return { data, error };
        },
        revokedSince: async (wsId, sinceIso) => {
          let q = sr.from("stripe_events")
            .select("event_id, event_type, event_created_at")
            .eq("workspace_id", wsId)
            .eq("resolution", "applied")
            .eq("plan", "free");
          // An UNKNOWN session clock widens the net to every revocation ever.
          if (sinceIso) q = q.gte("event_created_at", sinceIso);
          const { data, error } = await q.order("event_created_at", { ascending: false }).limit(5);
          return { data, error };
        },
      },
    });
    return json(out.body, out.status);
  }

  if (action === "activate_pro") {
    const out = await runLicenseActivation({
      action,
      workspaceId,
      email,
      licenseKey: body.license_key ? String(body.license_key) : "",
      env,
      updateWorkspace: async (patch) => {
        const { data, error } = await sr.from("workspaces").update(patch).eq("id", workspaceId).select("*").maybeSingle();
        return { data, error };
      },
      /* THE ACTIVATION LEDGER (20260917100000). Keyed by the key's SHA-256;
       * the lookup is deliberately cross-workspace — it asks whether ANY
       * company already holds this key, which is the question. It reads the
       * two columns it compares and returns neither to the caller. */
      activations: {
        find: async (fingerprint) => {
          const { data, error } = await sr.from("license_activations")
            .select("key_fingerprint, workspace_id")
            .eq("key_fingerprint", fingerprint)
            .maybeSingle();
          return { data, error };
        },
        record: async (row) => {
          const { data, error } = await sr.from("license_activations")
            .insert({ ...row, workspace_id: workspaceId })
            .select("key_fingerprint")
            .maybeSingle();
          return { data, error };
        },
      },
    });
    return json(out.body, out.status);
  }

  return json({ error: `unknown action: ${action}` }, 400);
}));
