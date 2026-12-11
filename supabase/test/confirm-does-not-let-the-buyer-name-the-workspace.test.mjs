/**
 * CONFIRM DOES NOT LET THE BUYER NAME THE WORKSPACE (audit F190, the pull path).
 *
 * The webhook was repaired for F190 (`a-buyer-does-not-name-whose-workspace-
 * the-user-paid-for.test.mjs`): it applies an upgrade only to a workspace named by
 * metadata THIS server wrote. `confirm_checkout` — the pull path behind
 * /billing-success — still scoped the session with `workspaceIdFromSession`,
 * which falls through to `client_reference_id`. On a payment link that is a
 * query parameter the buyer types. So a paid payment-link session whose
 * metadata is `{}` and whose `client_reference_id` names the caller's
 * workspace was confirmed: the plan moved, the buyer's `cus_attacker` was
 * written onto the workspace, and a redemption row was recorded.
 *
 * The rule now: `confirm_checkout` requires `workspaceIdSetByServer(session)`
 * to equal the caller's workspace, the same function the webhook uses (it is
 * defined in `_shared/stripe-checkout.ts` and imported BY the webhook, so
 * this file and the webhook hold one copy, not two). A session named only by
 * `client_reference_id` is refused 409 `workspace_named_by_buyer`,
 * `plan_changed: false`, with no workspace patch, no Stripe ids written and
 * no `ledger.record` call.
 *
 * Everything below EXECUTES `runStripeAction` with the Stripe fetch, the
 * workspace updater and the ledger injected. No network and no keys.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const sc = await import(pathToFileURL(join(ROOT, "functions/_shared/stripe-checkout.ts")).href);

const WS = "ws-victim-or-caller";
const PRICE_ID = "price_" + "unittest0001";
const ENV = { secretKey: "sk_" + "unit_test_not_a_real_key", priceId: PRICE_ID, siteUrl: "https://sessiontwin.example" };
const PRICE = { id: PRICE_ID, unit_amount: 2900, currency: "usd", recurring: { interval: "month" } };
const CREATED = 1_760_000_000;

/** The probe from the finding: a paid payment-link session the buyer named. */
function probeSession(over = {}) {
  return {
    id: "cs_test_payment_link_probe",
    created: CREATED,
    mode: "subscription",
    payment_status: "paid",
    amount_total: 2900,
    currency: "usd",
    client_reference_id: WS,
    metadata: {},
    customer: "cus_attacker",
    subscription: { id: "sub_attacker", status: "active", metadata: {} },
    line_items: { data: [{ price: { id: PRICE_ID } }] },
    ...over,
  };
}

