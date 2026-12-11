// A promotion may not write through a symlink to a file outside the repository.
//
// The containment guard in `promoteStreamArtifact` asked "does
// join(repo, worker.file) resolve inside the repository" and then wrote with
// `copyFileSync`, which FOLLOWS a symlink at the destination. Two shapes got
// past it, both measured 2026-09-24 by adversarial review on this code:
//
//   (a) A DANGLING symlink at the destination. `realpathSync` fails on it, so
//       `realpathThroughMissing` treated the name as "does not exist yet",
//       climbed to the parent and added the basename back — `<repo>/out.txt`,
//       contained. copyFileSync then followed the link and CREATED the outside
//       file.
//
//   (b) CHECK, THEN CHECKOUT. Both containment checks ran against whatever tree
//       was checked out at that moment; `git checkout fleet/<id>/integration`
//       came after. An integration branch holding `d -> /outside` (a live-mode
//       promotion checks prefix content out verbatim) turned a destination
//       judged against a tree with no `d` into a write through the symlink.
//
// In both, the `git add` after the copy failed — but only after the bytes were
// already outside the repository, which is the one outcome the guard exists to
// stop. THE OBSERVABLE (R4) is therefore the outside file, not the exception:
// each test asserts that nothing appeared outside the repository. The ordinary
// promotion is exercised alongside, so a guard that refuses everything fails.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";

import { ensureStreamWorktree, promoteStreamArtifact } from "../../src/fleet/worktree.js";
import { scratch } from "../helpers/scratch.js";

function git(cwd, ...a) {
  const r = spawnSync("git", a, { cwd, encoding: "utf8" });
  return { ok: r.status === 0, out: (r.stdout || "").trim(), err: r.stderr };
}

function must(cwd, ...a) {
  const r = git(cwd, ...a);
  assert.ok(r.ok, `harness failure — git ${a.join(" ")}: ${r.err}`);
  return r.out;
}

/** A repo with one commit, an `outside` directory beside it, and a worktree for "alpha". */
function setup(prefix, seed) {
  const base = scratch(prefix);
  const repo = join(base, "repo");
  const outside = join(base, "outside");
  mkdirSync(repo, { recursive: true });
  mkdirSync(outside, { recursive: true });
  for (const a of [["init", "-q", "-b", "main"], ["config", "user.email", "f@t.dev"],
    ["config", "user.name", "fleet"], ["config", "commit.gpgsign", "false"]]) must(repo, ...a);
  writeFileSync(join(repo, "readme.txt"), "parent repository\n");
  if (seed) seed(repo, outside);
  must(repo, "add", "-A");
  must(repo, "commit", "-q", "-m", "init");
  const fleetDir = join(repo, ".stwin", "fleet");
  mkdirSync(fleetDir, { recursive: true });
  const wt = ensureStreamWorktree(repo, fleetDir, "fi_TEST", "alpha");
  return { repo, wt, outside };
}

/** The stream writes and commits `rel` as a regular file in its own worktree. */
function streamCommits(wt, rel, content) {
  const p = join(wt, rel);
  spawnSync("rm", ["-f", p]); // replaces an inherited symlink with a real file
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
  must(wt, "add", "-A", "--", rel);
  must(wt, "commit", "-q", "-m", `alpha writes ${rel}`);
}

function nothingOutside(outside) {
  assert.deepEqual(readdirSync(outside), [],
    `a promotion wrote outside the repository: ${readdirSync(outside).join(", ")}`);
}

