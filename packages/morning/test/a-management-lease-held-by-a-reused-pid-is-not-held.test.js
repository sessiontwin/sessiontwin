/**
 * A MANAGEMENT LEASE HELD BY A REUSED PID IS NOT HELD (2026-11-13).
 *
 * Audit F75 taught the repo lock that a pid is a number the kernel hands out
 * again: a lock records its writer's boot session and process start
 * (lib/process-identity.js), and a live pid whose identity provably differs is
 * not the holder. `acquireManagementLease` (lib/watch.js) was given the repo
 * lock's exclusive create and reclaim, but not that check: it wrote only
 * `{pid, workspace_id, acquired_at}` and refused whenever `pidAlive(pid)` —
 * EPERM included. A worker that died with the machine mid-tick (the lease is
 * held for the whole `driveManagementTick`) left its pid behind; after the
 * reboot ANY process handed that pid, of any user, kept every worker on this
 * machine from driving the workspace tick for as long as it lived, and
 * `skipped_not_leader` prints nothing.
 *
 * The stranger here is a real, live process (`sleep`), so `kill(pid, 0)`
 * answers yes exactly as it would after a reboot. The controls keep the lease
 * a lease: the same live pid with its TRUE identity is still refused, and so
 * is a record written before identities existed (liveness alone, as before).
 */
import { it, before, after, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireManagementLease, managementLeasePath, releaseManagementLease } from "../lib/watch.js";
import { bootSession, processStartToken, selfIdentity } from "../lib/process-identity.js";

const WS = "ws_reused_pid_lease";

let stranger;
before(async () => {
  stranger = spawn("sleep", ["60"], { stdio: "ignore" });
  await new Promise((r) => stranger.once("spawn", r));
});
after(() => { stranger.kill(); });

let home;
let prevHome;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mgmt-reused-pid-home-"));
  prevHome = process.env.HOME;
  process.env.HOME = home;
  mkdirSync(join(home, ".morning", "locks"), { recursive: true });
});
afterEach(() => {
  releaseManagementLease(WS);
  process.env.HOME = prevHome;
  rmSync(home, { recursive: true, force: true });
});

const plant = (record) => writeFileSync(
  managementLeasePath(WS),
  `${JSON.stringify({ workspace_id: WS, acquired_at: "2026-01-01T00:00:00.000Z", ...record })}\n`,
);
const onDisk = () => JSON.parse(readFileSync(managementLeasePath(WS), "utf8"));

describe("a management lease held by a reused pid is not held", () => {
  it("a lease from a previous boot, naming a pid a stranger now has, is taken", () => {
    plant({ pid: stranger.pid, boot: "boot:00000000-0000-0000-0000-last-boot", pid_start: "ticks:1" });
    const got = acquireManagementLease(WS);
    assert.equal(got.ok, true,
      `a dead worker's lease kept the workspace tick from this machine: ${JSON.stringify(got)}`);
    assert.equal(onDisk().pid, process.pid);
  });

  it("same boot, but the pid's process started at another instant — taken", { skip: !processStartToken(process.pid) && "no start-token probe on this platform" }, () => {
    const real = processStartToken(stranger.pid);
    const forged = `${real.slice(0, real.indexOf(":"))}:1`;
    assert.notEqual(forged, real, "harness — the forged start token must differ");
    plant({ pid: stranger.pid, pid_start: forged });
    assert.equal(acquireManagementLease(WS).ok, true);
  });

  it("the lease this process writes carries who it is, so the next one can tell", () => {
    assert.equal(acquireManagementLease(WS).ok, true);
    const rec = onDisk();
    const me = selfIdentity();
    assert.ok(Object.keys(me).length > 0, "harness — no identity probe answered on this platform");
    for (const [k, v] of Object.entries(me)) assert.equal(rec[k], v, `lease is missing its writer's ${k}`);
  });

  it("control: the same live pid with its TRUE identity still holds the lease", () => {
    const boot = bootSession();
    const start = processStartToken(stranger.pid);
    plant({ pid: stranger.pid, ...(boot ? { boot } : {}), ...(start ? { pid_start: start } : {}) });
    const got = acquireManagementLease(WS);
    assert.equal(got.ok, false, "a live driver's lease was taken from it");
    assert.equal(got.pid, stranger.pid);
    assert.equal(onDisk().pid, stranger.pid, "the live driver's lease file was replaced");
  });

  it("control: a record with no identity is judged by liveness alone, as before", () => {
    plant({ pid: stranger.pid });
    const got = acquireManagementLease(WS);
    assert.equal(got.ok, false);
    assert.equal(got.pid, stranger.pid);
  });
});
