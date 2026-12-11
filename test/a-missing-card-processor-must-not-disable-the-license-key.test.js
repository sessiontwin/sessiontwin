/**
 * A missing card processor must not disable the license key.
 *
 * THE DEFECT (measured 2026-09-04). `Settings.jsx` rendered the license-key
 * form only when `stripeConfigured(billing)` was true. Stripe is not
 * configured on this deployment — `stripe_configured: false` — so the form was
 * never shown. The HMAC license key is the OFFLINE route to Pro, the one that
 * exists precisely so a workspace can be granted Pro with no payment processor
 * at all, and it was switched off by the absence of the thing it routes around.
 * With no card path and no license path, Pro was unreachable by any route.
 *
 * The server had already written the rule down, in words, at
 * `_shared/stripe-checkout.ts:753-757`:
 *
 *     `activate_pro` is the offline path — an HMAC license key, not a card. It
 *     is deliberately NOT gated on Stripe readiness: a workspace can be granted
 *     Pro without any payment processor existing, and conflating the two is how
 *     a missing Stripe key would silently disable a working license.
 *
 * The comment was correct, present, and unread. That is why this file exists:
 * a rule stated in prose beside the code it governs is not a check, and this
 * repository has the scars to say so. The condition also lived inside JSX,
 * where no suite here could reach it — so the repair is a named predicate, and
 * this grades the predicate.
 *
 * WHAT THIS PROVES: the license-key form's render condition ignores Stripe.
 * WHAT IT DOES NOT PROVE: that activation succeeds. If LICENSE_SIGNING_SECRET
 * is unset the server answers 501 and the form reports it — visible and
 * honest, which is the point, and a different claim from "it works".
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SERVER = `${ROOT}supabase/functions/_shared/stripe-checkout.ts`;
const SETTINGS = `${ROOT}src/pages/Settings.jsx`;

/* node cannot import .jsx. `settings-stripe-honesty.test.js` already solved
 * this by slicing the pure-predicate region out of the file and evaluating it,
 * so this reuses that shape rather than inventing a second one — and it slices
 * from the same two anchors, so the two suites go red together if the region
 * is ever restructured. */
function loadPredicates() {
  const src = readFileSync(SETTINGS, "utf8");
  const start = src.indexOf("export function stripeConfigured");
  const end = src.indexOf("export default function Settings");
  assert.ok(start >= 0 && end > start, "the billing predicate region is gone from Settings.jsx — this suite is grading nothing");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function("UNKNOWN",
    `${slice}\nreturn { mayRenderLicenseActivation, mayRenderCheckoutCta, mayRenderStripePortal };`);
  return fn("Unknown");
}
const { mayRenderLicenseActivation, mayRenderCheckoutCta, mayRenderStripePortal } = loadPredicates();

const NO_STRIPE = { plan: "free", stripe_configured: false };
const WITH_STRIPE = { plan: "free", stripe_configured: true, price_label: "$29/mo", portal_url: "https://x" };

describe("a missing card processor must not disable the license key", () => {
  it("the license form renders for an owner on free with Stripe absent", () => {
    assert.equal(mayRenderLicenseActivation(NO_STRIPE, true), true,
      "this is the deployed state — stripe_configured false — and the only route to Pro. " +
      "If it is false here, a workspace cannot be granted Pro by any means.");
  });

  it("it renders identically whether or not Stripe is configured", () => {
    /* The claim is INDIFFERENCE, not truth-in-one-case. A predicate that
     * returned true for both by ignoring its argument entirely would pass the
     * test above; this one says the two answers must match, and the tests
     * below say it still discriminates on something. */
    assert.equal(
      mayRenderLicenseActivation(NO_STRIPE, true),
      mayRenderLicenseActivation(WITH_STRIPE, true),
      "the license path must not change with the card path",
    );
  });

  it("it is still a check — owner and plan both decide it", () => {
    /* Rule 11: name the input that makes this stop being a check. A predicate
     * hard-returning true would satisfy every assertion above. */
    assert.equal(mayRenderLicenseActivation(NO_STRIPE, false), false, "a non-owner must not see it");
    assert.equal(mayRenderLicenseActivation({ plan: "pro" }, true), false, "an existing Pro workspace must not see it");
    assert.equal(mayRenderLicenseActivation(null, true), false, "no billing state is not a licence to render");
  });

  it("the two CARD predicates do still depend on Stripe", () => {
    /* The repair must not have loosened the paid path along with it. */
    assert.equal(mayRenderCheckoutCta(NO_STRIPE, true), false, "a checkout CTA with no processor is a dead button");
    assert.equal(mayRenderStripePortal(NO_STRIPE, true), false, "a portal link with no processor is a dead link");
    assert.equal(mayRenderStripePortal(WITH_STRIPE, true), true, "…and they must still work when it IS configured");
  });

  it("the server still says the license path is ungated, in the file this cites", () => {
    /* If the server's rule is ever reversed, this test is enforcing a stale
     * decision and should go red rather than quietly keep winning. */
    const src = readFileSync(SERVER, "utf8");
    assert.match(src, /deliberately NOT gated on\s*\n?\s*\*?\s*Stripe readiness/,
      "stripe-checkout.ts no longer states that activate_pro is ungated. Re-derive the rule before trusting this suite.");
  });
});
