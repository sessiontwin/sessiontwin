/**
 * Cloud Pro entitlement via plan + plan_checked_at on cloud.json.
 * Run: node --test test/license-cloud.test.js
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixtureHome = mkdtempSync(join(tmpdir(), "morning-license-cloud-"));

describe("isPaid via cloud Pro cache", () => {
  let isPaid, cloudProActive, recordRun, FREE_RUNS, saveCloudConfig, clearCloudConfig;

  before(async () => {
    process.env.HOME = fixtureHome;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";
    delete process.env.MORNING_LICENSE;
    delete process.env.MORNING_LICENSE_SECRET;
    delete process.env.LICENSE_SIGNING_SECRET;

    const cloud = await import(`../lib/cloud.js?t=${Date.now()}`);
    const license = await import(`../lib/license.js?t=${Date.now()}`);
    saveCloudConfig = cloud.saveCloudConfig;
    clearCloudConfig = cloud.clearCloudConfig;
    isPaid = license.isPaid;
    cloudProActive = license.cloudProActive;
    recordRun = license.recordRun;
    FREE_RUNS = license.FREE_RUNS;
  });

  after(() => {
    rmSync(fixtureHome, { recursive: true, force: true });
  });

  it("isPaid() true when cloud.json has plan pro + recent plan_checked_at", () => {
    saveCloudConfig({
      token: "stwin_test",
      workspace_id: "ws1",
      api_base: "https://example.test",
      plan: "pro",
      plan_checked_at: new Date().toISOString(),
    });
    assert.equal(cloudProActive(), true);
    assert.equal(isPaid(), true);
    // And the meter agrees: a cloud Pro machine is never charged or refused
    // (audit F140 — this path only ever asserted isPaid()).
    for (let i = 0; i < FREE_RUNS + 3; i += 1) {
      const r = recordRun();
      assert.equal(r.ok, true, `cloud Pro run ${i + 1} was refused: ${r.error}`);
      assert.equal(r.paid, true);
    }
  });

  /**
   * Measured 2026-08-30 against the founder's own linked cloud.json: `plan:
   * "founder"`, a valid token, a fresh `plan_checked_at` — and `isPaid()`
   * returned false, because `cloudProActive()` only ever compared against the
   * single string "pro". The cloud's own `UNLIMITED_RUN_PLANS`
   * (sessiontwin/supabase/functions/_shared/plan-limits.ts) has always been
   * `["founder", "pro"]`; see test/plan-limits-drift.test.js for the guard
   * that keeps this list in sync with that one. This test pins the actual
   * end-to-end behaviour the bug report was about, not just the constant.
   */
  it("isPaid() true when cloud.json has plan founder + recent plan_checked_at", () => {
    saveCloudConfig({
      token: "stwin_test",
      workspace_id: "ws1",
      api_base: "https://example.test",
      plan: "founder",
      plan_checked_at: new Date().toISOString(),
    });
    assert.equal(cloudProActive(), true);
    assert.equal(isPaid(), true);
  });

  it("cloudProActive() false when plan_checked_at older than 7 days", () => {
    const stale = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    saveCloudConfig({
      token: "stwin_test",
      workspace_id: "ws1",
      plan: "pro",
      plan_checked_at: stale,
    });
    assert.equal(cloudProActive(), false);
    assert.equal(isPaid(), false);
  });

  it("cloudProActive() false for free plan", () => {
    saveCloudConfig({
      token: "stwin_test",
      workspace_id: "ws1",
      plan: "free",
      plan_checked_at: new Date().toISOString(),
    });
    assert.equal(cloudProActive(), false);
    assert.equal(isPaid(), false);
  });

  it("isPaid() false when unlinked", () => {
    clearCloudConfig();
    assert.equal(cloudProActive(), false);
    assert.equal(isPaid(), false);
  });
});

describe("cachedCloudPlan + refreshCloudPlan", () => {
  const home = mkdtempSync(join(tmpdir(), "morning-plan-cache-"));
  let cachedCloudPlan, refreshCloudPlan, saveCloudConfig, loadCloudConfig;
  let originalFetch;

  before(async () => {
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";
    const mod = await import(`../lib/cloud.js?t=${Date.now() + 1}`);
    cachedCloudPlan = mod.cachedCloudPlan;
    refreshCloudPlan = mod.refreshCloudPlan;
    saveCloudConfig = mod.saveCloudConfig;
    loadCloudConfig = mod.loadCloudConfig;
    originalFetch = globalThis.fetch;
  });

  after(() => {
    globalThis.fetch = originalFetch;
    rmSync(home, { recursive: true, force: true });
  });

  it("cachedCloudPlan reads plan + plan_checked_at", () => {
    const checked = "2026-08-01T12:00:00.000Z";
    saveCloudConfig({
      token: "stwin_x",
      workspace_id: "ws",
      plan: "pro",
      plan_checked_at: checked,
    });
    assert.deepEqual(cachedCloudPlan(), { plan: "pro", checkedAt: checked });
  });

  it("refreshCloudPlan POSTs status and saves plan fields", async () => {
    saveCloudConfig({
      token: "stwin_x",
      workspace_id: "ws",
      api_base: "https://example.test/api/functions",
    });
    let posted;
    globalThis.fetch = async (url, opts) => {
      posted = { url, body: JSON.parse(opts.body), auth: opts.headers.Authorization };
      return {
        ok: true,
        status: 200,
        json: async () => ({ plan: "pro" }),
      };
    };
    const r = await refreshCloudPlan();
    assert.equal(r.ok, true);
    assert.equal(r.plan, "pro");
    assert.equal(posted.url, "https://example.test/api/functions/report");
    assert.equal(posted.body.action, "status");
    assert.equal(posted.body.workspace_id, "ws");
    assert.equal(posted.auth, "Bearer stwin_x");
    const cfg = loadCloudConfig();
    assert.equal(cfg.plan, "pro");
    assert.equal(typeof cfg.plan_checked_at, "string");
    assert.ok(Date.parse(cfg.plan_checked_at));
  });
});
