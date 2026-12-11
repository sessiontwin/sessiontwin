/**
 * `codeAgeCheck` GOES GREEN WHILE THE WORKER RUNS DIFFERENT CODE — until this
 * file, which reproduces the exact false-green measured this session:
 *
 *   baseline: pass ("started after the newest commit")
 *   then: one line appended to a file under lib/, nothing committed
 *   still: pass, same string — while the running process would load
 *          something different on its very next restart.
 *
 * A commit is a git ceremony; a stale file loaded into a long-running
 * process is a filesystem fact. The OLD implementation compared the process
 * start against the newest COMMIT touching lib/ or bin/, so an uncommitted
 * edit never moved that number and the check never noticed. The fix compares
 * against the mtime of the files THEMSELVES, committed or not.
 *
 * THE INPUT THAT MAKES THIS STOP BEING A CHECK: a repo where `git log` and
 * the working tree agree could pass either the old or the new comparison —
 * that would prove nothing about which one this file exercises. Every
 * scenario below therefore puts a real, uncommitted, disk-level edit in
 * front of the check and asserts on what the check does with THAT input,
 * never on the commit log alone.
 *
 * Everything here runs against a throwaway git repo built in a temp dir —
 * never against the real `morning` tree this suite is itself running from.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dirs = [];
function tmp(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
after(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function sleep(ms) {
  return new Promise((r) => { setTimeout(r, ms); });
}

function git(repo, args) {
  execFileSync("git", args, { cwd: repo, stdio: "ignore" });
}

/** A throwaway repo with a committed lib/ and bin/, ready for codeAgeCheck. */
function buildRepo() {
  const repo = tmp("morning-code-age-");
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.email", "test@example.test"]);
  git(repo, ["config", "user.name", "test"]);
  mkdirSync(join(repo, "lib"), { recursive: true });
  mkdirSync(join(repo, "bin"), { recursive: true });
  writeFileSync(join(repo, "lib", "watch.js"), "export const version = 1;\n");
  writeFileSync(join(repo, "bin", "morning.js"), "#!/usr/bin/env node\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "initial"]);
  return repo;
}

/** A real, live, killable child process — a stand-in for the worker pid. */
function spawnWorker() {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], { stdio: "ignore" });
  return child;
}

let codeAgeCheck;

before(async () => {
  const mod = await import(`../lib/watch.js?t=code-age-${Date.now()}`);
  codeAgeCheck = mod.codeAgeCheck;
});

describe("codeAgeCheck — the process start vs. what is actually on disk in lib/ and bin/", () => {
  it("returns [] when the worker is not reported running — nothing to compare", () => {
    assert.deepEqual(codeAgeCheck({ running: false, pid: 12345 }), []);
    assert.deepEqual(codeAgeCheck({ running: true, pid: null }), []);
  });

  it("unknown/warn, never pass, when the pid cannot be read", () => {
    // A pid essentially guaranteed not to exist.
    const [check] = codeAgeCheck({ running: true, pid: 999999 }, { root: tmp("code-age-no-repo-") });
    assert.equal(check.ok, false);
    assert.equal(check.state, "warn");
    assert.match(check.detail, /UNKNOWN/);
  });

  it("unknown/warn, never pass, when lib/ and bin/ cannot be read (root does not exist)", async () => {
    const child = spawnWorker();
    try {
      const [check] = codeAgeCheck({ running: true, pid: child.pid }, { root: join(tmpdir(), "does-not-exist-at-all-code-age") });
      assert.equal(check.ok, false);
      assert.equal(check.state, "warn");
      assert.match(check.detail, /UNKNOWN/);
    } finally {
      child.kill();
    }
  });

  it("THE FALSE GREEN, closed: pass on a clean checkout, then NOT pass — same string, no new commit — " +
     "the instant one file under lib/ is edited and left uncommitted", { timeout: 30000 }, async () => {
    const repo = buildRepo();
    // A generous gap: `ps -o lstart=` has whole-second resolution, so the
    // process-start-vs-file-mtime comparison needs real separation to be
    // reliable, not an artifact of sub-second timing.
    await sleep(1500);

    const child = spawnWorker();
    try {
      await sleep(300); // let `ps` observe the child as started
      const s = { running: true, pid: child.pid };

      const baseline = codeAgeCheck(s, { root: repo });
      assert.equal(baseline.length, 1);
      assert.equal(baseline[0].ok, true, baseline[0].detail);
      assert.equal(baseline[0].state, "pass");
      const baselineDetail = baseline[0].detail;

      await sleep(1500);
      // THE INPUT: an uncommitted edit. `git log` does not move.
      appendFileSync(join(repo, "lib", "watch.js"), "// edited, never committed\n");
      const status = execFileSync("git", ["status", "--porcelain", "--", "lib", "bin"], { cwd: repo, encoding: "utf8" });
      assert.match(status, /watch\.js/, "harness failure — the edit did not register as a working-tree change");

      const after1 = codeAgeCheck(s, { root: repo });
      assert.equal(after1.length, 1);
      assert.equal(
        after1[0].ok,
        false,
        "FALSE GREEN: an uncommitted edit to lib/watch.js must not leave this check reporting pass",
      );
      assert.notEqual(
        after1[0].state,
        "pass",
        "FALSE GREEN: the state must move off pass when the working tree disagrees with what the process loaded",
      );
      assert.notEqual(
        after1[0].detail,
        baselineDetail,
        "the check must not report the exact same string once the tree it is watching has changed",
      );
      assert.match(after1[0].detail, /watch\.js/, "the amber must NAME the file that changed, not just a count");
      assert.match(after1[0].detail, /uncommitted/, "an edit with nothing committed must say so — there is no commit to cite");
    } finally {
      child.kill();
    }
  });

  it("names the changed file AND the commit when the divergent change is committed (the false-amber half)", { timeout: 30000 }, async () => {
    const repo = buildRepo();
    await sleep(1500);
    const child = spawnWorker();
    try {
      await sleep(300);
      const s = { running: true, pid: child.pid };
      assert.equal(codeAgeCheck(s, { root: repo })[0].ok, true, "harness failure — baseline was not clean");

      await sleep(1500);
      appendFileSync(join(repo, "lib", "watch.js"), "// a real fix, this time committed\n");
      git(repo, ["add", "-A"]);
      git(repo, ["commit", "-q", "-m", "fix: narrow string, comment only"]);

      const [check] = codeAgeCheck(s, { root: repo });
      assert.equal(check.ok, false);
      assert.equal(check.state, "warn");
      assert.match(check.detail, /watch\.js/, "must name the file");
      assert.match(check.detail, /commit\(s\) since it started/, "must name the commit(s), not just a bare count of files");
      assert.doesNotMatch(
        check.detail,
        /cosmetic|material/i,
        "must never classify the change as cosmetic or material — only report it",
      );
    } finally {
      child.kill();
    }
  });
});
