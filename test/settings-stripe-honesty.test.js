/**
 * Settings billing honesty — THE-COMPANY.md §32 §38 §40.
 *
 * Settings must never imply Stripe when stripe_configured is false.
 * Founder unlimited is labelled as such, not "pro".
 * Checkout error stays an error, not a fake success.
 *
 * Mutation: Checkout CTA or "Stripe connected" while stripe_configured is
 * false, founder labelled Pro, checkout error treated as success, or
 * billing stub returning ok:true / a checkout_url → this file goes red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SETTINGS = join(root, "src/pages/Settings.jsx");
const BILLING = join(root, "supabase/functions/billing/index.ts");

function codeOnly(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

function loadHonesty() {
  const src = readFileSync(SETTINGS, "utf8");
  const start = src.indexOf("export function stripeConfigured");
  const end = src.indexOf("export default function Settings");
  assert.ok(start >= 0 && end > start, "billing honesty helpers missing from Settings.jsx");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function(
    "UNKNOWN",
    `${slice}\nreturn { stripeConfigured, planHeading, planSummary, stripeStatusLabel, mayRenderCheckoutCta, mayRenderStripePortal, interpretCheckoutResponse };`,
  );
  return fn("Unknown");
}

const src = readFileSync(SETTINGS, "utf8");
const billingSrc = readFileSync(BILLING, "utf8");
const billingCode = codeOnly(billingSrc);
const honesty = loadHonesty();

const planTab = (() => {
  const start = src.indexOf('{tab === "plan"');
  const end = src.indexOf('{tab === "team"');
  assert.ok(start >= 0 && end > start, "Plan tab missing from Settings.jsx");
  return src.slice(start, end);
})();
const planTabCode = codeOnly(planTab);

const checkoutBranch = (() => {
  const start = billingSrc.indexOf('action === "create_checkout"');
  const end = billingSrc.indexOf("unknown action");
  assert.ok(start >= 0 && end > start, "checkout action branch missing from billing stub");
  return billingSrc.slice(start, end);
})();

const notConfigured = {
  plan: "founder",
  stripe_configured: false,
  price_label: "$29/mo",
  portal_url: "https://billing.stripe.com/p/session/test",
  checkout_url: "https://checkout.stripe.com/c/pay/cs_test_fake",
  free_runs: 3,
};

describe("Settings never implies Stripe when stripe_configured is false", () => {
  it("Checkout CTA is refused while stripe_configured is false", () => {
    assert.equal(honesty.mayRenderCheckoutCta(notConfigured, true), false);
    assert.equal(honesty.mayRenderCheckoutCta({
      plan: "free",
      stripe_configured: false,
      price_label: "$29/mo",
    }, true), false);
    assert.equal(honesty.mayRenderCheckoutCta({
      plan: "free",
      stripe_configured: false,
      price_label: "$29/mo",
    }, true), false);
    /* portal_configured added 2026-11-13 (legal audit L-05). This case used
     * to assert the CTA renders with NO cancellation path configured — that
     * was the defect: a recurring charge nobody could stop online. */
    assert.equal(honesty.mayRenderCheckoutCta({
      plan: "free",
      stripe_configured: true,
      price_label: "$29/mo",
      portal_configured: true,
    }, true), true);
    assert.equal(honesty.mayRenderCheckoutCta({
      plan: "free",
      stripe_configured: true,
      price_label: "$29/mo",
    }, true), false, "Subscribe renders with no online way to cancel (L-05)");
    assert.equal(honesty.mayRenderCheckoutCta({
      plan: "free",
      stripe_configured: true,
      price_label: "$29/mo",
      portal_configured: true,
    }, false), false);
    assert.equal(honesty.mayRenderStripePortal(notConfigured, true), false);
  });

  it("status pill is Stripe not configured, never Stripe connected, when false", () => {
    assert.equal(honesty.stripeConfigured(notConfigured), false);
    assert.equal(honesty.stripeConfigured({ stripe_configured: false }), false);
    assert.equal(honesty.stripeConfigured({}), false);
    assert.equal(honesty.stripeConfigured(null), false);
    assert.equal(honesty.stripeStatusLabel(notConfigured), "Stripe not configured");
    assert.notEqual(honesty.stripeStatusLabel(notConfigured), "Stripe connected");
    assert.equal(honesty.stripeStatusLabel({ stripe_configured: true }), "Stripe connected");
  });

  it("Plan tab JSX gates Subscribe / portal / connected copy on the helpers", () => {
    assert.match(planTabCode, /mayRenderCheckoutCta\(billing, isOwner\)/);
    assert.match(planTabCode, /mayRenderStripePortal\(billing, isOwner\)/);
    assert.match(planTabCode, /stripeStatusLabel\(billing\)/);
    assert.match(planTabCode, /Subscribe ·/);
    const subscribeIdx = planTabCode.indexOf("Subscribe ·");
    const ctaGateIdx = planTabCode.indexOf("mayRenderCheckoutCta");
    assert.ok(ctaGateIdx >= 0 && ctaGateIdx < subscribeIdx, "Subscribe CTA must sit inside mayRenderCheckoutCta");
    const connectedIdx = planTab.indexOf('"Stripe connected"');
    const helperIdx = src.indexOf("export function stripeStatusLabel");
    assert.ok(helperIdx >= 0 && connectedIdx === -1, "Plan tab must not hardcode Stripe connected");
    assert.match(planTabCode, /Stripe Checkout is not configured/);
    assert.doesNotMatch(planTabCode, /Stripe connected/);
  });
});

