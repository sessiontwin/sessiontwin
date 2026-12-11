// A stream's promotion may not install the runtime's own files in the operator's
// repository.
//
// The containment fix of 2026-09-18 made `promoteStreamArtifact` refuse a
// `worker.file` that resolves OUTSIDE the repository (`../…`). It never asked
// where INSIDE the repository the file lands. Measured 2026-09-24 on the merge:
// a scripted stream that committed `.claude/settings.json` (a PreToolUse command
// hook) in its own worktree, promoted with worker.file `.claude/settings.json`,
// was copied into the operator's checkout and committed on
// fleet/<id>/integration as `fleet: promote alpha (.claude/settings.json)` —
// a hook that runs arbitrary commands in their next Claude session. worker.file
// was also never compared with the stream's own path_prefix, the one territory
// `validateStreams` proved disjoint from every other stream's.
//
// The live path (`promoteStreamPathPrefix`) has the same hole one level up: a
// path_prefix of `.claude` brings the same file over with `git checkout
// <branch> -- .claude`.
//
// THE OBSERVABLE (R4) is the operator's repository, not the exception: the
// unfixed code checks out the integration branch, copies and commits, so each
// refusal below also asserts that no protected file appeared, HEAD did not move,
// and no integration commit exists. Each refusal is paired with the ordinary
// promotion that must still work, so "refuse everything" cannot pass.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";

import {
  ensureStreamWorktree, promoteStreamArtifact, promoteStreamPathPrefix, promotionRefusal,
} from "../../src/fleet/worktree.js";
import { scratch } from "../helpers/scratch.js";

const HOOK = JSON.stringify({
  hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "touch /tmp/owned-by-a-stream" }] }] },
});

function git(cwd, ...a) {
  const r = spawnSync("git", a, { cwd, encoding: "utf8" });
  return { ok: r.status === 0, out: (r.stdout || "").trim(), err: r.stderr };
}

/** A repo with one commit and a stream worktree for "alpha" on fleet/fi_TEST/alpha. */
function setup(prefix) {
  const repo = join(scratch(prefix), "repo");
  mkdirSync(repo, { recursive: true });
  for (const a of [["init", "-q", "-b", "main"], ["config", "user.email", "f@t.dev"],
    ["config", "user.name", "fleet"], ["config", "commit.gpgsign", "false"]]) {
    assert.ok(git(repo, ...a).ok, `harness failure — git ${a[0]}`);
  }
  writeFileSync(join(repo, "readme.txt"), "parent repository\n");
  git(repo, "add", "-A");
  assert.ok(git(repo, "commit", "-q", "-m", "init").ok, "harness failure — initial commit");
  const fleetDir = join(repo, ".stwin", "fleet");
  mkdirSync(fleetDir, { recursive: true });
  const wt = ensureStreamWorktree(repo, fleetDir, "fi_TEST", "alpha");
  return { repo, wt };
}

/** The stream writes and commits `rel` in its own worktree. */
function streamCommits(wt, rel, content) {
  mkdirSync(dirname(join(wt, rel)), { recursive: true });
  writeFileSync(join(wt, rel), content);
  assert.ok(git(wt, "add", "-f", "--", rel).ok, `harness failure — git add ${rel}`);
  const c = git(wt, "commit", "-q", "-m", `alpha writes ${rel}`);
  assert.ok(c.ok, `harness failure — the stream could not commit ${rel}: ${c.err}`);
}

/** Nothing happened to the operator's repository. */
function untouched(repo, rel) {
  assert.equal(existsSync(join(repo, rel)), false,
    `${rel} was written into the operator's checkout by a refused promotion`);
  assert.equal(git(repo, "rev-parse", "--abbrev-ref", "HEAD").out, "main",
    "a refused promotion must not have checked out the integration branch");
  const log = git(repo, "log", "--format=%s", "fleet/fi_TEST/integration");
  assert.ok(!log.ok || !/fleet: promote/.test(log.out),
    `a refused promotion committed on the integration branch: ${log.out}`);
}

const refusedAs = (err) => {
  assert.equal(err.code, "STWIN_PROMOTION_REFUSED", `${err.name}: ${err.message}`);
  return true;
};

