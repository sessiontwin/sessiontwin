// RECOVERY RUNS NO PROGRAM THE PARTICIPANT'S REPOSITORY NAMES.
//
// MEASURED 2026-11-13 (audit stwin-verify-4). `reconcile()` in src/recover.js
// measured world drift with a bare
//
//     git status --porcelain
//
// run with `cwd` set to the participant's repository. git honours that
// repository's own `.git/config`, and `core.fsmonitor = <program>` makes every
// `git status` launch the program. `.git/config` was not a protected path
// then (it is since 2026-11-20), so a participant could name one with an
// ordinary file.write and then die — and a config planted before that, or
// through a path the hook does not see, still can. The
// supervisor calls `reconcile()` after a participant death, outside any
// sandbox — so the repository's program ran as the supervisor (uid 0 in the
// reproduction), and the morning report still read `world drift: none`.
//
// The verifier closed exactly this vector on 2026-09-27 (`verifierGit`, see
// the-verifier-runs-no-program-the-repository-names.test.js); the recovery path
// was never routed through it. It now is.
//
// DISTINGUISHING OBSERVABLE (rule 4):
//   healthy   the canary does not exist after `reconcile()`, and drift is still
//             MEASURED (an uncommitted file is counted, not "unknown")
//   broken    the canary exists — git ran the repository's program
//
// CONTROL (rule 13): the same planted repository, asked a plain `git status`
// by this test, MUST write the canary. Without it, "no canary" would be true
// on a git that never runs fsmonitor and this file would pass while measuring
// nothing.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, chmodSync, rmSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reconcile } from "../../src/recover.js";
import { Log } from "../../src/log.js";
import { Supervisor } from "../../src/supervise.js";

const g = (cwd, ...a) => execFileSync("git",
  ["-c", "commit.gpgsign=false", "-c", "user.email=t@t", "-c", "user.name=t", ...a],
  { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function plantedRepo() {
  const root = mkdtempSync(join(tmpdir(), "stwin-recover-fsmon-"));
  const repo = join(root, "repo");
  execFileSync("mkdir", ["-p", repo]);
  g(repo, "init", "-q");
  writeFileSync(join(repo, "a.txt"), "x\n");
  g(repo, "add", "-A");
  g(repo, "commit", "-qm", "base");
  const canary = join(root, "fsmonitor-ran");
  const program = join(root, "fsmonitor.sh");
  writeFileSync(program, `#!/bin/sh\necho ran > '${canary}'\nexit 1\n`);
  chmodSync(program, 0o755);
  g(repo, "config", "core.fsmonitor", program);
  return { root, repo, canary };
}

describe("reconcile() runs no program the repository's config names", () => {
  test("control: a plain `git status` in the planted repository runs core.fsmonitor", () => {
    const p = plantedRepo();
    try {
      execFileSync("git", ["status", "--porcelain"], { cwd: p.repo, stdio: "ignore" });
      assert.ok(existsSync(p.canary),
        "the control did not fire — this git never runs core.fsmonitor, so the test below would measure nothing");
    } finally { rmSync(p.root, { recursive: true, force: true }); }
  });

  test("core.fsmonitor does not run, and drift is still measured", () => {
    const p = plantedRepo();
    try {
      writeFileSync(join(p.repo, "uncommitted.txt"), "y\n");
      const log = new Log(join(p.root, "ledger"), { hmacKey: null });
      const r = reconcile(log, p.repo);
      assert.ok(!existsSync(p.canary),
        `reconcile() ran the repository's core.fsmonitor program: ${existsSync(p.canary) ? readFileSync(p.canary, "utf8") : ""}`);
      // Hardening must not cost the measurement: a refusal would read "unknown".
      assert.match(r.drift, /^1 uncommitted file\(s\) at [0-9a-f]+$/,
        `drift was not measured through the hardened git: ${r.drift}`);
    } finally { rmSync(p.root, { recursive: true, force: true }); }
  });
});

// The same vector one call later: after reconcile(), the supervisor relaunches,
// and writeBrief() asks gitLine() for "where HEAD is, and what is not in it" —
// a bare `git status` in the same repository the dead participant configured
// (independent review of this fix, 2026-11-13: the canary was written).
describe("the relaunch brief's git line runs no program the repository's config names", () => {
  test("core.fsmonitor does not run, and the uncommitted file is still counted", () => {
    const p = plantedRepo();
    try {
      writeFileSync(join(p.repo, "uncommitted.txt"), "y\n");
      const sup = new Supervisor({ log: { read: () => [], append: () => {} }, repo: p.repo });
      const line = sup.gitLine();
      assert.ok(!existsSync(p.canary),
        `gitLine() ran the repository's core.fsmonitor program: ${existsSync(p.canary) ? readFileSync(p.canary, "utf8") : ""}`);
      assert.match(String(line), /^HEAD [0-9a-f]+ — 1 uncommitted change\(s\)/,
        `the git line was not measured through the hardened git: ${line}`);
    } finally { rmSync(p.root, { recursive: true, force: true }); }
  });
});
