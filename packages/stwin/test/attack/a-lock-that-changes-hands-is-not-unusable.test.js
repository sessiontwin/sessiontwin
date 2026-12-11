// A lease lock that changes hands between two syscalls is a wait, not a defect.
//
// `readLock` reads the lock and, when the read fails, asks `lstat` what the name
// is. Those are two calls, and under contention the lock changes hands between
// them: the holder unlinks it (so the read fails ENOENT), and another contender
// links its own lock (so the lstat sees a regular file). The 2026-09-18 audit
// fix read that as "a regular file this process cannot read (ENOENT)" and threw
// LeaseLockUnusableError on the spot — no retry, no deadline — with a message
// telling the operator to "Remove or rename" the lock because "no lease is held
// by it". A LIVE holder owned it. Deleting it on that advice puts two processes
// in the mutate section: the MAX_WRITERS violation the lock exists to prevent.
//
// Measured before this test existed: 8 processes looping releaseMergeLane() on
// one fleet dir threw it on 43 of 357 operations (~12%), every one ENOENT. The
// lock suites beside this file passed 20/20 three times over it, because none of
// them ever lets the lock change hands inside one waiter's read.
//
// THE FIRST CASE IS NOT A TIMING RACE. It forces the exact interleave: the
// child replaces `fs.readFileSync` (and `syncBuiltinESMExports` carries the
// replacement into leases.js's named import) so that the waiter's first read of
// the lock happens after holder A unlinked it, and contender B links its own
// lock before the waiter's lstat. The second read has B release. A correct
// waiter goes round both times and acquires. The broken one throws on read one.
//
// THE SECOND CASE IS THE END-TO-END SHAPE, with real processes and no hooks. It
// is probabilistic in the red direction only — a green run proves nothing about
// the race. Measured against the unfixed readLock on 2026-09-24 it went red in
// 1 of 4 runs (1 of 26 operations), while the first case went red every time;
// the first case is the one that discriminates. Its
// assertion cannot fire on correct code: a correct readLock never produces this
// error for a plain file lock, whatever the timing.
//
// Both run in a child process: the lock loop is a synchronous busy-wait, and
// node:test's own timeout cannot interrupt a spin (see
// test/fleet/a-lock-that-can-never-be-taken-is-not-a-wait.test.js).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import { mkdirSync, existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { scratch } from "../helpers/scratch.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const LEASES = join(HERE, "..", "..", "src", "fleet", "leases.js");