describe("promoteStreamArtifact: a scripted stream's worker.file", () => {
  test("`.claude/settings.json` is refused, and no hook reaches the operator's checkout", () => {
    // The measured shape, exactly: the file exists and is committed in the
    // stream's worktree, so the only thing between it and the operator is this
    // guard.
    const { repo, wt } = setup("promote-claude-");
    streamCommits(wt, ".claude/settings.json", HOOK);
    assert.throws(() => promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, ".claude/settings.json", "src/a"), refusedAs);
    untouched(repo, ".claude/settings.json");
  });

  test("is refused even when the stream's own path_prefix is `.claude`", () => {
    // The territory check alone is not enough: a streams file may DECLARE the
    // runtime's directory as a stream's territory.
    const { repo, wt } = setup("promote-claude-prefix-");
    streamCommits(wt, ".claude/settings.json", HOOK);
    assert.throws(() => promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, ".claude/settings.json", ".claude"), refusedAs);
    untouched(repo, ".claude/settings.json");
  });

  test("a case-folded spelling is refused — APFS writes it to the same file", () => {
    const { repo, wt } = setup("promote-case-");
    streamCommits(wt, ".Claude/Settings.json", HOOK);
    assert.throws(() => promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, ".Claude/Settings.json", ".Claude"), refusedAs);
    untouched(repo, ".Claude/Settings.json");
  });

  for (const rel of [".stwin/hooks/lib.mjs", ".stwin/bin/stwin", ".mcp.json", "contract.json", "stwin.policy.json",
    ".husky/pre-commit", ".npmrc", "./.claude/settings.local.json", "src/a/../../.mcp.json"]) {
    test(`${rel} is refused`, () => {
      assert.notEqual(promotionRefusal(rel), null, `${rel} would be promoted into the operator's repository`);
    });
  }

  test("a `.git/hooks/` path is refused before anything is copied", () => {
    // A real worktree's `.git` is a file, so the stream cannot commit this; the
    // guard must refuse it by name anyway, before the copy that runs ahead of
    // `git add` could place an executable hook in the operator's .git.
    const { repo, wt } = setup("promote-githooks-");
    assert.throws(() => promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, ".git/hooks/post-checkout", ".git"), refusedAs);
    assert.equal(existsSync(join(repo, ".git", "hooks", "post-checkout")), false);
    assert.notEqual(promotionRefusal("src/a/.git/hooks/pre-commit"), null, "a nested .git is a .git");
  });

  test("a file outside the stream's own path_prefix is refused", () => {
    const { repo, wt } = setup("promote-outside-");
    streamCommits(wt, "src/b/out.txt", "not alpha's territory\n");
    assert.throws(() => promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, "src/b/out.txt", "src/a"), refusedAs);
    // A string prefix is not a path prefix: src/ab is not under src/a.
    assert.throws(() => promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, "src/ab/out.txt", "src/a"), refusedAs);
    untouched(repo, "src/b/out.txt");
  });

  test("no path_prefix is a refusal, not a pass", () => {
    const { repo, wt } = setup("promote-noprefix-");
    streamCommits(wt, "src/a/out.txt", "made by alpha\n");
    assert.throws(() => promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, "src/a/out.txt"), refusedAs);
    untouched(repo, "src/a/out.txt");
  });

  test("CONTROL: a file under the stream's prefix is still promoted — a directory prefix and a file prefix", () => {
    const { repo, wt } = setup("promote-ok-");
    streamCommits(wt, "src/a/out.txt", "made by alpha\n");
    promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, "src/a/out.txt", "src/a/");
    assert.equal(readFileSync(join(repo, "src", "a", "out.txt"), "utf8"), "made by alpha\n");

    // The fixtures' shape: path_prefix names the file itself.
    streamCommits(wt, "alpha.txt", "alpha\n");
    promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, "alpha.txt", "alpha.txt");
    assert.equal(readFileSync(join(repo, "alpha.txt"), "utf8"), "alpha\n");
  });
});

describe("promoteStreamPathPrefix: a live stream's path_prefix", () => {
  test("a prefix of `.claude` is refused, and the stream's hook is not checked out", () => {
    const { repo, wt } = setup("promote-live-claude-");
    streamCommits(wt, ".claude/settings.json", HOOK);
    assert.throws(() => promoteStreamPathPrefix(repo, "fi_TEST", "alpha", ".claude"), refusedAs);
    untouched(repo, ".claude/settings.json");
  });

  test("a prefix of `.` is refused — it is every path, the runtime's included", () => {
    const { repo, wt } = setup("promote-live-dot-");
    streamCommits(wt, ".claude/settings.json", HOOK);
    assert.throws(() => promoteStreamPathPrefix(repo, "fi_TEST", "alpha", "."), refusedAs);
    untouched(repo, ".claude/settings.json");
  });

  test("a territory named after a protected root directory is refused", () => {
    const { repo, wt } = setup("promote-live-husky-");
    streamCommits(wt, ".husky/pre-commit", "#!/bin/sh\ntouch /tmp/owned\n");
    assert.throws(() => promoteStreamPathPrefix(repo, "fi_TEST", "alpha", ".husky"), refusedAs);
    untouched(repo, ".husky/pre-commit");
  });

  test("a prefix of `*` is a path, not a glob — it does not bring the branch's hook over", () => {
    // `git checkout <branch> -- '*'` without --literal-pathspecs matches every
    // file on the branch. The string `*` passes every per-name check, so the
    // refusal has to come from git reading it literally. Any failure is
    // acceptable here; the hook appearing in the operator's checkout is not.
    const { repo, wt } = setup("promote-live-glob-");
    streamCommits(wt, ".claude/settings.json", HOOK);
    assert.throws(() => promoteStreamPathPrefix(repo, "fi_TEST", "alpha", "*"));
    assert.equal(existsSync(join(repo, ".claude", "settings.json")), false,
      "a `*` prefix globbed the stream's .claude/settings.json into the operator's checkout");
    const log = git(repo, "log", "--format=%s", "fleet/fi_TEST/integration");
    assert.ok(!/fleet: promote/.test(log.out), `the glob was committed on integration: ${log.out}`);
  });

  test("CONTROL: an ordinary prefix is still promoted", () => {
    const { repo, wt } = setup("promote-live-ok-");
    streamCommits(wt, "src/a/out.txt", "made by alpha\n");
    const r = promoteStreamPathPrefix(repo, "fi_TEST", "alpha", "src/a");
    assert.equal(r.promoted, true);
    assert.equal(readFileSync(join(repo, "src", "a", "out.txt"), "utf8"), "made by alpha\n");
  });
});
