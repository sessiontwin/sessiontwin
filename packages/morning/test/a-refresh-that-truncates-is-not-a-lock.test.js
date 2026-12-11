/**
 * ONE WRITER PER REPOSITORY — MEASURED AGAINST A HOLDER THAT IS REFRESHING.
 *
 * `lib/repo-lock.js` exists because of the 2026-08-11 double mission: two
 * supervisors on one ledger, one mission's evidence pushed as another's. Every
 * guard in that file is written against a contender that ACQUIRES. Nothing was
 * written against a contender that arrives while the holder REFRESHES, and that
 * is the window the whole guarantee fell through.
 *
 * `refreshRepoLock` wrote the payload with `writeFileSync`, which is open with
 * O_TRUNC and then write. Between those two syscalls the lock file exists and is
 * ZERO BYTES, and every downstream guard then reasons correctly to the wrong
 * conclusion: `readLock` → null, `foreignHolder` → nobody holds it,
 * `reclaimDeadLock` re-reads the same empty bytes, matches them byte-for-byte
 * against what it assessed, finds no pid to ask `alive()` about, judges the
 * holder dead and UNLINKS A LIVE HOLDER'S LOCK. The holder's next refresh is
 * then told "another morning watch holds the lock" and `watchLoop` returns.
 *
 * Measured 2026-09-17, two processes, one repository, against the unfixed code:
 *
 *     {"attempts":12876,"granted_while_holder_alive":5406,"refused":7470}
 *
 * This test is that measurement, bounded. It asserts the only number that is
 * allowed: a contender is granted the repository ZERO times while the holder is
 * alive. It is a real two-process race — one child refreshing, one child
 * acquiring — because an in-process simulation of a truncate window would be a
 * test of the simulation.
 *
 * WHERE IT DISCRIMINATES — Linux only, measured. On macOS the unfixed code
 * passed this test 3 runs of 3 ({"attempts":60000,"granted_while_holder_alive":0}),
 * and the lease race below passed 2 of 2 with its atomic write reverted: the
 * scheduler there never lands a reader in the truncate window. So on the machine
 * this repository runs on, these two races are a regression guard for Linux and
 * nothing else. The deterministic guard for the WINDOW is the inode test at the
 * bottom of this file; the guard for the CLASS is test 2.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_LOCK = join(ROOT, "lib", "repo-lock.js");
const LOCK_URL = JSON.stringify(`file://${REPO_LOCK}`);
const WATCH = join(ROOT, "lib", "watch.js");
const WATCH_URL = JSON.stringify(`file://${WATCH}`);

/** Holds the lock and refreshes it in a tight loop until it is killed. */
const HOLDER = `
const { acquireRepoLock, refreshRepoLock } = await import(${LOCK_URL});
const repo = process.argv[1];
const got = acquireRepoLock(repo);
if (!got.ok) { console.log("FAILED " + got.error); process.exit(1); }
console.log("ACQUIRED " + process.pid);
for (;;) { refreshRepoLock(repo); }
`;

/**
 * Tries to acquire the same repository, over and over, and counts how many
 * times it was told yes while the holder was still alive. Any yes is a defect.
 */
const CONTENDER = `
const { acquireRepoLock, releaseRepoLock } = await import(${LOCK_URL});
const repo = process.argv[1];
const holderPid = Number(process.argv[2]);
const rounds = Number(process.argv[3]);
const deadline = Date.now() + Number(process.argv[4]);
const holderAlive = () => { try { process.kill(holderPid, 0); return true; } catch { return false; } };
let attempts = 0, granted = 0, refused = 0;
const stolenFrom = [];
for (let i = 0; i < rounds && Date.now() < deadline; i++) {
  attempts++;
  const r = acquireRepoLock(repo);
  if (r.ok) {
    if (holderAlive()) { granted++; stolenFrom.push(i); }
    // Hand it straight back: this process is measuring, not working.
    releaseRepoLock(repo);
  } else {
    refused++;
  }
}
console.log(JSON.stringify({ attempts, granted_while_holder_alive: granted, refused, first_steals: stolenFrom.slice(0, 5) }));
`;

