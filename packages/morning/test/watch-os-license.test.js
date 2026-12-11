/**
 * Linked Company OS watch must not be stranded by local free-tier counters.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("watch license vs linked OS claims", () => {
  const home = mkdtempSync(join(tmpdir(), "morning-os-license-"));
  let prevHome;
  let prevStore;
  let prevTtl;

  before(() => {
    prevHome = process.env.HOME;
    prevStore = process.env.MORNING_CREDENTIAL_STORE;
    prevTtl = process.env.MORNING_TOKEN_TTL_MS;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";
    mkdirSync(join(home, ".morning"), { recursive: true });
    // Exhaust free tier locally.
    writeFileSync(join(home, ".morning", "state.json"), JSON.stringify({
      license: null,
      runs: { [`${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, "0")}`]: 99 },
    }));
  });

  after(() => {
    process.env.HOME = prevHome;
    if (prevStore === undefined) delete process.env.MORNING_CREDENTIAL_STORE;
    else process.env.MORNING_CREDENTIAL_STORE = prevStore;
    if (prevTtl === undefined) delete process.env.MORNING_TOKEN_TTL_MS;
    else process.env.MORNING_TOKEN_TTL_MS = prevTtl;
    rmSync(home, { recursive: true, force: true });
  });

  it("usage shows free tier exhausted", async () => {
    const { usage } = await import(`../lib/license.js?t=${Date.now()}`);
    const u = usage();
    assert.equal(u.paid, false);
    assert.equal(u.remaining, 0);
  });

  it("linked cloud config allows OS claim path conceptually (isLinked)", async () => {
    const { saveCloudConfig, isLinked } = await import(`../lib/cloud.js?t=${Date.now() + 1}`);
    saveCloudConfig({
      token: "stwin_osclaimtest000000000000001",
      workspace_id: "ws-os",
      api_base: "https://example.test",
      plan: "free",
    });
    assert.equal(isLinked(), true);
  });
});
