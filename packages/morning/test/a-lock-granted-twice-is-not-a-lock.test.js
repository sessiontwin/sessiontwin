// Two processes cannot hold what only one may hold.
//
// Both locks in this repository promised mutual exclusion and did not provide
// it, in the same way, because the second was written to be "deliberately the
// same discipline" as the first and inherited its defect along with its shape:
//
//   acquireRepoLock         read the holder → unlinkSync(lock) → create O_EXCL
//   acquireManagementLease  read the holder → unlinkSync(lock) → create O_EXCL
//
// The unlink is what defeats the exclusive create. Between the read and it,
// another process can take the lock; deleting a LIVE holder's lockfile then
// guarantees the create cannot raise EEXIST, so the arbitration branch written
// for exactly this race is unreachable in exactly this race.
//
// Measured on isolated copies, 8 concurrent processes × 20 rounds:
//   repo lock         20/20 rounds double-granted, 70 grants where 20 is right,
//                     5 live processes each told they owned the repository
//   management lease  20/20 rounds double-granted, up to 7 simultaneous drivers
//
// These tests spawn real processes, because the defect does not exist in one —
// and they hold the lock for a moment after taking it, because a grant that has
// already exited is not a grant anyone can collide with.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, readdirSync, existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_LOCK = join(HERE, "..", "lib", "repo-lock.js");
const WATCH = join(HERE, "..", "lib", "watch.js");

const PROCS = 8;
const HOLD_MS = 250;

/**
 * THE BARRIER, and why it is a file and not a timestamp.
 *
 * The first version of this test set a start instant 900ms out and had each
 * child spin until then. It passed against a DELIBERATELY BROKEN lock — the
 * unconditional unlink put back — because node startup plus a dynamic import is
 * not a fixed cost: some children reached the lock long after the others, found
 * a live holder, and were refused for the right reason by accident. A race test
 * that does not make the processes collide reports the defect as fixed, which is
 * worse than having no test at all.
 *
 * So the parent releases them only after every child has finished importing and
 * said so, and the wait is a tight existsSync spin rather than a timer.
 */
const barrier = (i) => `
  writeFileSync(join(DIR, "ready.${i}"), "");
  while (!existsSync(join(DIR, "go"))) { /* spin */ }
`;

