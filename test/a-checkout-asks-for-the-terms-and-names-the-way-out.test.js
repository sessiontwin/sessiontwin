/**
 * A CHECKOUT ASKS FOR THE TERMS AND NAMES THE WAY OUT — legal audit
 * 2026-11-13, L-03 (Stripe consent) and L-05 (renewal disclosure, no
 * subscription without online cancellation).
 *
 * THE DEFECTS:
 *   · `checkoutSessionBody` (_shared/stripe-checkout.ts) sent no
 *     `consent_collection`, so Stripe Checkout never asked for the Terms;
 *   · Settings → Plan rendered "Subscribe · <price>" for a recurring charge
 *     with nothing under it about renewal, and rendered it whether or not any
 *     online way to cancel existed (`STRIPE_PORTAL_URL` was optional, and
 *     `portal_url` is null for every company that has never paid, so it
 *     could not have answered the question anyway).
 *
 * EXECUTED: `checkoutSessionBody` and `portalConfigured` (node strips the
 * types), and the Settings predicates sliced out of Settings.jsx as
 * settings-stripe-honesty.test.js does. READ AS TEXT: billing `status` returns
 * `portal_configured`, and the Plan tab renders the renewal line inside the
 * Subscribe block.
 *
 * DISTINGUISHING OBSERVABLES: the body Stripe receives carries
 * `consent_collection[terms_of_service] = "required"`; `mayRenderCheckoutCta`
 * is false for a priced, configured, free workspace unless
 * `portal_configured === true`; the line under the button names the same
 * `price_label` the button prints, and says "monthly" only when that label
 * says per month.
 *
 * NOT VERIFIED HERE: Stripe accepting the body. Stripe refuses
 * consent_collection unless a Terms of Service URL is set in its Dashboard —
 * a founder step (NOT_MEASURED: no Stripe account is reachable from here).
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const sc = await import(pathToFileURL(join(ROOT, "supabase/functions/_shared/stripe-checkout.ts")).href);

function settingsPredicates() {
  const src = read("src/pages/Settings.jsx");
  const start = src.indexOf("export function stripeConfigured");
  const end = src.indexOf("export default function Settings");
  assert.ok(start >= 0 && end > start, "HARNESS: the billing helpers are gone from Settings.jsx");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  return new Function("UNKNOWN",
    `${slice}\nreturn { mayRenderCheckoutCta, renewalNote, planCheckoutNote };`)("Unknown");
}
const S = settingsPredicates();
const ARMED = { plan: "free", stripe_configured: true, price_label: "$29/mo", portal_configured: true };

describe("Stripe Checkout asks for the Terms (L-03)", () => {
  const base = {
    priceId: "price_123", workspaceId: "ws-1", email: "o@example.com",
    successUrl: "https://x.example/billing-success", cancelUrl: "https://x.example/settings#billing",
  };

  it("the body requires terms-of-service consent", () => {
    assert.equal(sc.checkoutSessionBody(base)["consent_collection[terms_of_service]"], "required");
  });

  it("and keeps it when the seat line is added", () => {
    const body = sc.checkoutSessionBody({ ...base, seat: { priceId: "price_seat", quantity: 2 } });
    assert.equal(body["consent_collection[terms_of_service]"], "required");
    assert.equal(body["line_items[1][quantity]"], "2");
  });

  it("the founder step is written beside the code that needs it", () => {
    assert.match(read("supabase/functions/_shared/stripe-checkout.ts"),
      /STRIPE REFUSES TO CREATE THE\s*\n\s*\* SESSION unless a Terms of Service URL is set in the Stripe Dashboard/);
  });
});

describe("portalConfigured: is there any online way to cancel (L-05)", () => {
  it("true only for an https portal URL", () => {
    assert.equal(sc.portalConfigured({ portalUrl: "https://billing.stripe.com/p/login/abc" }), true);
    for (const portalUrl of [undefined, "", "   ", "http://billing.stripe.com/p/login/abc", "billing.stripe.com", "javascript:alert(1)"]) {
      assert.equal(sc.portalConfigured({ portalUrl }), false, `portalUrl ${JSON.stringify(portalUrl)} counted as a cancellation path`);
    }
  });

  it("billing status reports it, beside portal_url", () => {
    const billing = read("supabase/functions/billing/index.ts");
    const status = billing.slice(billing.indexOf('if (action === "status")'), billing.indexOf('if (action === "create_checkout"'));
    assert.match(status, /portal_configured: portalConfigured\(env\),/, "billing status does not say whether a portal is configured");
  });
});

describe("Settings → Plan: no Subscribe without a way out, and the renewal said under it (L-05)", () => {
  it("Subscribe renders only when a cancellation path is configured", () => {
    assert.equal(S.mayRenderCheckoutCta(ARMED, true), true);
    for (const portal_configured of [undefined, false, "true", 1, null]) {
      assert.equal(S.mayRenderCheckoutCta({ ...ARMED, portal_configured }, true), false,
        `Subscribe renders with portal_configured ${JSON.stringify(portal_configured)}`);
    }
    assert.equal(S.mayRenderCheckoutCta({ ...ARMED, portal_configured: undefined, portal_url: "https://x" }, true), false,
      "portal_url alone (a paid customer's link) armed the button for a company that has never paid");
  });

  it("the line under the button says the price the button prints, and where to cancel", () => {
    assert.equal(S.renewalNote(ARMED, true),
      "Renews monthly at $29/mo until you cancel. Cancel any time in Settings → Plan.");
    assert.equal(S.renewalNote({ ...ARMED, price_label: "€49 / month" }, true),
      "Renews monthly at €49 / month until you cancel. Cancel any time in Settings → Plan.");
  });

  it("monthly is never claimed for a label that does not say so", () => {
    for (const price_label of ["$290/yr", "$29", "₪99/3 mo", "Pro plan"]) {
      const note = S.renewalNote({ ...ARMED, price_label }, true);
      assert.doesNotMatch(note, /monthly/, `"${price_label}" was called monthly`);
      assert.ok(note.includes(price_label), `the note does not name "${price_label}"`);
      assert.match(note, /each billing period until you cancel\. Cancel any time in Settings → Plan\.$/);
    }
  });

  it("no line where there is no button", () => {
    assert.equal(S.renewalNote({ ...ARMED, portal_configured: false }, true), "");
    assert.equal(S.renewalNote(ARMED, false), "");
    assert.equal(S.renewalNote(null, true), "");
  });

  it("without a portal the plan note says why there is no Subscribe button", () => {
    const note = S.planCheckoutNote({ ...ARMED, portal_configured: undefined });
    assert.match(note, /no online way to cancel/);
    assert.match(note, /no Subscribe button/);
  });

  it("the Plan tab renders the line inside the Subscribe block, right under the button", () => {
    const src = read("src/pages/Settings.jsx");
    const at = src.indexOf("{mayRenderCheckoutCta(billing, isOwner) && (");
    assert.ok(at > 0, "HARNESS: the Subscribe block moved");
    const block = src.slice(at, src.indexOf("{mayRenderStripePortal(billing, isOwner) && (", at));
    const button = block.indexOf("Subscribe · ${billing.price_label}");
    const line = block.indexOf("{renewalNote(billing, isOwner)}");
    assert.ok(button > 0 && line > button, "the renewal line is not under the Subscribe button");
  });
});
