/**
 * Stripe Checkout on the Supabase plane — configured vs not configured.
 *
 * Before this suite, `stripeKeysConfigured()` in supabase/functions/billing was
 * the literal `return false` and all three checkout actions were 501. Every
 * case below would have failed then: the readiness cases because the function
 * could not see an environment at all, and the live cases because no checkout
 * existed to run.
 *
 * The two properties this file exists to hold apart:
 *   1. WITH THE ENVIRONMENT EMPTY nothing may claim configuration. No
 *      checkout_url, no stripe_configured:true, no ok:true. (§38)
 *   2. WITH THE ENVIRONMENT SET the checkout must actually work, with no code
 *      change between the two states.
 *
 * No network: the Stripe REST client takes an injected fetch, and the plan
 * write takes an injected updater.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const sc = await import(
  pathToFileURL(join(ROOT, "functions/_shared/stripe-checkout.ts")).href
);

const BILLING_SRC = read("functions/billing/index.ts");
const SHARED_SRC = read("functions/_shared/stripe-checkout.ts");

/** Strip block and line comments so prose about keys is not read as keys. */
function codeOnly(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

// A shaped-but-fake environment. Nothing here reaches Stripe: every call in
// this suite goes through an injected fetch.
// Since 2026-11-16 (legal audit L-05) a checkout needs an online way to cancel
// (STRIPE_PORTAL_URL); a configured deployment in this suite has one.
const PORTAL = "https://billing.stripe.example/p/login/test_portal";
const LIVE_ENV = {
  secretKey: "sk_" + "unit_test_not_a_real_key",
  priceId: "price_" + "unittest0001",
  paymentLinkUrl: undefined,
  siteUrl: "https://sessiontwin.example",
  portalUrl: PORTAL,
};

const LINK_ONLY_ENV = {
  paymentLinkUrl: "https://buy.stripe.example/test_link",
  siteUrl: "https://sessiontwin.example",
  portalUrl: PORTAL,
};

function fetchStub(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const out = handler(url, init) || {};
    return {
      ok: out.ok !== false,
      status: out.status || (out.ok === false ? 400 : 200),
      json: async () => out.body ?? {},
    };
  };
  fn.calls = calls;
  return fn;
}

function updaterStub(results = [{}]) {
  const patches = [];
  const queue = [...results];
  const fn = async (patch) => {
    patches.push(patch);
    return queue.length > 1 ? queue.shift() : queue[0];
  };
  fn.patches = patches;
  return fn;
}

function refusingUpdater() {
  const fn = async (patch) => {
    throw new Error(`the plan must not be written: ${JSON.stringify(patch)}`);
  };
  fn.patches = [];
  return fn;
}

// ── 1. The check is real ────────────────────────────────────────────────────

