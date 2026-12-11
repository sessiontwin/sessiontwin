/**
 * AN UNREADABLE LOCK IS REFUSED WHILE IT COULD BE A WRITE — AND NOT FOR EVER.
 *
 * `lib/repo-lock.js` refuses a lock file that exists and names no pid, because
 * no pid means `alive()` cannot be asked, and the 2026-09-17 measurement (5406
 * evictions of a live holder) was exactly that conclusion drawn from a torn
 * write. That refusal is kept; `a-refresh-that-truncates-is-not-a-lock.test.js`
 * test 2 is its guard and is not touched.
 *
 * What it lacked was an end. A machine that ran the pre-merge `morning` — whose
 * refresh truncated and then wrote — can be left with a ZERO-BYTE lock by
 * ENOSPC or a SIGKILL between the two syscalls. Nothing after the merge rewrites
 * or ages that file, so `acquireRepoLock` refused it on every call whatever its
 * age: `watchLoop` returned phase "lock", launchd restarted it every
 * ThrottleInterval, and "remove it by hand" reached nobody but a launchd log on
 * a stranger-installed worker. Measured 2026-09-24 at HEAD: an empty lock with
 * mtime 1970-01-01 refused on the first call and on the second.
 *
 * Both halves are asserted, because either alone is a check that ceased to
 * exist: an OLD unreadable lock is cleared and the repository taken, and a
 * FRESH one — including one just inside the window — is still refused by name
 * and left on disk.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_LOCK = `file://${join(ROOT, "lib", "repo-lock.js")}`;

/** The bytes a truncating refresh leaves behind, and two other ways a write tears. */
const TORN = ["", '{"pid":', "\n"];

function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), "morning-stalehome-"));
  const repo = mkdtempSync(join(tmpdir(), "morning-stalerepo-"));
  const realHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = realHome;
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });
  return repo;
}

function plant(p, bytes, mtimeMs) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, bytes);
  const at = new Date(mtimeMs);
  utimesSync(p, at, at);
}

test("an unreadable lock left long ago (the pre-merge torn write) is cleared and the repository taken", async (t) => {
  const lock = await import(REPO_LOCK);
  const repo = sandbox(t);
  const p = lock.repoLockPath(repo);

  for (const bytes of TORN) {
    plant(p, bytes, 0); // 1970-01-01: the finding's own reproduction
    const r = lock.acquireRepoLock(repo);
    assert.equal(
      r.ok, true,
      `a lock holding ${JSON.stringify(bytes)} untouched since 1970 was refused: ${r.error}`
      + " — a stranger-installed worker is offline for ever, and launchd restarts it for ever",
    );
    const now = JSON.parse(readFileSync(p, "utf8"));
    assert.equal(now.pid, process.pid, `the reclaimed lock does not name its new holder: ${JSON.stringify(now)}`);
    lock.releaseRepoLock(repo);
  }

  // Just past the bound, not only at the epoch: the bound is the rule, not "very old".
  plant(p, "", Date.now() - lock.UNREADABLE_LOCK_STALE_MS - 30_000);
  const r = lock.acquireRepoLock(repo);
  assert.equal(r.ok, true, `an empty lock ${lock.UNREADABLE_LOCK_STALE_MS + 30_000}ms old was refused: ${r.error}`);
  lock.releaseRepoLock(repo);
});

test("an unreadable lock that could still be a write in progress is STILL refused by name, and left on disk", async (t) => {
  const lock = await import(REPO_LOCK);
  const repo = sandbox(t);
  const p = lock.repoLockPath(repo);

  for (const ageMs of [0, lock.UNREADABLE_LOCK_STALE_MS - 30_000]) {
    for (const bytes of TORN) {
      plant(p, bytes, Date.now() - ageMs);
      const r = lock.acquireRepoLock(repo);
      assert.equal(r.ok, false, `a ${ageMs}ms-old lock holding ${JSON.stringify(bytes)} was taken over`);
      assert.match(String(r.error), /unreadable \(no pid in it\)/, `and it said: ${r.error}`);
      assert.equal(existsSync(p), true, `the ${ageMs}ms-old lock holding ${JSON.stringify(bytes)} was unlinked`);
      assert.equal(readFileSync(p, "utf8"), bytes, "the refused lock was rewritten");
    }
  }
});

test("reclaimDeadLock clears unreadable bytes only when they are stale, measured by the file it re-reads", async (t) => {
  const lock = await import(REPO_LOCK);
  const repo = sandbox(t);
  const p = lock.repoLockPath(repo);

  plant(p, "", Date.now());
  assert.equal(lock.reclaimDeadLock(p, ""), false, "a fresh empty lock was judged reclaimable");
  assert.equal(existsSync(p), true, "a fresh empty lock was unlinked");

  plant(p, "", 0);
  assert.equal(lock.reclaimDeadLock(p, ""), true, "an empty lock untouched since 1970 was still refused");
  assert.equal(existsSync(p), false, "the stale empty lock was not cleared");

  // Assessed as stale, but the name now holds different bytes (a holder took it
  // between the look and the gate): nothing is deleted.
  plant(p, `${JSON.stringify({ pid: process.ppid })}\n`, 0);
  assert.equal(lock.reclaimDeadLock(p, ""), true, "a changed lock must send the caller round again");
  assert.equal(existsSync(p), true, "a lock whose bytes changed under the gate was deleted");
});
