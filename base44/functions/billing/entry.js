/**
 * Billing — workspace-scoped subscription (Slack-style: pay per workspace).
 * Stripe Checkout Session (API) or Payment Link fallback; success page confirms too.
 * Security: HMAC licenses, email-normalized membership, payment_status===paid only.
 *
 * ── WHAT THIS ENDPOINT WOULD AND WOULD NOT SAY ────────────────────────────
 *
 * Until 2026-08-11 the only number it ever returned was `usageForWorkspace` —
 * `runs_this_month` against the free cap. That counter moves at mission ENQUEUE,
 * before a Mission row exists and long before any grader has spoken, so the one
 * figure the billing endpoint published had never consulted verification at all.
 * The lane before this one built the reconciliation that says so — `billingTruth`
 * — and reported honestly that nothing called it. A truth nobody reads is not
 * yet a fix.
 *
 * So `status` still answers the cheap question (may I start a run?) in one row
 * read, and `reconciliation` answers the expensive one: what was metered, what a
 * grader passed, and the distance between them. They are two actions rather than
 * one payload because the second reads every mission in the workspace plus its
 * steps and verdicts, and a settings page that polls for a cap would be paying
 * for a ledger walk it never renders.
 *
 * Neither of them prints an amount. There is no per-hour rate in this system —
 * see `amount.why` — and the figure the strategy documents name carries its own
 * [UNVERIFIED] marker there. Multiplying hours by a number from a strategy
 * document is how a plan becomes an invoice without anyone deciding it should.
 */
import { createClientFromRequest } from "npm:@base44/sdk";
import {
  usageForWorkspace,
  billingReconciliation,
  BILLABLE_UNIT,
  PRO_PRICE_LABEL,
  FREE_RUNS_PER_MONTH,
} from "./shared/billing.js";
import {
  stripeConfigured,
  createCheckoutSession,
  retrieveCheckoutSession,
  workspaceIdFromSession,
  sessionIsPaid,
} from "./shared/stripe.js";
import { validLicenseKey } from "./shared/license.js";
import { isWorkspaceMember, can, sessionPrincipal } from "./shared/access.js";
import { publicWorkspace } from "./shared/public-sanitize.js";

function paymentLinkUrl(workspaceId, email) {
  const base = Deno.env.get("STRIPE_PAYMENT_LINK_URL") || Deno.env.get("STRIPE_CHECKOUT_URL");
  if (!base) return null;
  const u = new URL(base);
  u.searchParams.set("client_reference_id", workspaceId);
  if (email) u.searchParams.set("prefilled_email", email);
  return u.toString();
}

function portalUrl(customerId) {
  const base = Deno.env.get("STRIPE_PORTAL_URL");
  if (base && customerId) {
    const u = new URL(base);
    u.searchParams.set("customer", customerId);
    return u.toString();
  }
  return null;
}

function siteOrigin() {
  return Deno.env.get("SITE_URL") || "https://sessiontwin.ai";
}

