// A PASS that covered two thirds of the suite.
//
// MEASURED on this repository, 2026-08-10, 11Gi free, three consecutive runs:
//
//   clean `git worktree` of HEAD    1091 tests
//   the working tree                1396 tests
//   untracked files under test/       22
//
// The verifier grades HEAD. That is deliberate and it is the product — grading
// the tree the participant just wrote in would be the actor grading its own
// work, which is the one thing this runtime exists to prevent. So the PASS was
// not wrong.
//
// What was wrong is that nothing said which side of that line the founder's
// tests were on. The verdict printed
//
//   (N uncommitted file(s) ignored — we verify what landed)
//
// in dim text, and it printed the identical sentence for three README edits and
// for a third of the suite being absent. Establishing which had happened took
// three worktree runs by hand — the exact work this runtime exists to remove.
//
// THE DISTINGUISHING OBSERVABLE (rule 4). One repository, one contract, run
// twice; the only difference is whether the untracked file is NAMED like a
// test. `uncommittedTests` must be 1 in one run and 0 in the other. Asserting
// only "it is reported" would pass against a field hard-coded to any constant,
// which is rule 11's shape.
//
// It gates nothing on purpose (see the heuristic's own comment): a count that
// could change a verdict would make a filename-matching rule load-bearing, and
// this file pins that it cannot.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

import { verify, countTestPaths } from "../../src/verify.js";

