/**
 * A SECOND `stwin fleet run` USED TO RELEASE THE FIRST ONE'S LOCKS.
 *
 * `fleetRun` calls `resetActiveLeases(fd)` unconditionally as its first act, and
 * there is no repo-level lock around a fleet run. `resetActiveLeases` then
 * released EVERY unreleased writer lease and unlocked the merge lane — it had no
 * way to tell a supervisor that died from one still running, so it treated them
 * the same.
 *
 * Two supervisors then held write leases on the same path prefixes and merged
 * concurrently: the exact collision the lease file exists to prevent, arrived at
 * through the recovery path rather than through a race.
 *
 * `test/attack/a-lease-is-not-granted-twice.test.js` passes 10/10 under six
 * racing processes, and always did. It exercises `acquireWriteLease`, which is
 * correct. Nothing exercised the reset ABOVE it — so a green suite certified an
 * invariant that was handed away one call earlier. A green test over a defeated
 * invariant is more dangerous than no test at all.
 *
 * These tests hold a lease with the pid of a REAL process this file spawns, and
 * kill it to make the dead case. A hand-written integer would prove nothing
 * about liveness, which is the entire question.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  acquireWriteLease, acquireMergeLane, resetActiveLeases, loadLeases, saveLeases,
} from "../../src/fleet/leases.js";

let live = null;

before(() => {
  // A real process, doing nothing, that outlives every assertion here.
  live = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600000)"], { stdio: "ignore" });
});
after(() => { try { live?.kill("SIGKILL"); } catch { /* already gone */ } });

const dirs = [];
function fleetDir() {
  const d = mkdtempSync(join(tmpdir(), "stwin-leases-"));
  dirs.push(d);
  mkdirSync(join(d, "fleet"), { recursive: true });
  return join(d, "fleet");
}
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** Take a lease, then re-stamp it as held by `pid` — what a second process sees. */
function leaseHeldBy(fd, pid, { merge = false } = {}) {
  const r = acquireWriteLease(fd, "alpha", "src/a");
  assert.equal(r.ok, true, "HARNESS: could not take the lease");
  if (merge) assert.equal(acquireMergeLane(fd, "alpha").ok, true, "HARNESS: could not take the lane");
  const state = loadLeases(fd);
  state.writers.find((w) => w.token === r.token).pid = pid;
  if (merge) state.merge.pid = pid;
  saveLeases(fd, state);
  return r.token;
}

describe("PREMISE — a lease records who is holding it", () => {
  test("acquiring a write lease stamps the holder's pid", () => {
    const fd = fleetDir();
    const r = acquireWriteLease(fd, "alpha", "src/a");
    assert.equal(r.ok, true);
    const w = loadLeases(fd).writers.find((x) => x.token === r.token);
    assert.equal(w.pid, process.pid, "a lease with no holder cannot be told from an abandoned one");
  });

  test("taking the merge lane stamps it too", () => {
    const fd = fleetDir();
    assert.equal(acquireMergeLane(fd, "alpha").ok, true);
    assert.equal(loadLeases(fd).merge.pid, process.pid);
  });
});

describe("THE DEFECT — a live supervisor's lease survives another run's startup", () => {
  test("a write lease held by a LIVE process is not released", () => {
    const fd = fleetDir();
    leaseHeldBy(fd, live.pid);

    resetActiveLeases(fd);

    const active = loadLeases(fd).writers.filter((w) => !w.released);
    assert.equal(active.length, 1, "a second fleet run released a live supervisor's write lease");
    assert.equal(active[0].stream_key, "alpha");
  });

  test("a merge lane held by a LIVE process stays locked", () => {
    const fd = fleetDir();
    leaseHeldBy(fd, live.pid, { merge: true });

    resetActiveLeases(fd);

    const { merge } = loadLeases(fd);
    assert.equal(merge.locked, true, "a second fleet run unlocked a live supervisor's merge lane");
    assert.equal(merge.holder, "alpha");
  });

  test("and the path it was holding cannot then be taken by a third stream", () => {
    const fd = fleetDir();
    leaseHeldBy(fd, live.pid);
    resetActiveLeases(fd);

    const stolen = acquireWriteLease(fd, "gamma", "src/a");
    assert.equal(stolen.ok, false, "a third stream took a path a live supervisor is writing");
    assert.equal(stolen.code, "path-conflict");
  });
});

describe("recovery still recovers — this is not a lock that never lets go", () => {
  test("a lease whose holder is DEAD is released", async () => {
    const fd = fleetDir();
    const doomed = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600000)"], { stdio: "ignore" });
    const gone = new Promise((r) => doomed.once("exit", r));
    leaseHeldBy(fd, doomed.pid, { merge: true });
    doomed.kill("SIGKILL");
    await gone;

    resetActiveLeases(fd);

    const state = loadLeases(fd);
    assert.equal(state.writers.filter((w) => !w.released).length, 0, "a dead supervisor's lease was kept");
    assert.equal(state.merge.locked, false, "a dead supervisor's merge lane stayed locked");
  });

  test("a lease left by THIS process is released — it is from a previous run inside it", () => {
    const fd = fleetDir();
    acquireWriteLease(fd, "alpha", "src/a");
    acquireMergeLane(fd, "alpha");

    resetActiveLeases(fd);

    const state = loadLeases(fd);
    assert.equal(state.writers.filter((w) => !w.released).length, 0);
    assert.equal(state.merge.locked, false);
  });

  test("a lease from BEFORE this change, carrying no pid, is still released", () => {
    // Its holder is unknowable. Keeping it would leave a repo permanently unable
    // to start a fleet with no way back in — a worse failure than the one fixed.
    const fd = fleetDir();
    const r = acquireWriteLease(fd, "alpha", "src/a");
    const state = loadLeases(fd);
    delete state.writers.find((w) => w.token === r.token).pid;
    saveLeases(fd, state);

    resetActiveLeases(fd);

    assert.equal(loadLeases(fd).writers.filter((w) => !w.released).length, 0);
  });
});
