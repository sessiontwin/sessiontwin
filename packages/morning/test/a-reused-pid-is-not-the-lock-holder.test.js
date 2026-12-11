/**
 * Audit F75 — A REUSED PID IS NOT THE LOCK HOLDER.
 *
 * A `morning watch` killed with the machine (power loss, reboot: no `finally`
 * ran) leaves `~/.morning/locks/<key>.lock` naming its pid. After the reboot any
 * unrelated process of the same user that is handed that pid made
 * `acquireRepoLock` refuse — "another morning watch holds the lock" — and
 * launchd's KeepAlive restarted the watch into the same refusal for as long as
 * that process lived.
 *
 * The lock now records its writer's boot session and process start, read from
 * the kernel, and a live pid whose identity provably differs is not the holder.
 *
 * Both halves are asserted, or the guard could pass by evicting everyone. The
 * reused-pid cases use a lock written by a REAL holder process (a child that
 * called acquireRepoLock), not a hand-typed record, so the identity fields are
 * whatever the code under test writes. And a live holder is still refused
 * eight hours after it wrote its lock — measured with Date moved forward, so a
 * clock-expiry regression of any threshold under eight hours turns this red.
 *
 * Every subject is computed inside a test() body, never at module or describe
 * scope.
 */
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_LOCK = pathToFileURL(join(ROOT, "lib", "repo-lock.js")).href;

function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), "morning-pidreuse-home-"));
  const repo = mkdtempSync(join(tmpdir(), "morning-pidreuse-repo-"));
  const realHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = realHome;
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });
  return repo;
}

/** An unrelated live process of this user — the pid a reboot handed out again. */
function stranger(t) {
  const child = spawn("sleep", ["120"], { stdio: "ignore" });
  t.after(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } });
  return child.pid;
}

/**
 * A real holder: a separate node process that takes the repository through
 * acquireRepoLock (same HOME) and then stays alive until killed.
 */
async function holder(t, repo) {
  const src = [
    `import { acquireRepoLock } from ${JSON.stringify(REPO_LOCK)};`,
    `const r = acquireRepoLock(${JSON.stringify(repo)});`,
    "process.stdout.write(JSON.stringify(r) + '\\n');",
    "setInterval(() => {}, 1000);",
  ].join("\n");
  const child = spawn(process.execPath, ["--input-type=module", "-e", src], {
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env },
  });
  t.after(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } });
  const line = await new Promise((res, rej) => {
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i >= 0) res(buf.slice(0, i));
    });
    child.once("exit", (code) => rej(new Error(`holder exited ${code} before taking the lock`)));
  });
  const r = JSON.parse(line);
  assert.equal(r.ok, true, `the holder could not take the lock: ${line}`);
  return child;
}

async function killed(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((res) => { child.once("exit", res); child.kill("SIGKILL"); });
}

function plant(p, record) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify(record)}\n`);
}

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

test("a lock whose pid now belongs to a different process is not honoured", async (t) => {
  const lock = await import(REPO_LOCK);
  const repo = sandbox(t);
  const h = await holder(t, repo);
  const written = readJson(lock.repoLockPath(repo));
  await killed(h); // killed with the machine: nothing released it
  await delay(1_100); // the pid's next owner starts in a later second, as it would after a reboot
  const pid = stranger(t);
  plant(lock.repoLockPath(repo), { ...written, pid }); // the kernel handed the pid out again

  const r = lock.acquireRepoLock(repo);
  assert.equal(r.ok, true,
    `the repository stayed refused because pid ${pid} (an unrelated 'sleep' that inherited the dead holder's pid) is alive: ${r.error}`);
  const now = readJson(lock.repoLockPath(repo));
  assert.equal(now.pid, process.pid, `the reclaimed lock does not name its new holder: ${JSON.stringify(now)}`);
  lock.releaseRepoLock(repo);
});

test("the same reused pid in the in-repo mirror is not honoured either", async (t) => {
  const lock = await import(REPO_LOCK);
  const repo = sandbox(t);
  const h = await holder(t, repo);
  const written = readJson(lock.inRepoLockPath(repo));
  await killed(h);
  rmSync(lock.repoLockPath(repo), { force: true }); // only the mirror survived
  await delay(1_100);
  const pid = stranger(t);
  plant(lock.inRepoLockPath(repo), { ...written, pid });

  const r = lock.acquireRepoLock(repo);
  assert.equal(r.ok, true, `a mirror naming pid ${pid}, now an unrelated process, refused the repository: ${r.error}`);
  lock.releaseRepoLock(repo);
});

test("a lock written in another boot session names nobody alive now", async (t) => {
  const lock = await import(REPO_LOCK);
  const repo = sandbox(t);
  const pid = stranger(t);
  const at = new Date().toISOString();
  plant(lock.repoLockPath(repo), {
    pid, repo, boot: "boot:00000000-0000-0000-0000-000000000000", acquired_at: at, refreshed_at: at,
  });

  const r = lock.acquireRepoLock(repo);
  assert.equal(r.ok, true, `a lock from a previous boot, naming live pid ${pid}, was honoured: ${r.error}`);
  lock.releaseRepoLock(repo);
});

test("a live holder is refused eight hours after it wrote its lock", async (t) => {
  const lock = await import(REPO_LOCK);
  const repo = sandbox(t);
  const h = await holder(t, repo);
  const written = readJson(lock.repoLockPath(repo));
  assert.equal(written.pid, h.pid);

  mock.timers.enable({ apis: ["Date"], now: Date.now() + 8 * 3600_000 });
  t.after(() => mock.timers.reset());

  const r = lock.acquireRepoLock(repo);
  assert.equal(r.ok, false, `a live holder's lock was taken 8 h after it was written: ${JSON.stringify(r)}`);
  assert.equal(r.pid, h.pid);
  assert.match(r.error, /another morning watch holds the lock/);
  const refresh = lock.refreshRepoLock(repo);
  assert.equal(refresh.ok, false, `a contender's refresh took a live holder's lock 8 h on: ${JSON.stringify(refresh)}`);
  assert.equal(readJson(lock.repoLockPath(repo)).pid, h.pid, "the live holder's lock was rewritten");
  assert.equal(existsSync(lock.repoLockPath(repo)), true);
});

test("a lock from before this change (no identity in it) naming a live pid is still refused", async (t) => {
  const lock = await import(REPO_LOCK);
  const repo = sandbox(t);
  const pid = stranger(t);
  const old = new Date(Date.now() - 8 * 3600_000).toISOString();
  plant(lock.repoLockPath(repo), { pid, repo, acquired_at: old, refreshed_at: old });

  const r = lock.acquireRepoLock(repo);
  assert.equal(r.ok, false, `a live pid with no recorded identity was evicted: ${JSON.stringify(r)}`);
  assert.equal(r.pid, pid);
});

test("a lock from a previous boot that names THIS pid is not one this process holds", async (t) => {
  const lock = await import(REPO_LOCK);
  const repo = sandbox(t);
  const at = new Date().toISOString();
  plant(lock.repoLockPath(repo), {
    pid: process.pid, repo, boot: "boot:00000000-0000-0000-0000-000000000000", acquired_at: at, refreshed_at: at,
  });
  assert.equal(lock.holdsRepoLock(repo), false,
    "a stale lock that merely shares this process's pid was taken as proof this process holds the repository");

  const r = lock.acquireRepoLock(repo);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(lock.holdsRepoLock(repo), true, "after taking the lock this process does not know it holds it");
  lock.releaseRepoLock(repo);
});
