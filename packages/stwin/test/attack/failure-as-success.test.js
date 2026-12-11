// Gate Zero, the class rather than the instance.
//
// The 401 that reported COMPLETE - VERIFIED was one instance of "the runtime
// converts a failure into a success". A sweep of the repository for the same
// shape — swallowed errors, success-by-default, statuses never compared, absence
// read as satisfaction — produced 27 candidates, of which 22 were refuted and 5
// confirmed. Two of the five are the comprehension gate answering its own
// questions, which is an open finding needing a product decision. The other
// three are here, with the case the torn-write guard actually protects.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync, truncateSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must, refused } from "../helpers/spawn.js";
import { startedMission, doWork } from "../helpers/mission.js";

import { Log } from "../../src/log.js";
import { verify } from "../../src/verify.js";

/** A real git repo, because verification runs on a clean worktree of HEAD. */
function repoWith(files) {
  const repo = mkdtempSync(join(tmpdir(), "stwin-fas-"));
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) must("git", a, { cwd: repo, stdio: "ignore" });
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(repo, p, ".."), { recursive: true });
    writeFileSync(join(repo, p), body);
  }
  must("git", ["add", "-A", "-f"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return repo;
}

describe("a predicate cannot pass over evidence it never looked at", () => {
  // `walk()` skipped `.git`, `.stwin`, `__pycache__` and `node_modules` by name
  // at ANY depth, and `grep_count` counts hits only over what `walk()` returned.
  // An unwalked subtree contributes zero hits, and zero hits reads as
  // compliance. Verification runs on a clean checkout of HEAD, so everything it
  // can see is committed code — a committed directory is in scope whatever it
  // is called.

  test("a forbidden pattern in a committed directory named node_modules is found", () => {
    const repo = repoWith({
      "src/ok.py": "x = 1\n",
      "src/node_modules/hidden.py": "from datetime import datetime\nd = datetime.utcnow()\n",
    });
    try {
      const r = verify(
        { outcomes: [{ id: "no-utcnow", assert: "grep_count", path: "src", pattern: "utcnow\\(", max: 0 }], invariants: [] },
        repo, { executor: "agent", verifier: "independent-verifier" },
      );
      assert.equal(r.verdict, "FAIL",
        "the pattern is committed, in scope, and present — a directory name must not exempt it");
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test("an ordinary committed file is still found, so the check is not vacuous", () => {
    const repo = repoWith({ "src/plain.py": "from datetime import datetime\nd = datetime.utcnow()\n" });
    try {
      const r = verify(
        { outcomes: [{ id: "no-utcnow", assert: "grep_count", path: "src", pattern: "utcnow\\(", max: 0 }], invariants: [] },
        repo, { executor: "agent", verifier: "independent-verifier" },
      );
      assert.equal(r.verdict, "FAIL");
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test("a clean tree still passes — the walk must not start failing everything", () => {
    const repo = repoWith({ "src/clean.py": "d = 1\n" });
    try {
      const r = verify(
        { outcomes: [{ id: "no-utcnow", assert: "grep_count", path: "src", pattern: "utcnow\\(", max: 0 }], invariants: [] },
        repo, { executor: "agent", verifier: "independent-verifier" },
      );
      assert.equal(r.verdict, "PASS");
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });
});

describe("a test run that ran no tests is not evidence that anything passed", () => {
  // `runPredicate` derives PASS from the absence of a non-zero exit and never
  // asks whether the command checked anything. `stwin init` itself authors
  // `python3 -m unittest discover`, which exits 0 printing "Ran 0 tests" when it
  // finds none — so the mission's only outcome is satisfied by a suite that does
  // not exist. That is the same defect as Gate Zero one level down: the contract
  // passes for a reason unrelated to the mission.

  // The mechanism, exercised without python at all.
  //
  // This used to be a single test that ran real `python3 -m unittest discover`
  // and required INCONCLUSIVE. It passed on python ≤3.11, which exits 0 printing
  // "Ran 0 tests", and FAILED on 3.12+, which prints "NO TESTS RAN" and exits
  // non-zero — so on every current CI runner the assertion was `got FAIL
  // (NO TESTS RAN)`. Both outcomes are correct refusals; the test was pinning a
  // python version rather than the runtime's behaviour.
  //
  // Relaxing it to "not PASS" would have been worse than leaving it red. On
  // python 3.12+ the non-zero exit alone produces FAIL, so a not-PASS assertion
  // would still hold with `ranNothing()` deleted — the guard would go vacuous on
  // exactly the machines that run it (R11). So the mechanism is now checked
  // against a synthetic runner that exits 0 while reporting zero tests, which is
  // the only condition under which `ranNothing` is load-bearing, and is
  // identical on every platform.
  test("a runner that exits 0 having collected nothing is INCONCLUSIVE, not PASS", () => {
    const repo = repoWith({ "app.py": "x = 1\n" });
    try {
      for (const [label, cmd] of [
        ["python unittest ≤3.11", `sh -c 'echo "Ran 0 tests in 0.000s"; echo OK; exit 0'`],
        ["python unittest 3.12+", `sh -c 'echo "NO TESTS RAN"; exit 0'`],
        ["pytest",               `sh -c 'echo "collected 0 items"; exit 0'`],
      ]) {
        const r = verify(
          { outcomes: [{ id: "tests", run: cmd }], invariants: [] },
          repo, { executor: "agent", verifier: "independent-verifier" },
        );
        const tests = r.results.find((x) => x.id === "tests");
        assert.equal(tests.status, "INCONCLUSIVE",
          `${label}: exit 0 with zero tests collected proves nothing; got ${tests.status} (${tests.detail})`);
        assert.notEqual(r.verdict, "PASS", `${label}: and a mission must not complete on it`);
      }
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test("real python discovering nothing never reaches PASS, whatever its version", () => {
    // The integration half. Deliberately does NOT require a particular status:
    // which refusal you get depends on the interpreter, and both are refusals.
    // It asserts the one thing that must hold everywhere, and reports which
    // mechanism did the refusing so a change of cause is visible rather than
    // silent.
    const repo = repoWith({ "tests/__init__.py": "", "app.py": "x = 1\n" });
    try {
      const r = verify(
        { outcomes: [{ id: "tests", run: "python3 -m unittest discover -s tests -t . -q" }], invariants: [] },
        repo, { executor: "agent", verifier: "independent-verifier" },
      );
      const tests = r.results.find((x) => x.id === "tests");
      assert.notEqual(r.verdict, "PASS",
        `a suite that ran zero tests proves nothing; got verdict ${r.verdict} (${tests.detail})`);
      assert.ok(["INCONCLUSIVE", "FAIL"].includes(tests.status),
        `expected a refusal, got ${tests.status} (${tests.detail})`);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test("a suite that really runs and passes is still PASS", () => {
    const repo = repoWith({
      "tests/__init__.py": "",
      "tests/test_ok.py": "import unittest\nclass T(unittest.TestCase):\n    def test_x(self):\n        self.assertEqual(1, 1)\n",
      "app.py": "x = 1\n",
    });
    try {
      const r = verify(
        { outcomes: [{ id: "tests", run: "python3 -m unittest discover -s tests -t . -q" }], invariants: [] },
        repo, { executor: "agent", verifier: "independent-verifier" },
      );
      // Round 4 (src/exam.js): INCONCLUSIVE, was PASS. U1 (MORNING6) reads this form now,
      // so the reason is no longer the allowlist: this call records no base revision, and
      // without one no runner's exam can be locked. Still INCONCLUSIVE, never the
      // zero-test check this test pins.
      const t = r.results.find((x) => x.id === "tests");
      assert.equal(t.status, "INCONCLUSIVE", JSON.stringify(t));
      assert.match(t.detail, /no base revision is recorded/);
      assert.doesNotMatch(t.detail, /ran nothing/, "a real passing suite must not be caught by the zero-test check");
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });
});

describe("completing a mission twice is refused by its actual phase", () => {
  // `cmdComplete` read `s.phase` once, only to decide whether to do
  // EXECUTING → VERIFYING, and then passed the literal string "VERIFYING" to
  // both `check` and `transition` as the `from` state — whatever the mission's
  // phase really was. So every phase-based refusal on that route was bypassed:
  // a COMPLETED mission could be completed again, appending a second
  // MissionCompleted to a ledger that already recorded PASS.

  const CLI = fileURLToPath(new URL("../../bin/stwin.js", import.meta.url));

  // This fixture used to start a mission against a contract of `run: "true"` and
  // complete it with zero participant turns — a mission in which nothing
  // happened, reporting COMPLETE · VERIFIED. That is `1-b`, and a test for
  // *double* completion does not need it: it needs one legitimate completion and
  // then a second attempt. `startedMission()` + `doWork()` gives the first
  // honestly, so the assertions below now measure what they claim to.
  function mission() {
    const m = startedMission({ prefix: "stwin-twice-", goal: "a goal" });
    doWork(m);
    return { repo: m.repo, run: (...args) => m.cli(...args), cleanup: m.cleanup };
  }

  const completions = (m) =>
    readFileSync(join(m.repo, ".stwin", "events.jsonl"), "utf8")
      .split("\n").filter(Boolean).map(JSON.parse).filter((e) => e.type === "MissionCompleted").length;

  test("the second complete is refused", () => {
    const m = mission();
    try {
      const first = m.run("complete");
      assert.equal(first.status, 0, `the first complete must succeed: ${first.stderr}`);

      const second = m.run("complete");
      // A bare nonzero exit could not tell this refusal from a crash inside
      // `cmdComplete` — and a crash there is exactly what a half-applied fix to
      // the from-phase looks like. The refusal must name the guard.
      refused(second, [/refused by/, /COMPLETED/],
        "a mission that is already COMPLETED has no legal route to COMPLETED");
    } finally { m.cleanup(); }
  });

  test("the ledger never records two MissionCompleted events", () => {
    const m = mission();
    try {
      m.run("complete");
      m.run("complete");
      assert.equal(completions(m), 1,
        "a ledger that says a mission finished twice cannot answer when it finished");
    } finally { m.cleanup(); }
  });
});

describe("a ledger whose last record lost only its newline is not extended", () => {
  // The case `read()` cannot catch and `assertIntact()` exists for. When the
  // bytes of the final event all landed but the terminating newline did not,
  // every line still parses — so a rebuild sees nothing wrong — and the next
  // append is written straight onto the end of that line, fusing two events into
  // one unparseable record and destroying both.

  test("appending after a lost newline does not fuse two events into one line", () => {
    const log = new Log(mkdtempSync(join(tmpdir(), "stwin-fas-log-")));
    log.append("A", { x: 1 });
    log.append("B", { x: 2 });
    truncateSync(log.file, statSync(log.file).size - 1);   // the newline only

    assert.throws(() => log.append("C", { x: 3 }), /corrupt|torn|terminator/i,
      "the file does not end where a record ends; extending it destroys the last one");

    for (const line of readFileSync(log.file, "utf8").split("\n").filter(Boolean)) {
      assert.doesNotThrow(() => JSON.parse(line), `fused record: ${line.slice(0, 80)}`);
    }
  });
});