/** Run PROCS acquirers at once against one HOME, and report who was told yes. */
async function race(body, home, i2src) {
  const dir = mkdtempSync(join(tmpdir(), "morning-lockrace-"));
  try {
    const children = Array.from({ length: PROCS }, (_, i) => {
      const worker = join(dir, `worker.${i}.mjs`);
      writeFileSync(worker, `
        import { existsSync, writeFileSync } from "node:fs";
        import { join } from "node:path";
        const DIR = ${JSON.stringify(dir)};
        ${i2src}
        ${barrier(i)}
        ${body}
      `);
      return new Promise((resolve) => {
        const p = spawn(process.execPath, [worker], {
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, HOME: home },
        });
        let out = ""; let err = "";
        p.stdout.on("data", (d) => { out += d; });
        p.stderr.on("data", (d) => { err += d; });
        p.on("close", () => {
          try { resolve(JSON.parse(out)); } catch { resolve({ ok: false, crashed: err.slice(0, 400) }); }
        });
      });
    });

    // Release them only when all PROCS have imported and are spinning.
    const timer = setInterval(() => {
      if (readdirSync(dir).filter((f) => f.startsWith("ready.")).length >= PROCS) {
        writeFileSync(join(dir, "go"), "");
        clearInterval(timer);
      }
    }, 2);
    try {
      return await Promise.all(children);
    } finally {
      clearInterval(timer);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A HOME nothing else shares, so the operator's own ~/.morning is never touched. */
function sandboxHome() {
  const home = mkdtempSync(join(tmpdir(), "morning-lockhome-"));
  mkdirSync(join(home, ".morning", "locks"), { recursive: true });
  return home;
}

test("eight processes race for one repository and exactly one is told it owns it", async () => {
  const home = sandboxHome();
  const repo = mkdtempSync(join(tmpdir(), "morning-lockrepo-"));
  try {
    const results = await race(
      `const r = acquireRepoLock(${JSON.stringify(repo)});
       // Stay alive while the others decide, so a liveness check sees a live
       // foreign pid rather than a corpse.
       const until = Date.now() + ${HOLD_MS};
       while (Date.now() < until) { /* hold */ }
       console.log(JSON.stringify({ ok: r.ok === true, pid: process.pid }));`,
      home,
      `const { acquireRepoLock } = await import(${JSON.stringify(`file://${REPO_LOCK}`)});`,
    );

    const granted = results.filter((r) => r.ok);
    assert.equal(
      granted.length, 1,
      `the repository lock is one-writer-per-repository; it was granted to ${granted.length} live ` +
      `processes at once (pids ${granted.map((g) => g.pid).join(", ")})`,
    );

    // The file must name the process that was actually granted the lock. A
    // record that disagrees with the grant is how `holdsRepoLock` and
    // `releaseRepoLock` end up disagreeing about who may clean up — the winner
    // declines to release, and the lock outlives every process that took it.
    const { repoLockKey } = await import(`file://${REPO_LOCK}`);
    const record = JSON.parse(readFileSync(
      join(home, ".morning", "locks", `${repoLockKey(repo)}.lock`), "utf8"));
    assert.equal(record.pid, granted[0].pid,
      "the lockfile names a different process than the one that was granted the lock");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

test("eight workers race for one workspace tick and exactly one drives it", async () => {
  const home = sandboxHome();
  try {
    const results = await race(
      `const r = acquireManagementLease("ws_race");
       const until = Date.now() + ${HOLD_MS};
       while (Date.now() < until) { /* hold */ }
       console.log(JSON.stringify({ ok: r.ok === true, pid: process.pid }));`,
      home,
      `const { acquireManagementLease } = await import(${JSON.stringify(`file://${WATCH}`)});`,
    );

    const granted = results.filter((r) => r.ok);
    assert.equal(
      granted.length, 1,
      `the management lease has one driver; ${granted.length} workers were each told they drive ` +
      `the tick (pids ${granted.map((g) => g.pid).join(", ")})`,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a dead holder's lock is reclaimed, and a live one is never taken", async (t) => {
  const { acquireRepoLock, repoLockPath, releaseRepoLock } = await import(`file://${REPO_LOCK}`);
  const home = sandboxHome();
  const repo = mkdtempSync(join(tmpdir(), "morning-lockrepo-"));
  const realHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = realHome;
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });

  // A well-formed record naming a pid that cannot be running: this is the
  // "holder died" case, not the "file is corrupt" one, and a SIGKILLed
  // `morning watch` must never strand the repository for ever.
  mkdirSync(dirname(repoLockPath(repo)), { recursive: true });
  writeFileSync(repoLockPath(repo), `${JSON.stringify({
    pid: 999999, repo, acquired_at: new Date(0).toISOString(), refreshed_at: new Date(0).toISOString(),
  })}\n`);
  assert.equal(acquireRepoLock(repo).ok, true,
    "a dead holder's lock was not reclaimed — a killed watch strands the repository");

  // And the opposite error, which is the expensive one: a live foreign holder
  // must be refused at any age. This is the 2026-08-11 double mission.
  releaseRepoLock(repo);
  writeFileSync(repoLockPath(repo), `${JSON.stringify({
    pid: process.ppid, repo, acquired_at: new Date().toISOString(), refreshed_at: new Date().toISOString(),
  })}\n`);
  const refused = acquireRepoLock(repo);
  assert.equal(refused.ok, false,
    "a live foreign holder was overwritten — this is the double mission of 2026-08-11");
  assert.match(String(refused.error), /holds the lock/);
});