function fetchFor(sess) {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    const body = String(url).includes("/prices/") ? PRICE : sess;
    return { ok: true, status: 200, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

function recordingUpdater() {
  const patches = [];
  const fn = async (patch) => {
    patches.push(patch);
    return { data: { id: WS, plan: "pro" }, error: null };
  };
  fn.patches = patches;
  return fn;
}

function recordingLedger() {
  const rows = [];
  const calls = [];
  return {
    rows,
    calls,
    find: async () => { calls.push("find"); return { data: null, error: null }; },
    record: async (row) => { calls.push("record"); rows.push(row); return { data: { id: `red-${rows.length}` }, error: null }; },
    revokedSince: async () => { calls.push("revokedSince"); return { data: [], error: null }; },
  };
}

async function confirm(sess) {
  const fetchImpl = fetchFor(sess);
  const updateWorkspace = recordingUpdater();
  const ledger = recordingLedger();
  const res = await sc.runStripeAction({
    action: "confirm_checkout",
    workspaceId: WS,
    sessionId: sess.id,
    env: ENV,
    fetchImpl,
    updateWorkspace,
    ledger,
  });
  return { res, fetchImpl, updateWorkspace, ledger };
}

describe("confirm_checkout refuses a session the buyer named (F190, pull path)", () => {
  it("the F190 probe — paid, metadata {}, client_reference_id = the caller, cus_attacker — moves nothing", async () => {
    const { res, updateWorkspace, ledger } = await confirm(probeSession());
    assert.equal(updateWorkspace.patches.length, 0,
      `no workspace patch may be written; got ${JSON.stringify(updateWorkspace.patches)}`);
    assert.equal(ledger.calls.includes("record"), false,
      `no redemption row may be recorded; ledger calls were ${JSON.stringify(ledger.calls)}`);
    assert.equal(ledger.rows.length, 0);
    assert.equal(res.status, 409, `status ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.reason, "workspace_named_by_buyer");
    assert.equal(res.body.plan_changed, false);
    assert.equal(JSON.stringify(res.body).includes("cus_attacker"), false, "the buyer's customer id is not echoed or persisted");
  });

  it("the same probe with no metadata key at all is refused the same way", async () => {
    const sess = probeSession();
    delete sess.metadata;
    sess.subscription = { id: "sub_attacker", status: "active" };
    const { res, updateWorkspace, ledger } = await confirm(sess);
    assert.equal(updateWorkspace.patches.length, 0);
    assert.equal(ledger.rows.length, 0);
    assert.equal(res.status, 409);
    assert.equal(res.body.reason, "workspace_named_by_buyer");
  });

  it("server metadata naming ANOTHER workspace while client_reference_id names the caller is still refused, with nothing written", async () => {
    const { res, updateWorkspace, ledger } = await confirm(probeSession({ metadata: { workspace_id: "ws-someone-else" } }));
    assert.equal(updateWorkspace.patches.length, 0);
    assert.equal(ledger.rows.length, 0);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.plan_changed, false);
  });

  it("control: a session THIS server created (metadata.workspace_id = the caller) is still confirmed", async () => {
    const { res, updateWorkspace, ledger } = await confirm(probeSession({
      metadata: { workspace_id: WS },
      customer: "cus_owner",
      subscription: { id: "sub_owner", status: "active", metadata: { workspace_id: WS } },
    }));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.plan_changed, true);
    assert.equal(updateWorkspace.patches.length, 1);
    assert.equal(ledger.rows.length, 1);
  });

  it("control: the subscription's own metadata (also server-written) names the workspace", async () => {
    const { res } = await confirm(probeSession({
      metadata: {},
      subscription: { id: "sub_owner", status: "active", metadata: { workspace_id: WS } },
    }));
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });
});

describe("one rule for both ingest paths", () => {
  it("the webhook imports THIS module's workspaceIdSetByServer — one copy, no mirror to drift", () => {
    const webhookSrc = readFileSync(join(ROOT, "functions/_shared/stripe-webhook.ts"), "utf8");
    const importBlock = webhookSrc.match(/import\s*\{([^}]*)\}\s*from\s*"\.\/stripe-checkout\.ts"/);
    assert.ok(importBlock, "stripe-webhook.ts imports from ./stripe-checkout.ts");
    assert.match(importBlock[1], /\bworkspaceIdSetByServer\b/);
    assert.doesNotMatch(webhookSrc, /function\s+workspaceIdSetByServer\b/, "the webhook holds no second copy");
    // stripe-checkout.ts must not import the webhook (that would be a cycle).
    const checkoutSrc = readFileSync(join(ROOT, "functions/_shared/stripe-checkout.ts"), "utf8");
    assert.doesNotMatch(checkoutSrc, /from\s*"\.\/stripe-webhook\.ts"/);
  });

  it("client_reference_id alone names no workspace; server metadata does", () => {
    assert.equal(sc.workspaceIdSetByServer(null), null);
    assert.equal(sc.workspaceIdSetByServer({}), null);
    assert.equal(sc.workspaceIdSetByServer({ metadata: {}, client_reference_id: WS }), null);
    assert.equal(sc.workspaceIdSetByServer({ metadata: { workspace_id: "  " }, client_reference_id: WS }), null);
    assert.equal(sc.workspaceIdSetByServer({ metadata: { workspace_id: WS } }), WS);
    assert.equal(sc.workspaceIdSetByServer({ metadata: {}, subscription: { metadata: { workspace_id: WS } } }), WS);
  });
});