function repoWith(files = {}) {
  const repo = scratch("stwin-untracked-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) must("git", a, { cwd: repo, stdio: "ignore" });
  for (const [p, body] of Object.entries({ "app.py": "x = 1\n", ...files })) {
    mkdirSync(join(repo, p, ".."), { recursive: true });
    writeFileSync(join(repo, p), body);
  }
  must("git", ["add", "-A", "-f"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return repo;
}

/** Write a file WITHOUT committing it — the situation this file is about. */
function leaveUntracked(repo, path, body = "assert True\n") {
  mkdirSync(join(repo, path, ".."), { recursive: true });
  writeFileSync(join(repo, path), body);
}

// Round 4 (src/exam.js): `true` is no check by construction; `test -d .` is the
// trivially satisfied check the verifier answers itself. Same claim, same role.
const CONTRACT = { outcomes: [{ id: "ok", run: "test -d ." }], invariants: [] };
const AS = { executor: "agent", verifier: "independent-verifier" };

describe("the verdict says which of your tests it did not run", () => {
  test("an untracked TEST file is counted; an untracked ordinary file is not", () => {
    // The pair. Neither half alone distinguishes a real count from a constant.
    const a = repoWith();
    leaveUntracked(a, "test/test_billing.py");
    const withTest = verify(CONTRACT, a, AS);

    const b = repoWith();
    leaveUntracked(b, "notes.md", "# scratch\n");
    const withoutTest = verify(CONTRACT, b, AS);

    assert.equal(withTest.uncommittedTests, 1,
      `an untracked test file must be counted: ${JSON.stringify(withTest.uncommittedTests)}`);
    assert.equal(withoutTest.uncommittedTests, 0,
      `an untracked note is not a test: ${JSON.stringify(withoutTest.uncommittedTests)}`);

    // Both are dirty by one file — so the new field is reporting something the
    // old one could not, rather than restating it.
    assert.equal(withTest.uncommitted, 1);
    assert.equal(withoutTest.uncommitted, 1);

    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  });

  test("it changes no verdict — a suite left out of HEAD still PASSes", () => {
    // Deliberate, and pinned so nobody "improves" it into a gate. The heuristic
    // below is filename matching; a verdict computed from filename matching
    // would be a verdict computed from a guess, and §21 says a verdict is a
    // measurement or it is nothing. The founder is TOLD, not overruled.
    const repo = repoWith();
    for (const p of ["test/test_a.py", "test/test_b.py", "tests/spec/thing.spec.js"]) leaveUntracked(repo, p);
    const r = verify(CONTRACT, repo, AS);

    assert.equal(r.verdict, "PASS", `the advisory count must not change the verdict: ${r.verdict}`);
    assert.ok(r.results.every((x) => x.status === "PASS"));

    // An untracked DIRECTORY is one line of plain `--porcelain` — `?? test/` —
    // however many files are inside it. So `uncommitted` here is 2 while the
    // real number of absent test files is 3, and the two must not agree.
    //
    // This is the assertion that catches anyone dropping `-uall`: the count
    // would fall back to 2 and read as *fewer* tests missing at exactly the
    // moment an entire suite is absent. The reassuring direction is the wrong
    // one to fail in.
    assert.equal(r.uncommittedTests, 3,
      `every untracked test file must be counted, not the directory holding them: ${r.uncommittedTests}`);
    assert.equal(r.uncommitted, 2,
      `plain porcelain collapses the directories; if this is 3 the two calls have been merged: ${r.uncommitted}`);

    rmSync(repo, { recursive: true, force: true });
  });

  test("the count rides on the verdict object, not only on the terminal", () => {
    // A line printed to a terminal is read once, by whoever happened to be
    // watching. The mission is read back later, from the ledger, by someone who
    // was not there — so the field has to be on the object that gets recorded.
    const repo = repoWith();
    leaveUntracked(repo, "test/test_x.py");
    const r = verify(CONTRACT, repo, AS);

    assert.ok(Object.hasOwn(r, "uncommittedTests"), "the verdict object must carry it");
    assert.equal(typeof r.uncommittedTests, "number");

    rmSync(repo, { recursive: true, force: true });
  });

  describe("porcelain is parsed, not pattern-matched (the ways a line lies)", () => {
    // Every case here was reachable by the obvious implementation,
    // `line.includes("test")`, and each one makes the count wrong in a
    // direction a reader cannot detect.
    const cases = [
      ["an untracked test file", "?? test/test_a.py", 1],
      ["a modified test file", " M test/test_a.py", 1],
      ["a staged test file", "A  tests/test_b.py", 1],
      ["a spec directory", "?? spec/billing_spec.rb", 1],
      ["a __tests__ directory", "?? src/__tests__/thing.js", 1],
      ["x.test.js", "?? src/thing.test.js", 1],
      ["x_test.go", "?? pkg/thing_test.go", 1],
      ["x.spec.ts", "?? src/thing.spec.ts", 1],
      ["an ordinary source file", "?? src/thing.js", 0],
      ["a file merely mentioning the word", "?? docs/testing-guide.md", 0],
      ["a directory called latest", "?? latest/build.js", 0],
      ["a path with 'test' inside a longer word", "?? src/contest.js", 0],
      // A rename: only the NEW path exists. Counting the old half reports a
      // test that is no longer there, and misses one that now is.
      ["renamed AWAY from a test name", "R  test/test_a.py -> src/a.py", 0],
      ["renamed INTO a test name", "R  src/a.py -> test/test_a.py", 1],
      // Quoting: git C-quotes any path with a space or a non-ASCII byte. This
      // repository lives in a directory with a space in its name, and an
      // unquoted path is the bug CLAUDE.md says broke the demo for the life of
      // the project.
      ['a quoted path with a space', '?? "test/my tests.py"', 1],
      ["an empty line", "", 0],
      ["a truncated line", "??", 0],
    ];

    for (const [label, line, expected] of cases) {
      test(`${label} → ${expected}`, () => {
        assert.equal(countTestPaths(line), expected, `input: ${JSON.stringify(line)}`);
      });
    }

    test("a whole porcelain block counts each path once", () => {
      const block = [
        "?? test/test_a.py",
        " M src/app.py",
        "?? docs/testing-guide.md",
        "R  src/b.py -> tests/test_b.py",
        '?? "test/my tests.py"',
      ].join("\n");
      assert.equal(countTestPaths(block), 3);
    });

    test("it never returns null, NaN or a negative — the only null is a failed measurement", () => {
      // Rule 11: name the input that makes this stop being a count. If this
      // function could return null on its own, a caller could not tell "no test
      // files" from "could not tell", and `uncommitted` was fixed for exactly
      // that conflation two audits ago.
      for (const weird of ["", "\n", "\n\n", "??", " ", "XY", "?? ", "R  -> ", '?? ""']) {
        const n = countTestPaths(weird);
        assert.equal(typeof n, "number", `${JSON.stringify(weird)} → ${n}`);
        assert.ok(Number.isInteger(n) && n >= 0, `${JSON.stringify(weird)} → ${n}`);
      }
    });
  });
});
