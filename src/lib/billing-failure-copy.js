/**
 * What /billing-success says when confirm_checkout did not end on Pro.
 *
 * The page used to say "If you paid, Pro may still activate via webhook in a
 * few seconds" for every failure. For most of the plane's answers no code path
 * keeps that promise in a few seconds:
 *
 *   - plan_write_failed_after_redemption (redeemed: true): the redemption row
 *     is written and the plan did not move. Confirming the session again is
 *     refused as already redeemed, and the checkout.session.completed webhook
 *     skips any session the ledger holds (`skip("session_already_redeemed")`
 *     in supabase/functions/_shared/stripe-webhook.ts).
 *   - session_already_redeemed reaches the page only when the re-read plan is
 *     not pro (confirmCheckout in os-api.js): the same two facts apply.
 *   - every other named reason is a refusal, worded as what was refused.
 *
 * Neither of the first two is "never", though: the customer.subscription.*
 * branch of the same webhook moves a free workspace to Pro when Stripe re-reads
 * the subscription as live on the configured Price, and it does not read the
 * redemption ledger. Whether such a later event moves the plan is UNKNOWN to
 * this page, and the copy says exactly that.
 *
 * A 403 is not one answer. The billing function's own gate refuses with 403
 * for owner_only, not_a_member, scope_not_granted and "workspace_id does not
 * match token" before confirm_checkout reads the payment at all; only the
 * error "this payment belongs to a different workspace" is the payment's own
 * workspace check. So the status alone never picks the sentence.
 *
 * Only 402 "payment not completed yet" is a state Stripe can still move, and
 * the way the page learns it moved is the confirm it re-runs on refresh.
 *
 * Pure: reads `err.status`, `err.data` and `err.planAfter` (set by
 * confirmCheckout), mutates nothing, and never calls anything.
 *
 * @param {any} err the error confirmCheckout threw
 * @param {string|null} [sessionId] the Stripe Checkout session id from the URL
 * @returns {{ pill: string, title: string, message: string }}
 */
export function billingFailureCopy(err, sessionId = null) {
  const data = err && typeof err === "object" && err.data && typeof err.data === "object" ? err.data : {};
  const status = statusOf(err);
  const reason = typeof data.reason === "string" && data.reason ? data.reason : null;
  const ref = typeof sessionId === "string" && sessionId ? sessionId : null;
  const quote = ref
    ? `Contact sessiontwin support and quote this payment reference: ${ref}.`
    : "Contact sessiontwin support; the payment reference was missing from this page's address, so take it from your Stripe receipt.";
  const notChanged = data.plan_changed === false;
  const planLine = notChanged
    ? "Your workspace's plan was not changed."
    : "Whether your workspace's plan changed is UNKNOWN — check Settings → Plan.";

  if (reason === "plan_write_failed_after_redemption" || (data.redeemed === true && reason !== "session_already_redeemed")) {
    return {
      pill: "action needed",
      title: "Payment recorded — plan not moved to Pro",
      message:
        "Your payment for this checkout was recorded, but your workspace's plan did not move to Pro. " +
        LATER + " " + quote,
    };
  }

  if (reason === "session_already_redeemed") {
    const plan = typeof err?.planAfter === "string" && err.planAfter ? err.planAfter : null;
    const where = plan
      ? `your workspace is on the ${plan} plan, not Pro`
      : "whether your workspace is on Pro could not be read (UNKNOWN) — Settings → Plan shows it";
    return {
      pill: "action needed",
      title: "Payment already recorded — not on Pro",
      message:
        `This checkout's payment was already recorded once, and ${where}. ` +
        LATER + " If you were charged for it and Settings → Plan does not show Pro, " + quote.charAt(0).toLowerCase() + quote.slice(1),
    };
  }

  if (status === 402 || /payment not completed/i.test(String(data.error || ""))) {
    const ps = typeof data.payment_status === "string" && data.payment_status ? data.payment_status : "UNKNOWN";
    return {
      pill: "not paid yet",
      title: "Payment not completed yet",
      message:
        `Stripe reports this payment as not completed (payment status: ${ps}), so your plan has not moved to Pro. ` +
        "If Stripe completes it, refreshing this page confirms it again; Settings → Plan shows the plan you are on now.",
    };
  }

  const said = String(data.error || "");
  if (!reason && /belongs to a different workspace/i.test(said)) {
    return {
      pill: "refused",
      title: "Refused — a different workspace",
      message:
        "Refused: this payment belongs to a different workspace than the one this page asked to confirm it for. " +
        "Nothing was confirmed. " + planLine,
    };
  }

  if (!reason && /workspace_id does not match token/i.test(said)) {
    return {
      pill: "refused",
      title: "Refused — not your signed-in workspace",
      message:
        "Refused: the workspace this page asked to confirm for is not the workspace you are signed in to. " +
        "Nothing was confirmed. " + planLine,
    };
  }

  if (data.blocked && typeof data.blocked === "object") {
    const why = typeof data.blocked.why === "string" && data.blocked.why ? ` (${data.blocked.why})` : "";
    return {
      pill: "unknown",
      title: "This server cannot confirm payments",
      message:
        `This server cannot confirm a payment itself${why}, so whether your workspace is on Pro is UNKNOWN. ` +
        "Check Settings → Plan for the plan your workspace is on now.",
    };
  }

  if (status !== null && status >= 500) {
    const what = reason ? reason.replace(/_/g, " ") : String(data.error || "") || "no reason given";
    return {
      pill: "failed",
      title: "Confirmation FAILED",
      message: `The confirmation FAILED on our side: ${what}. ${planLine} Refreshing this page runs the confirmation again.`,
    };
  }

  if (reason && REFUSALS[reason]) {
    return {
      pill: "refused",
      title: "Refused",
      message: `Refused: ${REFUSALS[reason](data)} ${planLine}`,
    };
  }

  if (reason) {
    return {
      pill: "refused",
      title: "Refused",
      message: `Refused: the server answered "${reason.replace(/_/g, " ")}". ${planLine}`,
    };
  }

  if (status === 401 || status === 403) {
    const what = said ? `"${said}"` : `HTTP ${status}`;
    return {
      pill: "refused",
      title: "Refused",
      message: `Refused: the server answered ${what}. Nothing was confirmed. ${planLine}`,
    };
  }

  return {
    pill: "unknown",
    title: "Outcome UNKNOWN",
    message:
      "Whether this payment moved your workspace to Pro is UNKNOWN: the confirmation did not return an answer this page can read. " +
      "Check Settings → Plan for the plan your workspace is on now.",
  };
}

