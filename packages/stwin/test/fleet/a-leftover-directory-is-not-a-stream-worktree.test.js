// A directory under `.stwin/fleet/worktrees/` is not a worktree because git
// answers inside it.
//
// `ensureStreamWorktree` reused an existing directory when
// `git rev-parse --is-inside-work-tree` succeeded there. That directory lives
// INSIDE the parent repository, so when it has no `.git` of its own git walks up
// and answers for the parent: the check passes, the function returns the
// directory, the stream branch is never created, and every later git operation
// of the stream — `stwin start`'s baseRev, the participant's commits — acts on
// the operator's own checkout and branch. The state is production-reachable: a
// `git worktree remove --force` that fails half way (participant-owned files
// under the isolated-uid posture) leaves exactly such a directory behind.
//
// MEASURED before the fix (audit stwin-cli-fleet-hooks-2): from the returned
// directory, `--show-toplevel` was the parent repository, HEAD was `main`, and
// `refs/heads/fleet/fi_X/alpha` did not exist.
//
// The distinguishing observable: the toplevel git reports from the directory
// ensureStreamWorktree hands back. Healthy: the directory itself, on
// `fleet/<id>/<key>`. Broken: the parent repository, on the operator's branch.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { ensureStreamWorktree, isOwnWorktree } from "../../src/fleet/worktree.js";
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

describe("ensureStreamWorktree does not take the parent's answer for a stream's", () => {
  test("a leftover directory with files and no .git is not returned as the stream's worktree", () => {
    const repo = repoWithCommit("fleet-leftover-");
    const fleetDir = join(repo, ".stwin", "fleet");
    const wt = join(fleetDir, "worktrees", "alpha");
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(wt, "leftover.txt"), "a participant's file\n");

    // harness: the precondition the defect needs really holds — git, asked
    // from inside the leftover, answers for the parent.
    assert.equal(realpathSync(gitOut(wt, "rev-parse", "--show-toplevel")), realpathSync(repo),
      "harness failure: the leftover directory does not walk up to the parent");

    let returned = null, err = null;
    try { returned = ensureStreamWorktree(repo, fleetDir, "fi_X", "alpha"); } catch (e) { err = e; }

    if (returned !== null) {
      // Whatever it returned must be a checkout of its own on the stream branch.
      assert.equal(realpathSync(gitOut(returned, "rev-parse", "--show-toplevel")), realpathSync(returned),
        "ensureStreamWorktree returned a directory whose git is the PARENT repository — " +
        "every git operation of the stream would act on the operator's checkout");
      assert.equal(gitOut(returned, "rev-parse", "--abbrev-ref", "HEAD"), "fleet/fi_X/alpha");
    } else {
      // A refusal is the other acceptable outcome; it must be git's, not a crash.
      assert.equal(err.name, "GitFailed", `expected git to refuse, got ${err.name}: ${err.message}`);
    }

    // Either way, the operator's checkout and the leftover's contents are untouched.
    assert.equal(gitOut(repo, "symbolic-ref", "--short", "HEAD"), "main");
    assert.equal(readFileSync(join(wt, "leftover.txt"), "utf8"), "a participant's file\n",
      "the leftover's contents must not be destroyed to make room");
  });

  test("an empty leftover directory becomes a real worktree on the stream branch", () => {
    // POSITIVE: the guard is not "refuse every existing directory".
    const repo = repoWithCommit("fleet-leftover-empty-");
    const fleetDir = join(repo, ".stwin", "fleet");
    const wt = join(fleetDir, "worktrees", "alpha");
    mkdirSync(wt, { recursive: true });

    const got = ensureStreamWorktree(repo, fleetDir, "fi_X", "alpha");
    assert.equal(realpathSync(gitOut(got, "rev-parse", "--show-toplevel")), realpathSync(got));
    assert.equal(gitOut(got, "rev-parse", "--abbrev-ref", "HEAD"), "fleet/fi_X/alpha");
    assert.equal(existsSync(join(got, "readme.txt")), true);
  });

  test("a real stream worktree is still reused, not recreated", () => {
    // POSITIVE: the reuse path the fix narrows must still be taken.
    const repo = repoWithCommit("fleet-reuse-");
    const fleetDir = join(repo, ".stwin", "fleet");
    const wt = ensureStreamWorktree(repo, fleetDir, "fi_X", "alpha");
    writeFileSync(join(wt, "work-in-progress.txt"), "keep me\n");

    assert.equal(ensureStreamWorktree(repo, fleetDir, "fi_X", "alpha"), wt);
    assert.equal(readFileSync(join(wt, "work-in-progress.txt"), "utf8"), "keep me\n",
      "reusing a worktree must not recreate it");
  });
});

describe("isOwnWorktree", () => {
  test("is true for a worktree of the repository and false for a directory git walks up from", () => {
    const repo = repoWithCommit("fleet-own-");
    const fleetDir = join(repo, ".stwin", "fleet");
    const wt = ensureStreamWorktree(repo, fleetDir, "fi_X", "alpha");
    const stray = join(fleetDir, "worktrees", "beta");
    mkdirSync(stray, { recursive: true });

    assert.equal(isOwnWorktree(repo, wt), true);
    assert.equal(isOwnWorktree(repo, stray), false);
    assert.equal(isOwnWorktree(repo, join(fleetDir, "worktrees", "missing")), false,
      "a directory git cannot answer for is not a worktree — never an exception");
  });

  test("is false for a checkout of a DIFFERENT repository", () => {
    const repo = repoWithCommit("fleet-own-a-");
    const other = repoWithCommit("fleet-own-b-");
    assert.equal(isOwnWorktree(repo, other), false);
  });
});