describe("Founder unlimited is labelled, not pro", () => {
  it("founder heading is Founder unlimited, never Pro", () => {
    assert.equal(honesty.planHeading({ plan: "founder" }), "Founder unlimited");
    assert.notEqual(honesty.planHeading({ plan: "founder" }), "Pro");
    assert.notEqual(honesty.planHeading({ plan: "founder" }), "pro");
    assert.match(honesty.planSummary({ plan: "founder", stripe_configured: false }), /Founder unlimited/i);
    assert.doesNotMatch(honesty.planSummary({ plan: "founder", stripe_configured: false }), /\bpro\b/i);
    assert.equal(honesty.planHeading({ plan: "pro" }), "Pro");
    assert.equal(honesty.planHeading(null), "Unknown");
  });

  it("Plan tab renders planHeading, not a founder→Pro ternary", () => {
    assert.match(planTabCode, /planHeading\(billing\)/);
    assert.doesNotMatch(planTabCode, /plan === "founder" \? "Pro"/);
    assert.match(src, /Founder unlimited/);
  });
});

describe("Checkout error path stays an error, not a fake success", () => {
  it("interpretCheckoutResponse refuses errors, missing URLs, and URLs while unconfigured", () => {
    const err = honesty.interpretCheckoutResponse({
      error: "Stripe is not configured",
      stripe_configured: false,
    });
    assert.equal(err.ok, false);
    assert.match(err.error, /Stripe is not configured/);

    const blocked = honesty.interpretCheckoutResponse({
      blocked: { missing: "stripe" },
      stripe_configured: false,
    });
    assert.equal(blocked.ok, false);

    const fakeUrl = honesty.interpretCheckoutResponse({
      ok: true,
      checkout_url: "https://checkout.stripe.com/c/pay/cs_test_fake",
      stripe_configured: false,
    });
    assert.equal(fakeUrl.ok, false, "a checkout_url while stripe_configured is false is not success");

    const noUrl = honesty.interpretCheckoutResponse({ ok: true, stripe_configured: true });
    assert.equal(noUrl.ok, false);

    const live = honesty.interpretCheckoutResponse({
      checkout_url: "https://checkout.stripe.com/c/pay/cs_live",
      stripe_configured: true,
    });
    assert.equal(live.ok, true);
    assert.equal(live.checkout_url, "https://checkout.stripe.com/c/pay/cs_live");
  });

  it("Plan click path uses interpretCheckoutResponse and does not reload on error", () => {
    assert.match(planTabCode, /interpretCheckoutResponse\(res\)/);
    assert.match(planTabCode, /if \(!outcome\.ok\) throw new Error\(outcome\.error\)/);
    const click = planTabCode.slice(planTabCode.indexOf("action: \"create_checkout\""), planTabCode.indexOf("Subscribe ·"));
    assert.doesNotMatch(click, /location\.reload\(\)/);
  });

  it("billing stub checkout actions return ok:false, never a checkout URL", () => {
    assert.match(checkoutBranch, /ok:\s*false/);
    assert.match(checkoutBranch, /error:\s*"Stripe is not configured"/);
    assert.match(checkoutBranch, /stripe_configured:\s*false/);
    assert.match(checkoutBranch, /checkout_url:\s*null/);
    assert.doesNotMatch(codeOnly(checkoutBranch), /ok:\s*true/);
    assert.doesNotMatch(codeOnly(checkoutBranch), /checkout_url:\s*["']https?:/);
    assert.match(checkoutBranch, /501/);
  });
});

describe("billing does not invent Stripe keys or configuration", () => {
  it("stripeKeysConfigured reads the environment and no secret material is in source", () => {
    /* This pinned `return false;` while billing was a stub. That was the right
     * assertion then and the wrong one the moment checkout was implemented: it
     * demanded the answer be a constant, so the only way to ship a working
     * checkout was to delete the guard. What it was really protecting is that
     * the answer is never HARDCODED — in either direction. A literal `true`
     * would claim configuration the deployment does not have, which is the
     * §38 failure this file exists for; a real environment read cannot. */
    assert.match(billingCode, /function stripeKeysConfigured\(\): boolean \{\s*return stripeReadiness\(\)\.configured;/);
    assert.doesNotMatch(billingCode, /function stripeKeysConfigured\(\): boolean \{\s*return (true|false);/);
    assert.match(billingCode, /stripe_configured:\s*stripeKeysConfigured\(\)/);
    assert.doesNotMatch(billingSrc, /sk_live|sk_test|pk_live|pk_test|whsec_/);
    assert.doesNotMatch(billingSrc, /STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET/);
  });
});
