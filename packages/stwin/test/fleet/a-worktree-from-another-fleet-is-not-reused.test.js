// A stream worktree left by an OLDER fleet is not this fleet's worktree.
//
// Stream worktrees are kept after a fleet ends — removing them is `stwin fleet
// prune`, on purpose, because one can hold unreviewed work. They are keyed by
// stream key alone (`.stwin/fleet/worktrees/<key>`), so the next fleet with a
// stream of the same key found a REAL worktree of this repository already
// there, and `ensureStreamWorktree` reused it because `isOwnWorktree` was true.
// It was on `fleet/<old id>/<key>`, not `fleet/<new id>/<key>`: the new
// stream's commits landed on the old fleet's branch, `stwin start` was skipped
// because the old mission's ledger was there, and the new fleet's own branch
// never received any work.
//
// Fixed behaviour: a worktree is reused only when it is checked out on
// `fleet/<id>/<key>`. Otherwise it is moved aside with `git worktree move` —
// nothing in it is destroyed, it stays registered and visible to `stwin fleet
// prune` with its branch — and a fresh worktree is created on the new branch.
//
// Distinguishing observable: `git rev-parse --abbrev-ref HEAD` in the directory
// ensureStreamWorktree returns. Broken: `fleet/fi_OLD/alpha`. Fixed:
// `fleet/fi_NEW/alpha`, and the old worktree's uncommitted file still exists.
// CONTROL: a worktree on its own fleet's branch is still reused, not recreated.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { ensureStreamWorktree } from "../../src/fleet/worktree.js";
import { scratch } from "../helpers/scratch.js";

function repoWithCommit(prefix) {
  const repo = join(scratch(prefix), "repo");
  mkdirSync(repo, { recursive: true });
  const g = (...a) => {
    const r = spawnSync("git", a, { cwd: repo, encoding: "utf8" });
    assert.equal(r.status, 0, `harness failure — git ${a[0]} failed: ${r.stderr}`);
  };
  g("init", "-q", "-b", "main");
  g("config", "user.email", "f@t.dev");
  g("config", "user.name", "fleet");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, ".gitignore"), ".stwin/\n");
  writeFileSync(join(repo, "readme.txt"), "parent repository\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  return repo;
}

const gitOut = (cwd, ...a) => {
  const r = spawnSync("git", a, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `harness failure — git ${a.join(" ")} in ${cwd}: ${r.stderr}`);
  return r.stdout.trim();
};

describe("ensureStreamWorktree reuses only a worktree on this fleet's stream branch", () => {
  test("a real worktree left by an older fleet is not reused, and its work is not destroyed", () => {
    const repo = repoWithCommit("fleet-old-wt-");
    const fleetDir = join(repo, ".stwin", "fleet");
    const old = ensureStreamWorktree(repo, fleetDir, "fi_OLD", "alpha");
    assert.equal(gitOut(old, "rev-parse", "--abbrev-ref", "HEAD"), "fleet/fi_OLD/alpha",
      "harness failure — the older fleet's worktree is not on its own branch");
    writeFileSync(join(old, "unreviewed.txt"), "the old fleet's uncommitted work\n");

    const got = ensureStreamWorktree(repo, fleetDir, "fi_NEW", "alpha");

    assert.equal(realpathSync(gitOut(got, "rev-parse", "--show-toplevel")), realpathSync(got),
      "the returned directory is not a checkout of its own");
    assert.equal(gitOut(got, "rev-parse", "--abbrev-ref", "HEAD"), "fleet/fi_NEW/alpha",
      "the new fleet's stream was handed the older fleet's worktree and branch");
    assert.equal(existsSync(join(got, "unreviewed.txt")), false,
      "the new stream's worktree carries the old stream's uncommitted file");

    // Nothing of the old fleet's was destroyed: its worktree still exists,
    // registered, on its own branch, with its uncommitted file.
    const listed = gitOut(repo, "worktree", "list", "--porcelain");
    assert.match(listed, /branch refs\/heads\/fleet\/fi_OLD\/alpha/,
      `the older fleet's worktree is no longer registered:\n${listed}`);
    const aside = readdirSync(join(fleetDir, "worktrees")).filter((n) => n !== "alpha");
    assert.equal(aside.length, 1, `expected the old worktree moved aside, got: ${aside.join(", ")}`);
    const asideDir = join(fleetDir, "worktrees", aside[0]);
    assert.equal(gitOut(asideDir, "rev-parse", "--abbrev-ref", "HEAD"), "fleet/fi_OLD/alpha");
    assert.equal(readFileSync(join(asideDir, "unreviewed.txt"), "utf8"), "the old fleet's uncommitted work\n",
      "the old fleet's unreviewed work was destroyed to make room");

    // The operator's checkout is untouched.
    assert.equal(gitOut(repo, "symbolic-ref", "--short", "HEAD"), "main");
  });

  test("a worktree whose HEAD is detached is not reused as the stream's", () => {
    const repo = repoWithCommit("fleet-detached-wt-");
    const fleetDir = join(repo, ".stwin", "fleet");
    const wt = ensureStreamWorktree(repo, fleetDir, "fi_X", "alpha");
    gitOut(wt, "checkout", "-q", "--detach");
    const got = ensureStreamWorktree(repo, fleetDir, "fi_X", "alpha");
    assert.equal(gitOut(got, "rev-parse", "--abbrev-ref", "HEAD"), "fleet/fi_X/alpha");
  });

  test("an old worktree that cannot be moved aside is refused loudly, and nothing in it is removed", () => {
    const repo = repoWithCommit("fleet-locked-wt-");
    const fleetDir = join(repo, ".stwin", "fleet");
    const old = ensureStreamWorktree(repo, fleetDir, "fi_OLD", "alpha");
    writeFileSync(join(old, "unreviewed.txt"), "keep\n");
    gitOut(repo, "worktree", "lock", old);   // `git worktree move` refuses a locked worktree
    let err = null, got = null;
    try { got = ensureStreamWorktree(repo, fleetDir, "fi_NEW", "alpha"); } catch (e) { err = e; }
    assert.equal(got, null, `the older fleet's locked worktree was handed to the new fleet: ${got}`);
    assert.equal(err?.name, "GitFailed", `expected a refusal, got ${err?.name}: ${err?.message}`);
    assert.match(err.message, /fleet\/fi_OLD\/alpha.*not fleet\/fi_NEW\/alpha/s, err.message);
    assert.equal(readFileSync(join(old, "unreviewed.txt"), "utf8"), "keep\n", "the refusal destroyed the old work");
    assert.equal(gitOut(old, "rev-parse", "--abbrev-ref", "HEAD"), "fleet/fi_OLD/alpha");
  });

  test("CONTROL: a worktree on this fleet's own stream branch is reused, not recreated", () => {
    const repo = repoWithCommit("fleet-same-wt-");
    const fleetDir = join(repo, ".stwin", "fleet");
    const wt = ensureStreamWorktree(repo, fleetDir, "fi_X", "alpha");
    writeFileSync(join(wt, "work-in-progress.txt"), "keep me\n");
    assert.equal(ensureStreamWorktree(repo, fleetDir, "fi_X", "alpha"), wt);
    assert.equal(readFileSync(join(wt, "work-in-progress.txt"), "utf8"), "keep me\n");
    assert.deepEqual(readdirSync(join(fleetDir, "worktrees")), ["alpha"], "a same-fleet reuse moved something aside");
  });
});
