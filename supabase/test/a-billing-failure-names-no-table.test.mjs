/**
 * A BILLING FAILURE NAMES NO TABLE (audit F107).
 *
 * The §2 sweep (`_shared/client-error.ts`) took PostgREST's sentence out of
 * `workspace`, `verify`, `answer`, `notify` and `stripe-webhook`, and stopped
 * there. Two sites in the billing path still handed it to the customer:
 *
 *   · `upgradeWorkspaceToPro` returned `first.error.message` as `error`, and
 *     `confirm_checkout` / `activate_pro` put it in the body that
 *     BillingSuccess.jsx and Settings.jsx render;
 *   · `billing` answered a failed workspaces read with `detail:
 *     wsErr.message`.
 *
 * Measured before the repair, with a planted marker:
 *   confirm_checkout.error = "column workspaces.<marker> does not exist"
 *   status (read failed).detail = "column workspaces.<marker> does not exist"
 *
 * The rule now, the plane's rule: the client gets `code: "internal_error"`
 * and a sentence this repository wrote, every `reason` word is kept, and the
 * database's words go to the function log.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const sc = await import(pathToFileURL(join(ROOT, "functions/_shared/stripe-checkout.ts")).href);

const MARKER = "tbl_secret_marker_billing_c3";
const PG_ERROR = { code: "42703", message: `column workspaces.${MARKER} does not exist`, details: null, hint: null };
const WS = "ws-42";
const PRICE_ID = "price_" + "unittest0001";
const ENV = { secretKey: "sk_" + "unit_test_not_a_real_key", priceId: PRICE_ID, siteUrl: "https://sessiontwin.example" };
const PRICE = { id: PRICE_ID, unit_amount: 2900, currency: "usd", recurring: { interval: "month" } };
const SESSION = {
  id: "cs_test_session", created: 1_760_000_000, mode: "subscription", payment_status: "paid",
  amount_total: 2900, currency: "usd", client_reference_id: WS, metadata: { workspace_id: WS },
  customer: "cus_test", subscription: { id: "sub_test", status: "active" },
  line_items: { data: [{ price: { id: PRICE_ID } }] },
};

/** console.error captured for the length of one call: the log is where the detail must go. */
async function withLog(fn) {
  const logged = [];
  const real = console.error;
  console.error = (...a) => { logged.push(a.map(String).join(" ")); };
  try {
    return { result: await fn(), logged };
  } finally {
    console.error = real;
  }
}

const failingUpdate = async () => ({ data: null, error: PG_ERROR });

describe("executed: the checkout and licence plan writes, failing the way PostgREST fails", () => {
  it("upgradeWorkspaceToPro keeps the fault for the log and returns the repository's sentence", async () => {
    const up = await sc.upgradeWorkspaceToPro(failingUpdate, { customerId: "cus_x", subscriptionId: "sub_x" });
    assert.equal(up.ok, false);
    assert.equal(up.error, "plan update failed");
    assert.equal(up.fault, PG_ERROR);
  });

  it("confirm_checkout: a 500 with code internal_error, the reason kept, the marker in the log and not the body", async () => {
    const ledger = {
      find: async () => ({ data: null, error: null }),
      record: async () => ({ data: { id: "red-1" }, error: null }),
      revokedSince: async () => ({ data: [], error: null }),
    };
    const { result: out, logged } = await withLog(() => sc.runStripeAction({
      action: "confirm_checkout",
      workspaceId: WS,
      sessionId: "cs_test_session",
      env: ENV,
      fetchImpl: async (url) => ({ ok: true, status: 200, json: async () => (String(url).includes("/prices/") ? PRICE : SESSION) }),
      updateWorkspace: failingUpdate,
      ledger,
    }));
    assert.equal(out.status, 500);
    assert.equal(out.body.reason, "plan_write_failed_after_redemption");
    assert.ok(!JSON.stringify(out.body).includes(MARKER),
      `confirm_checkout handed the database's sentence to the customer: ${JSON.stringify(out.body)}`);
    assert.equal(out.body.code, "internal_error");
    assert.ok(logged.some((l) => l.includes(MARKER)), "the database's words never reached the log");
  });

  it("activate_pro: the same", async () => {
    const SECRET = "unit-test-signing-secret";
    const A = "0b6b6c1e-2d0f-4f8e-9c0a-6d9d1f0f4a42";
    const key = await sc.mintLicenseKey(SECRET, A, "2026-09-01");
    const { result: out, logged } = await withLog(() => sc.runLicenseActivation({
      action: "activate_pro",
      workspaceId: A,
      licenseKey: key,
      env: { licenseSecret: SECRET },
      updateWorkspace: failingUpdate,
      todayIso: "2026-09-17",
      activations: {
        find: async () => ({ data: null, error: null }),
        record: async (row) => ({ data: { key_fingerprint: row.key_fingerprint }, error: null }),
      },
    }));
    assert.equal(out.status, 500);
    assert.equal(out.body.reason, "plan_write_failed_after_activation");
    assert.ok(!JSON.stringify(out.body).includes(MARKER),
      `activate_pro handed the database's sentence to the customer: ${JSON.stringify(out.body)}`);
    assert.equal(out.body.code, "internal_error");
    assert.ok(logged.some((l) => l.includes(MARKER)), "the database's words never reached the log");
  });
});