function statusOf(err) {
  const s = err?.status ?? err?.cause?.response?.status;
  return Number.isInteger(s) ? s : null;
}

/* Said for both "recorded but not Pro" outcomes. No code path moves the plan
 * on a retry of this checkout; a later customer.subscription.* event can, so
 * whether it does is UNKNOWN — never "never". */
const LATER =
  "Confirming this checkout again is refused, because it is already recorded as used. " +
  "Whether a later update from Stripe moves your workspace to Pro is UNKNOWN — Settings → Plan shows the plan you are on now.";

/** The named refusals of confirm_checkout and of the billing gate in front of
 * it, each said as what was found. */
const REFUSALS = {
  owner_only: () =>
    "only the workspace owner can confirm a payment, and the account you are signed in with is not the owner. " +
    "Nothing was confirmed; the workspace owner can open this page's link and run the confirmation.",
  not_a_member: () =>
    "the account you are signed in with is not a member of the workspace this page asked to confirm for. Nothing was confirmed.",
  scope_not_granted: (d) =>
    `the credential this page used may not confirm payments (scope not granted${typeof d.error === "string" && d.error ? `: ${d.error}` : ""}). Nothing was confirmed.`,
  plan_revoked_since_session: () =>
    "this subscription was cancelled or downgraded after this checkout started, so this checkout cannot move the plan to Pro.",
  subscription_not_live: (d) =>
    `Stripe reports the subscription from this checkout as ${typeof d.subscription_status === "string" && d.subscription_status ? `"${d.subscription_status}"` : "not live"}, not active.`,
  subscription_status_unknown: () =>
    "Stripe's status for the subscription from this checkout could not be read, and an unread status is not a live one.",
  mode_unknown: () => "what this checkout bought could not be read.",
  mode_not_subscription: () => "this checkout was not a subscription purchase.",
  currency_unknown: () => "the currency of this checkout could not be read.",
  currency_mismatch: () => "this checkout was paid in a different currency from the Pro price.",
  amount_unknown: () => "the amount of this checkout could not be read.",
  amount_mismatch: () => "the amount of this checkout does not match the Pro price.",
  price_unknown: () => "the price this checkout bought could not be read.",
  price_mismatch: () => "this checkout bought a different price from Pro.",
};