test("a contender is NEVER granted the repository while the holder is alive and refreshing", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "morning-lockhome-"));
  const repo = mkdtempSync(join(tmpdir(), "morning-lockrepo-"));
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const env = { ...process.env, HOME: home };

  const holder = spawn(process.execPath, ["--input-type=module", "-e", HOLDER, repo], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    try { holder.kill("SIGKILL"); } catch { /* already gone */ }
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });

  const line = await new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error(`holder never acquired: ${buf}`)), 20_000);
    holder.stdout.on("data", (c) => {
      buf += c;
      if (buf.includes("\n")) { clearTimeout(timer); resolve(buf.split("\n")[0]); }
    });
    holder.on("exit", (code) => { clearTimeout(timer); reject(new Error(`holder exited ${code}: ${buf}`)); });
  });
  assert.match(line, /^ACQUIRED \d+$/, `holder could not take the lock: ${line}`);
  const holderPid = Number(line.split(" ")[1]);

  // 60000 rounds or 25 seconds, whichever comes first. The measured defect fired
  // on ~42% of attempts, so this is three orders of magnitude of headroom; the
  // bound is here so a regression is a red test rather than a wedged runner.
  const contender = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", CONTENDER, repo, String(holderPid), "60000", "25000"],
    { env, encoding: "utf8", timeout: 60_000 },
  );
  assert.equal(contender.signal, null, `contender was killed (${contender.signal}) — it never finished`);
  assert.equal(contender.status, 0, contender.stderr);

  const m = JSON.parse(contender.stdout.trim().split("\n").pop());
  assert.ok(m.attempts > 500, `too few attempts to mean anything: ${JSON.stringify(m)}`);
  assert.equal(
    m.granted_while_holder_alive, 0,
    `the one-writer-per-repository lock was granted to a second process while the holder (pid ${holderPid})`
    + ` was alive and refreshing: ${JSON.stringify(m)}`
    + " — this is the 2026-08-11 double mission, reached through the refresh path",
  );

  // And the holder must still believe it holds the repository: a lock that is
  // silently taken away is indistinguishable, from inside `watchLoop`, from one
  // that was never held. (lib/watch.js exits the loop on a refused refresh.)
  assert.equal(holder.exitCode, null, "the holder died while the contender hammered the lock");
});

test("unreadable lock bytes are not evidence that the holder died", async (t) => {
  const { reclaimDeadLock, acquireRepoLock } = await import(`file://${REPO_LOCK}`);
  const { writeFileSync, existsSync } = await import("node:fs");
  const home = mkdtempSync(join(tmpdir(), "morning-lockhome2-"));
  const repo = mkdtempSync(join(tmpdir(), "morning-lockrepo2-"));
  const realHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = realHome;
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });
  const { repoLockPath } = await import(`file://${REPO_LOCK}`);
  const p = repoLockPath(repo);
  mkdirSync(dirname(p), { recursive: true });

  // The exact bytes a truncating refresh leaves behind, and two other ways a
  // write can tear. None of them says anything about whether a holder is alive,
  // so none of them may cost one its lock.
  for (const bytes of ["", '{"pid":', "\n"]) {
    writeFileSync(p, bytes);
    assert.equal(
      reclaimDeadLock(p, bytes), false,
      `reclaimDeadLock agreed to clear a lock holding ${JSON.stringify(bytes)}`
      + " — 'no pid in the file' was read as 'the holder is dead'",
    );
    assert.equal(existsSync(p), true, `the lock file holding ${JSON.stringify(bytes)} was unlinked`);
    const r = acquireRepoLock(repo);
    assert.equal(r.ok, false, `acquireRepoLock took over a lock holding ${JSON.stringify(bytes)}`);
    assert.match(String(r.error), /unreadable \(no pid in it\)/, `and it said: ${r.error}`);
  }
});

