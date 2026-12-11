/**
 * Recovery chaos — watch/claim/local state must recover deterministically.
 *
 * Covers: abort kills stwin child; release ok clears claim; 403 poisons local
 * claim (no stuck resume); transient failure keeps release_pending; live lock
 * not stolen by age.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

describe("recovery chaos — claim / watch / abort", () => {
  let repo;
  let testHome;
  let prevHome;

  before(() => {
    repo = mkdtempSync(join(tmpdir(), "morning-recovery-"));
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    testHome = mkdtempSync(join(tmpdir(), "morning-recovery-home-"));
    prevHome = process.env.HOME;
    process.env.HOME = testHome;
  });

  after(() => {
    process.env.HOME = prevHome;
    rmSync(repo, { recursive: true, force: true });
    rmSync(testHome, { recursive: true, force: true });
  });

  it("applyReleaseResult ok clears local claim token", async () => {
    const { saveCloudState, loadCloudState } = await import(`../lib/run.js?t=rec-ok`);
    const { applyReleaseResult } = await import(`../lib/watch.js?t=rec-ok`);
    saveCloudState(repo, {
      mission_id: "m-ok",
      claimed: true,
      claim_token: "morning:host:tok-ok",
      closed: false,
      goal: "x",
    });
    applyReleaseResult(
      repo,
      { mission_id: "m-ok", claim_token: "morning:host:tok-ok" },
      { ok: true },
      "watch done",
    );
    const s = loadCloudState(repo);
    assert.equal(s.claimed, false);
    assert.equal(s.claim_token, undefined);
    assert.equal(s.release_pending, false);
    assert.equal(s.release_reason, "watch done");
  });

  it("CHAOS: 403 / foreign holder poisons local claim (no stuck resume)", async () => {
    const { saveCloudState, loadCloudState } = await import(`../lib/run.js?t=rec-403`);
    const { applyReleaseResult } = await import(`../lib/watch.js?t=rec-403`);
    saveCloudState(repo, {
      mission_id: "m-lost",
      claimed: true,
      claim_token: "morning:host:stolen",
      closed: false,
    });
    applyReleaseResult(
      repo,
      { mission_id: "m-lost", claim_token: "morning:host:stolen" },
      { ok: false, status: 403, error: "does not hold this lease" },
      "confirm failed before run",
    );
    const s = loadCloudState(repo);
    assert.equal(s.claimed, false, "must clear claimed so watch does not resume forever");
    assert.equal(s.claim_token, undefined);
    assert.equal(s.release_pending, false);
    assert.match(String(s.release_error || ""), /does not hold|cleared/i);
  });

  it("CHAOS: 409 already claimed also poisons local claim", async () => {
    const { saveCloudState, loadCloudState } = await import(`../lib/run.js?t=rec-409`);
    const { applyReleaseResult } = await import(`../lib/watch.js?t=rec-409`);
    saveCloudState(repo, {
      mission_id: "m-race",
      claimed: true,
      claim_token: "morning:host:race",
      closed: false,
    });
    applyReleaseResult(
      repo,
      { mission_id: "m-race", claim_token: "morning:host:race" },
      { ok: false, status: 409, error: "already claimed by another machine" },
      "lost claim race before run",
    );
    const s = loadCloudState(repo);
    assert.equal(s.claimed, false);
    assert.equal(s.claim_token, undefined);
  });

  it("CHAOS: transient release failure keeps release_pending for retry", async () => {
    const { saveCloudState, loadCloudState } = await import(`../lib/run.js?t=rec-net`);
    const { applyReleaseResult } = await import(`../lib/watch.js?t=rec-net`);
    saveCloudState(repo, {
      mission_id: "m-net",
      claimed: true,
      claim_token: "morning:host:net",
      closed: false,
    });
    applyReleaseResult(
      repo,
      { mission_id: "m-net", claim_token: "morning:host:net" },
      { ok: false, status: 503, error: "upstream unavailable" },
      "run crashed: boom",
    );
    const s = loadCloudState(repo);
    assert.equal(s.claimed, true, "keep local claim until release succeeds or is poisoned");
    assert.equal(s.claim_token, "morning:host:net");
    assert.equal(s.release_pending, true);
    assert.match(String(s.release_error || ""), /unavailable/i);
  });

  it("P0: flushReleasePending retries release and blocks while still pending", async () => {
    const { saveCloudState, loadCloudState } = await import(`../lib/run.js?t=rec-flush`);
    const { flushReleasePending, applyReleaseResult } = await import(`../lib/watch.js?t=rec-flush`);
    saveCloudState(repo, {
      mission_id: "m-flush",
      claimed: true,
      claim_token: "morning:host:flush",
      closed: false,
      release_pending: true,
      release_reason: "run crashed",
      release_error: "upstream unavailable",
    });
    let calls = 0;
    const stillPending = await flushReleasePending(repo, async (r, claimed, reason) => {
      calls += 1;
      return applyReleaseResult(r, claimed, { ok: false, status: 503, error: "still down" }, reason);
    });
    assert.equal(calls, 1);
    assert.equal(stillPending.attempted, true);
    assert.equal(stillPending.pending, true);
    assert.equal(loadCloudState(repo).claim_token, "morning:host:flush");
    assert.equal(loadCloudState(repo).release_pending, true);

    const cleared = await flushReleasePending(repo, async (r, claimed, reason) => {
      calls += 1;
      return applyReleaseResult(r, claimed, { ok: true }, reason);
    });
    assert.equal(calls, 2);
    assert.equal(cleared.pending, false);
    assert.equal(loadCloudState(repo).claimed, false);
    assert.equal(loadCloudState(repo).claim_token, undefined);
    assert.equal(loadCloudState(repo).release_pending, false);
  });

  it("P0: flushReleasePending no-ops when not pending", async () => {
    const { saveCloudState } = await import(`../lib/run.js?t=rec-flush2`);
    const { flushReleasePending } = await import(`../lib/watch.js?t=rec-flush2`);
    saveCloudState(repo, {
      mission_id: "m-ok",
      claimed: true,
      claim_token: "morning:host:ok",
      closed: false,
      release_pending: false,
    });
    let calls = 0;
    const r = await flushReleasePending(repo, async () => {
      calls += 1;
      return { ok: true };
    });
    assert.equal(calls, 0);
    assert.equal(r.attempted, false);
  });

  it("clearLocalClaim wipes token after SIGINT-style abort path", async () => {
    const { saveCloudState, loadCloudState } = await import(`../lib/run.js?t=rec-clear`);
    const { clearLocalClaim } = await import(`../lib/watch.js?t=rec-clear`);
    saveCloudState(repo, {
      mission_id: "m-sigint",
      claimed: true,
      claim_token: "morning:host:sig",
      closed: false,
      release_pending: true,
    });
    clearLocalClaim(repo, "watch aborted (SIGINT/SIGTERM)");
    const s = loadCloudState(repo);
    assert.equal(s.claimed, false);
    assert.equal(s.claim_token, undefined);
    assert.equal(s.release_pending, false);
    assert.match(s.release_reason, /SIGINT/);
  });

  it("CHAOS: live watch lock is not stolen by another acquirer (same process simulates foreign pid)", async () => {
    const { acquireWatchLock, releaseWatchLock } = await import(`../lib/watch.js?t=rec-lock`);
    const lockPath = join(repo, ".stwin", "watch.lock");
    // Fake a different live pid by writing a lock claiming pid 1 (always alive on Unix as init? —
    // on macOS pid 1 exists). Use a definitely-alive pid: process.pid of a child we keep.
    const holder = spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)"], {
      stdio: "ignore",
      detached: false,
    });
    try {
      writeFileSync(lockPath, `${JSON.stringify({
        pid: holder.pid,
        acquired_at: new Date(Date.now() - 8 * 3600 * 1000).toISOString(),
        refreshed_at: new Date(Date.now() - 8 * 3600 * 1000).toISOString(),
      })}\n`);
      const steal = acquireWatchLock(repo);
      assert.equal(steal.ok, false, "must not steal lock from live pid even if hours old");
      assert.match(String(steal.error || ""), /another morning watch holds the lock/);
      assert.equal(existsSync(lockPath), true);
    } finally {
      try {
        holder.kill("SIGKILL");
      } catch { /* ignore */ }
      try {
        releaseWatchLock(repo);
      } catch { /* ignore */ }
    }
  });

  it("CHAOS: stwinAsync abort marks aborted and does not report ok", async () => {
    const { stwinAsync } = await import(`../lib/stwin.js?t=rec-abort`);
    const ac = new AbortController();
    const pending = stwinAsync(["--help"], { repo, inherit: false, signal: ac.signal });
    ac.abort();
    const r = await pending;
    assert.equal(r.aborted, true);
    assert.equal(r.ok, false);
    assert.equal(r.status, 130);
  });
});