describe("stripeKeysConfigured is a real environment read", () => {
  it("is not a hardcoded constant in either direction", () => {
    const code = codeOnly(BILLING_SRC);
    assert.match(code, /function stripeKeysConfigured\(\): boolean/);
    assert.doesNotMatch(
      code,
      /function stripeKeysConfigured\(\): boolean \{\s*return (?:false|true);\s*\}/,
      "stripeKeysConfigured must derive from the environment, never return a constant",
    );
    assert.match(code, /return stripeReadiness\(\)\.configured/);
    assert.match(code, /stripe_configured:\s*stripeKeysConfigured\(\)/);
  });

  it("carries no key, price id, payment link, or price number in source", () => {
    for (const [name, src] of [["billing", BILLING_SRC], ["stripe-checkout", SHARED_SRC]]) {
      const code = codeOnly(src);
      assert.doesNotMatch(code, /\bsk_live_|\bsk_test_|\bpk_live_|\bpk_test_|\bwhsec_|\brk_live_/, name);
      assert.doesNotMatch(code, /price_1[A-Za-z0-9]/, `${name} must not hardcode a Stripe price id`);
      assert.doesNotMatch(code, /https:\/\/buy\.stripe\.com/, `${name} must not hardcode a payment link`);
      assert.doesNotMatch(code, /["']\$\d+\/(?:mo|yr)["']/, `${name} must not hardcode a price label`);
    }
  });

  it("reads every Stripe value from Deno.env, with no process.env fallback", () => {
    assert.match(SHARED_SRC, /Deno\?\.env|Deno\.env/);
    assert.doesNotMatch(codeOnly(SHARED_SRC), /process\.env/);
    assert.equal(sc.STRIPE_ENV_KEYS.secretKey, "STRIPE_SECRET_KEY");
    assert.equal(sc.STRIPE_ENV_KEYS.priceId, "STRIPE_PRICE_ID");
    assert.equal(sc.STRIPE_ENV_KEYS.paymentLink, "STRIPE_PAYMENT_LINK_URL");
  });

  it("defaultEnvGet answers undefined off-Deno instead of throwing", () => {
    assert.equal(sc.defaultEnvGet("STRIPE_SECRET_KEY"), undefined);
    assert.equal(sc.stripeReadiness().configured, false);
  });
});

// ── 2. Readiness ────────────────────────────────────────────────────────────

describe("stripeReadiness derives configuration from the environment", () => {
  it("empty environment is not configured and names what is missing", () => {
    const r = sc.stripeReadiness({});
    assert.equal(r.configured, false);
    assert.equal(r.mode, null);
    assert.equal(r.can_confirm, false);
    assert.deepEqual(r.missing, ["STRIPE_SECRET_KEY", "STRIPE_PRICE_ID"]);
    assert.match(r.why, /not set/i);
  });

  it("secret key plus price id is the full API mode", () => {
    const r = sc.stripeReadiness(LIVE_ENV);
    assert.equal(r.configured, true);
    assert.equal(r.mode, "checkout_session");
    assert.equal(r.can_confirm, true);
    assert.deepEqual(r.missing, []);
  });

  it("a payment link alone can start checkout but cannot confirm it", () => {
    const r = sc.stripeReadiness(LINK_ONLY_ENV);
    assert.equal(r.configured, true);
    assert.equal(r.mode, "payment_link");
    assert.equal(r.can_confirm, false);
    assert.ok(r.missing.includes("STRIPE_SECRET_KEY"));
  });

  it("a placeholder value is malformed, not configured", () => {
    const r = sc.stripeReadiness({ secretKey: "changeme", priceId: "changeme" });
    assert.equal(r.configured, false);
    assert.deepEqual(r.malformed, ["STRIPE_SECRET_KEY", "STRIPE_PRICE_ID"]);
    assert.match(r.why, /malformed/i);
    assert.equal(sc.looksLikeSecretKey("changeme"), false);
    assert.equal(sc.looksLikePriceId("price_"), false);
    assert.equal(sc.looksLikeSecretKey(LIVE_ENV.secretKey), true);
  });

  it("an http (not https) payment link is refused", () => {
    const r = sc.stripeReadiness({ paymentLinkUrl: "http://buy.example/x" });
    assert.equal(r.configured, false);
    assert.ok(r.malformed.includes("STRIPE_PAYMENT_LINK_URL"));
    assert.equal(sc.paymentLinkUrl({ paymentLinkUrl: "http://buy.example/x" }, "ws-1"), null);
  });

  it("readStripeEnv treats blank strings as unset", () => {
    const env = sc.readStripeEnv((k) => (k === "STRIPE_SECRET_KEY" ? "   " : undefined));
    assert.equal(env.secretKey, undefined);
    assert.equal(sc.stripeReadiness(env).configured, false);
  });
});

// ── 3. Keys absent — the refusal is unchanged ───────────────────────────────

describe("with keys absent the endpoint stays exactly as honest as before", () => {
  const branch = (() => {
    const start = BILLING_SRC.indexOf('action === "create_checkout"');
    const end = BILLING_SRC.indexOf("unknown action");
    assert.ok(start >= 0 && end > start, "checkout branch missing from billing");
    return BILLING_SRC.slice(start, end);
  })();

  it("the checkout branch still refuses with blocked{} and 501", () => {
    assert.match(branch, /if \(!stripeKeysConfigured\(\)\)/);
    assert.match(branch, /ok:\s*false/);
    assert.match(branch, /error:\s*"Stripe is not configured"/);
    assert.match(branch, /stripe_configured:\s*false/);
    assert.match(branch, /checkout_url:\s*null/);
    assert.match(branch, /501/);
  });

  it("no success payload or URL is minted in the unconfigured branch", () => {
    const code = codeOnly(branch);
    assert.doesNotMatch(code, /ok:\s*true/);
    assert.doesNotMatch(code, /checkout_url:\s*["']https?:/);
  });

  it("runStripeAction itself refuses rather than trusting its caller", async () => {
    const out = await sc.runStripeAction({
      action: "create_checkout",
      workspaceId: "ws-1",
      email: "founder@example.com",
      env: {},
      fetchImpl: fetchStub(() => {
        throw new Error("Stripe must not be called with an empty environment");
      }),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 501);
    assert.equal(out.body.ok, false);
    assert.equal(out.body.stripe_configured, false);
    assert.equal(out.body.checkout_url, null);
    assert.equal(out.body.blocked.missing, "stripe");
    assert.match(String(out.body.blocked.do), /Edge Functions → Secrets/);
  });

  it("status reports no price label and no checkout URL when unconfigured", async () => {
    assert.equal(await sc.resolvePriceLabel({}), null);
    assert.equal(sc.paymentLinkUrl({}, "ws-1", "a@b.c"), null);
    assert.equal(sc.portalUrl({}, "cus_x"), null);
    // Unconfigured means mode null, so no link. Since audit F190 the link is
    // handed out only when a payment link IS the checkout, not whenever
    // anything is configured (the API checkout never needs it). Since audit
    // F106 "owner" is `ownerLinks`: the owner, and for a machine principal
    // only with billing:manage.
    assert.match(BILLING_SRC, /readiness\.mode === "payment_link" && ownerLinks && portalConfigured\(env\)\s*\?\s*paymentLinkUrl/);
    assert.match(BILLING_SRC, /const ownerLinks = owner && requireScope\(auth, "billing:manage"\)\.ok;/);
    assert.match(BILLING_SRC, /readiness\.configured \? await resolvePriceLabel\(env\) : null/);
  });
});

// ── 4. Keys present — checkout actually works ───────────────────────────────

describe("with keys present create_checkout produces a real Stripe session", () => {
  it("posts a subscription session naming this workspace and returns its url", async () => {
    const fetchImpl = fetchStub(() => ({
      body: { id: "cs_test_session", url: "https://checkout.stripe.com/c/pay/cs_test_session" },
    }));
    const out = await sc.runStripeAction({
      action: "create_checkout",
      workspaceId: "ws-42",
      email: "founder@example.com",
      env: LIVE_ENV,
      fetchImpl,
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 200);
    assert.equal(out.body.ok, true);
    assert.equal(out.body.stripe_configured, true);
    assert.equal(out.body.mode, "checkout_session");
    assert.equal(out.body.checkout_url, "https://checkout.stripe.com/c/pay/cs_test_session");
    assert.equal(out.body.session_id, "cs_test_session");

    assert.equal(fetchImpl.calls.length, 1);
    const call = fetchImpl.calls[0];
    assert.equal(call.url, "https://api.stripe.com/v1/checkout/sessions");
    assert.equal(call.init.method, "POST");
    assert.match(call.init.headers.Authorization, /^Bearer sk_/);
    const sent = new URLSearchParams(call.init.body);
    assert.equal(sent.get("mode"), "subscription");
    assert.equal(sent.get("line_items[0][price]"), LIVE_ENV.priceId);
    assert.equal(sent.get("client_reference_id"), "ws-42");
    assert.equal(sent.get("metadata[workspace_id]"), "ws-42");
    assert.equal(sent.get("subscription_data[metadata][workspace_id]"), "ws-42");
    assert.equal(sent.get("customer_email"), "founder@example.com");
  });

  it("the success url keeps Stripe's {CHECKOUT_SESSION_ID} placeholder intact", () => {
    const url = sc.checkoutSuccessUrl(LIVE_ENV, "ws-42");
    assert.match(url, /^https:\/\/sessiontwin\.example\/billing-success\?/);
    assert.ok(url.includes("session_id={CHECKOUT_SESSION_ID}"), url);
    assert.ok(url.includes("workspace_id=ws-42"), url);
    assert.equal(sc.checkoutCancelUrl(LIVE_ENV), "https://sessiontwin.example/settings#billing");
  });

  it("with SITE_URL unset there is no return origin: null, and no built-in default is exported", () => {
    /* CHANGED 2026-10-24: this pinned siteOrigin({}) === DEFAULT_SITE_ORIGIN,
     * the hosted product's origin, so a self-hosted plane returned its paying
     * customers to somebody else's site (`_shared/site-origin.ts`). */
    for (const siteUrl of [undefined, "", "not a url", "javascript:alert(1)"]) {
      assert.equal(sc.siteOrigin({ siteUrl }), null, `SITE_URL=${JSON.stringify(siteUrl)}`);
      assert.equal(sc.checkoutSuccessUrl({ siteUrl }, "ws-42"), null);
      assert.equal(sc.checkoutCancelUrl({ siteUrl }), null);
    }
    assert.equal(sc.DEFAULT_SITE_ORIGIN, undefined, "a default site origin is exported again");
  });

  it("a Stripe API error is an error, not a fake checkout", async () => {
    const fetchImpl = fetchStub(() => ({
      ok: false,
      status: 402,
      body: { error: { message: "No such price" } },
    }));
    const out = await sc.runStripeAction({
      action: "create_checkout",
      workspaceId: "ws-42",
      env: LIVE_ENV,
      fetchImpl,
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 502);
    assert.equal(out.body.ok, false);
    assert.equal(out.body.checkout_url, null);
    assert.match(String(out.body.error), /No such price/);
    // stripe_configured stays true: the environment IS set — the call failed.
    assert.equal(out.body.stripe_configured, true);
  });

  it("payment-link mode returns the link and admits it cannot confirm", async () => {
    const out = await sc.runStripeAction({
      action: "create_checkout",
      workspaceId: "ws-42",
      email: "founder@example.com",
      env: LINK_ONLY_ENV,
      fetchImpl: fetchStub(() => {
        throw new Error("payment link mode must not call the Stripe API");
      }),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 200);
    assert.equal(out.body.mode, "payment_link");
    assert.equal(out.body.confirm_available, false);
    const u = new URL(String(out.body.checkout_url));
    assert.equal(u.searchParams.get("client_reference_id"), "ws-42");
    assert.equal(u.searchParams.get("prefilled_email"), "founder@example.com");
  });
});

// ── 4b. No online way to cancel — no checkout (legal audit L-05) ───────────

describe("no online way to cancel, no subscription: create_checkout refuses without STRIPE_PORTAL_URL (L-05)", () => {
  const without = (env) => { const e = { ...env }; delete e.portalUrl; return e; };
  const cases = [
    ["API checkout, portal unset", without(LIVE_ENV)],
    ["payment link, portal unset", without(LINK_ONLY_ENV)],
    ["API checkout, portal blank", { ...LIVE_ENV, portalUrl: "" }],
    ["API checkout, portal not https", { ...LIVE_ENV, portalUrl: "http://billing.stripe.example/p/login/x" }],
    ["API checkout, portal not a URL", { ...LIVE_ENV, portalUrl: "billing.stripe.example" }],
  ];
  for (const [name, env] of cases) {
    it(`${name}: 503 cancel_portal_not_configured, Stripe never asked, the team never counted`, async () => {
      let counted = 0;
      const out = await sc.runStripeAction({
        action: "create_checkout",
        workspaceId: "ws-42",
        email: "founder@example.com",
        env: { ...env, employeePriceId: "price_" + "seatunit0001", includedEmployees: "3" },
        fetchImpl: fetchStub(() => { throw new Error("Stripe must not be asked without a cancel portal"); }),
        countLiveEmployees: async () => { counted++; return { count: 5 }; },
        updateWorkspace: refusingUpdater(),
      });
      assert.equal(out.status, 503);
      assert.equal(out.body.ok, false);
      assert.equal(out.body.reason, "cancel_portal_not_configured");
      assert.equal(out.body.checkout_url, null);
      assert.equal(out.body.portal_configured, false);
      assert.match(String(out.body.error), /No online way to cancel/);
      assert.match(String(out.body.do), /STRIPE_PORTAL_URL/);
      assert.equal(counted, 0);
    });
  }

  it("CONTROL: the same environments WITH an https portal start the checkout (the refusal is about the portal, nothing else)", async () => {
    const api = await sc.runStripeAction({
      action: "create_checkout", workspaceId: "ws-42", email: "founder@example.com", env: LIVE_ENV,
      fetchImpl: fetchStub(() => ({ status: 200, body: { id: "cs_test_1", url: "https://checkout.stripe.example/c/cs_test_1" } })),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(api.status, 200, JSON.stringify(api.body));
    const link = await sc.runStripeAction({
      action: "create_checkout", workspaceId: "ws-42", env: LINK_ONLY_ENV,
      fetchImpl: fetchStub(() => { throw new Error("payment link mode must not call the Stripe API"); }),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(link.status, 200, JSON.stringify(link.body));
  });

  it("billing status hands out no payment link without a portal either", () => {
    assert.match(codeOnly(BILLING_SRC), /readiness\.mode === "payment_link" && ownerLinks && portalConfigured\(env\)/);
  });
});

// ── 5. Confirm — money moved, or the plan does not ──────────────────────────

/**
 * What Stripe actually sends for a paid subscription session, with
 * `subscription` and `line_items` expanded the way `retrieveCheckoutSession`
 * asks for them. Since 2026-09-17 every field below is VERIFIED before a plan
 * moves (DECISIONS-2026-09-06 #6, hole 3) — a fixture missing any of them is
 * refused as UNKNOWN, which is the point. The refusals themselves are held in
 * `a-payment-is-redeemed-once.test.mjs`.
 */
const PAID_SESSION = {
  id: "cs_test_session",
  created: 1_760_000_000,
  mode: "subscription",
  payment_status: "paid",
  amount_total: 2900,
  currency: "usd",
  client_reference_id: "ws-42",
  metadata: { workspace_id: "ws-42" },
  customer: "cus_test",
  subscription: { id: "sub_test", status: "active" },
  line_items: { data: [{ price: { id: "price_" + "unittest0001" } }] },
};

const PRICE = {
  id: "price_" + "unittest0001",
  unit_amount: 2900,
  currency: "usd",
  recurring: { interval: "month", interval_count: 1 },
};

/** A fetch that answers the price read with the Price and everything else with the session. */
function stripeStub(session, price = PRICE) {
  return fetchStub((url) => (String(url).includes("/prices/") ? { body: price } : { body: session }));
}

/** An empty redemption ledger that remembers what was written to it. */
function ledgerStub() {
  const rows = [];
  return {
    rows,
    find: async (sessionId, workspaceId) => ({
      data: rows.find((r) => r.session_id === sessionId && r.workspace_id === workspaceId) ?? null,
      error: null,
    }),
    record: async (row) => { rows.push(row); return { data: { id: `red-${rows.length}` }, error: null }; },
    revokedSince: async () => ({ data: [], error: null }),
  };
}

describe("confirm_checkout upgrades only on Stripe's own word", () => {
  const paidSession = PAID_SESSION;

  it("a paid session for this workspace moves the plan to pro", async () => {
    const update = updaterStub([{ data: { id: "ws-42", plan: "pro" }, error: null }]);
    const ledger = ledgerStub();
    const out = await sc.runStripeAction({
      action: "confirm_checkout",
      workspaceId: "ws-42",
      sessionId: "cs_test_session",
      env: LIVE_ENV,
      fetchImpl: stripeStub(paidSession),
      updateWorkspace: update,
      ledger,
    });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.ok, true);
    assert.equal(out.body.plan, "pro");
    assert.equal(out.body.plan_changed, true);
    assert.equal(out.body.stripe_ids_persisted, true);
    assert.equal(out.body.redeemed, true);
    assert.deepEqual(update.patches[0], {
      plan: "pro",
      stripe_customer_id: "cus_test",
      stripe_subscription_id: "sub_test",
    });
    // The ledger row is what was VERIFIED, and it names the customer so a
    // later cancellation naming only the customer can find this workspace.
    assert.equal(ledger.rows.length, 1);
    assert.deepEqual(ledger.rows[0], {
      session_id: "cs_test_session",
      workspace_id: "ws-42",
      source: "confirm_checkout",
      amount_total: 2900,
      currency: "usd",
      mode: "subscription",
      price_id: "price_" + "unittest0001",
      stripe_customer_id: "cus_test",
      stripe_subscription_id: "sub_test",
      session_created_at: new Date(1_760_000_000 * 1000).toISOString(),
    });
  });

  it("a session belonging to another workspace cannot upgrade this one", async () => {
    const out = await sc.runStripeAction({
      action: "confirm_checkout",
      workspaceId: "ws-victim",
      sessionId: "cs_test_session",
      env: LIVE_ENV,
      fetchImpl: fetchStub(() => ({ body: paidSession })),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 403);
    assert.equal(out.body.plan_changed, false);
    assert.match(String(out.body.error), /different workspace/);
  });

  it("a session naming no workspace is refused, not defaulted to the caller", async () => {
    const anonymous = { ...paidSession, metadata: {}, client_reference_id: null, subscription: "sub_test" };
    assert.equal(sc.workspaceIdFromSession(anonymous), null);
    const out = await sc.runStripeAction({
      action: "confirm_checkout",
      workspaceId: "ws-42",
      sessionId: "cs_test_session",
      env: LIVE_ENV,
      fetchImpl: fetchStub(() => ({ body: anonymous })),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 403);
  });

  it("an unpaid session does not move the plan", async () => {
    const unpaid = { ...paidSession, payment_status: "unpaid", status: "complete" };
    assert.equal(sc.sessionIsPaid(unpaid), false);
    assert.equal(sc.sessionIsPaid({ status: "complete" }), false);
    const out = await sc.runStripeAction({
      action: "confirm_checkout",
      workspaceId: "ws-42",
      sessionId: "cs_test_session",
      env: LIVE_ENV,
      fetchImpl: fetchStub(() => ({ body: unpaid })),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 402);
    assert.equal(out.body.plan_changed, false);
    assert.equal(out.body.payment_status, "unpaid");
  });

  it("confirm without a session_id is a 400, and payment-link mode is a 501", async () => {
    const noId = await sc.runStripeAction({
      action: "confirm_checkout",
      workspaceId: "ws-42",
      env: LIVE_ENV,
      fetchImpl: fetchStub(() => ({ body: paidSession })),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(noId.status, 400);

    const linkOnly = await sc.runStripeAction({
      action: "confirm_checkout",
      workspaceId: "ws-42",
      sessionId: "cs_test_session",
      env: LINK_ONLY_ENV,
      fetchImpl: fetchStub(() => ({ body: paidSession })),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(linkOnly.status, 501);
    assert.equal(linkOnly.body.plan_changed, false);
    assert.equal(linkOnly.body.blocked.missing, "stripe_api_key");
  });

  it("an unreadable session is an error, not an upgrade", async () => {
    const out = await sc.runStripeAction({
      action: "confirm_checkout",
      workspaceId: "ws-42",
      sessionId: "cs_test_session",
      env: LIVE_ENV,
      fetchImpl: fetchStub(() => ({ ok: false, status: 404, body: { error: { message: "No such session" } } })),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 502);
    assert.equal(out.body.plan_changed, false);
  });

  it("missing stripe_* columns downgrade to a plan-only write and SAY so", async () => {
    const update = updaterStub([
      { error: { code: "PGRST204", message: "Could not find the 'stripe_customer_id' column of 'workspaces'" } },
      { data: { id: "ws-42", plan: "pro" }, error: null },
    ]);
    const out = await sc.runStripeAction({
      action: "confirm_checkout",
      workspaceId: "ws-42",
      sessionId: "cs_test_session",
      env: LIVE_ENV,
      fetchImpl: stripeStub(paidSession),
      updateWorkspace: update,
      ledger: ledgerStub(),
    });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.plan, "pro");
    assert.equal(out.body.stripe_ids_persisted, false, "the ids did not land — do not claim they did");
    assert.equal(update.patches.length, 2);
    assert.deepEqual(update.patches[1], { plan: "pro" });
  });

  it("a real write failure is not retried into a false success", async () => {
    const update = updaterStub([{ error: { code: "42501", message: "permission denied" } }]);
    const out = await sc.runStripeAction({
      action: "confirm_checkout",
      workspaceId: "ws-42",
      sessionId: "cs_test_session",
      env: LIVE_ENV,
      fetchImpl: stripeStub(paidSession),
      updateWorkspace: update,
      ledger: ledgerStub(),
    });
    assert.equal(out.status, 500);
    assert.equal(out.body.ok, false);
    assert.equal(out.body.plan_changed, false);
    // The ledger row was written first and is append-only; the answer says so.
    assert.equal(out.body.reason, "plan_write_failed_after_redemption");
    assert.equal(out.body.redeemed, true);
    assert.equal(update.patches.length, 1);
    assert.equal(sc.isMissingColumnError({ code: "42501", message: "permission denied" }), false);
    assert.equal(sc.isMissingColumnError({ code: "PGRST204" }), true);
  });
});

// ── 6. Price label — from Stripe or not at all ──────────────────────────────

describe("the price shown is Stripe's, never a number from a document", () => {
  it("formats a recurring price and returns null when there is none", () => {
    assert.equal(
      sc.formatPriceLabel({ unit_amount: 2900, currency: "usd", recurring: { interval: "month", interval_count: 1 } }),
      "$29/mo",
    );
    assert.equal(
      sc.formatPriceLabel({ unit_amount: 1050, currency: "eur", recurring: { interval: "year" } }),
      "€10.50/yr",
    );
    assert.equal(sc.formatPriceLabel({ unit_amount: 500, currency: "usd" }), "$5");
    assert.equal(sc.formatPriceLabel(null), null);
    assert.equal(sc.formatPriceLabel({ currency: "usd" }), null);
  });

  it("an operator label wins, and a Stripe failure yields Unknown not a guess", async () => {
    assert.equal(await sc.resolvePriceLabel({ ...LIVE_ENV, priceLabel: "$24/mo" }), "$24/mo");
    const label = await sc.resolvePriceLabel(
      LIVE_ENV,
      fetchStub(() => ({ body: { unit_amount: 2400, currency: "usd", recurring: { interval: "month" } } })),
    );
    assert.equal(label, "$24/mo");
    const failed = await sc.resolvePriceLabel(
      LIVE_ENV,
      fetchStub(() => ({ ok: false, status: 500, body: { error: { message: "down" } } })),
    );
    assert.equal(failed, null);
  });
});

// ── 7. License activation stays fail-closed ─────────────────────────────────

describe("activate_pro is a separate, fail-closed path", () => {
  const WS = "0b6b6c1e-2d0f-4f8e-9c0a-6d9d1f0f4a42";
  const SECRET = "unit-test-signing-secret";

  function activationsStub(existing = []) {
    const rows = [...existing];
    return {
      rows,
      find: async (fingerprint) => ({ data: rows.find((r) => r.key_fingerprint === fingerprint) ?? null, error: null }),
      record: async (row) => { rows.push(row); return { data: { key_fingerprint: row.key_fingerprint }, error: null }; },
    };
  }

  it("no signing secret rejects every key", async () => {
    const key = await sc.mintLicenseKey(SECRET, WS, "2026-09-01");
    assert.equal(await sc.validLicenseKey(key, undefined, { workspaceId: WS }), false);
    const out = await sc.runLicenseActivation({
      action: "activate_pro",
      workspaceId: WS,
      licenseKey: key,
      env: {},
      updateWorkspace: refusingUpdater(),
      activations: activationsStub(),
    });
    assert.equal(out.status, 501);
    assert.equal(out.body.plan_changed, false);
    assert.equal(out.body.blocked.missing, "license_secret");
  });

  it("a forged key is refused and a correctly signed key activates", async () => {
    /* THIS CASE USED TO MINT A v1 KEY (`morn_` + 48 hex, HMAC over
     * `morning-v1:<body>`) and assert it activated. That format names no
     * workspace and no date — measured 2026-09-06, one such key upgraded
     * three workspaces — so since 2026-09-17 it is refused by name, and the
     * key that activates carries the workspace id and the issue date inside
     * its mac. The v1 refusal is held in a-payment-is-redeemed-once.test.mjs. */
    const key = await sc.mintLicenseKey(SECRET, WS, "2026-09-01");
    const forged = key.slice(0, -32) + "f".repeat(32);
    assert.equal(await sc.validLicenseKey(forged, SECRET, { workspaceId: WS }), false);
    assert.equal(await sc.validLicenseKey(key, SECRET, { workspaceId: WS, todayIso: "2026-09-17" }), true);

    const denied = await sc.runLicenseActivation({
      action: "activate_pro",
      workspaceId: WS,
      licenseKey: forged,
      env: { licenseSecret: SECRET },
      updateWorkspace: refusingUpdater(),
      activations: activationsStub(),
      todayIso: "2026-09-17",
    });
    assert.equal(denied.status, 400);
    assert.equal(denied.body.reason, "invalid_signature");
    assert.equal(denied.body.plan_changed, false);

    const update = updaterStub([{ data: { id: WS, plan: "pro" }, error: null }]);
    const activations = activationsStub();
    const ok = await sc.runLicenseActivation({
      action: "activate_pro",
      workspaceId: WS,
      licenseKey: key,
      env: { licenseSecret: SECRET },
      updateWorkspace: update,
      activations,
      todayIso: "2026-09-17",
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.plan, "pro");
    assert.equal(ok.body.issued_on, "2026-09-01");
    assert.deepEqual(update.patches[0], { plan: "pro" });
    // The ledger holds the key's SHA-256, never the key.
    assert.equal(activations.rows.length, 1);
    assert.match(activations.rows[0].key_fingerprint, /^[a-f0-9]{64}$/);
    assert.equal(activations.rows[0].key_fingerprint, await sc.licenseKeyFingerprint(key));
    assert.equal(activations.rows[0].workspace_id, WS);
    assert.equal(activations.rows[0].issued_on, "2026-09-01");
  });

  it("license activation does not depend on Stripe being configured", () => {
    const src = codeOnly(SHARED_SRC);
    const start = src.indexOf("export async function runLicenseActivation");
    assert.ok(start > 0);
    const fn = src.slice(start);
    assert.doesNotMatch(fn.slice(0, fn.indexOf("\n}\n") + 3), /stripeReadiness/);
  });
});

// ── 8. Wiring: the endpoint keeps its gates ─────────────────────────────────

describe("billing keeps auth, IAM, and workspace scoping", () => {
  it("changing the plan is owner-only and scope-checked", () => {
    assert.match(BILLING_SRC, /MANAGE_ACTIONS\s*=\s*\["create_checkout", "confirm_checkout", "activate_pro"\]/);
    assert.match(BILLING_SRC, /if \(MANAGE_ACTIONS\.includes\(action\)\)/);
    assert.match(BILLING_SRC, /only owner can manage billing/);
    assert.match(BILLING_SRC, /requireScope\(auth, "billing:manage"\)/);
  });

  it("the existing auth and workspace_id gates are untouched", () => {
    assert.match(BILLING_SRC, /const auth = await resolveAuth\(req\)/);
    assert.match(BILLING_SRC, /auth\.mode === "none"\) return json\(\{ error: auth\.error \|\| "Unauthorized" \}, 401\)/);
    assert.match(BILLING_SRC, /workspace_id does not match token/);
    assert.match(BILLING_SRC, /workspace_id required/);
    assert.match(BILLING_SRC, /workspace not found/);
    /* The refusal gained a `reason:` on 2026-09-17, when the machine
     * credential was cut out of billing entirely — every refusal on this plane
     * carries a machine-readable name, and "forbidden" alone was the last one
     * that did not. The member gate is still asserted; so is the mode gate in
     * front of it, because deleting `auth.mode === "cli_token"` from the list
     * below changed NOTHING on its own: resolveAuth puts the owner's email on
     * a cli_token principal, so `owner` was already true. */
    assert.match(BILLING_SRC, /if \(!memberOk\) return json\(\{ error: "forbidden", reason: "not_a_member" \}, 403\)/);
    assert.match(BILLING_SRC, /if \(auth\.mode === "cli_token"\) \{/,
      "billing no longer refuses the machine credential by mode — a token on a laptop can read the bill again");
    assert.doesNotMatch(BILLING_SRC, /\|\|\s*auth\.mode === "cli_token"/,
      "the cli_token arm is back in billing's member list");
  });

  it("every plan write is scoped to the resolved workspace id", () => {
    const writes = BILLING_SRC.match(/sr\.from\("workspaces"\)\.update\([^)]*\)[^\n]*/g) || [];
    assert.ok(writes.length >= 2, "expected the checkout and license writes");
    for (const w of writes) {
      assert.match(w, /\.eq\("id", workspaceId\)/, `unscoped workspace write: ${w}`);
    }
  });

  it("status still reports the honest usage meter and the missing webhook", () => {
    assert.match(BILLING_SRC, /verification_consulted: false/);
    assert.match(BILLING_SRC, /unit: "started_run"/);
    assert.match(BILLING_SRC, /webhook: false/);
    assert.match(BILLING_SRC, /renewals and cancellations are not ingested/);
  });
});
