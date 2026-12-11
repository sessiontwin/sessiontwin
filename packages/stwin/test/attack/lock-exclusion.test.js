// Findings 11-a / 11-b — the ledger lock did not provide mutual exclusion.
//
// `withLock` used one signal for liveness — the lockfile's mtime — and released by
// unlinking whatever file happened to be at the lock path:
//
//     if (Date.now() - statSync(lock).mtimeMs > staleMs) { unlinkSync(lock); continue; }
//     …
//     try { return fn(); } finally { try { unlinkSync(lock); } catch {} }
//
// Two defects fall out of that, both reproduced by an independent investigator with
// three real processes:
//
//   11-b  The stale-breaker removes a live holder's lock without telling it, so a
//         second writer enters the critical section while the first is still in it.
//         Three processes were observed inside simultaneously for 18.6s. Worse, the
//         first holder's `finally` then unlinks whichever *successor's* lock it
//         finds, and from that moment two processes are inside with no lockfile at
//         all — so a fourth walks straight in.
//
//   11-a  Liveness is mtime age and nothing else, so a holder that keeps touching
//         the file is never broken, and a holder that has *died* still wedges every
//         writer for the full staleMs.
//
// These tests are deliberately not timing races. Each one puts the lock into an
// exactly known state and asserts a single observable, so a red here means the
// mechanism is wrong rather than that the machine was busy. The 24-process
// concurrency burst in test/concurrency.test.js remains the end-to-end check.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

import { Log, LockTimeout } from "../../src/log.js";

const tmp = () => mkdtempSync(join(tmpdir(), "stwin-lock-"));
const lockPath = (log) => log.file + ".lock";

/** A pid that is certainly not running: spawn a process, wait for its exit. */
async function deadPid() {
  const child = spawn("node", ["-e", "process.exit(0)"], { stdio: "ignore" });
  const pid = child.pid;
  await new Promise((r) => child.on("exit", r));
  return pid;
}

describe("the lock is released by its owner, and only its owner", () => {
  test("a holder does not unlink a lock that is not its own", () => {
    // The exact shape of 11-b's second half. While A is inside the critical
    // section, its lockfile is replaced — which is what the stale-breaker did to a
    // live holder. On the way out, A must not delete the file it now finds there.
    const log = new Log(tmp());
    const lock = lockPath(log);

    const successor = JSON.stringify({ pid: 999999, at: Date.now(), nonce: "a-successor-that-owns-the-lock" });
    log.withLock(() => {
      // Simulate the successor having taken the lock while we were working.
      writeFileSync(lock, successor);
    });

    assert.ok(existsSync(lock),
      "the holder unlinked a lock belonging to another writer — from here two processes are inside with no lockfile at all");
    assert.equal(readFileSync(lock, "utf8"), successor,
      "and the file at the lock path must be untouched, not replaced");
    rmSync(lock, { force: true });
  });

  test("a holder does release its own lock", () => {
    // The other side: release must still happen, or the first append wedges the
    // ledger forever. This is what makes the assertion above a difference rather
    // than "never unlink anything".
    const log = new Log(tmp());
    let sawItHeld = false;
    log.withLock(() => { sawItHeld = existsSync(lockPath(log)); });

    assert.equal(sawItHeld, true, "harness failure — the lock must exist while it is held");
    assert.equal(existsSync(lockPath(log)), false,
      "a holder must remove its own lock, or the next writer waits for staleMs");
  });
});