/**
 * AND THE SAME DEFECT ONE LAYER UP.
 *
 * `acquireManagementLease` (lib/watch.js) is the single-driver lease for the
 * workspace tick, and its docblock says it is "deliberately the same discipline
 * as acquireRepoLock". It was — including the truncating write on the re-take
 * path, which `driveManagementTick` runs on EVERY tick. That sentence is how the
 * defect travelled, so the guard travels with it.
 */
const LEASE_HOLDER = `
const { acquireManagementLease } = await import(${WATCH_URL});
const ws = process.argv[1];
const first = acquireManagementLease(ws);
if (!first.ok) { console.log("FAILED " + first.error); process.exit(1); }
console.log("ACQUIRED " + process.pid);
for (;;) { acquireManagementLease(ws); }
`;

const LEASE_CONTENDER = `
const { acquireManagementLease, releaseManagementLease } = await import(${WATCH_URL});
const ws = process.argv[1];
const holderPid = Number(process.argv[2]);
const rounds = Number(process.argv[3]);
const deadline = Date.now() + Number(process.argv[4]);
const holderAlive = () => { try { process.kill(holderPid, 0); return true; } catch { return false; } };
let attempts = 0, granted = 0, refused = 0;
for (let i = 0; i < rounds && Date.now() < deadline; i++) {
  attempts++;
  const r = acquireManagementLease(ws);
  if (r.ok) { if (holderAlive()) granted++; releaseManagementLease(ws); } else { refused++; }
}
console.log(JSON.stringify({ attempts, granted_while_holder_alive: granted, refused }));
`;

test("two workers are NEVER both told they drive the workspace tick", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "morning-leasehome-"));
  const env = { ...process.env, HOME: home };

  const holder = spawn(process.execPath, ["--input-type=module", "-e", LEASE_HOLDER, "ws_truncate"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  /* ONE hook, in this order: kill the holder, WAIT for it to be gone, then
   * remove its HOME. These were two hooks with the rm registered first, and
   * `t.after` hooks run in registration order — so the rm raced a holder still
   * writing staging files into $HOME/.morning/locks, lost with ENOTEMPTY, and
   * the throw meant the kill hook never ran: the runner then waited on a live
   * child until killed (2 of 3 standalone runs on 2026-09-24, on the audit
   * branch as well as the merge), leaving an orphan spinning on the lease. No
   * assertion is touched; this is teardown only. */
  t.after(async () => {
    if (holder.exitCode === null && holder.signalCode === null) {
      const gone = new Promise((resolve) => holder.once("exit", resolve));
      try { holder.kill("SIGKILL"); } catch { /* already gone */ }
      await gone;
    }
    rmSync(home, { recursive: true, force: true });
  });

  const line = await new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error(`lease holder never acquired: ${buf}`)), 30_000);
    holder.stdout.on("data", (c) => {
      buf += c;
      if (buf.includes("\n")) { clearTimeout(timer); resolve(buf.split("\n")[0]); }
    });
    holder.on("exit", (code) => { clearTimeout(timer); reject(new Error(`lease holder exited ${code}: ${buf}`)); });
  });
  assert.match(line, /^ACQUIRED \d+$/, `lease holder could not take the lease: ${line}`);
  const holderPid = Number(line.split(" ")[1]);

  const contender = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", LEASE_CONTENDER, "ws_truncate", String(holderPid), "60000", "25000"],
    { env, encoding: "utf8", timeout: 90_000 },
  );
  assert.equal(contender.signal, null, `lease contender was killed (${contender.signal})`);
  assert.equal(contender.status, 0, contender.stderr);

  const m = JSON.parse(contender.stdout.trim().split("\n").pop());
  assert.ok(m.attempts > 500, `too few attempts to mean anything: ${JSON.stringify(m)}`);
  assert.equal(
    m.granted_while_holder_alive, 0,
    `a second worker was told it drives the workspace tick while pid ${holderPid} held the lease:`
    + ` ${JSON.stringify(m)} — "two simultaneous acquirers cannot both believe they won" is what`
    + " the docblock promises",
  );
});