// The forced interleave. Prints one JSON line on stdout.
const INTERLEAVE = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
const [leases, dir] = process.argv.slice(1);
const lock = join(dir, "leases.lock");
fs.mkdirSync(dir, { recursive: true });
// Holder A: a live process (this one) with a nonce that is not the waiter's.
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), nonce: "holder-A" }));
const original = fs.readFileSync;
let reads = 0, interleaved = false, bReleased = false;
fs.readFileSync = function (p, ...rest) {
  if (String(p) === lock) {
    reads++;
    if (reads === 1) {
      fs.unlinkSync(lock);                       // A releases
      try { return original.call(this, p, ...rest); }
      catch (err) {
        // B claims before the waiter's lstat runs.
        fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), nonce: "contender-B" }));
        interleaved = err.code === "ENOENT";
        throw err;
      }
    }
    if (reads === 2) { fs.unlinkSync(lock); bReleased = true; } // B releases
  }
  return original.call(this, p, ...rest);
};
syncBuiltinESMExports();
const { releaseMergeLane } = await import(leases);
let error = null;
try { releaseMergeLane(dir); }
catch (e) { error = { name: e.name, code: e.code ?? null, message: e.message }; }
fs.readFileSync = original;
syncBuiltinESMExports();
const state = fs.existsSync(join(dir, "leases.json")) ? JSON.parse(fs.readFileSync(join(dir, "leases.json"), "utf8")) : null;
console.log(JSON.stringify({ interleaved, bReleased, reads, error, merge: state?.merge ?? null, lockLeft: fs.existsSync(lock) }));
`;

// One real contender. Loops releaseMergeLane for a fixed time, counts outcomes.
const CONTENDER = `
const [leases, dir, ms] = process.argv.slice(1);
const { releaseMergeLane } = await import(leases);
const t0 = Date.now();
let ok = 0, unusable = 0, other = 0; const msgs = [];
while (Date.now() - t0 < Number(ms)) {
  try { releaseMergeLane(dir); ok++; }
  catch (e) {
    if (e.name === "LeaseLockUnusableError") { unusable++; if (msgs.length < 3) msgs.push(e.message); }
    else { other++; if (msgs.length < 3) msgs.push(String(e.message).slice(0, 200)); }
  }
}
console.log(JSON.stringify({ ok, unusable, other, msgs }));
`;

describe("a lease lock that changes hands between the read and the lstat", () => {
  test("is gone round, not refused as unusable — forced interleave", () => {
    const dir = join(scratch("stwin-lock-handoff-"), ".stwin", "fleet");
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", INTERLEAVE, LEASES, dir], {
      encoding: "utf8", timeout: 30_000, killSignal: "SIGTERM",
    });
    assert.equal(r.signal, null, `the waiter never came back (killed by ${r.signal}): ${r.stderr}`);
    assert.equal(r.status, 0, `the child crashed: ${r.stderr}`);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());

    // Harness checks first (R4): if the interleave did not happen, a green
    // result below would be vacuous.
    assert.equal(out.interleaved, true,
      "harness failure — the waiter's first read of the lock was not the ENOENT-then-relinked interleave");

    assert.equal(out.error, null,
      `a lock that changed hands between readFileSync and lstat was refused: ${out.error?.name} — ${out.error?.message}\n` +
      "  A live holder owned that lock; the refusal's remedy tells the operator to delete it.");
    assert.equal(out.bReleased, true,
      "harness failure — the waiter never read the lock a second time, so it did not go round");
    assert.deepEqual(out.merge, { locked: false, holder: null },
      "the waiter went round but the critical section did not run");
    assert.equal(out.lockLeft, false, "the waiter must release the lock it took");
  });

  test("real contenders on a plain file lock never see LeaseLockUnusableError", async () => {
    const dir = join(scratch("stwin-lock-contend-"), ".stwin", "fleet");
    mkdirSync(dir, { recursive: true });
    const N = 6;
    const MS = 3000;
    const runs = await Promise.all(Array.from({ length: N }, () => new Promise((resolve) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", CONTENDER, LEASES, dir, String(MS)], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "", err = "";
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { err += d; });
      // Bounded: a spin that never ends is killed, and says so below.
      const kill = setTimeout(() => child.kill("SIGTERM"), MS + 30_000);
      child.on("exit", (code, signal) => { clearTimeout(kill); resolve({ code, signal, out, err }); });
    })));

    for (const r of runs) {
      assert.equal(r.signal, null, `a contender never came back (killed by ${r.signal}): ${r.err}`);
      assert.equal(r.code, 0, `a contender crashed: ${r.err}`);
    }
    const tallies = runs.map((r) => JSON.parse(r.out.trim().split("\n").pop()));
    const ok = tallies.reduce((n, t) => n + t.ok, 0);
    const unusable = tallies.reduce((n, t) => n + t.unusable, 0);
    const msgs = tallies.flatMap((t) => t.msgs);

    assert.ok(ok > 0, "harness failure — no contender ever completed an operation");
    assert.equal(unusable, 0,
      `${unusable} of ${ok + unusable} contended operations were refused as an unusable lock ` +
      `on a plain file lock that live contenders were handing to each other:\n  ${msgs[0] ?? ""}`);
    assert.equal(existsSync(join(dir, "leases.lock")), false, "the last holder must release the lock");
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "leases.json"), "utf8")).merge, { locked: false, holder: null });
  });
});