describe("promoteStreamArtifact never writes through a symlink", () => {
  test("(a) a dangling symlink at the destination is refused, and the outside file is not created", () => {
    const { repo, wt, outside } = setup("promo-dangling-", (r, out) => {
      mkdirSync(join(r, "src", "a"), { recursive: true });
      symlinkSync(join(out, "pwned.txt"), join(r, "src", "a", "out.txt")); // dangling
    });
    streamCommits(wt, "src/a/out.txt", "PAYLOAD\n");

    assert.throws(() => promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, "src/a/out.txt", "src/a"),
      (err) => /STWIN_(WORKTREE_ESCAPE|PROMOTION_REFUSED)/.test(err.code) || assert.fail(`${err.name}: ${err.message}`));
    assert.equal(existsSync(join(outside, "pwned.txt")), false,
      "copyFileSync followed the dangling symlink and created the outside file");
    nothingOutside(outside);
  });

  test("(a') a symlink to an existing outside file is refused, and the outside file is unchanged", () => {
    const { repo, wt, outside } = setup("promo-live-link-", (r, out) => {
      writeFileSync(join(out, "victim.txt"), "ORIGINAL\n");
      mkdirSync(join(r, "src", "a"), { recursive: true });
      symlinkSync(join(out, "victim.txt"), join(r, "src", "a", "out.txt"));
    });
    streamCommits(wt, "src/a/out.txt", "PAYLOAD\n");

    assert.throws(() => promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, "src/a/out.txt", "src/a"));
    assert.equal(readFileSync(join(outside, "victim.txt"), "utf8"), "ORIGINAL\n");
  });

  test("(b) a symlinked directory that exists only on the integration branch is refused", () => {
    const { repo, wt, outside } = setup("promo-checkout-");
    // The integration branch carries `src/a/d -> outside`; main does not.
    must(repo, "branch", "fleet/fi_TEST/integration", "main");
    must(repo, "checkout", "-q", "fleet/fi_TEST/integration");
    mkdirSync(join(repo, "src", "a"), { recursive: true });
    symlinkSync(outside, join(repo, "src", "a", "d"));
    must(repo, "add", "-A", "--", "src/a/d");
    must(repo, "commit", "-q", "-m", "integration holds a symlink");
    must(repo, "checkout", "-q", "main");
    assert.equal(existsSync(join(repo, "src", "a", "d")), false, "harness failure — main must not hold d");

    streamCommits(wt, "src/a/d/x", "PAYLOAD\n");
    const moves = () => must(repo, "rev-list", "--walk-reflogs", "--count", "HEAD");
    const movesBefore = moves();

    assert.throws(() => promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, "src/a/d/x", "src/a"),
      (err) => /STWIN_(WORKTREE_ESCAPE|PROMOTION_REFUSED)/.test(err.code) || assert.fail(`${err.name}: ${err.message}`));
    nothingOutside(outside);
    assert.equal(must(repo, "rev-parse", "--abbrev-ref", "HEAD"), "main",
      "a refused promotion must leave the operator on the branch the user was on");
    // Refused from the branch's tree, BEFORE the checkout: the operator's
    // working tree never held the link at all (the refusal says "Nothing was
    // checked out", and that sentence has to be true).
    assert.equal(moves(), movesBefore, "the integration branch was checked out before the refusal");
  });

  test("a link that appears only at checkout time is refused at the moment of the write", () => {
    // Neither the branch nor the working tree holds the link before the
    // checkout; it appears during it. Only a check made after the checkout,
    // against the tree the write actually lands in, can see it.
    //
    // Until 2026-11-20 a post-checkout hook planted it. The coordinator's git
    // now runs no hook from any scope (gitHardening), so the hook is no longer
    // a way in — and a guard whose only test used that way would have ceased
    // to be tested. What remains is something ELSE writing the tree at that
    // moment (a stream process still running, any same-uid program). The
    // stand-in: a `git` first on PATH that runs the real one and, after a
    // checkout, plants the link — so the at-write check is still the only
    // thing between the write and the outside directory.
    //
    // NOT PINNED (measured 2026-11-20, and true before this change too): with
    // `afterCheckout` forced to null this test still passes, because
    // `assertContained` on the next line refuses the same write as an escape.
    // Two layers refuse it; this test proves one of them does, not which.
    const { repo, wt, outside } = setup("promo-at-write-");
    must(repo, "branch", "fleet/fi_TEST/integration", "main");
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    assert.ok(real, "harness failure: no git on PATH to wrap");
    const shimDir = scratch("promo-at-write-shim-");
    writeFileSync(join(shimDir, "git"),
      `#!/bin/sh\n${JSON.stringify(real)} "$@"; s=$?\n` +
      `case " $* " in *" checkout "*) mkdir -p src/a && ln -sfn '${outside}' src/a/d ;; esac\nexit $s\n`,
      { mode: 0o755 });
    // The old way in, still planted: proves it no longer fires (no link from it).
    const hook = join(repo, ".git", "hooks", "post-checkout");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\ntouch HOOK_RAN\n`, { mode: 0o755 });
    streamCommits(wt, "src/a/d/x", "PAYLOAD\n");

    const PATH = process.env.PATH;
    process.env.PATH = `${shimDir}:${PATH}`;
    try {
      assert.throws(() => promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, "src/a/d/x", "src/a"),
        (err) => /STWIN_(WORKTREE_ESCAPE|PROMOTION_REFUSED)/.test(err.code) || assert.fail(`${err.name}: ${err.message}`));
    } finally { process.env.PATH = PATH; }
    nothingOutside(outside);
    assert.equal(existsSync(join(repo, "HOOK_RAN")), false, "the repository's post-checkout hook ran during a promotion");
  });

  test("an untracked symlinked directory in the working tree is refused", () => {
    const { repo, wt, outside } = setup("promo-untracked-");
    mkdirSync(join(repo, "src", "a"), { recursive: true });
    symlinkSync(outside, join(repo, "src", "a", "d")); // untracked; survives the checkout
    streamCommits(wt, "src/a/d/x", "PAYLOAD\n");

    assert.throws(() => promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, "src/a/d/x", "src/a"));
    nothingOutside(outside);
  });

  // The repository-side containment check is the FIRST layer this shape meets,
  // and until 2026-09-24 no test could tell it had gone: deleting it left every
  // fleet suite green, because the symlink walk further down refuses the same
  // input with a different class. So this test pins WHICH guard refuses — the
  // escape is a WorktreeEscapeError "in the repository", raised before the
  // integration branch is created or checked out — not merely that something
  // does. The stream's own `out/f.txt` is a real file inside its worktree, so
  // the source-side check passes and only the repository-side check can fire.
  test("an ignored symlink to a directory outside the repository is refused as an escape by the repository-side check", () => {
    const { repo, wt, outside } = setup("promo-ignored-");
    streamCommits(wt, "out/f.txt", "PAYLOAD\n");
    // The operator's own ignore rule, added after the stream committed (the
    // exclude file is shared with the stream's worktree): `out` is a local link
    // git never sees.
    writeFileSync(join(repo, ".git", "info", "exclude"), "out\n");
    symlinkSync(outside, join(repo, "out"));
    assert.equal(must(repo, "status", "--porcelain", "--", "out"), "", "harness failure — out must be ignored");
    const branches = () => must(repo, "branch", "--list", "fleet/*");
    const branchesBefore = branches();

    assert.throws(() => promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, "out/f.txt", "out"),
      (err) => (err.code === "STWIN_WORKTREE_ESCAPE" && /in the repository/.test(err.message))
        || assert.fail(`expected the repository-side WorktreeEscapeError, got ${err.name} (${err.code}): ${err.message}`));
    nothingOutside(outside);
    assert.equal(existsSync(join(outside, "f.txt")), false, "the payload landed outside the repository");
    assert.equal(branches(), branchesBefore, "the escape must be refused before the integration branch is created");
    assert.equal(must(repo, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  });

  test("the ordinary promotion still lands, over an existing file and into a new directory", () => {
    const { repo, wt, outside } = setup("promo-ordinary-", (r) => {
      mkdirSync(join(r, "src", "a"), { recursive: true });
      writeFileSync(join(r, "src", "a", "out.txt"), "old\n");
    });
    streamCommits(wt, "src/a/out.txt", "new\n");
    promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, "src/a/out.txt", "src/a");
    assert.equal(readFileSync(join(repo, "src", "a", "out.txt"), "utf8"), "new\n");

    streamCommits(wt, "src/a/deep/er/y.txt", "y\n");
    promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, "src/a/deep/er/y.txt", "src/a");
    assert.equal(readFileSync(join(repo, "src", "a", "deep", "er", "y.txt"), "utf8"), "y\n");
    assert.equal(must(repo, "status", "--porcelain", "--", "src"), "", "the promoted files must be committed");
    nothingOutside(outside);
  });
});

// The same resolver guards the stream worktree path. A dangling link there was
// judged contained and only `git worktree add` happened to refuse it — a
// refusal by a tool that was never asked the question.
test("a dangling symlink at a stream worktree path is refused as an escape, not left to git", () => {
  const base = scratch("wt-dangling-");
  const repo = join(base, "repo");
  const outside = join(base, "outside");
  mkdirSync(repo, { recursive: true });
  mkdirSync(outside, { recursive: true });
  must(repo, "init", "-q", "-b", "main");
  must(repo, "-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qm", "i", "--allow-empty");
  const fleetDir = join(repo, ".stwin", "fleet");
  mkdirSync(join(fleetDir, "worktrees"), { recursive: true });
  symlinkSync(join(outside, "alpha"), join(fleetDir, "worktrees", "alpha")); // dangling

  assert.throws(() => ensureStreamWorktree(repo, fleetDir, "fi_TEST", "alpha"),
    (err) => err.code === "STWIN_WORKTREE_ESCAPE" || assert.fail(`${err.name}: ${err.message}`));
  nothingOutside(outside);
});
