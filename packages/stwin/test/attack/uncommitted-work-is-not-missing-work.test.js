import { execFileSync } from "node:child_process";
// "It is not there" and "it is not there YET" are different failures.
//
// MEASURED on a live self-build mission, 2026-08-10 18:47. The worker did the
// work — it wrote `test/attack/a-probe-budget-is-not-smaller-than-the-command.test.js`
// (14 tests, all passing in the working tree) and fixed `src/init.js` — and then
// never committed. The independent verifier grades a clean worktree of HEAD, so
// the contract came back:
//
//     done-when  FAIL  Could not find 'test/attack/a-probe-budget-…test.js'
//
// and the mission ABANDONED after an hour and roughly $7 of work that was
// correct. Nobody was lying and nothing was broken: the file really is absent
// from HEAD, and grading HEAD is the product — grading the tree the participant
// just wrote in would be the actor grading its own work.
//
// What was missing is that the verdict called correct-but-unlanded work
// "missing", and neither the participant nor the operator was ever told which
// of the two had happened. One of those is a bug to fix; the other is a `git
// commit`. They are an hour apart.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): the same failing command, twice. Once
// where the file exists in the working tree but not in HEAD, once where it
// exists nowhere. The note appears in the first and must not appear in the
// second — asserting only "the note appears" would pass against a note appended
// unconditionally, which would make every genuine typo read as a commit problem.
//
// This changes no verdict. Both runs still FAIL, and that is asserted, because a
// note that could rescue a failing contract would be a verdict computed from a
// filename.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

import { verify } from "../../src/verify.js";

function repoWith(files = {}) {
  const repo = scratch("stwin-unlanded-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) must("git", a, { cwd: repo, stdio: "ignore" });
  for (const [p, body] of Object.entries({ "app.js": "1;\n", ...files })) {
    mkdirSync(join(repo, dirname(p)), { recursive: true });
    writeFileSync(join(repo, p), body);
  }
  must("git", ["add", "-A", "-f"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return repo;
}

/** Written, never committed — exactly what the worker did. */
function writeButDoNotCommit(repo, path, body) {
  mkdirSync(join(repo, dirname(path)), { recursive: true });
  writeFileSync(join(repo, path), body);
}

const AS = { executor: "agent", verifier: "independent-verifier" };
const NOTE = /exists in your working tree but is NOT in HEAD/;

function run(repo, command) {
// Round 4 (src/exam.js): no base revision means no exam to lock, so nothing can PASS.
// The scratch repo's HEAD is the base here — the check is the one the repo already had,
// which is the claim this file makes about the verifier; nothing else changes.
  const r = verify({ outcomes: [{ id: "done-when", run: command }], invariants: [] }, repo, { ...AS, baseRev: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim() });
  return r.results.find((x) => x.id === "done-when");
}

describe("uncommitted work is named as unlanded, never as missing", () => {
  // CommonJS on purpose: these scratch repositories carry no package.json, and
  // an ESM `import` in a `.js` file only runs where Node detects module syntax
  // on its own (22, and 20.19+). On Node 18 — a supported engine — it is a
  // SyntaxError, and the "passing" file would fail for a reason unrelated to git.
  const PASSING = "const { test } = require('node:test');\ntest('t', () => {});\n";

  test("the file exists in the working tree but not in HEAD — the verdict says so", () => {
    const repo = repoWith();
    writeButDoNotCommit(repo, "test/new.test.js", PASSING);

    const r = run(repo, "node --test test/new.test.js");
    assert.equal(r.status, "FAIL", `it must still fail: ${r.detail}`);
    assert.match(r.detail, NOTE, `the verdict called unlanded work missing: ${r.detail}`);
    assert.match(r.detail, /test\/new\.test\.js/, r.detail);

    rmSync(repo, { recursive: true, force: true });
  });

  test("a file that exists nowhere gets no note — the control", () => {
    // Without this, the note could be appended unconditionally and every real
    // typo would read as "you forgot to commit", sending the reader to the
    // wrong fix.
    const repo = repoWith();
    const r = run(repo, "node --test test/never-written.test.js");
    assert.equal(r.status, "FAIL");
    assert.doesNotMatch(r.detail, NOTE, `a genuinely absent file was blamed on git: ${r.detail}`);

    rmSync(repo, { recursive: true, force: true });
  });

  test("a committed file that fails on its merits gets no note", () => {
    // The other half of the control: the file IS in HEAD, so the failure is
    // about the code. Pointing at git here would be actively misleading.
    // `grep -q` rather than a test runner: it exits 1 for a reason that has
    // nothing to do with git, and it names a path that IS in HEAD. Any
    // ambiguity here would be ambiguity about what the note means.
    const repo = repoWith({ "test/red.test.js": "nothing interesting\n" });
    const r = run(repo, "grep -q ABSENT_NEEDLE test/red.test.js");
    assert.equal(r.status, "FAIL");
    assert.doesNotMatch(r.detail, NOTE, r.detail);

    rmSync(repo, { recursive: true, force: true });
  });

  test("a PASSING predicate never carries the note, even with uncommitted files around", () => {
    const repo = repoWith({ "test/green.test.js": PASSING });
    writeButDoNotCommit(repo, "test/unrelated.test.js", PASSING);

    const r = run(repo, "node --test test/green.test.js");
    assert.equal(r.status, "PASS", r.detail);
    assert.doesNotMatch(String(r.detail), NOTE, r.detail);

    rmSync(repo, { recursive: true, force: true });
  });

  test("it changes no verdict — an unlanded file still FAILs", () => {
    // Pinned deliberately. A note that could rescue a failing contract would be
    // a verdict computed from a filename, and §21 says a verdict is a
    // measurement or it is nothing. The founder is TOLD, never overruled.
    const repo = repoWith();
    writeButDoNotCommit(repo, "test/new.test.js", PASSING);
    const full = verify({ outcomes: [{ id: "done-when", run: "node --test test/new.test.js" }], invariants: [] }, repo, AS);

    assert.equal(full.verdict, "FAIL");
    rmSync(repo, { recursive: true, force: true });
  });

  test("the path is read from the runner's OUTPUT too, not only from the command", () => {
    // `npm test` names no file, and the runner is what reports which one it
    // could not find. A note that only parsed the command would go silent on
    // the most common shape of contract there is.
    const repo = repoWith({ "package.json": JSON.stringify({ name: "x", scripts: { test: "node --test test/new.test.js" } }) });
    writeButDoNotCommit(repo, "test/new.test.js", PASSING);

    const r = run(repo, "npm test");
    assert.equal(r.status, "FAIL");
    assert.match(r.detail, NOTE, `the path was only discoverable from the output: ${r.detail}`);

    rmSync(repo, { recursive: true, force: true });
  });
});
