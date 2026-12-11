// A lease lock that can never be taken must be refused, not waited for.
//
// `withLeaseLock` had two ways to stop being a bounded wait, and both were
// measured on this machine:
//
//   1. `const raw = readRaw(lock); if (raw === null) continue;`
//      The `continue` jumped over the deadline check. If the lock NAME exists
//      but cannot be read as a file — a directory, a dangling symlink, a symlink
//      loop — `claimLock` fails EEXIST every iteration and the read fails every
//      iteration, so LOCK_WAIT_MS is never reached. Both shapes had to be killed
//      by `timeout 20` at 100% CPU. Every acquireWriteLease / releaseWriteLease /
//      resetActiveLeases on that fleet hangs.
//
//   2. the loop's local `alive()` answered EPERM as "dead" while `holderAlive()`
//      answers EPERM as "alive". EPERM from `kill(pid, 0)` is the kernel saying
//      the process EXISTS and is not ours — the ordinary case for an isolated
//      participant. So a live holder's lock was judged provably gone and broken
//      on the spot, and two supervisors entered the mutate section together.
//
// WHY EVERY CASE HERE RUNS IN A CHILD PROCESS. Both defects are a synchronous
// busy-loop. `node:test`'s own timeout cannot interrupt one — a spin that never
// yields blocks the event loop the timer lives on — so a red run of this file
// against the unfixed code would hang the suite rather than fail it. A child can
// be killed, by pid, by this process, and by nothing else (R8).
//
// THE DISTINGUISHING OBSERVABLE (R4), stated per case, because "the child
// exited nonzero" is true of a crash, a refusal and a SIGTERM alike:
//   · refused   → the child exited on its own (signal === null) naming
//                 STWIN_LEASE_LOCK_UNUSABLE
//   · spinning  → the child never exited and had to be killed (signal SIGTERM)
//   · stolen    → the child exited 0 saying ACQUIRED, and the planted lock is gone

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync, writeFileSync, symlinkSync, readFileSync, existsSync, rmSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { acquireWriteLease, releaseWriteLease, LeaseLockUnusableError } from "../../src/fleet/leases.js";
import { scratch } from "../helpers/scratch.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const LEASES = join(HERE, "..", "..", "src", "fleet", "leases.js");

/** Long enough that a working deadline (LOCK_WAIT_MS = 10s) has NOT yet fired,
 *  so "still running" means "still waiting" and not "waited correctly". */
const KILL_AFTER_MS = 3000;

/**
 * Run one acquire attempt in a child, bounded.
 *
 * @param {string} dir           the fleet dir to acquire in
 * @param {object} [stub]        {code, pid} — make `process.kill(pid, 0)` throw
 *                               this errno, to stand in for a foreign-uid holder
 * @returns {{status:number|null, signal:string|null, out:string, started:boolean}}
 */