describe("executed under Deno: billing status with the workspaces read failing", () => {
  let probe = null;
  before(() => {
    try {
      const out = execFileSync("deno", ["run", "-A", join(REPO, "test/harness/supabase-plane/billing-handler-probe.mjs")], {
        cwd: REPO, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"],
      });
      probe = { denoAvailable: true, results: JSON.parse(out.trim().split("\n").pop()) };
    } catch (err) {
      if (/ENOENT|not found/i.test(String(err?.message))) probe = { denoAvailable: false, results: null };
      else throw err;
    }
  });

  it("deno is installed, or this block proves nothing and says so", () => {
    assert.ok(probe.denoAvailable, "deno is not installed — every assertion in this block is NOT_MEASURED, not passing");
  });

  it("a 503 workspace_read_failed with code internal_error, the marker in the log and not the body", () => {
    const { marker } = probe.results;
    const r = probe.results.status_workspace_read_failed;
    assert.equal(r.control.status, 200, "the control call failed too — the probe measures a broken fixture");
    assert.equal(r.failed.status, 503, r.failed.text);
    assert.equal(r.failed.body.reason, "workspace_read_failed");
    assert.ok(!r.failed.text.includes(marker), `billing handed the database's sentence to the client: ${r.failed.text}`);
    assert.equal(r.failed.body.code, "internal_error");
    assert.ok("detail" in r.failed.body && r.failed.body.detail === null,
      "detail is an explicit null, never an absent key — an absent key reads as 'nothing was wrong'");
    assert.ok(r.log.some((l) => l.includes(marker)), "the database's words never reached the log");
  });
});

describe("source: no billing body field is built from a database message", () => {
  const RAW_DETAIL = /(?<![\w.])(error|detail|[a-z]+_error):\s*(?:String\()?\(?[A-Za-z_][\w.]*\??\.message\b/;
  const sites = (src) => src.split("\n").filter((l) => RAW_DETAIL.test(l)).map((l) => l.trim());

  it("billing/index.ts and _shared/stripe-checkout.ts carry no `error:` / `detail:` from `.message`", () => {
    for (const rel of ["functions/billing/index.ts", "functions/_shared/stripe-checkout.ts"]) {
      assert.deepEqual(sites(readFileSync(join(ROOT, rel), "utf8")), [], rel);
    }
  });

  it("PLANTED DEFECT: the guard fires on both shapes this finding reported", () => {
    assert.equal(sites("      detail: wsErr.message ? String(wsErr.message) : null,").length, 1);
    assert.equal(sites('    return { ok: false, stripe_ids_persisted: false, error: first.error.message || "plan update failed" };').length, 1);
  });
});
