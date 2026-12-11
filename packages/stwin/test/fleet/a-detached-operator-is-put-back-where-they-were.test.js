/**
 * A FLEET RUN PUTS THE OPERATOR BACK WHERE THEY WERE — INCLUDING A DETACHED HEAD.
 *
 * `fleetRun` recorded where to restore with `git rev-parse --abbrev-ref HEAD`
 * inside a `try {} catch { /* detached ok *\/ }`. That call does not throw on a
 * detached HEAD; it prints the literal `HEAD`. So the restore in the `finally`
 * was `git checkout HEAD` — a successful no-op — after promotion had checked out
 * `fleet/<id>/integration`, and the operator was left on the fleet's branch,
 * where their next commit landed. (Audit stwin-cli-fleet-hooks-7; reproduced
 * end to end with `stwin fleet run`.)
 *
 * The distinguishing observable: after `stwin fleet run`, whether HEAD is still
 * detached at the commit it started on (healthy) or is the symbolic ref
 * `fleet/<id>/integration` (broken). The branch case is the positive control:
 * an operator on `main` must still end on `main`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { scratch } from "../helpers/scratch.js";
import { must } from "../helpers/spawn.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

function scaffold(prefix) {
  const root = scratch(prefix);
  const repo = join(root, "repo");
  const keys = join(root, "keys");
  mkdirSync(repo); mkdirSync(keys);
  const g = (...a) => must("git", a, { cwd: repo });
  g("init", "-q", "-b", "main");
  g("config", "user.email", "f@t.dev");
  g("config", "user.name", "fleet");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "readme.txt"), "fleet\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  const streams = join(root, "streams.json");
  writeFileSync(streams, JSON.stringify({
    parent: { goal: "restore proof", done_when: "test -f readme.txt" },   // monorepo: `true` is no check by construction (INCONCLUSIVE, exit 7)
    streams: [{
      id: "alpha", goal: "create alpha.txt", path_prefix: "alpha.txt", done_when: "test -f alpha.txt",
      worker: { file: "alpha.txt", content: "alpha\n", message: "fleet stream alpha" },
    }],
  }));
  const cleanup = () => {
    // Worktrees are registered in the repo's .git; scratch() removes the files.
    const wtRoot = join(repo, ".stwin", "fleet", "worktrees");
    if (existsSync(wtRoot)) {
      for (const n of readdirSync(wtRoot)) {
        spawnSync("git", ["worktree", "remove", "--force", join(wtRoot, n)], { cwd: repo, stdio: "ignore" });
      }
    }
  };
  return { repo, keys, streams, cleanup };
}

function stwin(args, repo, keys) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      NO_COLOR: "1",
      STWIN_REPO: repo,
      STWIN_KEY_HOME: keys,
      STWIN_FORCE_SCRIPT: "1",
      STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
      STWIN_PARTICIPANT_SAME_UID: "1",
    },
  });
}

const head = (repo) => must("git", ["rev-parse", "HEAD"], { cwd: repo }).stdout.trim();
const symbolic = (repo) => {
  const r = spawnSync("git", ["symbolic-ref", "-q", "--short", "HEAD"], { cwd: repo, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
};

function runFleet(repo, keys, streams) {
  const init = stwin(["fleet", "init", "--streams-file", streams], repo, keys);
  assert.equal(init.status, 0, `HARNESS: fleet init failed\n${init.stdout}${init.stderr}`);
  const run = stwin(["fleet", "run"], repo, keys);
  const said = run.stdout + run.stderr;
  // The defect needs a promotion to have checked out the integration branch.
  assert.match(said, /1\/1 streams verified/, `HARNESS: the stream did not verify, so nothing was promoted\n${said}`);
  assert.equal(run.status, 0, `HARNESS: fleet run exited ${run.status}\n${said}`);
  return said;
}

describe("stwin fleet run restores the operator's checkout", () => {
  it("a detached HEAD is left detached, at the commit it started on", { timeout: 240000 }, () => {
    const { repo, keys, streams, cleanup } = scaffold("fleet-detached-");
    try {
      must("git", ["checkout", "-q", "--detach"], { cwd: repo });
      const before = head(repo);
      assert.equal(symbolic(repo), null, "HARNESS: HEAD is not detached");

      const said = runFleet(repo, keys, streams);

      assert.equal(symbolic(repo), null,
        `the operator started detached and was left on branch ${symbolic(repo)}\n${said}`);
      assert.equal(head(repo), before, "the operator's HEAD moved to a different commit");
    } finally {
      cleanup();
    }
  });

  it("an operator on a branch is put back on that branch (control)", { timeout: 240000 }, () => {
    const { repo, keys, streams, cleanup } = scaffold("fleet-onbranch-");
    try {
      runFleet(repo, keys, streams);
      assert.equal(symbolic(repo), "main");
    } finally {
      cleanup();
    }
  });
});
