// Measured 2026-08-14: the live D1 watch repo is a linked worktree. Cursor's
// workspace jail is the worktree root; git metadata lives in the main
// checkout's `.git`. `git add` then cannot create index.lock. This file
// names that directory so `launch()` can pass `--add-dir` — and refuses to
// name a directory that is already inside the workspace.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { scratch } from "../helpers/scratch.js";
import { gitMetadataOutsideWorkspace } from "../../src/participant.js";

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "stwin-test",
  GIT_AUTHOR_EMAIL: "stwin-test@example.invalid",
  GIT_COMMITTER_NAME: "stwin-test",
  GIT_COMMITTER_EMAIL: "stwin-test@example.invalid",
};

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

describe("git metadata outside the workspace is named for --add-dir", () => {
  test("a normal clone names nothing — .git is already inside", () => {
    const repo = scratch("stwin-gitdir-inside-");
    git(repo, ["init"]);
    writeFileSync(join(repo, "README"), "x\n");
    git(repo, ["add", "README"]);
    git(repo, ["commit", "-m", "init"]);
    assert.deepEqual(gitMetadataOutsideWorkspace(repo), []);
  });

  test("a linked worktree names the main checkout, not its .git and not the parent of that checkout", () => {
    const root = scratch("stwin-gitdir-outside-");
    const main = join(root, "main");
    const wt = join(root, "wt");
    mkdirSync(main);
    git(main, ["init"]);
    writeFileSync(join(main, "README"), "x\n");
    git(main, ["add", "README"]);
    git(main, ["commit", "-m", "init"]);
    git(main, ["worktree", "add", wt, "HEAD"]);

    const named = gitMetadataOutsideWorkspace(wt);
    assert.equal(named.length, 1, `expected one outside dir, got ${JSON.stringify(named)}`);
    assert.equal(named[0], realpathSync(main));
    assert.equal(named[0].endsWith("/.git"), false,
      "Cursor cannot --trust a .git directory (mi_MSTAAIMF)");
    assert.notEqual(named[0], realpathSync(root),
      "must not widen the jail to the directory above the main checkout");
  });

  test("a missing repo names nothing rather than throwing", () => {
    assert.deepEqual(gitMetadataOutsideWorkspace("/tmp/stwin-no-such-repo-dir"), []);
    assert.deepEqual(gitMetadataOutsideWorkspace(""), []);
  });
});
