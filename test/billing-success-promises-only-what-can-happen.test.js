/**
 * /billing-success promises only what can happen.
 *
 * The page's catch said, for EVERY failure of confirm_checkout:
 *
 *   "If you paid, Pro may still activate via webhook in a few seconds."
 *
 * For most of the plane's answers no code path can deliver that:
 *
 *   - 500 plan_write_failed_after_redemption, redeemed:true
 *     (supabase/functions/_shared/stripe-checkout.ts, the !up.ok branch): the
 *     redemption row is written and the plan did not move. Confirming the
 *     session again is refused (409 session_already_redeemed), and the
 *     checkout.session.completed webhook skips a session already in the ledger
 *     (_shared/stripe-webhook.ts, `skip("session_already_redeemed")`). So no
 *     webhook "in a few seconds" — but NOT "never" either: the
 *     customer.subscription.created/updated branch of the same webhook moves a
 *     free workspace to Pro when Stripe re-reads the subscription as live on
 *     the configured Price, and it does not read the ledger (pinned by
 *     supabase/test/stripe-webhook.test.mjs, "an upgrade from a subscription
 *     event is decided by Stripe's record..."). Whether a later event moves
 *     the plan is UNKNOWN, and the copy must say so rather than "never".
 *   - 409 session_already_redeemed over a plan that is not pro (confirmCheckout
 *     re-reads the plan and rethrows only when it is NOT pro): the same two
 *     facts, the same UNKNOWN.
 *   - 409 plan_revoked_since_session, subscription_not_live, the purchase
 *     mismatches, and 403 "this payment belongs to a different workspace":
 *     refusals by name.
 *   - 403 from the billing function's own gate (supabase/functions/billing/
 *     index.ts): owner_only (confirm_checkout is a MANAGE_ACTION), not_a_member,
 *     scope_not_granted, and "workspace_id does not match token". Each is its
 *     own refusal; none of them is "this payment belongs to a different
 *     workspace", so a 403 status alone may not be worded as that.
 *
 * Only 402 "payment not completed yet" is a state Stripe can still move.
 *
 * WHAT THIS PROVES: billingFailureCopy() — fed the error exactly as
 * confirmCheckout throws it for each plane answer (a stub client that throws
 * the way supabase-os-client does on a non-2xx) — never mentions a webhook or
 * "a few seconds" outside the 402 case; quotes the payment reference and names
 * support for the two "recorded but not Pro" outcomes; says a refusal is a
 * refusal; says UNKNOWN for an error it cannot read; and BillingSuccess.jsx
 * routes its catch through it and keeps no webhook sentence of its own.
 *
 * WHAT IT DOES NOT PROVE: the page in a browser, or that a support channel
 * exists for the customer to reach — the copy names support, and which
 * address answers is not something this repository records.
 */
