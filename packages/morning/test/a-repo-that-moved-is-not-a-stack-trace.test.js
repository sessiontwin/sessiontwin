/**
 * A REPO THAT MOVED IS A SENTENCE, NOT A NODE-INTERNAL STACK TRACE.
 *
 * Measured on this machine: a repository directory removed out from under a
 * running shell — `git worktree remove`, a mission archived with `rm -rf`, a
 * founder renaming a project folder in Finder with a terminal still sitting
 * inside it — leaves that shell's process with a current directory that no
 * longer resolves. `process.cwd()` then THROWS:
 *
 *   Error: ENOENT: no such file or directory, uv_cwd
 *       at process.wrappedCwd [as cwd] (node:internal/bootstrap/...)
 *
 * Every command below used to compute its repo as `flag("repo",
 * process.cwd())` — a plain function call, so `process.cwd()` was evaluated
 * EVERY time, even when `--repo <path>` was given explicitly and the shell's
 * own directory was never going to be read. `morning doctor` (no `--repo`
 * flag at all, calling `doctorAll()` and relying on ITS OWN default
 * parameter, the same eager `process.cwd()`) crashed the same way — at
 * exactly the command a founder runs BECAUSE something is wrong, with a raw
 * Node-internal trace instead of the sentence the whole file promises.
 *
 * `assessWatchTarget`'s git-runnable probe had the same shape one call deeper:
 * it asked `git --version` of `process.cwd()` — a directory with nothing to
 * do with the worker's target — instead of the target directory this
 * function had already proven exists.
 *
 * This file proves both are now a sentence: no `uv_cwd`, no `node:internal`,
 * no bare `Error:` line — an exit code and a fix a founder can act on. The
 * CONTROL proves the ordinary path (a real, live current directory) is
 * unchanged in every case.
 */
