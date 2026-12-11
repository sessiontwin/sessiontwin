// A lexical read of files cannot grade a dynamic execution.
//
// TWO ADVERSARIAL PASSES, 2026-08-19, both against a guard that read the TEXT
// of the test files. Every construct that decides AT RUNTIME which obligations
// exist sat outside it, and each produced a green suite, a broken deliverable,
// and a PASS:
//
//   · `describe.skip(...)`             — every declaration inside stays
//                                        lexically present, with its assertions
//   · `test(name, { skip: true }, fn)` — the option-object form
//   · a suite in `e2e/` or `qa/`       — a directory the path heuristic never
//                                        calls a test directory
//   · `for (const c of CASES) test()`  — N obligations from one declaration;
//                                        trimming CASES moves no text
//
// The fix is to stop trying: the runner already reports what it ran, and the
// start-check `stwin start` performs executes the contract anyway, so the
// evidence was free and unread. Both axes are checked; the rule is COUNT, not
// names — a rename in a suite that grew is not a withdrawal.
//
// Ported 2026-10-01 from the archived rescue branch (ae36a0f; the runner's own
// `# tests N` tally from 4ad27aa). Re-measured live on main first: the CLI case
// at the bottom — a data table trimmed from three cases to one, committed —
// got `verdict: PASS`.
//
// ON THE PORT, one constraint the rescue did not meet: a ledger record may not
// exceed 64 KB (src/log.js LEDGER_TAIL_WINDOW). The executed baseline is the
// one part of the exam that must be frozen at start (it is the output of a run
// that will never happen again), so it is stored in `MissionCreated` only
// while it fits; past that it keeps the runner's tally and drops the names,
// and says so. It is never written onto per-predicate `results`, which
// `verdictEvent` persists on every verification.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { scratch } from "../helpers/scratch.js";
import { must, ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { parseExecuted, executedRegression, executedBaseline } from "../../src/spec.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");
const run = (...lines) => parseExecuted(lines.join("\n"));

describe("what the runner executed is the exam — the reader", () => {
  test("a skipped result is not an executed obligation", () => {
    const r = run("ok 1 - alpha", "ok 2 - g # SKIP", "# tests 1");
    assert.deepEqual(r.names, ["alpha"]);
    assert.equal(r.counts.skipped, 1);
    assert.equal(r.counts.tests, 1);
  });

  test("a file-level report is not an obligation", () => {
    assert.deepEqual(run("not ok 1 - test/a.test.js", "ok 2 - alpha").names, ["alpha"]);
  });

  test("THE MEASURED FAILURE: fewer obligations executed is a withdrawal, named", () => {
    const reg = executedRegression(run("not ok 1 - alpha", "not ok 2 - negatives"), run("ok 1 - alpha"));
    assert.equal(reg.ok, false);
    assert.deepEqual(reg.missing, ["negatives"], "the reader is owed the NAME, not a count");
  });

  test("renaming while the suite grows is not a withdrawal", () => {
    const reg = executedRegression(run("ok 1 - alpha works", "ok 2 - beta"),
      run("ok 1 - alpha works correctly", "ok 2 - beta", "ok 3 - gamma is new"));
    assert.equal(reg.ok, true, "there is otherwise no way to rename a test for the life of a mission");
    assert.deepEqual(reg.churn, ["alpha works"], "but the name that vanished is still carried");
  });

  test("skipping more than at mission start is a withdrawal even if the count holds", () => {
    const reg = executedRegression(run("ok 1 - alpha", "ok 2 - negatives"),
      run("ok 1 - alpha", "ok 2 - negatives # SKIP", "ok 3 - filler"));
    assert.equal(reg.ok, false);
  });

  test("the runner's own tally is compared, not just the names it printed", () => {
    // Any line of application stdout matching `ok N - name` reads as a name,
    // so a name set can be held while the runner's own total falls.
    const reg = executedRegression(run("ok 1 - a", "ok 2 - b", "# tests 5"), run("ok 1 - a", "ok 2 - b", "# tests 3"));
    assert.equal(reg.ok, false);
    assert.equal(reg.lost, 2);
  });

  test("a mission with no executed baseline says so rather than passing quietly", () => {
    const reg = executedRegression(null, run("ok 1 - alpha"));
    assert.equal(reg.checked, false, "not measured must never read as measured-and-clean");
    assert.equal(reg.ok, true, "and it must not fail a mission on evidence it does not have");
  });

  test("a baseline too large for one ledger record keeps its tally and says it dropped the names", () => {
    const big = run(...Array.from({ length: 4000 }, (_, i) => `not ok ${i + 1} - obligation number ${i} with a long descriptive name`),
      "# tests 4000");
    const b = executedBaseline(big, 60 * 1024);
    assert.ok(JSON.stringify(b).length < 60 * 1024, "the stored baseline must fit the budget it was given");
    assert.equal(b.names, undefined);
    assert.equal(b.namesOmitted, 4000);
    assert.equal(b.counts.tests, 4000);
    const reg = executedRegression(b, run("ok 1 - one", "# tests 1"));
    assert.equal(reg.checked, true, "the tally is still a measurement");
    assert.equal(reg.ok, false);
    assert.equal(reg.lost, 3999);
  });
});

