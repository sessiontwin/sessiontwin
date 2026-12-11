/**
 * THE BILL IS READ BY SCOPE, NOT BY THE OWNER'S EMAIL (audit F106).
 *
 * The §2 "machine read scopes" fix put `requireReadScope` at the top of
 * `workspace/index.ts` and nowhere else. `billing/index.ts` never asked:
 * `resolveAuth` puts the owner's email on a service token, so `owner` was
 * true, and an `stsa_` token minted with `scopes: []` — or with only
 * `integration:use`, the social clock's whole grant — read `status`: the
 * plan, the usage, a checkout_url carrying `prefilled_email=<owner email>`
 * and a portal_url carrying `?customer=<stripe customer id>`.
 *
 * Measured before the repair, the real handler under Deno:
 *   status_token_no_scopes → 200, portal_url=…?customer=cus_owner_real
 *
 * The rule now: a machine principal reads the bill only with
 * `workspace:read`, and the owner-only URLs reach it only with
 * `billing:manage` — the scope that already gates changing the bill.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("billing status, executed under Deno, by principal", () => {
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

  it("CONTROL — the owner's own session reads the bill and their links", () => {
    const r = probe.results.status_owner_session;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.plan, "free");
    assert.match(String(r.checkout_url), /client_reference_id=/);
    assert.match(String(r.portal_url), /customer=cus_owner_real/);
  });

  for (const name of ["status_token_no_scopes", "status_token_integration_only"]) {
    it(`${name}: a service token without workspace:read may not read the bill`, () => {
      const r = probe.results[name];
      assert.equal(r.status, 403,
        `a service token without workspace:read read the bill: plan=${r.plan}, checkout_url=${r.checkout_url}, portal_url=${r.portal_url}`);
      assert.equal(r.reason, "scope_not_granted");
      assert.equal(r.portal_url, null);
    });
  }

  it("workspace:read reads the bill, but not the owner's email or Stripe customer id", () => {
    const r = probe.results.status_token_workspace_read;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.plan, "free");
    assert.equal(r.checkout_url, null, `a read-only machine token was handed the owner's prefilled checkout link: ${r.checkout_url}`);
    assert.equal(r.portal_url, null, `a read-only machine token was handed the owner's portal link: ${r.portal_url}`);
  });

  it("billing:manage is the grant that carries the owner's links", () => {
    const r = probe.results.status_token_read_and_manage;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.match(String(r.portal_url), /customer=cus_owner_real/);
    assert.match(String(r.checkout_url), /client_reference_id=/);
  });
});