import { it, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { NODE_CHECK } from "../lib/doctor.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING_BIN = join(HERE, "..", "bin", "morning.js");

const dirs = [];
function tmp(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
after(() => {
  for (const d of dirs) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

/* A fake `claude`, first on PATH. `doctor`'s executor-start probe runs `claude
 * auth status`, and the real CLI reads the founder's own Claude credential out of
 * the login keychain whatever HOME says — loop round 4 measured this file doing
 * it. Signed out, the way a fresh machine is. */
const FAKE_CLAUDE_DIR = (() => {
  const d = tmp("fake-claude-");
  writeFileSync(join(d, "claude"), `#!/bin/sh
[ "$1" = "--version" ] && { echo "0.0.0 (fake claude)"; exit 0; }
[ "$1" = "auth" ] && { echo '{"loggedIn":false}'; exit 1; }
exit 1
`, { mode: 0o755 });
  return d;
})();

/**
 * Reproduce the exact failure mode: a shell whose current directory is
 * removed AFTER it has already been entered, then `morning` run from inside
 * it — never from a `cwd:` spawn option, which would just fail to spawn at
 * all and prove nothing about `process.cwd()`.
 */
function runFromADeletedDirectory(morningArgs, { home } = {}) {
  const stale = tmp("stale-cwd-");
  const script = `cd ${JSON.stringify(stale)} && rm -rf ${JSON.stringify(stale)} && `
    + `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(MORNING_BIN)} ${morningArgs.map((a) => JSON.stringify(a)).join(" ")}`;
  return spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${FAKE_CLAUDE_DIR}:${process.env.PATH}`,
      HOME: home || tmp("stale-cwd-home-"),
      MORNING_CREDENTIAL_STORE: "file",
      MORNING_DOCTOR_NO_NETWORK: "1",
      NO_COLOR: "1",
    },
  });
}

const STACK_TRACE_MARKERS = [/uv_cwd/, /node:internal/, /process\.wrappedCwd/, /^Error: ENOENT/m];

function assertNoStackTrace(stderr, label) {
  for (const marker of STACK_TRACE_MARKERS) {
    assert.doesNotMatch(
      stderr,
      marker,
      `${label}: stderr still carries a raw Node stack trace (${marker}) — this is not a sentence a founder can act on:\n${stderr}`,
    );
  }
}

describe("`morning doctor` run from a directory that no longer exists", () => {
  it("says so, and how to recover — never a raw ENOENT stack trace", () => {
    const r = runFromADeletedDirectory(["doctor"]);
    assertNoStackTrace(r.stderr, "morning doctor");
    assert.equal(r.status, 1, `expected a clean refusal (exit 1), got ${r.status}\nstderr: ${r.stderr}`);
    assert.match(r.stderr, /current directory no longer exists/);
    assert.match(r.stderr, /--repo <path>/, "the way out must be said, not just the problem");
  });

  it("CONTROL: from a live directory, doctor still runs its checks", () => {
    const home = tmp("doctor-live-home-");
    const repo = tmp("doctor-live-repo-");
    const r = spawnSync(process.execPath, [MORNING_BIN, "doctor"], {
      cwd: repo,
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        PATH: `${FAKE_CLAUDE_DIR}:${process.env.PATH}`,
        HOME: home,
        MORNING_CREDENTIAL_STORE: "file",
        MORNING_DOCTOR_NO_NETWORK: "1",
        NO_COLOR: "1",
      },
    });
    assertNoStackTrace(r.stderr, "morning doctor (control)");
    assert.ok(r.stdout.includes(NODE_CHECK), `doctor did not even reach its first check (${NODE_CHECK}):\n${r.stdout}`);
    assert.doesNotMatch(r.stdout, /current directory no longer exists/);
  });
});

describe("`--repo <path>` is honoured without ever reading a dead cwd", () => {
  it("`morning doctor --repo <valid path>` completes fully from a deleted shell", () => {
    const target = tmp("doctor-target-");
    const r = runFromADeletedDirectory(["doctor", "--repo", target]);
    assertNoStackTrace(r.stderr, "morning doctor --repo");
    // It must reach real checks — not die early on the cwd it was never asked for.
    assert.ok(r.stdout.includes(NODE_CHECK), r.stdout);
    assert.match(r.stdout, /git/);
    assert.doesNotMatch(r.stdout + r.stderr, /current directory no longer exists/);
  });
});

describe("assessWatchTarget's git-runnable probe reads the target directory, not the caller's cwd", () => {
  const originalCwd = process.cwd();
  after(() => {
    try { process.chdir(originalCwd); } catch { /* best effort restore */ }
  });

  it("still answers correctly when the calling process's own cwd has been deleted", async () => {
    const { assessWatchTarget } = await import("../lib/watch.js?t=repo-moved-1");
    // A plain, non-git directory: this is the branch that actually reads
    // `gitRunnable` (see lib/watch.js — the finding is only pushed when the
    // target is not inside a working tree).
    const notGit = tmp("not-a-git-repo-");
    const stale = tmp("stale-process-cwd-");
    process.chdir(stale);
    rmSync(stale, { recursive: true, force: true });
    assert.equal(existsSync(stale), false, "HARNESS: the stale directory must actually be gone");

    let result;
    let thrown = null;
    try {
      result = assessWatchTarget(notGit, { tmpRoots: [], probeGit: true });
    } catch (e) {
      thrown = e;
    } finally {
      // Restore the real cwd BEFORE asserting, so a regression here (an
      // uncaught throw) can never leave the rest of this suite running with a
      // dead process.cwd() of its own.
      process.chdir(originalCwd);
    }
    assert.equal(
      thrown,
      null,
      `assessWatchTarget must not crash just because the CALLING process's cwd is gone: ${thrown?.message}`,
    );

    const gitFinding = result.findings.find((f) => f.id === "git");
    assert.ok(gitFinding, "expected a git finding for a non-git directory");
    // `state: "fail"` (not "unknown") is only reached when `gitRunnable` came
    // back true — i.e. git was actually run, successfully, against the real
    // target directory rather than the dead cwd.
    assert.equal(gitFinding.state, "fail");
    assert.match(gitFinding.detail, /is not inside a git working tree/);
  });

  it("CONTROL: with a live cwd, the same directory produces the same finding", async () => {
    const { assessWatchTarget } = await import("../lib/watch.js?t=repo-moved-2");
    const notGit = tmp("not-a-git-repo-control-");
    const result = assessWatchTarget(notGit, { tmpRoots: [], probeGit: true });
    const gitFinding = result.findings.find((f) => f.id === "git");
    assert.ok(gitFinding);
    assert.equal(gitFinding.state, "fail");
    assert.match(gitFinding.detail, /is not inside a git working tree/);
  });
});
