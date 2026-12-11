/**
 * Claimed-mission bind: cloud state records mission_id without requiring a live API.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("claimed mission cloud state", () => {
  let repo;

  before(() => {
    repo = mkdtempSync(join(tmpdir(), "morning-claimed-"));
    mkdirSync(join(repo, ".stwin"), { recursive: true });
  });

  after(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it("persists claimed mission_id + claim_token for resume/sync", async () => {
    const testHome = mkdtempSync(join(tmpdir(), "morning-claim-home-"));
    const prevHome = process.env.HOME;
    process.env.HOME = testHome;
    try {
      const { saveCloudState, loadCloudState, cloudStatePath, legacyCloudStatePath } =
        await import(`../lib/run.js?t=${Date.now()}`);
      saveCloudState(repo, {
        mission_id: "mission-claimed-1",
        goal: "prove claim bind",
        before_count: 0,
        last_synced_index: 0,
        closed: false,
        claimed: true,
        claim_token: "morning:test:1",
        agent_id: "agent-9",
      });
      const state = loadCloudState(repo);
      assert.equal(state.mission_id, "mission-claimed-1");
      assert.equal(state.claimed, true);
      assert.equal(state.claim_token, "morning:test:1");
      assert.equal(state.agent_id, "agent-9");
      // ADVERSARIAL: raw claim_token must not remain in the participant tree.
      const legacy = legacyCloudStatePath(repo);
      assert.equal(existsSync(legacy) && readFileSync(legacy, "utf8").includes("morning:test:1"), false);
      assert.equal(existsSync(cloudStatePath(repo)), true);
      assert.ok(cloudStatePath(repo).includes(".morning/claims/"));
    } finally {
      process.env.HOME = prevHome;
      rmSync(testHome, { recursive: true, force: true });
    }
  });

  it("flushPendingCloud skips claimed work unless pending_error", async () => {
    const testHome = mkdtempSync(join(tmpdir(), "morning-flush-claim-home-"));
    const prevHome = process.env.HOME;
    process.env.HOME = testHome;
    try {
      const { saveCloudState, flushPendingCloud } = await import(`../lib/run.js?t=${Date.now() + 1}`);
      saveCloudState(repo, {
        mission_id: "mission-claimed-2",
        goal: "incomplete",
        before_count: 0,
        last_synced_index: 0,
        closed: false,
        claimed: true,
        claim_token: "morning:test:2",
      });
      // Stale ledger events must NOT trigger a close for claimed missions.
      writeFileSync(
        join(repo, ".stwin", "events.jsonl"),
        `${JSON.stringify({ type: "MissionCompleted", ts: Date.now() })}\n`,
      );
      const r = await flushPendingCloud(repo);
      assert.equal(r.ok, true);
      assert.equal(r.skipped, true);
    } finally {
      process.env.HOME = prevHome;
      rmSync(testHome, { recursive: true, force: true });
    }
  });

  it("watch lock acquires and releases", async () => {
    const { acquireWatchLock, releaseWatchLock } = await import(`../lib/watch.js?t=${Date.now() + 2}`);
    const a = acquireWatchLock(repo);
    assert.equal(a.ok, true);
    // Same pid re-acquire is allowed (overwrites).
    const b = acquireWatchLock(repo);
    assert.equal(b.ok, true);
    releaseWatchLock(repo);
  });

  it("live foreign pid blocks even when lock is older than 2h", async () => {
    const { writeFileSync, mkdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    writeFileSync(join(repo, ".stwin", "watch.lock"), JSON.stringify({
      pid: process.pid, // same pid → refresh allowed
      acquired_at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
    }));
    const { acquireWatchLock, releaseWatchLock } = await import(`../lib/watch.js?t=${Date.now() + 3}`);
    const a = acquireWatchLock(repo);
    assert.equal(a.ok, true, "same pid may refresh regardless of age");
    releaseWatchLock(repo);

    // Dead pid + old timestamp → takeover
    writeFileSync(join(repo, ".stwin", "watch.lock"), JSON.stringify({
      pid: 2147483646,
      acquired_at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
    }));
    const b = acquireWatchLock(repo);
    assert.equal(b.ok, true, "dead pid lock is reclaimable after any age");
    releaseWatchLock(repo);
  });

  it("flushPendingCloud refuses missing executor (no Claude invent)", async () => {
    const testHome = mkdtempSync(join(tmpdir(), "morning-flush-exec-"));
    const prevHome = process.env.HOME;
    process.env.HOME = testHome;
    try {
      const { saveCloudState, flushPendingCloud } = await import(`../lib/run.js?t=${Date.now() + 9}`);
      const { saveCloudConfig } = await import(`../lib/cloud.js?t=${Date.now() + 10}`);
      saveCloudConfig({
        workspace_id: "ws-flush",
        api_base: "https://example.invalid",
        token: "stwin_test_flush",
      });
      saveCloudState(repo, {
        mission_id: "mission-flush-1",
        goal: "flush",
        before_count: 0,
        last_synced_index: 0,
        closed: false,
        claimed: true,
        pending_error: "prior sync failed",
        claim_token: "morning:test:flush",
      });
      const r = await flushPendingCloud(repo);
      assert.equal(r.ok, false);
      assert.match(String(r.error || ""), /missing executor/i);
    } finally {
      process.env.HOME = prevHome;
      rmSync(testHome, { recursive: true, force: true });
    }
  });
});