describe("liveness is the holder's process, not the lockfile's mtime", () => {
  test("a dead holder's lock is broken at once, not after staleMs", async () => {
    const log = new Log(tmp());
    // A fresh mtime and a pid that has already exited. Under mtime-only liveness
    // this lock looks perfectly healthy and wedges every writer for 30 seconds.
    writeFileSync(lockPath(log), JSON.stringify({ pid: await deadPid(), at: Date.now(), nonce: "gone" }));

    const started = Date.now();
    let ran = false;
    log.withLock(() => { ran = true; }, { timeoutMs: 3000, staleMs: 30_000 });
    const waited = Date.now() - started;

    assert.equal(ran, true, "a lock held by a process that no longer exists must be broken");
    // The threshold is a fraction of `staleMs`, not a fixed 2s.
    //
    // The property this test names is its own failure message: the lock must
    // not have been "waited out" — broken only because the mtime aged past
    // `staleMs`. `2000` also asserted, silently, that this machine is fast. It
    // went red once in a full-suite run on 2026-08-10 (1633/1634) and passed
    // 6/6 alone and 1634/1634 on a quiet re-run, which is a statement about
    // load and not about liveness. CLAUDE.md keeps a list of instruments that
    // lie on this machine; a wall-clock threshold under 280 concurrent suites
    // belongs on it.
    //
    // A third of `staleMs` still separates the two outcomes decisively —
    // breaking at once measures ~0ms, waiting it out measures 30_000ms — and it
    // no longer fails for being busy. This narrows nothing: a run that took
    // 10s would still be a real defect and would still be caught.
    const staleMs = 30_000;
    assert.ok(waited < staleMs / 3,
      `waited ${waited}ms for a dead holder — mtime age was the only liveness signal, so this waited out staleMs (${staleMs}ms)`);
    assert.equal(existsSync(lockPath(log)), false, "and the lock is released afterwards");
  });

  test("a live holder's lock is NOT broken, however old its mtime", () => {
    const log = new Log(tmp());
    // Our own pid is certainly alive. Backdate the mtime far past staleMs: under
    // mtime-only liveness this is stolen, and the real holder is never told.
    writeFileSync(lockPath(log), JSON.stringify({ pid: process.pid, at: 0, nonce: "held-by-a-live-process" }));
    const ancient = new Date(Date.now() - 600_000);
    utimesSync(lockPath(log), ancient, ancient);

    let ran = false;
    assert.throws(
      () => log.withLock(() => { ran = true; }, { timeoutMs: 300, staleMs: 1 }),
      LockTimeout,
      "a lock whose holder is alive must never be stolen, however old the file is",
    );
    assert.equal(ran, false,
      "the critical section was entered while another live process held the lock");
    assert.equal(readFileSync(lockPath(log), "utf8").includes("held-by-a-live-process"), true,
      "and the live holder's lockfile must still be its own");
    rmSync(lockPath(log), { force: true });
  });

  test("an unreadable lockfile still expires, so a truncated lock cannot wedge the ledger", () => {
    // A crash between create and write leaves a lockfile with no pid to check. That
    // must not be permanent: mtime age remains the fallback when there is no pid,
    // which is the one job it is still fit for.
    const log = new Log(tmp());
    writeFileSync(lockPath(log), "");
    const ancient = new Date(Date.now() - 600_000);
    utimesSync(lockPath(log), ancient, ancient);

    let ran = false;
    log.withLock(() => { ran = true; }, { timeoutMs: 3000, staleMs: 1000 });
    assert.equal(ran, true, "a lockfile with no readable holder must expire on age");
  });
});

