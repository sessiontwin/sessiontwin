// The verifier could not verify this repository.
//
// MEASURED 2026-08-10, on the first self-build mission this runtime ever ran
// against itself (`backlog-participant-guard`, ledger `.stwin/events.jsonl`,
// 47 effects proposed, 39 authorised, 0 denied):
//
//   VERDICT: INCONCLUSIVE
//     tests      INCONCLUSIVE  "timed out: npm test"
//     done-when  PASS
//
// The work was right. The guard was written, the contract's own `done-when`
// passed, the commit landed (`8eec82f`), and its seven tests pass at HEAD. The
// mission was recorded ABANDONED because the OTHER half of the contract — the
// half that asks "and did you break anything?" — never finished. `npm test`
// here takes 184s over 1379 tests; the budget was a literal `120000` inlined at
// src/verify.js:99.
//
// So the ceiling was not the model, the policy, the ledger or the participant.
// It was one number, smaller than this project's own suite, and it made
// self-verification impossible on any repository with a real test suite — the
// exact class this repo's CLAUDE.md is about: a mechanism that is built and not
// connected to the thing it has to survive.
//
// It is also invisible in the verdict it produces. INCONCLUSIVE from a hung
// command and INCONCLUSIVE from too small a budget read identically, and they
// want opposite responses — debug the one, raise the budget on the other.
//
// THE DISTINGUISHING OBSERVABLE (rule 4). The same command, run twice, differing
// only in the stated budget: PASS under a budget larger than it, INCONCLUSIVE
// under a budget smaller than it. Asserting either alone would pass against a
// `timeout_ms` that is read and thrown away — which is rule 11's shape, and the
// specific way this codebase breaks.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

import { verify, predicateTimeoutMs, DEFAULT_PREDICATE_TIMEOUT_MS } from "../../src/verify.js";

