/**
 * Crash / network recovery attacks — kill mid-claim, confirm blip, sync cursor,
 * stale lease TTL (sessiontwin machine-claim helpers when import path works).
 *
 * Complements recovery-chaos.test.js; does not weaken existing assertions.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importSibling, siblingSkip } from "./helpers/sibling.mjs";

describe("crash recovery attacks — claim / confirm / sync / TTL", () => {
  let repo;
  let testHome;
  let prevHome;

  before(() => {
    repo = mkdtempSync(join(tmpdir(), "morning-crash-atk-"));
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    testHome = mkdtempSync(join(tmpdir(), "morning-crash-atk-home-"));
    prevHome = process.env.HOME;
    process.env.HOME = testHome;
  });

  after(() => {
    process.env.HOME = prevHome;
    rmSync(repo, { recursive: true, force: true });
    rmSync(testHome, { recursive: true, force: true });
  });

  it("CHAOS: kill during claim — local state has token, no run started", async () => {
    const { loadCloudState } = await import(`../lib/run.js?t=crash-kill`);
    const { persistClaimLocally, flushReleasePending } = await import(`../lib/watch.js?t=crash-kill`);

    // Simulate: cloudClaim succeeded, persistClaimLocally ran, process died before confirm/run.
    persistClaimLocally(
      repo,
      {
        mission_id: "m-kill-claim",
        claim_token: "morning:host:kill-mid-claim",
        goal: "never started",
        agent_id: "agent-1",
      },
      "never started",
    );

    const s = loadCloudState(repo);
    assert.equal(s.claimed, true);
    assert.equal(s.claim_token, "morning:host:kill-mid-claim");
    assert.equal(s.mission_id, "m-kill-claim");
    assert.equal(s.closed, false);
    assert.equal(s.release_pending, undefined);
    // No run: sync cursor snaps to current ledger length (empty → 0).
    assert.equal(s.last_synced_index, 0);
    assert.equal(s.before_count, 0);

    // Not release_pending — flush must no-op (do not drop a live cloud lease).
    const flush = await flushReleasePending(repo, async () => {
      assert.fail("must not release when kill left claim without release_pending");
    });
    assert.equal(flush.attempted, false);
    assert.equal(loadCloudState(repo).claim_token, "morning:host:kill-mid-claim");
  });

  it("CHAOS: network failure during confirm keeps claim (persist + pending release path)", async () => {
    const { loadCloudState } = await import(`../lib/run.js?t=crash-confirm`);
    const {
      persistClaimLocally,
      applyReleaseResult,
      flushReleasePending,
    } = await import(`../lib/watch.js?t=crash-confirm`);

    persistClaimLocally(
      repo,
      {
        mission_id: "m-confirm-blip",
        claim_token: "morning:host:confirm-blip",
        goal: "confirm failed",
      },
      "confirm failed",
    );

    // Transient confirm failure must NOT clear local claim (watch.js keep-lease policy).
    // If a later release attempt gets 503, stay release_pending for flush retry.
    applyReleaseResult(
      repo,
      { mission_id: "m-confirm-blip", claim_token: "morning:host:confirm-blip" },
      { ok: false, status: 503, error: "network timeout during confirm/release" },
      "confirm network failure",
    );

    let mid = loadCloudState(repo);
    assert.equal(mid.claimed, true, "keep claim across transient network failure");
    assert.equal(mid.claim_token, "morning:host:confirm-blip");
    assert.equal(mid.release_pending, true);

    let releaseCalls = 0;
    const still = await flushReleasePending(repo, async (r, claimed, reason) => {
      releaseCalls += 1;
      return applyReleaseResult(r, claimed, { ok: false, status: 503, error: "still down" }, reason);
    });
    assert.equal(releaseCalls, 1);
    assert.equal(still.pending, true);
    assert.equal(loadCloudState(repo).claim_token, "morning:host:confirm-blip");

    const cleared = await flushReleasePending(repo, async (r, claimed, reason) => {
      releaseCalls += 1;
      return applyReleaseResult(r, claimed, { ok: true }, reason);
    });
    assert.equal(cleared.pending, false);
    assert.equal(loadCloudState(repo).claimed, false);
    assert.equal(loadCloudState(repo).claim_token, undefined);
  });

  it("CHAOS: duplicate sync cursor — sequential advance does not re-post; overlap double-posts", async () => {
    const events = [
      { type: "MissionCreated", data: { goal: "cursor race" } },
      { type: "VerificationVerdict", data: { passed: true } },
      { type: "SupervisorDecision", data: { decision: "continue" } },
    ];
    writeFileSync(
      join(repo, ".stwin", "events.jsonl"),
      `${events.map((e) => JSON.stringify(e)).join("\n")}\n`,
    );

    const originalFetch = globalThis.fetch;
    const posted = [];
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true }) };
    };

    try {
      const { saveCloudConfig } = await import(`../lib/cloud.js?t=crash-cursor`);
      saveCloudConfig({
        token: "stwin_test",
        workspace_id: "ws1",
        api_base: "https://example.test",
      });
      const { pushCloudDelta } = await import(`../lib/run.js?t=crash-cursor`);

      const first = await pushCloudDelta(repo, "mission-cursor", 0);
      assert.equal(first.ok, true);
      assert.equal(first.synced, 3);
      const afterFirst = posted.length;
      assert.ok(afterFirst >= 1);

      // Sequential: resume from returned cursor — no duplicate posts.
      const second = await pushCloudDelta(repo, "mission-cursor", first.synced);
      assert.equal(second.ok, true);
      assert.equal(second.newEvents, 0);
      assert.equal(posted.length, afterFirst, "cursor advance prevents re-send");

      // ADVERSARIAL OPEN: two overlapping pushes from the same start both post.
      posted.length = 0;
      const [raceA, raceB] = await Promise.all([
        pushCloudDelta(repo, "mission-cursor", 0),
        pushCloudDelta(repo, "mission-cursor", 0),
      ]);
      assert.equal(raceA.ok, true);
      assert.equal(raceB.ok, true);
      assert.ok(
        posted.length >= 2,
        "overlapping pushCloudDelta from same index double-posts (OPEN — no distributed cursor lock)",
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("CHAOS: stale lease after TTL — reclaimable via machine-claim helpers", { skip: siblingSkip("base44", "shared", "machine-claim.js") }, async () => {
    const {
      leaseIsActive,
      isClaimableByMachine,
      MACHINE_CLAIM_TTL_MS,
    } = await importSibling("base44", "shared", "machine-claim.js");

    const fresh = {
      source: "cli",
      kind: "machine_queue",
      status: "running",
      lease_holder: "claimdig:deadbeef",
      leased_at: new Date().toISOString(),
    };
    assert.equal(leaseIsActive(fresh), true);
    assert.equal(isClaimableByMachine(fresh), false);

    const stale = {
      ...fresh,
      leased_at: new Date(Date.now() - MACHINE_CLAIM_TTL_MS - 5_000).toISOString(),
    };
    assert.equal(leaseIsActive(stale), false, "TTL expiry clears active lease");
    assert.equal(
      isClaimableByMachine(stale),
      true,
      "expired lease is reclaimable — crash recovery after TTL",
    );

    // Conceptual morning assertion: local cloud.json may still hold an old token
    // after TTL; watch must treat cloud lease expiry as reclaimable, not stuck forever.
    const { saveCloudState, loadCloudState } = await import(`../lib/run.js?t=crash-ttl`);
    saveCloudState(repo, {
      mission_id: "m-ttl",
      claimed: true,
      claim_token: "morning:host:expired-lease",
      closed: false,
      claimed_at: stale.leased_at,
    });
    const local = loadCloudState(repo);
    assert.equal(local.claimed, true);
    assert.equal(
      leaseIsActive({
        lease_holder: "claimdig:x",
        leased_at: local.claimed_at,
      }),
      false,
      "local claimed_at older than TTL ⇒ cloud lease conceptually stale",
    );
  });
});