import { before, it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "./tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LIB = join(ROOT, "src/lib/billing-failure-copy.js");
const PAGE = join(ROOT, "src/pages/BillingSuccess.jsx");

const NO_PROMISE = /webhook|few seconds|may still|will (?:be )?activ|activate shortly/i;
/* The opposite fiction: that the plan can never move. A later
 * customer.subscription.* event can move it, so "never", "neither ... nor
 * waiting", "will not change/move" are claims the plane does not back. */
const NO_FOREVER = /\bwaiting\b|\bneither\b|\bnever\b|will not (?:move|change)|won['’]t (?:move|change)|for good|permanent/i;
const SESSION = "cs_test_reference_123";

async function load() {
  const mod = await import(pathToFileURL(LIB).href);
  assert.equal(typeof mod.billingFailureCopy, "function", "billing-failure-copy.js exports no billingFailureCopy");
  return mod.billingFailureCopy;
}

const text = (copy) => [copy.title, copy.message].join(" \n ");

/** The error confirmCheckout throws for a plane answer, produced by confirmCheckout itself. */
async function thrownBy(status, body, plan = "free") {
  const { confirmCheckout } = await import(pathToFileURL(join(ROOT, "src/lib/os-api.js")).href);
  const client = {
    functions: {
      async invoke(_name, req) {
        if (req.action === "confirm_checkout") {
          const err = new Error(body.error);
          err.response = { data: body, status };
          throw err;
        }
        if (req.action === "status") return { ok: true, plan };
        throw new Error(`unexpected ${req.action}`);
      },
    },
  };
  try {
    await confirmCheckout(client, "ws-1", SESSION);
  } catch (e) {
    return e;
  }
  assert.fail(`confirmCheckout resolved for a ${status} answer`);
}

const ANSWERS = {
  planWriteFailed: [500, {
    ok: false, error: "internal error", reason: "plan_write_failed_after_redemption",
    stripe_configured: true, plan_changed: false, redeemed: true,
  }],
  alreadyRedeemed: [409, {
    ok: false, error: "session already redeemed", reason: "session_already_redeemed",
    stripe_configured: true, plan_changed: false,
  }],
  revoked: [409, {
    ok: false, error: "plan revoked since session", reason: "plan_revoked_since_session",
    stripe_configured: true, plan_changed: false,
  }],
  notLive: [409, {
    ok: false, error: "subscription not live", reason: "subscription_not_live",
    subscription_status: "canceled", stripe_configured: true, plan_changed: false,
  }],
  otherWorkspace: [403, {
    ok: false, error: "this payment belongs to a different workspace",
    stripe_configured: true, plan_changed: false,
  }],
  ownerOnly: [403, { error: "only owner can manage billing", reason: "owner_only" }],
  notAMember: [403, { error: "forbidden", reason: "not_a_member" }],
  scopeNotGranted: [403, { error: "a machine credential may not read or change billing", reason: "scope_not_granted" }],
  tokenMismatch: [403, { error: "workspace_id does not match token" }],
  unnamedGate: [403, { error: "refused", reason: "a_gate_this_page_has_never_seen" }],
  notPaid: [402, {
    ok: false, error: "payment not completed yet", payment_status: "unpaid",
    stripe_configured: true, plan_changed: false,
  }],
};

describe("billingFailureCopy — the bare shapes the lane was cut for", () => {
  for (const [label, err] of [
    ["plan_write_failed_after_redemption, redeemed", { data: { reason: "plan_write_failed_after_redemption", redeemed: true } }],
    ["plan_revoked_since_session", { data: { reason: "plan_revoked_since_session" } }],
    ["session_already_redeemed", { data: { reason: "session_already_redeemed" } }],
  ]) {
    it(`${label}: promises no webhook and no "few seconds"`, async () => {
      const billingFailureCopy = await load();
      const copy = billingFailureCopy(err, SESSION);
      assert.equal(typeof copy?.title, "string");
      assert.equal(typeof copy?.message, "string");
      assert.doesNotMatch(text(copy), NO_PROMISE, `${label} promises what no code path delivers: ${text(copy)}`);
      assert.doesNotMatch(text(copy), NO_FOREVER, `${label} claims the plan can never move: ${text(copy)}`);
    });
  }
});

describe("billingFailureCopy — fed what confirmCheckout really throws", () => {
  it("plan_write_failed_after_redemption: recorded, not Pro, support, the payment reference", async () => {
    const billingFailureCopy = await load();
    const e = await thrownBy(...ANSWERS.planWriteFailed);
    assert.equal(e.data?.reason, "plan_write_failed_after_redemption", "the rethrow lost err.data.reason");
    assert.equal(e.data?.redeemed, true, "the rethrow lost err.data.redeemed");
    const copy = billingFailureCopy(e, SESSION);
    const t = text(copy);
    assert.doesNotMatch(t, NO_PROMISE, t);
    assert.match(t, /recorded/i, "must say the payment was recorded");
    assert.match(t, /not (?:move|change)|did not move|is not on Pro|not Pro/i, "must say the plan did not move");
    assert.match(t, /support/i, "must ask them to contact support");
    assert.ok(t.includes(SESSION), "must quote the session id so support can find the payment");
    assert.doesNotMatch(t, NO_FOREVER,
      `claims the plan can never move, but a customer.subscription.* event can move it: ${t}`);
    assert.match(t, /UNKNOWN/, `whether a later Stripe event moves the plan must be said as UNKNOWN: ${t}`);
  });

  it("session_already_redeemed over a free plan: recorded, not Pro, support, the payment reference", async () => {
    const billingFailureCopy = await load();
    const e = await thrownBy(...ANSWERS.alreadyRedeemed, "free");
    assert.equal(e.data?.reason, "session_already_redeemed");
    const copy = billingFailureCopy(e, SESSION);
    const t = text(copy);
    assert.doesNotMatch(t, NO_PROMISE, t);
    assert.match(t, /recorded/i);
    assert.match(t, /not on Pro|not Pro/i);
    assert.match(t, /support/i);
    assert.ok(t.includes(SESSION));
    assert.doesNotMatch(t, NO_FOREVER,
      `claims the plan can never move, but a customer.subscription.* event can move it: ${t}`);
    assert.match(t, /UNKNOWN/, `whether a later Stripe event moves the plan must be said as UNKNOWN: ${t}`);
  });

  for (const key of ["revoked", "notLive", "otherWorkspace"]) {
    it(`${key}: states the refusal and promises nothing`, async () => {
      const billingFailureCopy = await load();
      const e = await thrownBy(...ANSWERS[key]);
      const copy = billingFailureCopy(e, SESSION);
      const t = text(copy);
      assert.doesNotMatch(t, NO_PROMISE, t);
      assert.match(t, /refused/i, `${key} must say it was refused: ${t}`);
      assert.match(t, /not changed|did not change/i, `${key} must say the plan was not changed: ${t}`);
    });
  }

  it("the other workspace is recognised from the 403 the rethrow keeps", async () => {
    const billingFailureCopy = await load();
    const e = await thrownBy(...ANSWERS.otherWorkspace);
    assert.equal(e.status, 403, "confirmCheckout's rethrow must carry the HTTP status");
    assert.match(text(billingFailureCopy(e, SESSION)), /different workspace/i);
  });

  const GATES = {
    ownerOnly: /owner/i,
    notAMember: /not a member/i,
    scopeNotGranted: /scope|credential/i,
    tokenMismatch: /signed in/i,
    unnamedGate: /a gate this page has never seen/i,
  };
  for (const [key, names] of Object.entries(GATES)) {
    it(`403 ${key} from the billing gate: names its own refusal, not "a different workspace"`, async () => {
      const billingFailureCopy = await load();
      const e = await thrownBy(...ANSWERS[key]);
      assert.equal(e.status, 403);
      const copy = billingFailureCopy(e, SESSION);
      const t = text(copy);
      assert.doesNotMatch(t, NO_PROMISE, t);
      assert.match(t, /refused/i, `${key} must say it was refused: ${t}`);
      assert.match(t, names, `${key} must name what the plane refused for: ${t}`);
      assert.doesNotMatch(t, /payment belongs to a different workspace|different workspace than/i,
        `${key} is not a payment from another workspace, and the page said it was: ${t}`);
    });
  }

  it("402 payment not completed yet is the one state Stripe can still move", async () => {
    const billingFailureCopy = await load();
    const e = await thrownBy(...ANSWERS.notPaid);
    assert.equal(e.status, 402);
    const t = text(billingFailureCopy(e, SESSION));
    assert.match(t, /not (?:completed|paid)/i, t);
    assert.match(t, /refresh/i, "the way the payment can still land must be named: refreshing re-runs the confirm");
  });

  it("an error it cannot read is UNKNOWN, points at Settings → Plan, invents no webhook", async () => {
    const billingFailureCopy = await load();
    for (const err of [new Error("Supabase billing failed (timeout)"), null, undefined, {}, { data: {} }]) {
      const t = text(billingFailureCopy(err, SESSION));
      assert.doesNotMatch(t, NO_PROMISE, t);
      assert.match(t, /UNKNOWN/, t);
      assert.match(t, /Settings → Plan/, t);
    }
  });

  it("is pure — same input, same output, nothing mutated", async () => {
    const billingFailureCopy = await load();
    const err = { status: 409, data: { reason: "plan_revoked_since_session", plan_changed: false } };
    const snap = JSON.stringify(err);
    assert.deepEqual(billingFailureCopy(err, SESSION), billingFailureCopy(err, SESSION));
    assert.equal(JSON.stringify(err), snap);
  });
});

describe("BillingSuccess.jsx routes every failure through billingFailureCopy", () => {
  /* Read in before(), never in the describe() body: a throw there (a renamed
   * page) exits 0 under node:test's describe. */
  let src;
  before(() => {
    src = blankComments(readFileSync(PAGE, "utf8"));
  });

  it("imports and calls billingFailureCopy in its catch", () => {
    assert.match(src, /import\s*\{[^}]*\bbillingFailureCopy\b[^}]*\}\s*from\s*["']\.\.\/lib\/billing-failure-copy\.js["']/);
    const katch = src.slice(src.indexOf("} catch (e) {"));
    assert.ok(katch.length > 0 && src.includes("} catch (e) {"), "the confirm catch is gone");
    assert.match(katch.slice(0, 600), /billingFailureCopy\(e,\s*sessionId\)/,
      "the catch must take its sentence from billingFailureCopy(e, sessionId)");
  });

  it("keeps no webhook promise of its own", () => {
    assert.doesNotMatch(src, /webhook|few seconds/i,
      "BillingSuccess.jsx still carries a webhook sentence the plane cannot keep");
  });
});