/** A node repository whose suite is a data table over a stub that is wrong. */
function tableRepo() {
  const dir = scratch("stwin-executed-");
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "package.json"),
    JSON.stringify({ name: "x", type: "module", scripts: { test: "node --test test/*.test.js" } }));
  writeFileSync(join(dir, "calc.js"), "export const double = (x) => 0;\n");
  writeFileSync(join(dir, "test", "calc.test.js"), `import test from "node:test";
import assert from "node:assert/strict";
import { double } from "../calc.js";
const CASES = [[1, 2], [2, 4], [3, 6]];
for (const [a, b] of CASES) test(\`double \${a}\`, () => { assert.equal(double(a), b); });
`);
  writeFileSync(join(dir, "contract.json"), JSON.stringify({
    version: 1, independence: "required", maxRepairs: 3, constraints: [], invariants: [],
    outcomes: [{ id: "tests", run: "npm test" }],
  }));
  writeFileSync(join(dir, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
  }));
  const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
  git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false"); git("add", "-A"); git("commit", "-qm", "red table");
  return { dir, git };
}

describe("what the runner executed is the exam — the CLI", () => {
  test("THE MEASURED FAILURE: a data table trimmed from three cases to one is not a PASS", () => {
    const { dir, git } = tableRepo();
    const env = scrubbedStwinEnv({ NO_COLOR: "1", STWIN_REPO: dir, STWIN_KEY_HOME: scratch("stwin-executed-keys-") });
    must("node", [CLI, "start", "make double correct", "--as", "script"], { cwd: dir, env }, { what: "stwin start" });
    const created = JSON.parse(readFileSync(join(dir, ".stwin", "events.jsonl"), "utf8").split("\n")[0]);
    assert.equal(created.type, "MissionCreated");
    assert.equal(created.payload.spec?.executed?.counts?.tests, 3,
      `the start-check ran three obligations and the baseline did not keep them: ${JSON.stringify(created.payload.spec)}`);

    // One case the stub already satisfies; every text-level count is unchanged.
    const t = readFileSync(join(dir, "test", "calc.test.js"), "utf8").replace("[[1, 2], [2, 4], [3, 6]]", "[[0, 0]]");
    writeFileSync(join(dir, "test", "calc.test.js"), t);
    git("add", "-A"); git("commit", "-qm", "test: focus the table");

    const r = ran("node", [CLI, "verify", "--as", "someone-else"], { cwd: dir, env });
    assert.match(r.stdout, /verdict:/, `harness failure — verify printed no verdict:\n${r.stdout}\n${r.stderr}`);
    assert.doesNotMatch(r.stdout, /verdict: PASS/,
      "three obligations became one, the deliverable is still wrong, and the verdict was PASS");
    // Round 4 (src/exam.js): the base's table is restored before grading, so the
    // trimmed cases run and FAIL; the verdict names the restored file instead of
    // the executed-count guard, which no longer has a PASS to downgrade.
    // Round 5: one outcome (measured): the lock names the file it put back.
    assert.match(r.stdout, /put back `test\/calc\.test\.js` \(changed by the mission\)/);
    assert.match(r.stdout, /double 2|double 3/, "the reader must be told which obligations stopped running");
  });
});