describe("mutual exclusion holds across real processes", () => {
  test("two processes cannot be inside the critical section at once", async () => {
    // The end-to-end statement, made deterministic: the first holder stays inside
    // for a fixed window and records entry and exit; the second tries to enter
    // during that window. Their intervals must not overlap.
    //
    // The old lock failed this whenever the stale-breaker fired, and the
    // investigation that found 11-b observed three processes inside together.
    const dir = tmp();
    const marks = join(dir, "marks.jsonl");
    const script = (label, holdMs, staleMs) => `
      import { Log } from ${JSON.stringify(new URL("../../src/log.js", import.meta.url).href)};
      import { appendFileSync } from "node:fs";
      const log = new Log(${JSON.stringify(dir)});
      try {
        log.withLock(() => {
          appendFileSync(${JSON.stringify(marks)}, JSON.stringify({ who: ${JSON.stringify(label)}, ev: "in", t: Date.now() }) + "\\n");
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${holdMs});
          appendFileSync(${JSON.stringify(marks)}, JSON.stringify({ who: ${JSON.stringify(label)}, ev: "out", t: Date.now() }) + "\\n");
        }, { timeoutMs: 6000, staleMs: ${staleMs} });
      } catch (e) {
        appendFileSync(${JSON.stringify(marks)}, JSON.stringify({ who: ${JSON.stringify(label)}, ev: "refused", t: Date.now() }) + "\\n");
      }
    `;

    // A holds for 1200ms. B starts 200ms later with a staleMs short enough that the
    // old stale-breaker would decide A's lock was abandoned and steal it.
    const a = spawn("node", ["--input-type=module", "-e", script("A", 1200, 30_000)], { stdio: "ignore" });
    await new Promise((r) => setTimeout(r, 200));
    const b = spawn("node", ["--input-type=module", "-e", script("B", 50, 300)], { stdio: "ignore" });

    await Promise.all([a, b].map((c) => new Promise((r) => c.on("exit", r))));

    const events = readFileSync(marks, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(events.some((e) => e.who === "A" && e.ev === "in"),
      `harness failure — A never entered the critical section: ${JSON.stringify(events)}`);

    // Build each writer's interval and check for overlap.
    const span = (who) => {
      const inn = events.find((e) => e.who === who && e.ev === "in");
      const out = events.find((e) => e.who === who && e.ev === "out");
      return inn && out ? [inn.t, out.t] : null;
    };
    const A = span("A"), B = span("B");
    if (B) {
      const overlap = A[0] < B[1] && B[0] < A[1];
      assert.equal(overlap, false,
        `two processes were inside the critical section together: A=${JSON.stringify(A)} B=${JSON.stringify(B)}`);
    } else {
      // B was refused, which is the other correct outcome.
      assert.ok(events.some((e) => e.who === "B" && e.ev === "refused"),
        `B neither completed nor recorded a refusal: ${JSON.stringify(events)}`);
    }
    rmSync(dir, { recursive: true, force: true });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// A pid belongs to a machine.
//
// A repository on a synced-drive path means a lockfile can be written on
// one device and inspected on another. There, the holder's pid addresses a
// different process or nothing at all, and asking this kernel about it is a
// coincidence rather than a liveness check — wrong in both directions: wedging
// on a stranger's live pid, or BREAKING A LOCK whose holder is alive on the
// other device and still inside the critical section.
//
// The lock therefore records which host and boot wrote it. Absence of that field
// is NOT foreignness — it is a lock written before the field existed, and the
// pid is still asked, because treating it as foreign would wait out `staleMs` on
// a dead holder and reinstate the mtime-only liveness this file exists to refuse.
// ─────────────────────────────────────────────────────────────────────────────
describe("a pid is only meaningful on the host that issued it", () => {
  test("the lock records the host that wrote it", () => {
    const log = new Log(tmp());
    let payload = null;
    log.withLock(() => { payload = JSON.parse(readFileSync(lockPath(log), "utf8")); },
      { timeoutMs: 3000, staleMs: 30_000 });
    assert.ok(payload, "the lock was not readable while held");
    assert.equal(typeof payload.host, "string",
      "the lock must name the machine that wrote it, or its pid cannot be attributed");
    assert.ok(payload.host.length > 0, "the host field must not be empty");
  });

  test("a live holder on ANOTHER machine is not broken because its pid looks dead here", async () => {
    const log = new Log(tmp());
    // A pid that is dead on THIS machine, stamped with a foreign host. On the
    // machine that wrote it this process may be alive and mid-write; breaking
    // the lock would put two writers into the ledger's critical section.
    writeFileSync(lockPath(log), JSON.stringify({
      pid: await deadPid(), at: Date.now(), nonce: "elsewhere", host: "some-other-mac#boot-12345",
    }));

    let ran = false;
    try {
      log.withLock(() => { ran = true; }, { timeoutMs: 1200, staleMs: 30_000 });
    } catch (err) {
      assert.ok(err instanceof LockTimeout,
        `expected to wait for a foreign holder, got: ${err && err.message}`);
    }
    assert.equal(ran, false,
      "a lock held by another machine was broken on the strength of a pid this kernel cannot answer for");
  });
});