function attemptAcquire(dir, stub = null) {
  const marker = join(dir, "child-started");
  const script = `
    import { writeFileSync } from "node:fs";
    const realKill = process.kill.bind(process);
    ${stub ? `process.kill = (pid, sig) => {
      if (Number(pid) === ${stub.pid}) { const e = new Error("stubbed"); e.code = ${JSON.stringify(stub.code)}; throw e; }
      return realKill(pid, sig);
    };` : ""}
    const { acquireWriteLease } = await import(${JSON.stringify(LEASES)});
    // Written BEFORE the call, so "the child never started" and "the child is
    // still waiting" are not the same observable (R5).
    writeFileSync(${JSON.stringify(marker)}, "1");
    try {
      const r = acquireWriteLease(${JSON.stringify(dir)}, "s", "src/s");
      console.log(r.ok ? "ACQUIRED" : "REFUSED " + r.reason);
    } catch (err) {
      console.log("THREW " + err.name + " " + (err.code || "") + " :: " + String(err.message).split("\\n")[0]);
      process.exitCode = 1;
    }
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: KILL_AFTER_MS,
    killSignal: "SIGTERM",
  });
  // ETIMEDOUT is THIS function killing its own child on purpose — the bounded
  // half of the harness, not a failure. Anything else (ENOENT, EACCES) is a
  // harness failure and must not be read as a product verdict.
  if (r.error && r.error.code !== "ETIMEDOUT") {
    assert.fail(`harness failure — the child did not start: ${r.error.code} ${r.error.message}`);
  }
  return {
    status: r.status,
    signal: r.signal,
    out: (r.stdout || "") + (r.stderr || ""),
    started: existsSync(marker),
  };
}

describe("a lease lock name that can never hold a lock is refused by name", () => {
  for (const [shape, plant] of [
    ["a directory", (lock) => mkdirSync(lock)],
    ["a dangling symlink", (lock) => symlinkSync(join(lock, "..", "nothing-here-at-all"), lock)],
  ]) {
    test(`${shape} at leases.lock ends the wait instead of spinning`, () => {
      const dir = scratch("fleet-unlockable-");
      mkdirSync(dir, { recursive: true });
      plant(join(dir, "leases.lock"));

      const r = attemptAcquire(dir);

      assert.ok(r.started, "harness failure — the child never reached acquireWriteLease");
      // THE defect observable: a spinning child is still alive at KILL_AFTER_MS
      // and is killed, so `signal` is SIGTERM and `status` is null.
      assert.equal(r.signal, null,
        `the lock attempt never returned and had to be killed after ${KILL_AFTER_MS}ms — ` +
        `it is spinning, not waiting\n${r.out}`);
      assert.match(r.out, /THREW LeaseLockUnusableError STWIN_LEASE_LOCK_UNUSABLE/,
        `a refusal must be named and machine-readable\n${r.out}`);
      // R7: actionable, not merely loud. The message names the path and the
      // remedy, because nothing about "EEXIST" tells an operator what to remove.
      assert.match(r.out, /leases\.lock/, r.out);
      assert.doesNotMatch(r.out, /ACQUIRED/, "it must not take a lock it could not read");
    });
  }

  test("…and the same directory locks normally once the bad name is gone", () => {
    // The positive control. Without it, a fix that threw LeaseLockUnusableError
    // unconditionally would pass every assertion above.
    const dir = scratch("fleet-unlockable-ok-");
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(dir, "leases.lock"));

    const bad = attemptAcquire(dir);
    assert.match(bad.out, /LeaseLockUnusableError/, bad.out);

    rmSync(join(dir, "leases.lock"), { recursive: true, force: true });
    const good = acquireWriteLease(dir, "s", "src/s");
    assert.equal(good.ok, true, `an ordinary fleet dir must still lease: ${good.reason}`);
    releaseWriteLease(dir, good.token);
  });
});

describe("EPERM from kill(pid, 0) means the holder is alive, in the waiter too", () => {
  /** A pid this test never signals for real; both children stub it. */
  const FOREIGN = 999_999;

  const plantForeignLock = (dir) => {
    mkdirSync(dir, { recursive: true });
    const lock = join(dir, "leases.lock");
    const body = JSON.stringify({ pid: FOREIGN, at: new Date().toISOString(), nonce: "foreign-holder" });
    writeFileSync(lock, body);
    return { lock, body };
  };

  test("a live holder owned by another uid keeps its lock", () => {
    const dir = scratch("fleet-eperm-");
    const { lock, body } = plantForeignLock(dir);

    const r = attemptAcquire(dir, { code: "EPERM", pid: FOREIGN });

    assert.ok(r.started, "harness failure — the child never reached acquireWriteLease");
    // The lock is 3s old against LOCK_STALE_MS = 30s, so nothing may break it on
    // age either: a child still running at KILL_AFTER_MS is a child correctly
    // waiting out its 10s deadline.
    assert.equal(r.status, null,
      `expected a child still waiting on a live holder's lock, got exit ${r.status}\n${r.out}`);
    assert.equal(r.signal, "SIGTERM", r.out);
    assert.doesNotMatch(r.out, /ACQUIRED/, "a live holder's lock was taken from it");
    // The load-bearing assertion: the bytes are the ones planted. A broken lock
    // is renamed and unlinked, so this is the difference between "waited" and
    // "stole".
    assert.equal(existsSync(lock), true, "the live holder's lock was removed");
    assert.equal(readFileSync(lock, "utf8"), body, "the live holder's lock was replaced");
  });

  test("…while a holder that is genuinely gone is still broken (ESRCH)", () => {
    // The control that keeps the test above from passing for the wrong reason:
    // if the child were simply incapable of ever acquiring, both cases would
    // look identical. Same planted lock, same stub, one errno different.
    const dir = scratch("fleet-esrch-");
    const { lock } = plantForeignLock(dir);

    const r = attemptAcquire(dir, { code: "ESRCH", pid: FOREIGN });

    assert.ok(r.started, "harness failure — the child never reached acquireWriteLease");
    assert.equal(r.signal, null,
      `a provably dead holder must be broken at once, not waited out\n${r.out}`);
    assert.match(r.out, /ACQUIRED/, r.out);
    assert.equal(existsSync(lock), false, "the abandoned lock should be gone");
  });
});

/**
 * THE REFUSAL MUST NOT TELL THEM TO DELETE A LOCK SOMEBODY IS HOLDING.
 *
 * The first version of this error said "Remove or rename <lock> — no lease is
 * held by it" for every cause. True of a directory or a dangling symlink at
 * that name; FALSE of EACCES/EPERM, where under the isolated-participant
 * posture this runtime documents, a lock it cannot read is most often one a
 * LIVE holder on another uid is using — `holderAlive` treats that same errno as
 * "alive". Following the advice would hand two supervisors one tree, which is
 * the incident the lease exists to prevent. Found by review 2026-09-18.
 *
 * Both branches asserted, because a message that says the careful thing for
 * every cause has stopped distinguishing anything.
 */
test("a permission error is not reported as an empty lock", () => {
  const denied = new LeaseLockUnusableError(
    "/x/leases.lock",
    "a regular file this process cannot read (EACCES)",
  );
  assert.doesNotMatch(denied.message, /no lease is held by it/,
    "an unreadable lock is not evidence that nobody holds it");
  assert.match(denied.message, /Do NOT delete it before checking/);
  assert.match(denied.message, /another uid/);

  const junk = new LeaseLockUnusableError("/x/leases.lock", "a directory");
  assert.match(junk.message, /no lease is held by it/,
    "a directory at the lock's name really is safe to clear, and must still say so");
  assert.doesNotMatch(junk.message, /Do NOT delete it before checking/);
});