/**
 * THE WINDOW, CLOSED — MEASURED WITHOUT A RACE.
 *
 * The two-process tests above can only go red when the OS schedules a reader
 * inside the truncate→write window. On Linux it did (5406 of 12876). On macOS,
 * against the unfixed code, test 1 measured 0 of 60000 three runs out of three,
 * and test 3 measured 0 of ~2000 with `acquireManagementLease` put back to
 * `writeFileSync` — so on the machine this repository runs on they discriminate
 * nothing, and the `reclaimDeadLock` class guard (test 2) was the only thing
 * standing between a revert of `writeLockAtomic` and a green suite.
 *
 * This test needs no scheduler. A truncating write (`writeFileSync`, open with
 * O_TRUNC) keeps the file's INODE; an atomic replace (staging file + `rename`)
 * cannot, because the staging file exists beside the old name before the rename
 * and so is necessarily a different inode. So every path that rewrites a lock
 * this process already holds must leave a different inode behind it. Same inode
 * means the name was rewritten in place, and a reader could have seen it empty.
 */
test("every rewrite of a held lock REPLACES the file rather than truncating it (no race needed, any platform)", async (t) => {
  const { statSync } = await import("node:fs");
  const lock = await import(`file://${REPO_LOCK}`);
  const watch = await import(`file://${WATCH}`);
  const home = mkdtempSync(join(tmpdir(), "morning-lockino-"));
  const repo = mkdtempSync(join(tmpdir(), "morning-lockinorepo-"));
  const realHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    try { lock.releaseRepoLock(repo); } catch { /* already gone */ }
    try { watch.releaseManagementLease("ws_inode"); } catch { /* already gone */ }
    process.env.HOME = realHome;
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });

  const durable = lock.repoLockPath(repo);
  const mirror = lock.inRepoLockPath(repo);
  const ino = (p) => statSync(p).ino;

  const first = lock.acquireRepoLock(repo);
  assert.equal(first.ok, true, `could not take a fresh repository: ${first.error}`);

  const rewrites = [
    ["refreshRepoLock (the authority)", () => lock.refreshRepoLock(repo), durable],
    ["refreshRepoLock (the in-repo mirror)", () => lock.refreshRepoLock(repo), mirror],
    ["acquireRepoLock re-taken by its own holder (the authority)", () => lock.acquireRepoLock(repo), durable],
    ["acquireRepoLock re-taken by its own holder (writeMirror)", () => lock.acquireRepoLock(repo), mirror],
  ];
  for (const [what, rewrite, p] of rewrites) {
    const before = ino(p);
    const r = rewrite();
    assert.equal(r.ok, true, `${what}: the holder was refused its own lock: ${r.error}`);
    assert.notEqual(
      ino(p), before,
      `${what} rewrote ${p} IN PLACE (inode ${before} kept) — that is open(O_TRUNC) then write,`
      + " and between the two a contender reads a lock that exists and names nobody: the 5406-eviction defect",
    );
  }

  const lease = watch.acquireManagementLease("ws_inode");
  assert.equal(lease.ok, true, `could not take a fresh management lease: ${lease.error}`);
  const leasePath = watch.managementLeasePath("ws_inode");
  const before = ino(leasePath);
  const again = watch.acquireManagementLease("ws_inode");
  assert.equal(again.ok, true, `the lease holder was refused its own lease: ${again.error}`);
  assert.notEqual(
    ino(leasePath), before,
    `acquireManagementLease re-taken by its own driver rewrote ${leasePath} IN PLACE (inode ${before} kept)`
    + " — driveManagementTick does this every tick, so a truncating write is a window every tick",
  );
});