/** A real git repo — verification runs on a clean worktree of HEAD. */
function repoWith(files = {}) {
  const repo = scratch("stwin-budget-");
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

// Round 4 (src/exam.js): the scratch repo's HEAD is the base, so a script it holds is
// the base's own check.
function check(repo, pred) {
  const baseRev = must("git", ["rev-parse", "HEAD"], { cwd: repo }).stdout.trim();
  const r = verify({ outcomes: [{ id: "tests", ...pred }], invariants: [] },
                   repo, { executor: "agent", verifier: "independent-verifier", baseRev });
  return r.results.find((x) => x.id === "tests");
}

describe("a budget smaller than the command is a configuration finding, not a verdict", () => {
  test("the SAME command passes under a budget larger than it and is INCONCLUSIVE under a smaller one", () => {
    // The pair. Neither half proves anything alone: "INCONCLUSIVE under 300ms"
    // also holds if the runtime refuses `sleep` outright, and "PASS under 60s"
    // also holds if `timeout_ms` is ignored entirely. Only the difference
    // between them shows the knob is wired to the spawn.
    // Round 4: `sleep 1` is no check by construction; the same one-second command
    // as a base-locked script keeps the pair's meaning.
    const repo = repoWith({ "sleep1.cjs": "setTimeout(() => {}, 1000);\n" });

    const generous = check(repo, { run: "node sleep1.cjs", timeout_ms: 60_000 });
    assert.equal(generous.status, "PASS",
      `a 1s command under a 60s budget must PASS — got ${generous.status}: ${generous.detail}`);

    const stingy = check(repo, { run: "node sleep1.cjs", timeout_ms: 300 });
    assert.equal(stingy.status, "INCONCLUSIVE",
      `a 1s command under a 300ms budget must be INCONCLUSIVE — got ${stingy.status}: ${stingy.detail}`);

    // And never the third thing. A budget the operator set too low must not be
    // able to fail someone's work: nothing was measured, so FAIL would be as
    // much a fabrication as PASS. §21.
    assert.notEqual(stingy.status, "FAIL");

    rmSync(repo, { recursive: true, force: true });
  });

  test("a timeout names the budget it blew", () => {
    // Without this the operator cannot tell the 2026-08-10 abandonment from a
    // genuinely hung suite, which is how that mission's real cause stayed
    // hidden until someone read the ledger by hand.
    const repo = repoWith();
    const r = check(repo, { run: "sleep 1", timeout_ms: 300 });

    assert.match(r.detail, /timed out after 0s|timed out after 1s/,
      `the verdict must state the budget: ${r.detail}`);
    assert.match(r.detail, /timeout_ms/,
      `the verdict must name the knob that resolves it: ${r.detail}`);
    assert.match(r.detail, /sleep 1/, "…and the command it was measuring");

    rmSync(repo, { recursive: true, force: true });
  });

  test("the default budget is larger than this repository's own suite", () => {
    // The regression guard on the actual defect. `npm test` here was measured at
    // 184s on a quiet machine; the old default was 120s. Anyone re-inlining a
    // number below this makes stwin unable to verify stwin again, and the way
    // they will find out is a mission abandoned eight hours later for reasons
    // that read as the participant's fault.
    assert.ok(DEFAULT_PREDICATE_TIMEOUT_MS >= 300_000,
      `the default verifier budget is ${DEFAULT_PREDICATE_TIMEOUT_MS}ms; this repository's own ` +
      `suite took 184000ms on 2026-08-10, and a runtime that cannot verify itself cannot verify anyone`);
  });

  describe("the input that makes the budget stop being a budget (rule 11)", () => {
    // Node's `spawnSync` treats `timeout: 0` as NO TIMEOUT AT ALL. So the one
    // malformed contract that must never reach it is the one that looks most
    // like a deliberate "no limit" — a mission whose verification never returns
    // is a mission that never releases its lease, and nothing in the ledger ever
    // says why.
    for (const [label, stated] of [
      ["absent", undefined],
      ["zero", 0],
      ["negative", -1],
      ["NaN", NaN],
      ["Infinity", Infinity],
      ["a string from a contract off the network", "600000"],
      ["a string that is not a number", "forever"],
      ["null", null],
      ["an object", {}],
    ]) {
      test(`${label} → the default, never unlimited`, () => {
        const ms = predicateTimeoutMs(stated === undefined ? {} : { timeout_ms: stated });
        assert.ok(Number.isFinite(ms) && ms > 0,
          `${label} produced ${ms}, which spawnSync would read as no timeout at all`);
        // `"600000"` is the one that legitimately differs: a numeric string is a
        // number a JSON contract wrote as text, and honouring it is correct.
        if (label.startsWith("a string from")) assert.equal(ms, 600_000);
        else assert.equal(ms, DEFAULT_PREDICATE_TIMEOUT_MS);
      });
    }
  });

  describe("a FAIL names the test that failed, never one that passed", () => {
    // Found while re-running the 2026-08-10 contract under the new budget: the
    // run came back FAIL and the reason recorded was
    //
    //   ok 2 - a file probe reports FAILED when the change is not there
    //
    // — a PASSING subtest, quoted because its title contains the word FAILED.
    // The real failure never reached the verdict, the ledger, or the founder.
    // A verdict nobody can act on is rule 7's decoration with a different sign.

    /** A runner that fails, whose passing tests are named after failure. */
    const TAP = [
      "TAP version 13",
      "ok 1 - the reason a command failed is reported, not just that it failed",
      "ok 2 - a file probe reports FAILED when the change is not there",
      "not ok 3 - the chain verifies",
      "  ---",
      "  error: 'Expected values to be strictly equal'",
      "  ...",
      "1..3",
    ];

    function failingRun(extraFailures = []) {
      const repo = repoWith({
        "emit.js": `console.log(${JSON.stringify([...TAP.slice(0, 7), ...extraFailures, "1..3"].join("\n"))});\n` +
                   `process.exit(1);\n`,
      });
      return { repo, result: check(repo, { run: "node emit.js" }) };
    }

    test("the failing test is quoted", () => {
      const { repo, result } = failingRun();
      assert.equal(result.status, "FAIL");
      assert.match(result.detail, /not ok 3 - the chain verifies/,
        `the verdict must name what failed: ${result.detail}`);
      rmSync(repo, { recursive: true, force: true });
    });

    test("a passing test whose TITLE says FAILED is never quoted as the reason", () => {
      // The distinguishing observable (rule 4). Both lines exist in the same
      // output; the old code picked the second and the new code picks neither.
      const { repo, result } = failingRun();
      assert.doesNotMatch(result.detail, /^\s*ok \d/m,
        `a passing subtest was reported as the failure: ${result.detail}`);
      assert.doesNotMatch(result.detail, /a file probe reports FAILED/,
        `the verdict quoted a test that passed: ${result.detail}`);
      rmSync(repo, { recursive: true, force: true });
    });

    test("many failures are not reported as one", () => {
      // "1 of 1091 failed" and "300 of 1091 failed" are different situations,
      // and the old shape flattened both into two lines with no count.
      const { repo, result } = failingRun([
        "not ok 4 - the ledger is intact",
        "not ok 5 - the lease is released",
        "not ok 6 - the budget is enforced",
      ]);
      // Four failures in the fixture — `not ok 3` from TAP above plus the three
      // here. Two are quoted, so the verdict must account for the other two.
      assert.match(result.detail, /…and 2 more failing/,
        `the count of failures must survive into the verdict: ${result.detail}`);
      rmSync(repo, { recursive: true, force: true });
    });

    test("a runner that emits no TAP at all still reports something", () => {
      // The fallback must not become the empty string — a FAIL with no reason
      // is the same unactionable verdict from the other direction.
      const repo = repoWith({
        "emit.js": "console.error('Error: the database was unreachable');\nprocess.exit(1);\n",
      });
      const r = check(repo, { run: "node emit.js" });
      assert.equal(r.status, "FAIL");
      assert.match(r.detail, /database was unreachable/, r.detail);
      rmSync(repo, { recursive: true, force: true });
    });
  });

  test("a stated budget cannot smuggle a shell past the injection guard", () => {
    // Adding a knob to a predicate adds a field an attacker controls: `done_when`
    // reaches here from the network (see
    // a-string-from-the-network-is-not-a-command.test.js for that chain). The
    // budget must change how LONG a command may run and nothing about WHAT runs.
    const repo = repoWith();
    const target = join(scratch("stwin-budget-sentinel-"), "pwned");

    const r = check(repo, {
      run: `true; touch ${target}`,
      provenance: "remote",
      timeout_ms: 60_000,
    });

    assert.equal(r.status, "INCONCLUSIVE", `a remote conjunction must still be refused: ${r.detail}`);
    assert.match(r.detail, /refused/, r.detail);
    assert.equal(existsSync(target), false, "the payload executed during verification");

    rmSync(repo, { recursive: true, force: true });
  });
});
