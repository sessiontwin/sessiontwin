/**
 * ONE ORDINARY BROKEN SYMLINK IN THE COMMIT AND THE NIGHT HAD NO VERDICT AT ALL.
 *
 * `walk()` called `statSync(full)`, which FOLLOWS the link, with no try/catch. A
 * committed dangling symlink throws ENOENT; a committed symlink loop throws
 * ELOOP. Neither `runPredicate`, nor `verify`, nor
 * `Supervisor.attemptCompletion` catches — only `contractAlreadyMet` guards its
 * own verify call.
 *
 * The outcome is not a false PASS. It is worse in a different direction: the
 * mission produces NONE of the four honest answers. The supervisor dies with a
 * stack trace, the ledger is left sitting in VERIFYING with no
 * VerificationVerdict and no CompletionRejected, and the morning report has
 * nothing to say about a night's work. PASS, FAIL, INCONCLUSIVE and ABANDONED
 * are the vocabulary; a throw is not in it.
 *
 * NOT FOLLOWING IS ALSO MORE CORRECT THAN FOLLOWING EVER WAS. The comment above
 * `walk` reasons that removing the node_modules skip was right because
 * "everything reachable here is committed code" — and a symlink is committed
 * content that reaches OUTSIDE the checkout entirely. Following one let a
 * `grep_count` predicate grade bytes that are not in the clean checkout being
 * verified, which is the one thing this verifier exists to avoid. A link's own
 * target inside the repo is still reached by its real path, so nothing committed
 * becomes invisible.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { verify } from "../src/verify.js";

const made = [];

function gitRepo() {
  const dir = mkdtempSync(join(tmpdir(), "stwin-symlink-"));
  made.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
  return dir;
}

function commit(dir) {
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "work"], { cwd: dir });
}

const countingContract = {
  outcomes: [{ id: "none-left", assert: "grep_count", path: "src", pattern: "FORBIDDEN", max: 0 }],
};

describe("a committed symlink does not take the verdict away", () => {
  test("THE DEFECT: a DANGLING symlink still produces a verdict", () => {
    const dir = gitRepo();
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "ok.py"), "clean\n");
    symlinkSync("nowhere-at-all.py", join(dir, "src", "broken.py"));
    commit(dir);

    const r = verify(countingContract, dir, {});
    assert.ok(r, "verify threw instead of returning — the night ends with no verdict");
    assert.ok(
      ["PASS", "FAIL", "INCONCLUSIVE", "ABANDONED"].includes(r.verdict),
      `verdict must be one of the four honest answers, got ${r.verdict}`,
    );
    assert.equal(r.verdict, "PASS", "the tree really is clean of the pattern");
  });

  test("a symlink LOOP does not either", () => {
    const dir = gitRepo();
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "ok.py"), "clean\n");
    symlinkSync("b", join(dir, "src", "a"));
    symlinkSync("a", join(dir, "src", "b"));
    commit(dir);

    const r = verify(countingContract, dir, {});
    assert.ok(r, "a symlink loop threw out of the verifier");
    assert.ok(["PASS", "FAIL", "INCONCLUSIVE", "ABANDONED"].includes(r.verdict));
  });

  test("a symlink is not READ either — the predicate grades the checkout, not the link's target", () => {
    /* The sharp case, and the reason not-following is more correct than
     * following ever was: the link lives under the predicate's path and its
     * target does not. If `walk` collected the link and something read it, a
     * `grep_count` over `src` would count bytes from outside `src` — and, for a
     * link out of the checkout, bytes that are not being verified at all. */
    const dir = gitRepo();
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "ok.py"), "clean\n");
    writeFileSync(join(dir, "outside.py"), "FORBIDDEN\n");
    symlinkSync("../outside.py", join(dir, "src", "link.py"));
    commit(dir);

    const r = verify(countingContract, dir, {});
    assert.ok(r);
    assert.equal(
      r.verdict,
      "PASS",
      "the count reached through a symlink into content outside the predicate's path",
    );
  });

  test("a symlink to a DIRECTORY is not descended into", () => {
    // Following it would count the same committed file twice, and a link out of
    // the checkout would count bytes that are not being verified at all.
    const dir = gitRepo();
    mkdirSync(join(dir, "src"));
    mkdirSync(join(dir, "src", "real"));
    writeFileSync(join(dir, "src", "real", "x.py"), "clean\n");
    symlinkSync("real", join(dir, "src", "mirror"));
    commit(dir);

    const r = verify(countingContract, dir, {});
    assert.ok(r);
    assert.equal(r.verdict, "PASS");
  });
});

describe("what the predicate is supposed to catch, it still catches", () => {
  test("a real file carrying the pattern still FAILS", () => {
    const dir = gitRepo();
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "bad.py"), "FORBIDDEN\n");
    commit(dir);
    assert.equal(verify(countingContract, dir, {}).verdict, "FAIL");
  });

  test("and it is still found beside a broken symlink — the skip is the LINK, not the tree", () => {
    const dir = gitRepo();
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "bad.py"), "FORBIDDEN\n");
    symlinkSync("nowhere.py", join(dir, "src", "broken.py"));
    commit(dir);
    assert.equal(
      verify(countingContract, dir, {}).verdict,
      "FAIL",
      "skipping the symlink must not skip its siblings",
    );
  });

  test("a nested real file is still walked", () => {
    const dir = gitRepo();
    mkdirSync(join(dir, "src", "deep"), { recursive: true });
    writeFileSync(join(dir, "src", "deep", "bad.py"), "FORBIDDEN\n");
    commit(dir);
    assert.equal(verify(countingContract, dir, {}).verdict, "FAIL");
  });
});

process.on("exit", () => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
