// The claim was atomic. The break was not.
//
//     let age = 0;
//     try { age = Date.now() - statSync(lock).mtimeMs; } catch { age = LOCK_STALE_MS + 1; }
//     if (age > LOCK_STALE_MS) { unlinkSync(lock); continue; }
//
// Two separate ways for that to delete a lock somebody is holding:
//
//   1. "The lockfile vanished between my failed open and my stat" was read as
//      "the lock is infinitely old, therefore abandoned" — and the next line
//      then unlinked whatever had taken the name in the meantime. A file that
//      vanished is not an abandoned holder; it is a lock that has just been
//      RELEASED, and the answer is to go round and claim it. Measured on an
//      isolated copy: MAX_WRITERS=2 violated with 3 granted in 1 of 20 rounds,
//      the trace reading STALE_BREAK_UNLINK … victim_live:true. One in twenty is
//      why the six-process attack test beside this one stayed green over it.
//
//   2. Age alone decided. A holder that is alive and merely slow was broken at
//      31 seconds, and a holder that is genuinely dead was waited out for the
//      full ten-second budget because its lockfile happened to be young.
//
// Both directions are tested here, because fixing one by inverting the other is
// the obvious wrong move: refusing to ever break a lock strands the fleet behind
// a supervisor that died, and breaking on age strands the repository under one
// that did not.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { acquireWriteLease } from "../../src/fleet/leases.js";

const LEASES = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "fleet", "leases.js");

function fleetDir() {
  const root = mkdtempSync(join(tmpdir(), "stwin-leaselock-"));
  const dir = join(root, "fleet");
  mkdirSync(dir, { recursive: true });
  return { dir, root };
}

/** A pid high enough that it cannot be running here. */
const DEAD_PID = 999999;

test("a lease lock left behind by a killed supervisor is taken at once, not waited out", () => {
  const { dir, root } = fleetDir();
  try {
    const lock = join(dir, "leases.lock");
    // Exactly what `kill -9` leaves: a well-formed record naming a process that
    // no longer exists, and an mtime from a second ago — so nothing about the
    // CLOCK says abandoned. Only the pid does.
    writeFileSync(lock, JSON.stringify({ pid: DEAD_PID, at: new Date().toISOString(), nonce: "x" }));

    const began = Date.now();
    const r = acquireWriteLease(dir, "s1", "src/a");
    const took = Date.now() - began;

    assert.equal(r.ok, true, "a dead holder's lock was not reclaimed");
    // The old code could only reach this through the ten-second timeout, and
    // only by throwing first. Anything near the budget means the pid was never
    // consulted and the clock decided instead.
    assert.ok(took < 3_000,
      `a lock whose holder is provably gone took ${took}ms to reclaim — the pid was not consulted`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a live holder's lease lock is never broken, however old it looks", async () => {
  const { dir, root } = fleetDir();
  try {
    const lock = join(dir, "leases.lock");
    // A holder that is ALIVE — this test's own parent — whose lockfile is ten
    // minutes old. Under the old rule (age > 30s ⇒ abandoned) this is unlinked
    // and the caller walks into a critical section somebody is already in.
    const planted = JSON.stringify({ pid: process.ppid, at: new Date(Date.now() - 600_000).toISOString(), nonce: "live" });
    writeFileSync(lock, planted);
    const old = new Date(Date.now() - 600_000);
    utimesSync(lock, old, old);

    const worker = join(root, "worker.mjs");
    writeFileSync(worker, `
      const { acquireWriteLease } = await import(${JSON.stringify(`file://${LEASES}`)});
      try {
        const r = acquireWriteLease(${JSON.stringify(dir)}, "intruder", "src/b");
        console.log(JSON.stringify({ acquired: r.ok === true }));
      } catch (e) {
        // Refusing to break a live holder's lock and timing out is the CORRECT
        // outcome here, not a failure.
        console.log(JSON.stringify({ acquired: false, refused: String(e.message).slice(0, 120) }));
      }
    `);
    const child = spawn(process.execPath, [worker], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });

    // Long enough that the old code would have broken the lock (its rule fires
    // on the first pass), short enough to stay well inside the 10s budget the
    // fixed code spends waiting.
    await new Promise((r) => setTimeout(r, 2_000));

    const now = readFileSync(lock, "utf8");
    child.kill("SIGKILL");
    assert.equal(now, planted,
      "a live holder's lease lock was deleted — two processes are now inside the critical section");
    assert.equal(out.includes('"acquired":true'), false,
      "the intruder was granted the lease lock while a live process held it");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
