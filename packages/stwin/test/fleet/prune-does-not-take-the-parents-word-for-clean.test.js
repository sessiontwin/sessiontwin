// `stwin fleet prune --yes` deleted uncommitted files without `--force`.
//
// prune decided "clean" with `git -C <worktrees>/<name> status --porcelain`.
// A directory there with no `.git` of its own is answered for by the PARENT
// repository, where `.stwin/` is ignored, so the parent said "clean", the row
// even printed the parent's branch (`alpha  main · clean`), and `--yes` removed
// the directory. The guard beside it — "a worktree git cannot read is NOT
// assumed clean" — was written for exactly this and never fired, because git
// did read something: the wrong repository.
//
// MEASURED before the fix (audit stwin-cli-fleet-hooks-3): `alpha  main  ·
// clean`, `✓ removed 1 stream worktree(s)`, notes.txt deleted.
//
// The distinguishing observable: whether notes.txt exists after
// `stwin fleet prune --yes`. Healthy: kept, and the row says the directory is
// not a worktree. Broken: deleted. The CLI's own exit status is asserted first,
// so "the CLI never ran" cannot pass as "the file was kept".

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { ensureStreamWorktree } from "../../src/fleet/worktree.js";
import { scratch } from "../helpers/scratch.js";
import { must } from "../helpers/spawn.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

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

const prune = (repo, ...args) => must(process.execPath, [CLI, "fleet", "prune", ...args],
  { cwd: repo, env: { ...process.env, STWIN_REPO: repo, NO_COLOR: "1" } },
  { what: `stwin fleet prune ${args.join(" ")}` });

describe("stwin fleet prune does not take the parent repository's word for 'clean'", () => {
  test("a .git-less directory holding files is held, not removed, without --force", () => {
    const repo = repoWithCommit("prune-walkup-");
    const stray = join(repo, ".stwin", "fleet", "worktrees", "alpha");
    mkdirSync(stray, { recursive: true });
    writeFileSync(join(stray, "notes.txt"), "unsaved work\n");

    // harness: the parent really does report clean, which is the trap.
    const st = spawnSync("git", ["status", "--porcelain"], { cwd: stray, encoding: "utf8" });
    assert.equal(st.status, 0, `harness failure: ${st.stderr}`);
    assert.equal(st.stdout.trim(), "", "harness failure: the parent is not clean, so this would not test the walk-up");

    const r = prune(repo, "--yes");
    const out = r.stdout + r.stderr;

    assert.equal(existsSync(join(stray, "notes.txt")), true,
      `prune --yes without --force deleted uncommitted files the PARENT called clean:\n${out}`);
    assert.doesNotMatch(out, /alpha\s+main\s+·\s+clean/,
      "the row must not show the parent's branch and the parent's 'clean' for this directory");
    assert.match(out, /alpha\s+\?\s+·\s+not a worktree of its own/);
    assert.match(out, /Nothing removed/);
  });

  test("a real, clean stream worktree is still removed — the guard is not 'hold everything'", () => {
    const repo = repoWithCommit("prune-clean-");
    const fleetDir = join(repo, ".stwin", "fleet");
    const wt = ensureStreamWorktree(repo, fleetDir, "fi_X", "alpha");

    const r = prune(repo, "--yes");
    const out = r.stdout + r.stderr;
    assert.match(out, /alpha\s+fleet\/fi_X\/alpha\s+·\s+clean/, out);
    assert.equal(existsSync(wt), false, `a clean stream worktree must be pruned:\n${out}`);
    assert.match(out, /removed 1 stream worktree/);
  });

  test("prune's git runs no fsmonitor program the repository names", () => {
    /* The worktree was written by a participant; prune asks it questions with
     * the verifier's hardened git, not a bare `git status`, which runs the
     * program `core.fsmonitor` names. Observable: a marker file that program
     * writes. The control below proves bare git DOES run it here, so a marker
     * that stays absent means prune did not, not that the trap was inert. */
    const repo = repoWithCommit("prune-fsmonitor-");
    const fleetDir = join(repo, ".stwin", "fleet");
    const wt = ensureStreamWorktree(repo, fleetDir, "fi_X", "alpha");
    const marker = join(dirname(repo), "fsmonitor-ran");
    const prog = join(dirname(repo), "fsmonitor.sh");
    writeFileSync(prog, `#!/bin/sh\necho ran >> '${marker}'\nexit 1\n`, { mode: 0o755 });
    must("git", ["config", "core.fsmonitor", prog], { cwd: repo });

    must("git", ["status", "--porcelain"], { cwd: wt });
    assert.equal(existsSync(marker), true, "harness failure: bare git status did not run core.fsmonitor here");
    rmSync(marker, { force: true });

    prune(repo);
    assert.equal(existsSync(marker), false, "stwin fleet prune ran the repository's fsmonitor program");
  });

  test("a real stream worktree with an uncommitted file is held", () => {
    const repo = repoWithCommit("prune-dirty-");
    const fleetDir = join(repo, ".stwin", "fleet");
    const wt = ensureStreamWorktree(repo, fleetDir, "fi_X", "alpha");
    writeFileSync(join(wt, "draft.txt"), "not committed\n");

    const r = prune(repo, "--yes");
    const out = r.stdout + r.stderr;
    assert.match(out, /1 uncommitted change/, out);
    assert.equal(existsSync(join(wt, "draft.txt")), true);
  });
});