async function upgradeToPro(sr, workspaceId, patch = {}) {
  const ws = await sr.entities.Workspace.get(workspaceId).catch(() => null);
  if (!ws) return null;
  return sr.entities.Workspace.update(workspaceId, { plan: "pro", ...patch });
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user?.email) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const body = await req.json().catch(() => ({}));
    const action = body.action || "status";
    const sr = base44.asServiceRole;

    const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
    if (!ws) return Response.json({ error: "workspace not found" }, { status: 404 });
    const email = String(user.email || "").trim().toLowerCase();
    const isOwner = String(ws.owner_email || "").trim().toLowerCase() === email;
    const isMember = isWorkspaceMember(ws, email);
    if (!isMember) return Response.json({ error: "forbidden" }, { status: 403 });

    // IAM §3 Billing: view usage is owner/admin/operator/auditor; changing the
    // plan or payment method is owner-only. Unknown actions fall through to the
    // 400 below rather than being gated.
    const BILLING_PERMISSION = {
      status: "billing:view_usage",
      // The reconciliation reports usage against verification. It changes
      // nothing and charges nothing, so it sits with the other read — and the
      // rows it cites are additionally filtered per reader inside the loader,
      // because `billing:view_usage` says you may see the bill, not that you may
      // see every mission behind it.
      reconciliation: "billing:view_usage",
      create_checkout: "billing:manage",
      confirm_checkout: "billing:manage",
      activate_pro: "billing:manage",
    };
    const needed = BILLING_PERMISSION[action];
    if (needed && !can(sessionPrincipal(user, ws), needed, { workspace: ws })) {
      return Response.json({ error: "forbidden" }, { status: 403 });
    }

    if (action === "status") {
      const usage = usageForWorkspace(ws);
      const origin = siteOrigin();
      return Response.json({
        ok: true,
        plan: usage.plan,
        usage,
        price_label: PRO_PRICE_LABEL,
        free_runs: FREE_RUNS_PER_MONTH,
        /* `usage` already carries `unit: "started_run"` and
         * `verification_consulted: false`, so a surface rendering it cannot
         * honestly print "verified" over it. This says where the verified side
         * actually lives, so the absence is a signpost rather than a dead end. */
        billable_unit: BILLABLE_UNIT,
        reconciliation: {
          available: true,
          action: "reconciliation",
          why: "This response counts started runs. What a grader passed, and the distance between "
            + "the two, is a separate read because it walks every mission in the workspace.",
        },
        stripe_configured: stripeConfigured() || Boolean(Deno.env.get("STRIPE_PAYMENT_LINK_URL") || Deno.env.get("STRIPE_CHECKOUT_URL")),
        checkout_url: isOwner ? paymentLinkUrl(ws.id, user.email) : null,
        portal_url: isOwner ? portalUrl(ws.stripe_customer_id) : null,
        success_url: `${origin}/billing-success`,
      });
    }

    if (action === "reconciliation") {
      /* THE WHOLE OBJECT, UNFLATTENED.
       *
       * No summary field, no adjective, no single "verified: true|false". The
       * four hour states exist because three of them would otherwise render as
       * the same 0, and a handler that collapsed them into one number here would
       * undo the only thing this reconciliation is for. The caller gets the
       * states, the citations, the truncation admissions and the refusals, and
       * decides what to show. */
      const truth = await billingReconciliation(sr, { workspace: ws, readerEmail: email });
      return Response.json({ ok: true, truth });
    }

    if (action === "create_checkout") {
      if (!isOwner) return Response.json({ error: "only owner can manage billing" }, { status: 403 });
      const origin = siteOrigin();
      const successUrl = `${origin}/billing-success?session_id={CHECKOUT_SESSION_ID}&workspace_id=${encodeURIComponent(ws.id)}`;
      const cancelUrl = `${origin}/settings#billing`;

      if (stripeConfigured()) {
        const session = await createCheckoutSession({
          workspaceId: ws.id,
          email: user.email,
          successUrl,
          cancelUrl,
        });
        return Response.json({ ok: true, checkout_url: session.url, session_id: session.id });
      }

      const link = paymentLinkUrl(ws.id, user.email);
      if (link) return Response.json({ ok: true, checkout_url: link, mode: "payment_link" });
      return Response.json({
        error: "Stripe is not configured — set STRIPE_SECRET_KEY + STRIPE_PRICE_ID, or STRIPE_PAYMENT_LINK_URL in Base44 secrets",
      }, { status: 503 });
    }

    if (action === "confirm_checkout") {
      if (!isOwner) return Response.json({ error: "only owner can manage billing" }, { status: 403 });
      const sessionId = String(body.session_id || "").trim();
      if (!sessionId) return Response.json({ error: "session_id required" }, { status: 400 });

      const session = await retrieveCheckoutSession(sessionId);
      const wsId = workspaceIdFromSession(session);
      if (wsId !== ws.id) {
        return Response.json({ error: "this payment belongs to a different workspace" }, { status: 403 });
      }
      if (!sessionIsPaid(session)) {
        return Response.json({ error: "payment not completed yet" }, { status: 402 });
      }

      const updated = await upgradeToPro(sr, ws.id, {
        stripe_customer_id: session.customer ?? ws.stripe_customer_id,
        stripe_subscription_id: typeof session.subscription === "string"
          ? session.subscription
          : session.subscription?.id ?? ws.stripe_subscription_id,
      });
      return Response.json({
        ok: true,
        workspace: publicWorkspace(updated),
        usage: usageForWorkspace(updated),
      });
    }

    if (action === "activate_pro") {
      if (!isOwner) return Response.json({ error: "only owner can manage billing" }, { status: 403 });
      const key = String(body.license_key || "").trim();
      const hasSecret = Boolean(
        Deno.env.get("LICENSE_SIGNING_SECRET") || Deno.env.get("MORNING_LICENSE_SECRET"),
      );
      if (!hasSecret) {
        return Response.json({
          error: "license activation is not configured (LICENSE_SIGNING_SECRET missing)",
        }, { status: 503 });
      }
      if (!(await validLicenseKey(key))) {
        return Response.json({ error: "invalid license key" }, { status: 400 });
      }
      const updated = await upgradeToPro(sr, ws.id);
      if (!updated) return Response.json({ error: "workspace not found" }, { status: 404 });
      return Response.json({
        ok: true,
        workspace: publicWorkspace(updated),
        usage: usageForWorkspace(updated),
      });
    }

    return Response.json({ error: "unknown action" }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
