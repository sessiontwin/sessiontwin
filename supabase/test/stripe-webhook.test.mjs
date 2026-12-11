/**
 * Stripe webhook on the Supabase plane — the push half of billing.
 *
 * Before this slice there was no `stripe-webhook` function here at all: the only
 * thing that ever moved `workspaces.plan` was `confirm_checkout`, a PULL from
 * /billing-success. Every case below would have failed then — most of them for
 * the blunt reason that nothing existed to call, and the rest because a pull
 * cannot ingest a cancellation, a failed renewal, or a customer who closed the
 * tab.
 *
 * The properties this file exists to hold apart:
 *   1. AN UNVERIFIED BODY IS NEVER PROCESSED. No secret, no signature, a
 *      tampered payload, a replayed one — none of them may reach a plan write.
 *   2. A VERIFIED EVENT MOVES ONLY THE WORKSPACE IT NAMES, and only if that
 *      workspace exists.
 *   3. A LAPSE IS A DOWNGRADE. A subscription that ended puts the plan back —
 *      no invented grace period, and no silent leaving-on-pro.
 *   4. WHAT DID NOT PERSIST IS SAID. Missing columns are reported, not swallowed.
 *
 * No network and no clock: the signature verifier takes an injected `nowSec`,
 * and both the workspace read and the workspace write are injected stubs.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const wh = await import(
  pathToFileURL(join(ROOT, "functions/_shared/stripe-webhook.ts")).href
);

const FN_SRC = read("functions/stripe-webhook/index.ts");
const SHARED_SRC = read("functions/_shared/stripe-webhook.ts");
const MIGRATION_NAME = "20260816160000_workspace_stripe_ids.sql";
const MIGRATION_SRC = read(`migrations/${MIGRATION_NAME}`);

/** Strip block and line comments so prose about secrets is not read as secrets. */
function codeOnly(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

// A shaped-but-fake signing secret. Split so the literal never reads as a key.
const SECRET = "whsec_" + "unit_test_not_a_real_secret";
const OTHER_SECRET = "whsec_" + "a_different_deployment";
const NOW = 1_760_000_000;

async function macFor(payload, secret, ts) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${payload}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Exactly what Stripe puts in the Stripe-Signature header. */
async function signHeader(payload, { secret = SECRET, ts = NOW } = {}) {
  return `t=${ts},v1=${await macFor(payload, secret, ts)}`;
}

function loaderStub(row) {
  const calls = [];
  const fn = async (workspaceId) => {
    calls.push(workspaceId);
    if (typeof row === "function") return row(workspaceId);
    return { data: row ?? null, error: null };
  };
  fn.calls = calls;
  return fn;
}

function updaterStub(results = [{ data: { id: "ws-42", plan: "pro" }, error: null }]) {
  const writes = [];
  const queue = [...results];
  const fn = async (workspaceId, patch) => {
    writes.push({ workspaceId, patch });
    return queue.length > 1 ? queue.shift() : queue[0];
  };
  fn.writes = writes;
  return fn;
}

function refusingUpdater() {
  const fn = async (workspaceId, patch) => {
    throw new Error(`no plan may be written: ${workspaceId} ${JSON.stringify(patch)}`);
  };
  fn.writes = [];
  return fn;
}

function refusingLoader() {
  const fn = async (workspaceId) => {
    throw new Error(`no workspace may be read: ${workspaceId}`);
  };
  fn.calls = [];
  return fn;
}

const PRO_WS = { id: "ws-42", plan: "pro", stripe_subscription_id: "sub_live", stripe_event_at: null };

function checkoutEvent(over = {}) {
  return {
    id: "evt_checkout",
    type: "checkout.session.completed",
    created: NOW,
    data: {
      object: {
        id: "cs_test_session",
        payment_status: "paid",
        client_reference_id: "ws-42",
        metadata: { workspace_id: "ws-42" },
        customer: "cus_test",
        subscription: "sub_live",
        ...over,
      },
    },
  };
}

function subscriptionEvent(type, over = {}) {
  return {
    id: "evt_sub",
    type,
    created: NOW,
    data: {
      object: {
        id: "sub_live",
        status: "active",
        customer: "cus_test",
        metadata: { workspace_id: "ws-42" },
        ...over,
      },
    },
  };
}

function invoiceFailedEvent(over = {}) {
  return {
    id: "evt_invoice",
    type: "invoice.payment_failed",
    created: NOW,
    data: {
      object: {
        id: "in_test",
        customer: "cus_test",
        subscription: "sub_live",
        subscription_details: { metadata: { workspace_id: "ws-42" } },
        ...over,
      },
    },
  };
}

/* ── THE LEDGERS, STUBBED THE WAY POSTGRES ANSWERS ──────────────────────────
 * Since 2026-09-17 (DECISIONS-2026-09-06 #6) an apply needs an idempotency
 * claim, an upgrade from a checkout session needs Stripe's own re-read of
 * the session plus the redemption ledger, and every decision is recorded.
 * These defaults are the EMPTY, WORKING state; each case in
 * `a-cancellation-that-names-only-a-customer-is-not-permanent-pro` below
 * makes one of them answer otherwise and holds the refusal by name. */
const PRICE_ID = "price_" + "unittest0001";
const LIVE_ENV = { secretKey: "sk_" + "unit_test_not_a_real_key", priceId: PRICE_ID };
const PRICE = { id: PRICE_ID, unit_amount: 2900, currency: "usd", recurring: { interval: "month" } };

/** What Stripe's API says a paid subscription session is, expanded. */
function apiSession(over = {}) {
  return {
    id: "cs_test_session",
    created: NOW,
    mode: "subscription",
    payment_status: "paid",
    amount_total: 2900,
    currency: "usd",
    client_reference_id: "ws-42",
    metadata: { workspace_id: "ws-42" },
    customer: "cus_test",
    subscription: { id: "sub_live", status: "active" },
    line_items: { data: [{ price: { id: PRICE_ID } }] },
    ...over,
  };
}

/** What Stripe's API says a subscription is NOW — its own record, not an event's copy. */
function apiSubscription(over = {}) {
  return {
    id: "sub_live",
    status: "active",
    customer: "cus_test",
    items: { data: [{ price: { id: PRICE_ID } }] },
    ...over,
  };
}

/**
 * `subscriptions` maps an id to what Stripe answers for it, read at CALL
 * time, so a case can change Stripe's truth between two deliveries (a
 * subscription that was active at T2 is canceled by T3). An id it does not
 * name answers as a live subscription on the configured Price.
 */
function stripeApiStub(session = apiSession(), price = PRICE, subscriptions = {}) {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    const u = String(url);
    let body = session;
    if (u.includes("/prices/")) body = price;
    else if (u.includes("/subscriptions/")) {
      const id = decodeURIComponent(u.split("/subscriptions/")[1].split("?")[0]);
      body = subscriptions[id] ?? apiSubscription({ id });
    }
    return { ok: true, status: 200, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

function ledgerStub({ existing = null, revoked = [], recordError = null } = {}) {
  const rows = [];
  return {
    rows,
    find: async (sessionId, workspaceId) => ({
      data: existing ?? rows.find((r) => r.session_id === sessionId && r.workspace_id === workspaceId) ?? null,
      error: null,
    }),
    record: async (row) => {
      if (recordError) return { data: null, error: recordError };
      rows.push(row);
      return { data: { id: `red-${rows.length}` }, error: null };
    },
    revokedSince: async () => ({ data: revoked, error: null }),
  };
}

function idempotencyStub({ claimed = [], claimError = null } = {}) {
  const keys = new Set(claimed);
  const released = [];
  return {
    keys,
    released,
    claim: async (workspaceId, key) => {
      if (claimError) return { ok: false, duplicate: false, error: claimError };
      const k = `${workspaceId}|${key}`;
      if (keys.has(k)) return { ok: false, duplicate: true };
      keys.add(k);
      return { ok: true, duplicate: false };
    },
    release: async (workspaceId, key) => { released.push(`${workspaceId}|${key}`); keys.delete(`${workspaceId}|${key}`); return {}; },
  };
}

function eventsStub() {
  const rows = [];
  const fn = { rows, record: async (row) => { rows.push(row); return {}; } };
  return fn;
}

/** Deliver a signed event through the whole endpoint. */
async function deliver(event, opts = {}) {
  const rawBody = typeof event === "string" ? event : JSON.stringify(event);
  const secret = opts.secret ?? SECRET;
  const header = opts.header !== undefined
    ? opts.header
    : await signHeader(rawBody, { secret: opts.signWith ?? secret, ts: opts.ts ?? NOW });
  return await wh.runStripeWebhook({
    rawBody: opts.rawBodyOverride ?? rawBody,
    signatureHeader: header,
    secret: "secretOverride" in opts ? opts.secretOverride : secret,
    nowSec: opts.nowSec ?? NOW,
    loadWorkspace: opts.loadWorkspace ?? loaderStub(PRO_WS),
    updateWorkspace: opts.updateWorkspace ?? updaterStub(),
    env: "env" in opts ? opts.env : LIVE_ENV,
    fetchImpl: opts.fetchImpl ?? stripeApiStub(),
    ledger: "ledger" in opts ? opts.ledger : ledgerStub(),
    idempotency: "idempotency" in opts ? opts.idempotency : idempotencyStub(),
    resolveByCustomer: "resolveByCustomer" in opts ? opts.resolveByCustomer : async () => ({ data: null, error: null }),
    events: "events" in opts ? opts.events : eventsStub(),
  });
}

// ── 1. No secret ⇒ no processing, and it says so ────────────────────────────

describe("with STRIPE_WEBHOOK_SECRET absent the webhook fails closed", () => {
  it("refuses with 503 and never reads or writes a workspace", async () => {
    const out = await deliver(checkoutEvent(), {
      secretOverride: undefined,
      header: "t=1,v1=deadbeef",
      loadWorkspace: refusingLoader(),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 503);
    assert.equal(out.body.ok, false);
    assert.equal(out.body.verified, false);
    assert.equal(out.body.processed, false);
    assert.equal(out.body.blocked.missing, "STRIPE_WEBHOOK_SECRET");
    assert.match(String(out.body.blocked.do), /Edge Functions → Secrets/);
  });

  it("a placeholder secret is malformed, not configured", async () => {
    assert.equal(wh.webhookReadiness("changeme").configured, false);
    assert.deepEqual(wh.webhookReadiness("changeme").malformed, ["STRIPE_WEBHOOK_SECRET"]);
    assert.equal(wh.looksLikeWebhookSecret("changeme"), false);
    assert.equal(wh.looksLikeWebhookSecret(SECRET), true);
    const out = await deliver(checkoutEvent(), {
      secretOverride: "changeme",
      loadWorkspace: refusingLoader(),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 503);
    assert.equal(out.body.processed, false);
  });

  it("readWebhookSecret answers undefined off-Deno instead of throwing", () => {
    assert.equal(wh.readWebhookSecret(), undefined);
    assert.equal(wh.readWebhookSecret(() => "  "), undefined);
    assert.equal(wh.readWebhookSecret(() => SECRET), SECRET);
    assert.equal(wh.STRIPE_WEBHOOK_ENV_KEYS.webhookSecret, "STRIPE_WEBHOOK_SECRET");
  });
});

// ── 2. The signature is the authentication ──────────────────────────────────

describe("an unverified body is never processed", () => {
  it("a correctly signed event verifies", async () => {
    const payload = JSON.stringify(checkoutEvent());
    const verdict = await wh.verifyStripeSignature({
      payload,
      header: await signHeader(payload),
      secret: SECRET,
      nowSec: NOW,
    });
    assert.deepEqual(verdict, { ok: true, reason: "verified" });
  });

  it("a body changed after signing is rejected", async () => {
    const original = JSON.stringify(checkoutEvent());
    const tampered = JSON.stringify(checkoutEvent({ metadata: { workspace_id: "ws-attacker" } }));
    const out = await deliver(original, {
      rawBodyOverride: tampered,
      loadWorkspace: refusingLoader(),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 400);
    assert.equal(out.body.verified, false);
    assert.equal(out.body.processed, false);
    assert.equal(out.body.reason, "signature_mismatch");
  });

  it("a signature from another deployment's secret is rejected", async () => {
    const out = await deliver(checkoutEvent(), {
      signWith: OTHER_SECRET,
      loadWorkspace: refusingLoader(),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 400);
    assert.equal(out.body.reason, "signature_mismatch");
  });

  it("a missing or malformed header is named, not guessed at", async () => {
    const none = await deliver(checkoutEvent(), {
      header: null,
      loadWorkspace: refusingLoader(),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(none.status, 400);
    assert.equal(none.body.reason, "no_signature_header");

    const junk = await deliver(checkoutEvent(), {
      header: "v1=abc",
      loadWorkspace: refusingLoader(),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(junk.body.reason, "malformed_signature_header");

    const noMac = await deliver(checkoutEvent(), {
      header: `t=${NOW}`,
      loadWorkspace: refusingLoader(),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(noMac.body.reason, "malformed_signature_header");
  });

  it("a captured request cannot be replayed forever", async () => {
    const event = checkoutEvent();
    const rawBody = JSON.stringify(event);
    const header = await signHeader(rawBody, { ts: NOW });

    // Same bytes, same signature — accepted now…
    const fresh = await deliver(event, { header, nowSec: NOW + 299 });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.body.processed, true);

    // …and refused once it is older than the tolerance. The only thing that
    // changed is the clock, so this proves the age is what refused it.
    const replayed = await deliver(event, {
      header,
      nowSec: NOW + 301,
      loadWorkspace: refusingLoader(),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(replayed.status, 400);
    assert.equal(replayed.body.reason, "timestamp_out_of_tolerance");
    assert.equal(replayed.body.processed, false);

    // A timestamp far in the FUTURE is as wrong as an old one.
    const ahead = await deliver(event, {
      header,
      nowSec: NOW - 3600,
      loadWorkspace: refusingLoader(),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(ahead.body.reason, "timestamp_out_of_tolerance");
    assert.equal(wh.WEBHOOK_TOLERANCE_SEC, 300);
  });

  it("one valid v1 among several is accepted, and v0 alone is not", async () => {
    const payload = JSON.stringify(checkoutEvent());
    const good = await macFor(payload, SECRET, NOW);
    const rotating = `t=${NOW},v1=${"0".repeat(good.length)},v1=${good}`;
    assert.equal(
      (await wh.verifyStripeSignature({ payload, header: rotating, secret: SECRET, nowSec: NOW })).ok,
      true,
    );
    const v0only = `t=${NOW},v0=${good}`;
    const verdict = await wh.verifyStripeSignature({ payload, header: v0only, secret: SECRET, nowSec: NOW });
    assert.equal(verdict.ok, false);
    assert.equal(verdict.reason, "malformed_signature_header");

    const parsed = wh.parseSignatureHeader(rotating);
    assert.equal(parsed.timestamp, NOW);
    assert.equal(parsed.v1.length, 2);
  });

  it("a verified but unparseable body is a 400, not an event", async () => {
    const out = await deliver("{not json", {
      loadWorkspace: refusingLoader(),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 400);
    assert.equal(out.body.verified, true);
    assert.equal(out.body.processed, false);
    assert.equal(out.body.error, "invalid json");
  });

  it("the mac is compared in constant time, on the raw body, before any parse", () => {
    const code = codeOnly(SHARED_SRC);
    assert.match(code, /timingSafeEqualStr\(expected, candidate\)/);
    assert.doesNotMatch(code, /expected\s*===\s*|===\s*expected/);
    assert.match(code, /`\$\{parsed\.timestamp\}\.\$\{String\(input\.payload/);
    const verifyAt = code.indexOf("await verifyStripeSignature(");
    const parseAt = code.indexOf("JSON.parse(");
    assert.ok(verifyAt > 0 && parseAt > verifyAt, "the body must be verified before it is parsed");
    // The function takes the body as text; req.json() would parse first.
    assert.match(FN_SRC, /await req\.text\(\)/);
    assert.doesNotMatch(codeOnly(FN_SRC), /req\.json\(\)/);
  });

  it("carries no secret, key, or price id in source", () => {
    for (const [name, src] of [["stripe-webhook fn", FN_SRC], ["stripe-webhook shared", SHARED_SRC]]) {
      const code = codeOnly(src);
      assert.doesNotMatch(code, /\bsk_live_|\bsk_test_|\bpk_live_|\bpk_test_|\brk_live_/, name);
      assert.doesNotMatch(code, /\bwhsec_[A-Za-z0-9]{6,}/, `${name} must not carry a signing secret`);
      assert.doesNotMatch(code, /price_1[A-Za-z0-9]/, `${name} must not hardcode a Stripe price id`);
      assert.doesNotMatch(code, /process\.env/, `${name} must read Deno env only`);
    }
    assert.match(SHARED_SRC, /defaultEnvGet/);
  });
});

// ── 3. Event → plan, as a pure function ─────────────────────────────────────

describe("each event maps to the plan Stripe actually implies", () => {
  it("checkout.session.completed upgrades only when Stripe says paid", () => {
    const paid = wh.decideWebhookEffect(checkoutEvent());
    assert.equal(paid.handled, true);
    assert.equal(paid.workspace_id, "ws-42");
    assert.equal(paid.plan, "pro");
    assert.equal(paid.customer_id, "cus_test");
    assert.equal(paid.subscription_id, "sub_live");

    const unpaid = wh.decideWebhookEffect(checkoutEvent({ payment_status: "unpaid", status: "complete" }));
    assert.equal(unpaid.handled, true);
    assert.equal(unpaid.plan, null, "status:complete is not payment");
    assert.equal(unpaid.reason, "session_not_paid");
  });

  it("a subscription that is active is pro and one that ended is free", () => {
    assert.equal(wh.decideWebhookEffect(subscriptionEvent("customer.subscription.updated")).plan, "pro");
    assert.equal(
      wh.decideWebhookEffect(subscriptionEvent("customer.subscription.updated", { status: "trialing" })).plan,
      "pro",
    );
    assert.equal(
      wh.decideWebhookEffect(subscriptionEvent("customer.subscription.deleted", { status: "canceled" })).plan,
      "free",
    );
    // Deleted is a lapse whatever the status field says.
    assert.equal(
      wh.decideWebhookEffect(subscriptionEvent("customer.subscription.deleted", { status: "active" })).plan,
      "free",
    );
  });

  it("a failed payment is a lapse, with no invented grace period", () => {
    assert.equal(wh.planForSubscriptionStatus("past_due"), "free");
    assert.equal(wh.planForSubscriptionStatus("unpaid"), "free");
    const failed = wh.decideWebhookEffect(invoiceFailedEvent());
    assert.equal(failed.handled, true);
    assert.equal(failed.workspace_id, "ws-42");
    assert.equal(failed.plan, "free");
    assert.equal(failed.subscription_id, "sub_live");
  });

  it("an invoice names its workspace through any of Stripe's shapes", () => {
    assert.equal(
      wh.workspaceIdFromInvoice({ lines: { data: [{ metadata: { workspace_id: "ws-lines" } }] } }),
      "ws-lines",
    );
    assert.equal(
      wh.workspaceIdFromInvoice({ parent: { subscription_details: { metadata: { workspace_id: "ws-parent" } } } }),
      "ws-parent",
    );
    assert.equal(wh.workspaceIdFromInvoice({ lines: { data: [] } }), null);
    assert.equal(wh.workspaceIdFromInvoice(null), null);
  });

  it("an unresolved status changes nothing rather than guessing", () => {
    assert.equal(wh.planForSubscriptionStatus("incomplete"), null);
    assert.equal(wh.planForSubscriptionStatus("who_knows"), null);
    const e = wh.decideWebhookEffect(subscriptionEvent("customer.subscription.updated", { status: "incomplete" }));
    assert.equal(e.handled, true);
    assert.equal(e.plan, null);
    assert.match(e.reason, /not_actionable/);
  });

  it("an event we do not handle is ignored, not half-applied", async () => {
    const effect = wh.decideWebhookEffect({ id: "evt_x", type: "customer.created", created: NOW, data: { object: {} } });
    assert.equal(effect.handled, false);
    assert.equal(effect.plan, null);

    const out = await deliver(
      { id: "evt_x", type: "customer.created", created: NOW, data: { object: { id: "cus_test" } } },
      { loadWorkspace: refusingLoader(), updateWorkspace: refusingUpdater() },
    );
    assert.equal(out.status, 200, "200 so Stripe stops retrying what no retry can fix");
    assert.equal(out.body.processed, false);
    assert.equal(out.body.plan_changed, false);
    assert.equal(out.body.reason, "ignored_event_type");
  });
});

// ── 4. One event, one tenant ────────────────────────────────────────────────

describe("a verified event moves only the workspace it names", () => {
  it("the upgrade write is scoped to the id inside the event", async () => {
    const update = updaterStub();
    const load = loaderStub({ id: "ws-42", plan: "free" });
    const out = await deliver(checkoutEvent(), { loadWorkspace: load, updateWorkspace: update });
    assert.equal(out.status, 200);
    assert.equal(out.body.processed, true);
    assert.equal(out.body.plan, "pro");
    assert.equal(out.body.plan_changed, true);
    assert.equal(out.body.previous_plan, "free");
    assert.deepEqual(load.calls, ["ws-42"]);
    assert.equal(update.writes.length, 1);
    assert.equal(update.writes[0].workspaceId, "ws-42");
    assert.equal(update.writes[0].patch.plan, "pro");
    assert.equal(update.writes[0].patch.stripe_customer_id, "cus_test");
    assert.equal(update.writes[0].patch.stripe_subscription_id, "sub_live");
    assert.equal(out.body.stripe_ids_persisted, true);
    assert.equal(out.body.ordering_guard, true);
  });

  it("an event naming no workspace upgrades nobody", async () => {
    const anonymous = checkoutEvent({ metadata: {}, client_reference_id: null, subscription: "sub_live" });
    assert.equal(wh.decideWebhookEffect(anonymous).workspace_id, null);
    const out = await deliver(anonymous, {
      loadWorkspace: refusingLoader(),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 200);
    assert.equal(out.body.processed, false);
    assert.equal(out.body.reason, "no_workspace_named");
    assert.equal(out.body.workspace_id, null);
  });

  it("a workspace that does not exist is not created and not written", async () => {
    const update = refusingUpdater();
    const out = await deliver(checkoutEvent(), {
      loadWorkspace: loaderStub(null),
      updateWorkspace: update,
    });
    assert.equal(out.status, 200);
    assert.equal(out.body.processed, false);
    assert.equal(out.body.reason, "workspace_not_found");
    assert.equal(update.writes.length, 0);
  });

  it("a workspace id the column cannot hold is refused, not retried forever", async () => {
    const out = await deliver(checkoutEvent({ metadata: { workspace_id: "'; drop table workspaces; --" } }), {
      loadWorkspace: loaderStub(() => ({
        data: null,
        error: { code: "22P02", message: 'invalid input syntax for type uuid: "x"' },
      })),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 200);
    assert.equal(out.body.processed, false);
    assert.equal(out.body.reason, "workspace_id_unusable");
    assert.equal(wh.isInvalidIdError({ code: "22P02" }), true);
    assert.equal(wh.isInvalidIdError({ code: "PGRST204" }), false);
  });

  it("a database that is down is a 5xx so Stripe retries", async () => {
    const out = await deliver(checkoutEvent(), {
      loadWorkspace: loaderStub(() => ({ data: null, error: { code: "500", message: "connection refused" } })),
      updateWorkspace: refusingUpdater(),
    });
    assert.equal(out.status, 500);
    assert.equal(out.body.processed, false);
    assert.equal(out.body.reason, "workspace_lookup_failed");
  });

  it("every write in the function is scoped by workspace id", () => {
    const writes = FN_SRC.match(/from\("workspaces"\)[\s\S]{0,200}?maybeSingle\(\)/g) || [];
    assert.ok(writes.length >= 2, "expected the workspace read and the plan write");
    for (const w of writes) {
      assert.match(w, /\.eq\("id", workspaceId\)/, `unscoped workspace statement: ${w}`);
    }
    // The updater signature forces the tenant to be named at the call site.
    assert.match(SHARED_SRC, /ScopedWorkspaceUpdater = \(\s*workspaceId: string,/);
  });
});

// ── 5. A lapse is a downgrade ───────────────────────────────────────────────

describe("a subscription that ended puts the plan back", () => {
  it("customer.subscription.deleted downgrades the paying workspace", async () => {
    const update = updaterStub([{ data: { id: "ws-42", plan: "free" }, error: null }]);
    const out = await deliver(subscriptionEvent("customer.subscription.deleted", { status: "canceled" }), {
      loadWorkspace: loaderStub(PRO_WS),
      updateWorkspace: update,
    });
    assert.equal(out.status, 200);
    assert.equal(out.body.processed, true);
    assert.equal(out.body.plan, "free");
    assert.equal(out.body.plan_changed, true);
    assert.equal(update.writes[0].patch.plan, "free");
    // The ids are kept: who they were is not erased by a cancellation.
    assert.equal(update.writes[0].patch.stripe_customer_id, "cus_test");
  });

  it("invoice.payment_failed downgrades — no grace period is invented", async () => {
    const update = updaterStub([{ data: { id: "ws-42", plan: "free" }, error: null }]);
    const out = await deliver(invoiceFailedEvent(), {
      loadWorkspace: loaderStub(PRO_WS),
      updateWorkspace: update,
    });
    assert.equal(out.body.processed, true);
    assert.equal(out.body.plan, "free");
    assert.equal(update.writes.length, 1);
    assert.doesNotMatch(SHARED_SRC.replace(/grace period/g, ""), /grace_period|graceDays|GRACE/);
  });

  it("past_due on the subscription is also a downgrade", async () => {
    const out = await deliver(subscriptionEvent("customer.subscription.updated", { status: "past_due" }), {
      loadWorkspace: loaderStub(PRO_WS),
      updateWorkspace: updaterStub([{ data: { id: "ws-42", plan: "free" }, error: null }]),
    });
    assert.equal(out.body.plan, "free");
    assert.equal(out.body.processed, true);
  });

  it("a cancellation for a replaced subscription does not touch the live one", async () => {
    const update = refusingUpdater();
    const out = await deliver(
      subscriptionEvent("customer.subscription.deleted", { id: "sub_old", status: "canceled" }),
      { loadWorkspace: loaderStub(PRO_WS), updateWorkspace: update },
    );
    assert.equal(out.status, 200);
    assert.equal(out.body.processed, false);
    assert.equal(out.body.reason, "subscription_superseded");
    assert.equal(out.body.plan, "pro", "the workspace keeps the plan it is paying for");
    assert.equal(update.writes.length, 0);
  });

  it("a downgrade does not demote a workspace that was never on pro", async () => {
    const update = refusingUpdater();
    const out = await deliver(subscriptionEvent("customer.subscription.deleted", { status: "canceled" }), {
      loadWorkspace: loaderStub({ id: "ws-42", plan: "founder" }),
      updateWorkspace: update,
    });
    assert.equal(out.body.processed, false);
    assert.equal(out.body.reason, "plan_not_pro");
    assert.equal(out.body.plan, "founder");
    assert.equal(update.writes.length, 0);
  });

  it("an upgrade is not blocked by the subscription guard", () => {
    const upgrade = wh.decideWebhookEffect(checkoutEvent({ subscription: "sub_new" }));
    assert.equal(wh.subscriptionSuperseded(PRO_WS, upgrade), false);
    const downgrade = wh.decideWebhookEffect(
      subscriptionEvent("customer.subscription.deleted", { id: "sub_new", status: "canceled" }),
    );
    assert.equal(wh.subscriptionSuperseded(PRO_WS, downgrade), true);
    assert.equal(wh.subscriptionSuperseded({ id: "ws-42", plan: "pro" }, downgrade), false);
  });
});

// ── 6. Out-of-order delivery ────────────────────────────────────────────────

describe("Stripe does not promise order, so a straggler cannot undo the truth", () => {
  it("an event older than the last one applied is skipped", async () => {
    const update = refusingUpdater();
    const stale = subscriptionEvent("customer.subscription.updated", { status: "active" });
    stale.created = NOW - 600;
    const out = await deliver(stale, {
      ts: NOW, // signed now; only the event's own `created` is old
      loadWorkspace: loaderStub({
        id: "ws-42",
        plan: "free",
        stripe_subscription_id: "sub_live",
        stripe_event_at: new Date(NOW * 1000).toISOString(),
      }),
      updateWorkspace: update,
    });
    assert.equal(out.status, 200);
    assert.equal(out.body.processed, false);
    assert.equal(out.body.reason, "stale_event");
    assert.equal(update.writes.length, 0, "a lapsed customer must not be put back on pro");
  });

  it("a redelivery of the same event is applied again, harmlessly", () => {
    const at = new Date(NOW * 1000).toISOString();
    assert.equal(wh.isStaleEvent(at, NOW), false, "equal timestamps are a retry, not a straggler");
    assert.equal(wh.isStaleEvent(at, NOW - 1), true);
    assert.equal(wh.isStaleEvent(at, NOW + 1), false);
    assert.equal(wh.isStaleEvent(null, NOW), false, "no record yet is not stale");
    assert.equal(wh.isStaleEvent(at, null), false, "an event with no created cannot be ordered");
  });

  /* F188 (audit 2026-09-28). A cancellation that arrived while the plan was
   * already free (skipped as plan_not_pro) left the clock at an older
   * failed-payment event, and a late retry of an older `active` update then
   * put a deleted subscription back on pro for good — the exact resurrection
   * the file header says the guard stops.
   *
   * The first fix moved the clock on that skip. A reviewer showed it traded
   * this fail-open for a fail-closed: the skipped cancellation of an OLD
   * subscription then stale-blocked a paid checkout for a NEW one, with a 200
   * Stripe never retries. What closes F188 now is Stripe's own record: an
   * upgrade from a subscription event re-reads the subscription and applies
   * only while Stripe says it is live — the same re-read the checkout branch
   * already makes. The clock moves only when a plan moves, as before. */
  function statefulPlane(row) {
    const state = { ...row };
    let failLookups = 0;
    const idem = idempotencyStub();
    const ev = eventsStub();
    // Stripe's own record of each subscription, as its API would answer now.
    const stripe = {};
    return {
      state,
      stripe,
      failNextLookup() { failLookups++; },
      opts: {
        loadWorkspace: async (id) => ({ data: id === state.id ? { ...state } : null, error: null }),
        updateWorkspace: async (id, patch) => { Object.assign(state, patch); return { data: { id, plan: state.plan }, error: null }; },
        resolveByCustomer: async (cus) => {
          if (failLookups > 0) { failLookups--; return { data: null, error: { code: "08006", message: "connection lost" } }; }
          return { data: cus === state.stripe_customer_id ? state.id : null, error: null };
        },
        idempotency: idem,
        events: ev,
        fetchImpl: stripeApiStub(apiSession(), PRICE, stripe),
      },
    };
  }

  it("a late retry of an older 'active' cannot resurrect a subscription Stripe has since deleted", async () => {
    const T0 = NOW - 90_000, T1 = NOW - 3000, T2 = NOW - 2000, T3 = NOW - 1000;
    const plane = statefulPlane({
      id: "ws-42", plan: "pro", stripe_customer_id: "cus_test", stripe_subscription_id: "sub_live",
      stripe_event_at: new Date(T0 * 1000).toISOString(),
    });
    const priced = { items: { data: [{ price: { id: PRICE_ID } }] } };

    const failed = { ...invoiceFailedEvent(), id: "evt_t1_failed", created: T1 };
    const r1 = await deliver(failed, plane.opts);
    assert.equal(r1.body.processed, true);
    assert.equal(plane.state.plan, "free");

    const reactivated = { ...subscriptionEvent("customer.subscription.updated", { status: "active", ...priced }), id: "evt_t2_active", created: T2 };
    plane.failNextLookup();
    const r2 = await deliver(reactivated, plane.opts);
    assert.equal(r2.status, 500, "the first delivery of T2 fails, so Stripe will retry it");

    // The user cancels at T3. From here on Stripe's own record says canceled.
    plane.stripe.sub_live = apiSubscription({ status: "canceled" });
    const deleted = { ...subscriptionEvent("customer.subscription.deleted", { status: "canceled", ...priced }), id: "evt_t3_deleted", created: T3 };
    const r3 = await deliver(deleted, plane.opts);
    assert.equal(r3.body.reason, "plan_not_pro");
    assert.equal(plane.state.plan, "free");

    const late = await deliver(reactivated, plane.opts);
    assert.equal(plane.state.plan, "free",
      `a deleted subscription came back as pro: T2 retry reason=${late.body.reason} processed=${late.body.processed}`);
    assert.equal(late.status, 200, "Stripe's answer will not change on a retry, so this is not a 5xx");
    assert.equal(late.body.processed, false);
    assert.equal(late.body.reason, "subscription_not_live");
    assert.equal(late.body.subscription_status, "canceled");
    assert.ok(plane.opts.fetchImpl.calls.some((u) => u.endsWith("/subscriptions/sub_live")),
      "the upgrade was decided without asking Stripe what the subscription is now");
  });

  /* The reviewer's scenario against the first F188 fix. The workspace is
   * free and still records sub_old (ids are kept on a downgrade). The user pays a
   * new checkout at T2 (sub_new); the deletion of sub_old, created at T3,
   * reaches us first. That deletion is skipped — the plan is already free —
   * and must not make the paid T2 purchase look like a straggler. */
  function resubscribed() {
    const T0 = NOW - 90_000, T2 = NOW - 2000, T3 = NOW - 1000;
    const plane = statefulPlane({
      id: "ws-42", plan: "free", stripe_customer_id: "cus_test", stripe_subscription_id: "sub_old",
      stripe_event_at: new Date(T0 * 1000).toISOString(),
    });
    plane.stripe.sub_old = apiSubscription({ id: "sub_old", status: "canceled" });
    const oldDeleted = { ...subscriptionEvent("customer.subscription.deleted", { id: "sub_old", status: "canceled" }), id: "evt_t3_old_deleted", created: T3 };
    return { plane, oldDeleted, T0, T2, T3 };
  }

  it("a skipped cancellation of an old subscription does not drop a paid checkout for a new one", async () => {
    const { plane, oldDeleted, T2 } = resubscribed();
    const del = await deliver(oldDeleted, plane.opts);
    assert.equal(del.status, 200);
    assert.equal(del.body.reason, "plan_not_pro");

    const checkout = { ...checkoutEvent({ subscription: "sub_new" }), id: "evt_t2_checkout", created: T2 };
    const fetchImpl = stripeApiStub(apiSession({ created: T2, subscription: { id: "sub_new", status: "active" } }), PRICE, plane.stripe);
    const paid = await deliver(checkout, { ...plane.opts, fetchImpl, ledger: ledgerStub() });
    assert.equal(paid.body.reason, "checkout_paid", `the paid resubscribe was dropped: ${JSON.stringify(paid.body)}`);
    assert.equal(paid.body.processed, true);
    assert.equal(plane.state.plan, "pro");
    assert.equal(plane.state.stripe_subscription_id, "sub_new");
    assert.equal(plane.state.stripe_event_at, new Date(T2 * 1000).toISOString(),
      "the clock is the purchase that moved the plan, not the skipped cancellation");
  });

  it("a skipped cancellation of an old subscription does not drop the new subscription's own 'created'", async () => {
    const { plane, oldDeleted, T2 } = resubscribed();
    await deliver(oldDeleted, plane.opts);
    const created = {
      ...subscriptionEvent("customer.subscription.created", { id: "sub_new", status: "active", items: { data: [{ price: { id: PRICE_ID } }] } }),
      id: "evt_t2_created", created: T2,
    };
    const out = await deliver(created, plane.opts);
    assert.equal(out.body.reason, "subscription_active", `the paid resubscribe was dropped: ${JSON.stringify(out.body)}`);
    assert.equal(out.body.processed, true);
    assert.equal(plane.state.plan, "pro");
    assert.equal(plane.state.stripe_subscription_id, "sub_new");
  });

  /* Until this rework the case below asserted that the skip WROTE the clock
   * and answered 500 when that write failed. That write is what dropped the
   * paid resubscribe above, so the assertion now holds the opposite: a
   * cancellation that finds the plan already free is a no-op on the row. */
  it("a cancellation skipped because the plan is already free writes nothing", async () => {
    const update = refusingUpdater();
    const out = await deliver(subscriptionEvent("customer.subscription.deleted", { status: "canceled" }), {
      loadWorkspace: loaderStub({ id: "ws-42", plan: "free", stripe_event_at: new Date((NOW - 60) * 1000).toISOString() }),
      updateWorkspace: update,
    });
    assert.equal(out.status, 200);
    assert.equal(out.body.reason, "plan_not_pro");
    assert.equal(out.body.processed, false);
    assert.equal(update.writes.length, 0);
  });

  it("an upgrade from a subscription event is decided by Stripe's record, and cannot be decided without it", async () => {
    const free = () => loaderStub({ id: "ws-42", plan: "free", stripe_subscription_id: "sub_live" });
    const active = subscriptionEvent("customer.subscription.updated", { status: "active", items: { data: [{ price: { id: PRICE_ID } }] } });

    const down = async () => ({ ok: false, status: 500, json: async () => ({ error: { message: "stripe is down" } }) });
    const unreadable = await deliver(active, { loadWorkspace: free(), updateWorkspace: refusingUpdater(), fetchImpl: down });
    assert.equal(unreadable.status, 500, "an unanswered re-read is retried, not guessed");
    assert.equal(unreadable.body.reason, "subscription_reread_failed");
    assert.doesNotMatch(JSON.stringify(unreadable.body), /stripe is down/, "Stripe's own error text reached the response body");

    const noKey = await deliver(active, { env: { priceId: PRICE_ID }, loadWorkspace: free(), updateWorkspace: refusingUpdater() });
    assert.equal(noKey.body.reason, "purchase_unverifiable");
    assert.equal(noKey.body.processed, false);

    const unnamed = await deliver(subscriptionEvent("customer.subscription.updated", { id: undefined, status: "active", items: { data: [{ price: { id: PRICE_ID } }] } }), {
      loadWorkspace: free(), updateWorkspace: refusingUpdater(),
    });
    assert.equal(unnamed.body.reason, "subscription_id_missing", "a subscription with no id cannot be re-read, so it cannot upgrade");
    assert.equal(unnamed.body.processed, false);

    const pastDue = await deliver(active, {
      loadWorkspace: free(), updateWorkspace: refusingUpdater(),
      fetchImpl: stripeApiStub(apiSession(), PRICE, { sub_live: apiSubscription({ status: "past_due" }) }),
    });
    assert.equal(pastDue.body.reason, "subscription_not_live");
    assert.equal(pastDue.body.subscription_status, "past_due");

    const otherPrice = await deliver(active, {
      loadWorkspace: free(), updateWorkspace: refusingUpdater(),
      fetchImpl: stripeApiStub(apiSession(), PRICE, { sub_live: apiSubscription({ items: { data: [{ price: { id: "price_" + "other" } }] } }) }),
    });
    assert.equal(otherPrice.body.reason, "price_mismatch", "Stripe's record carries another Price than the event claimed");

    const fetchImpl = stripeApiStub();
    const ok = await deliver(active, { loadWorkspace: free(), fetchImpl });
    assert.equal(ok.body.processed, true, JSON.stringify(ok.body));
    assert.equal(ok.body.plan, "pro");
    assert.ok(fetchImpl.calls.some((u) => u.endsWith("/subscriptions/sub_live")));
  });
});

// ── 7. What did not persist is said ─────────────────────────────────────────

describe("the response reports the schema it actually wrote to", () => {
  it("without the migration it degrades to a plan-only write and admits it", async () => {
    const missing = {
      error: { code: "PGRST204", message: "Could not find the 'stripe_event_at' column of 'workspaces'" },
    };
    const update = updaterStub([missing, missing, { data: { id: "ws-42", plan: "pro" }, error: null }]);
    const out = await deliver(checkoutEvent(), {
      loadWorkspace: loaderStub({ id: "ws-42", plan: "free" }),
      updateWorkspace: update,
    });
    assert.equal(out.status, 200);
    assert.equal(out.body.processed, true);
    assert.equal(out.body.plan, "pro", "the plan still moved");
    assert.equal(out.body.stripe_ids_persisted, false, "the ids did not land — do not claim they did");
    assert.equal(out.body.ordering_guard, false, "no column, no guard — do not imply one");
    assert.equal(update.writes.length, 3);
    assert.deepEqual(update.writes[2].patch, { plan: "pro" });
  });

  it("only the clock column missing still persists the ids", async () => {
    const update = updaterStub([
      { error: { code: "PGRST204", message: "Could not find the 'stripe_event_at' column of 'workspaces'" } },
      { data: { id: "ws-42", plan: "pro" }, error: null },
    ]);
    const out = await deliver(checkoutEvent(), {
      loadWorkspace: loaderStub({ id: "ws-42", plan: "free" }),
      updateWorkspace: update,
    });
    assert.equal(out.body.stripe_ids_persisted, true);
    assert.equal(out.body.ordering_guard, false);
    assert.equal(update.writes[1].patch.stripe_customer_id, "cus_test");
    assert.equal(update.writes[1].patch.stripe_event_at, undefined);
  });

  it("a real write failure is not retried into a false success", async () => {
    const update = updaterStub([{ error: { code: "42501", message: "permission denied" } }]);
    const out = await deliver(checkoutEvent(), {
      loadWorkspace: loaderStub({ id: "ws-42", plan: "free" }),
      updateWorkspace: update,
    });
    assert.equal(out.status, 500);
    assert.equal(out.body.ok, false);
    assert.equal(out.body.processed, false);
    assert.equal(out.body.plan_changed, false);
    // Named, so Stripe's retry and an operator's log agree on what happened.
    assert.equal(out.body.reason, "plan_write_failed");
    assert.equal(update.writes.length, 1);
  });

  it("applyPlanPatch names what it dropped", async () => {
    const update = updaterStub([{ data: { id: "ws-1", plan: "pro" }, error: null }]);
    const out = await wh.applyPlanPatch(update, "ws-1", {
      plan: "pro",
      stripe_customer_id: "cus_x",
      stripe_event_at: "2026-08-16T00:00:00.000Z",
    });
    assert.equal(out.ok, true);
    assert.deepEqual(out.dropped, []);
    assert.equal(update.writes[0].workspaceId, "ws-1");
  });
});

// ── 8. The function is wired, and the migration is additive ─────────────────

describe("the endpoint and the migration are what they claim", () => {
  it("stripe-webhook exists, is POST-only, and reads its secret from the env", () => {
    assert.ok(existsSync(join(ROOT, "functions/stripe-webhook/index.ts")));
    assert.match(FN_SRC, /req\.method !== "POST"/);
    assert.match(FN_SRC, /readWebhookSecret\(\)/);
    assert.match(FN_SRC, /webhookReadiness\(secret\)/);
    assert.match(FN_SRC, /if \(!readiness\.configured\)/);
    assert.match(FN_SRC, /503/);
    assert.match(FN_SRC, /runStripeWebhook\(/);
    // No user auth to lean on — the signature is the only credential.
    assert.doesNotMatch(codeOnly(FN_SRC), /resolveAuth|requireScope/);
  });

  it("it imports the checkout's logic instead of restating it", () => {
    assert.match(SHARED_SRC, /from "\.\/stripe-checkout\.ts"/);
    for (const name of [
      "workspaceIdFromSession",
      "sessionIsPaid",
      "timingSafeEqualStr",
      "isMissingColumnError",
      "customerIdFromSession",
      "subscriptionIdFromSession",
    ]) {
      assert.match(SHARED_SRC, new RegExp(`\\b${name}\\b`), `${name} must be imported, not rewritten`);
    }
    // The slice did not touch the checkout path.
    const billing = read("functions/billing/index.ts");
    assert.doesNotMatch(billing, /stripe-webhook\.ts/);
  });

  it("the migration is additive only and indexes the new ids", () => {
    assert.match(MIGRATION_SRC, /add column if not exists stripe_customer_id text/);
    assert.match(MIGRATION_SRC, /add column if not exists stripe_subscription_id text/);
    assert.match(MIGRATION_SRC, /add column if not exists stripe_event_at timestamptz/);
    assert.match(MIGRATION_SRC, /create index if not exists workspaces_stripe_customer_idx/);
    assert.match(MIGRATION_SRC, /create index if not exists workspaces_stripe_subscription_idx/);
    const sql = MIGRATION_SRC.replace(/^--.*$/gm, "");
    assert.doesNotMatch(sql, /\bdrop\b/i, "no drops");
    assert.doesNotMatch(sql, /\bdelete\b|\btruncate\b/i, "no data loss");
    assert.doesNotMatch(sql, /\bupdate\s+public\./i, "no data migration");
    assert.doesNotMatch(sql, /alter column|rename/i, "existing columns are untouched");
  });

  it("the migration sorts after every migration it depends on", () => {
    const names = readdirSync(join(ROOT, "migrations")).filter((f) => f.endsWith(".sql")).sort();
    assert.ok(names.includes(MIGRATION_NAME));
    // The dependency, named — not "is the newest file in the folder".
    //
    // This asserted `names[names.length - 1] === MIGRATION_NAME`, which is a
    // claim about the FUTURE: that no migration would ever be added after this
    // one. The very next migration to land (push_subscriptions, 2026-08-17)
    // turned it red, and with it `npm run product-check`, for a reason that had
    // nothing to do with Stripe. A test that fails on unrelated correct work
    // teaches the next person to distrust the suite.
    //
    // What this migration actually needs is what its own name says: it ALTERs
    // `public.workspaces`, so it must sort after whatever creates that table.
    const createsWorkspaces = names.filter((n) =>
      read(`migrations/${n}`).includes("create table if not exists public.workspaces"));
    assert.ok(createsWorkspaces.length, "no migration creates public.workspaces");
    for (const dep of createsWorkspaces) {
      assert.ok(dep < MIGRATION_NAME, `${MIGRATION_NAME} must sort after ${dep}`);
    }
    assert.ok(names.some((n) => n.includes("control_plane")));
  });

  it("the function does not claim the webhook is registered", () => {
    // Deploying code is not registering an endpoint in Stripe, and neither is
    // a proven delivery. The header says so, and billing still answers false.
    assert.match(FN_SRC, /NOT SOLVED HERE/);
    assert.match(FN_SRC, /--no-verify-jwt/);
    const billing = read("functions/billing/index.ts");
    assert.match(billing, /webhook: false/);
  });
});

/* ── 13. A transient database error must not strand a paying customer ──────
 *
 * FOUND BY AN INDEPENDENT REVIEW OF THE WAVE-3 INTEGRATION, 2026-09-17, and
 * reproduced here against the real module before it was repaired.
 *
 * The redemption row was written to `checkout_redemptions` BEFORE the plan
 * write. When the plan write failed the handler released the idempotency
 * claim and returned 500 so Stripe would retry — correct. But the ledger is
 * append-only (money_ledger_guard), so the row survived, and the retry found
 * it at `prior.data` and answered 200 `session_already_redeemed` with the
 * plan still `free`. The pull path refuses the same session with 409
 * `session_already_redeemed`. The customer paid, Stripe's record says paid,
 * and NO path on this plane could move their plan again.
 *
 * Measured before the repair:
 *   delivery 1 → 500 plan_write_failed · redemption rows: 1 · claims held: 0
 *   delivery 2 → 200 session_already_redeemed · plan: free
 *
 * The row is now written after the plan moves. Once-only does not depend on
 * that ordering: the event id is claimed on `idempotency_keys` before the
 * plan write, and `session_id` is UNIQUE in the schema.
 */
describe("a plan write that failed does not spend the session", () => {
  /** One ledger, one workspace, across two deliveries — Postgres semantics. */
  function plane() {
    const rows = [];
    let plan = "free";
    let failNextWrite = true;
    return {
      get plan() { return plan; },
      get rows() { return rows; },
      allowWrites() { failNextWrite = false; },
      ledger: {
        find: async (sessionId, workspaceId) => ({
          data: rows.find((r) => r.session_id === sessionId && r.workspace_id === workspaceId) ?? null,
          error: null,
        }),
        record: async (row) => {
          // UNIQUE (session_id) — the same shape 23505 has.
          if (rows.some((r) => r.session_id === row.session_id)) {
            return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } };
          }
          rows.push(row);
          return { data: { id: `red-${rows.length}` }, error: null };
        },
        revokedSince: async () => ({ data: [], error: null }),
      },
      loadWorkspace: async () => ({ data: { id: "ws-42", plan, stripe_subscription_id: null, stripe_event_at: null }, error: null }),
      updateWorkspace: async (_id, patch) => {
        if (failNextWrite) return { data: null, error: { message: "could not connect to the database" } };
        if (typeof patch.plan === "string") plan = patch.plan;
        return { data: { id: "ws-42", plan }, error: null };
      },
    };
  }

  it("delivery one fails, Stripe retries, and the second delivery moves the plan", async () => {
    const p = plane();
    const idem = idempotencyStub();

    const first = await deliver(checkoutEvent(), {
      loadWorkspace: p.loadWorkspace, updateWorkspace: p.updateWorkspace,
      ledger: p.ledger, idempotency: idem,
    });
    assert.equal(first.status, 500, JSON.stringify(first.body));
    assert.equal(first.body.reason, "plan_write_failed");
    assert.equal(first.body.plan_changed, false);
    assert.equal(p.plan, "free", "the plan moved on a delivery that reported failure");
    assert.equal(p.rows.length, 0,
      "the redemption was recorded although the plan never moved — the session is spent and the customer is stranded on free");
    assert.equal(idem.keys.size, 0, "the idempotency claim was not released, so Stripe's retry would be a duplicate_event");

    p.allowWrites();
    const second = await deliver(checkoutEvent(), {
      loadWorkspace: p.loadWorkspace, updateWorkspace: p.updateWorkspace,
      ledger: p.ledger, idempotency: idem,
    });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.processed, true);
    assert.equal(second.body.plan, "pro");
    assert.equal(p.plan, "pro", "the retry did not move the plan — the customer paid and is still on free");
    assert.equal(second.body.redemption_recorded, "recorded");
    assert.equal(p.rows.length, 1, "the redemption was not recorded after the plan moved");
  });

  it("CONTROL — a healthy first delivery still records exactly one redemption, and a replay is refused", async () => {
    /* Rule 11: the assertions above are satisfied by a handler that never
     * records anything at all. This one requires the row to be written on the
     * happy path, and the session to be spent afterwards. */
    const p = plane();
    p.allowWrites();
    const idem = idempotencyStub();
    const ok = await deliver(checkoutEvent(), {
      loadWorkspace: p.loadWorkspace, updateWorkspace: p.updateWorkspace,
      ledger: p.ledger, idempotency: idem,
    });
    assert.equal(ok.status, 200);
    assert.equal(p.plan, "pro");
    assert.equal(p.rows.length, 1);
    assert.equal(ok.body.redemption_recorded, "recorded");

    // A different event id for the same session — past idempotency, into the ledger.
    const replay = await deliver(checkoutEvent({ }), {
      loadWorkspace: p.loadWorkspace, updateWorkspace: p.updateWorkspace,
      ledger: p.ledger, idempotency: idempotencyStub(),
    });
    assert.equal(replay.body.reason, "session_already_redeemed", JSON.stringify(replay.body));
    assert.equal(p.rows.length, 1, "the same session was redeemed twice");
  });
});
