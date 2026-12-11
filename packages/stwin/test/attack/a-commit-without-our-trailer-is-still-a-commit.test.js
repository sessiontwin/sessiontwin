// A commit that landed must never be recorded as a failure.
//
// Measured on the first live model run against a real repository (2026-08-05):
// Claude Code fixed the bug, staged it, committed it, and exited clean in 64
// seconds. `git log` showed `39e8174 Make divide() raise ValueError on division
// by zero`. An independent verifier on a clean worktree returned PASS on both
// contract predicates. And the ledger recorded, twice, with full confidence:
//
//     ef_281bf605  vcs.commit  git add src/calc.py   FAILED
//                  evidence: "no commit carries this effect id"
//     ef_e216fac2  vcs.commit  git commit -q -m "…"  FAILED
//                  evidence: "no commit carries this effect id"
//
// The probe asked git for a commit carrying `Stwin-Effect-Id: <id>` and treated
// its absence as proof the commit had not happened. No agent this runtime does
// not itself author writes that trailer — Claude Code writes its own
// `Co-Authored-By:`, Cursor writes nothing.
//
// The reason 937 tests never caught it is the sharper half: every scripted
// participant in this repository writes the trailer itself
// (`test/fixtures/participant.js:37`, `test/helpers/worker.js:153`), so the
// suite only ever exercised the branch that works. The fixture agreed with the
// probe because the same author wrote both. That is the defect class this file
// exists to keep closed: a guard is only a guard against an input its author did
// not choose.
//
// The distinguishing observable, stated so a reverted fix is unmistakable:
// with a real commit in HEAD and no stwin trailer anywhere, `probe()` returns
// COMMITTED and names the sha. Before the fix it returned FAILED with
// "no commit carries this effect id".

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { probe } from "../../src/effects.js";
import { classify } from "../../src/adapters.js";
import { scratch } from "../helpers/scratch.js";

function gitRepo() {
  // A path containing a space, deliberately: this project's own falsification
  // commands were broken by an unquoted variable for its entire early life, and
  // the working directory it ships from contains one.
  const dir = scratch("stwin trailer-");
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@t"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
  writeFileSync(join(dir, "seed.txt"), "seed\n");
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "seed"], { cwd: dir });
  return dir;
}

const head = (dir) =>
  execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();

describe("a commit without our trailer is still a commit", () => {
  test("a real agent commit resolves COMMITTED and names the sha", () => {
    const dir = gitRepo();
    const before = head(dir);

    // Exactly what the live run did — a commit message an agent actually writes.
    writeFileSync(join(dir, "calc.py"), "def divide(a,b):\n    if b == 0:\n        raise ValueError\n");
    execFileSync("git", ["add", "calc.py"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m",
      "Make divide() raise ValueError on division by zero\n\nCo-Authored-By: Claude <noreply@anthropic.com>"],
      { cwd: dir });

    const r = probe({ id: "ef_e216fac2", probe: { type: "git_trailer" }, headBefore: before }, dir);

    assert.equal(r.outcome, "COMMITTED",
      "the commit is in HEAD; recording it as FAILED is the runtime lying about the world it just watched");
    assert.match(r.evidence, new RegExp(head(dir).slice(0, 7)),
      "the evidence must name the commit that landed, not merely assert success");
  });

  test("a commit that genuinely did not happen still resolves FAILED", () => {
    // The fix must not buy honesty by becoming permissive. HEAD has not moved,
    // the runtime has a baseline, so it *can* tell — and FAILED is then a
    // checked answer rather than an absence of evidence.
    const dir = gitRepo();
    const r = probe({ id: "ef_nope", probe: { type: "git_trailer" }, headBefore: head(dir) }, dir);
    assert.equal(r.outcome, "FAILED");
    assert.match(r.evidence, /HEAD is still/);
  });

  test("with no baseline the probe says UNKNOWN, never FAILED", () => {
    // A ledger written before the baseline existed. "I cannot tell" quarantines
    // the mission, which is the honest and safe outcome; "it failed" is a claim
    // about the world that nothing checked.
    const dir = gitRepo();
    const r = probe({ id: "ef_old", probe: { type: "git_trailer" } }, dir);
    assert.equal(r.outcome, "UNKNOWN");
    assert.match(r.evidence, /no HEAD baseline/);
  });

  test("the stwin trailer still wins when it is present", () => {
    // Scripted participants write it, and it is strictly better evidence: it
    // identifies WHICH commit belongs to this effect rather than inferring from
    // movement. The fallback must not displace it.
    const dir = gitRepo();
    const before = head(dir);
    writeFileSync(join(dir, "a.txt"), "hi");
    execFileSync("git", ["add", "-A"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "work\n\nStwin-Effect-Id: ef_abc123"], { cwd: dir });
    const r = probe({ id: "ef_abc123", probe: { type: "git_trailer" }, headBefore: before }, dir);
    assert.equal(r.outcome, "COMMITTED");
    assert.doesNotMatch(r.evidence, /no stwin trailer/,
      "the trailer is the stronger evidence and must be the one reported");
  });

  test("`git add` is probed against the index, not against HEAD", () => {
    // The second half of the same live defect: `git add` classifies `vcs.commit`
    // ("staging is part of committing") and never moves HEAD, so a HEAD-based
    // probe reports every successful staging as a failure.
    const dir = gitRepo();
    const before = head(dir);
    writeFileSync(join(dir, "calc.py"), "x = 1\n");
    execFileSync("git", ["add", "calc.py"], { cwd: dir });

    const spec = classify({ kind: "vcs.commit", target: { command: "git add calc.py" } }).probe;
    assert.equal(spec.type, "git_staged", "a staging command must not be handed the commit probe");

    const r = probe({ id: "ef_281bf605", probe: spec, headBefore: before }, dir);
    assert.equal(r.outcome, "COMMITTED", "the file is staged; git can see it");
    assert.match(r.evidence, /staged calc\.py/);
  });

  test("`git add && git commit` in one command keeps the commit probe", () => {
    // The classifier emits one effect for a chained segment list of one kind.
    // Sending that to the index probe would ask the wrong question — after the
    // commit, nothing is staged.
    const spec = classify({
      kind: "vcs.commit",
      target: { command: 'git add -A && git commit -m "x"' },
    }).probe;
    assert.equal(spec.type, "git_trailer");
  });

  test("nothing staged and a clean tree is a no-op, not a failure", () => {
    // `git add` on a file that already matches the index changes nothing and
    // succeeds. Reporting FAILED there is the same lie in a smaller costume.
    const dir = gitRepo();
    const r = probe({ id: "ef_noop", probe: { type: "git_staged" } }, dir);
    assert.equal(r.outcome, "COMMITTED");
    assert.match(r.evidence, /already matches HEAD/);
  });

  test("nothing staged and a dirty tree is UNKNOWN — it cannot be told apart", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "untracked.py"), "x = 1\n");
    const r = probe({ id: "ef_hm", probe: { type: "git_staged" } }, dir);
    assert.equal(r.outcome, "UNKNOWN",
      "an unstaged change with a dirty tree could be a failed add or an add that never ran");
  });
});
