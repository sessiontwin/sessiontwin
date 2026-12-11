/**
 * Cloud link config permissions + path helpers.
 * Run: node --test test/cloud.test.js
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixtureHome = mkdtempSync(join(tmpdir(), "morning-cloud-"));

describe("saveCloudConfig permissions", () => {
  let saveCloudConfig, clearCloudConfig, cloudConfigPath, loadCloudConfig;

  before(async () => {
    // Isolate ~/.morning under a temp HOME for this process.
    process.env.HOME = fixtureHome;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0"; // disable expiry for permission tests
    const mod = await import(`../lib/cloud.js?t=${Date.now()}`);
    saveCloudConfig = mod.saveCloudConfig;
    clearCloudConfig = mod.clearCloudConfig;
    cloudConfigPath = mod.cloudConfigPath;
    loadCloudConfig = mod.loadCloudConfig;
  });

  after(() => {
    rmSync(fixtureHome, { recursive: true, force: true });
  });

  it("writes cloud.json as 0o600 and dir as 0o700", () => {
    saveCloudConfig({ token: "stwin_test", workspace_id: "ws1", api_base: "https://example.test" });
    const file = cloudConfigPath();
    assert.equal(existsSync(file), true);
    const mode = statSync(file).mode & 0o777;
    assert.equal(mode, 0o600, `expected 600, got ${mode.toString(8)}`);
    const dirMode = statSync(join(fixtureHome, ".morning")).mode & 0o777;
    assert.equal(dirMode, 0o700, `expected 700, got ${dirMode.toString(8)}`);
    assert.equal(loadCloudConfig()?.workspace_id, "ws1");
    assert.equal(loadCloudConfig()?.token, "stwin_test");
    const meta = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(meta.token, undefined, "cloud.json must not store raw token field");
  });

  it("clearCloudConfig removes the file", () => {
    clearCloudConfig();
    assert.equal(existsSync(cloudConfigPath()), false);
  });
});

describe("run.js cloud state helpers", () => {
  it("saveCloudState / loadCloudState round-trip", async () => {
    const repo = mkdtempSync(join(tmpdir(), "morning-repo-"));
    const testHome = mkdtempSync(join(tmpdir(), "morning-state-home-"));
    const prev = process.env.HOME;
    process.env.HOME = testHome;
    try {
      const { saveCloudState, loadCloudState, cloudStatePath, legacyCloudStatePath } =
        await import(`../lib/run.js?t=${Date.now()}`);
      saveCloudState(repo, { mission_id: "m1", goal: "g", closed: false, before_count: 0, claim_token: "morning:secret:x" });
      const got = loadCloudState(repo);
      assert.equal(got.mission_id, "m1");
      assert.equal(got.closed, false);
      assert.equal(got.claim_token, "morning:secret:x");
      assert.ok(existsSync(cloudStatePath(repo)));
      assert.equal(
        existsSync(legacyCloudStatePath(repo)) &&
          readFileSync(legacyCloudStatePath(repo), "utf8").includes("morning:secret:x"),
        false,
        "claim_token must not remain in <repo>/.stwin/sessiontwin.json",
      );
    } finally {
      process.env.HOME = prev;
      rmSync(repo, { recursive: true, force: true });
      rmSync(testHome, { recursive: true, force: true });
    }
  });

  it("flushPendingCloud skips when nothing pending", async () => {
    const repo = mkdtempSync(join(tmpdir(), "morning-repo-"));
    const testHome = mkdtempSync(join(tmpdir(), "morning-flush-home-"));
    const prev = process.env.HOME;
    process.env.HOME = testHome;
    try {
      const { flushPendingCloud, saveCloudState } = await import(`../lib/run.js?t=${Date.now() + 1}`);
      saveCloudState(repo, { mission_id: "m1", goal: "g", closed: true, before_count: 0 });
      const r = await flushPendingCloud(repo);
      assert.equal(r.skipped, true);
    } finally {
      process.env.HOME = prev;
      rmSync(repo, { recursive: true, force: true });
      rmSync(testHome, { recursive: true, force: true });
    }
  });

  it("migrates legacy in-repo sessiontwin.json into ~/.morning/claims", async () => {
    const repo = mkdtempSync(join(tmpdir(), "morning-migrate-"));
    const testHome = mkdtempSync(join(tmpdir(), "morning-migrate-home-"));
    const prev = process.env.HOME;
    process.env.HOME = testHome;
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    writeFileSync(
      join(repo, ".stwin", "sessiontwin.json"),
      JSON.stringify({
        mission_id: "m-legacy",
        claim_token: "morning:legacy:SECRET",
        claimed: true,
        closed: false,
      }),
    );
    try {
      const { loadCloudState, cloudStatePath, legacyCloudStatePath } =
        await import(`../lib/run.js?t=${Date.now() + 9}`);
      const got = loadCloudState(repo);
      assert.equal(got.claim_token, "morning:legacy:SECRET");
      assert.ok(existsSync(cloudStatePath(repo)));
      assert.equal(
        existsSync(legacyCloudStatePath(repo)) &&
          readFileSync(legacyCloudStatePath(repo), "utf8").includes("morning:legacy:SECRET"),
        false,
      );
    } finally {
      process.env.HOME = prev;
      rmSync(repo, { recursive: true, force: true });
      rmSync(testHome, { recursive: true, force: true });
    }
  });

  it("syncStartIndex prefers last_synced_index over before_count", async () => {
    const { syncStartIndex } = await import(`../lib/run.js?t=${Date.now() + 4}`);
    assert.equal(syncStartIndex({ before_count: 5, last_synced_index: 12 }), 12);
    assert.equal(syncStartIndex({ before_count: 5 }), 5);
    assert.equal(syncStartIndex(null), 0);
  });

  it("pushCloudDelta resumes from last_synced_index not event length", async () => {
    const repo = mkdtempSync(join(tmpdir(), "morning-resume-"));
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    const events = [
      { type: "MissionCreated", data: { goal: "resume me" } },
      { type: "VerificationVerdict", data: { passed: true } },
      { type: "SupervisorDecision", data: { decision: "continue" } },
    ];
    writeFileSync(join(repo, ".stwin", "events.jsonl"), `${events.map((e) => JSON.stringify(e)).join("\n")}\n`);

    const originalFetch = globalThis.fetch;
    const posted = [];
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true }) };
    };

    const testHome = mkdtempSync(join(tmpdir(), "morning-resume-home-"));
    try {
      process.env.HOME = testHome;
      const { saveCloudConfig } = await import(`../lib/cloud.js?t=${Date.now() + 5}`);
      saveCloudConfig({ token: "stwin_test", workspace_id: "ws1", api_base: "https://example.test" });
      const { pushCloudDelta, syncStartIndex } = await import(`../lib/run.js?t=${Date.now() + 6}`);
      const start = syncStartIndex({ before_count: 0, last_synced_index: 2 });
      assert.equal(start, 2);
      const r = await pushCloudDelta(repo, "mission-resume", start);
      assert.equal(r.ok, true);
      assert.equal(r.newEvents, 1);
      assert.equal(posted.length, 1);
      assert.equal(posted[0].steps.length, 1);
    } finally {
      globalThis.fetch = originalFetch;
      rmSync(repo, { recursive: true, force: true });
      rmSync(testHome, { recursive: true, force: true });
    }
  });

  it("pushCloudDelta syncs new ledger events as steps", async () => {
    const repo = mkdtempSync(join(tmpdir(), "morning-delta-"));
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    const events = [
      { type: "MissionCreated", data: { goal: "test goal" } },
      { type: "VerificationVerdict", data: { passed: true, detail: "ok" } },
    ];
    writeFileSync(join(repo, ".stwin", "events.jsonl"), `${events.map((e) => JSON.stringify(e)).join("\n")}\n`);

    const originalFetch = globalThis.fetch;
    const posted = [];
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      posted.push(body);
      return {
        ok: true,
        json: async () => ({ ok: true, ...body }),
      };
    };

    const testHome = mkdtempSync(join(tmpdir(), "morning-delta-home-"));
    try {
      process.env.HOME = testHome;
      const { saveCloudConfig } = await import(`../lib/cloud.js?t=${Date.now() + 2}`);
      saveCloudConfig({ token: "stwin_test", workspace_id: "ws1", api_base: "https://example.test" });
      const { pushCloudDelta } = await import(`../lib/run.js?t=${Date.now() + 3}`);
      const r = await pushCloudDelta(repo, "mission-1", 0);
      assert.equal(r.ok, true);
      assert.equal(r.synced, 2);
      assert.equal(r.newEvents, 2);
      assert.equal(posted.length, 1);
      assert.equal(posted[0].action, "steps");
      assert.equal(posted[0].mission_id, "mission-1");
      assert.ok(Array.isArray(posted[0].steps));
      assert.ok(posted[0].steps.length >= 1);
    } finally {
      globalThis.fetch = originalFetch;
      rmSync(repo, { recursive: true, force: true });
      rmSync(testHome, { recursive: true, force: true });
    }
  });
});
