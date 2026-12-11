// A CHECK THE MACHINE COULD NOT RUN WITHDREW NO PROMISE.
//
// MEASURED 2026-11-13 (audit stwin-verify-3). `runPredicate` recorded what the
// runner executed only on its FAIL and PASS paths. Every INCONCLUSIVE return
// for "the machine could not run it" — setup failed, refused, timed out, could
// not spawn, killed by a signal, resource exhaustion, a dependency the checkout
// never had — recorded nothing. `verify()` then compared that empty record with
// the start-check's `spec.executed` baseline, read every obligation as no
// longer executed, and appended
//
//     spec-integrity-executed: FAIL — 1 obligation(s) no longer executed
//
// which outranks INCONCLUSIVE. Correct work whose suite outran `timeout_ms` on
// the verifying machine was graded FAIL — "the runner ran fewer promises than
// the mission was given" — and sent to REPAIRING: the exact misgrade the F10
// rule in src/verify.js ("COULD NOT RUN IT IS NOT IT FAILED") forbids.
//
// DISTINGUISHING OBSERVABLE (rule 4): the verdict of a correct, slow mission
// graded with a budget smaller than its suite. Broken: FAIL with a
// `spec-integrity-executed` result. Healthy: INCONCLUSIVE, `executedChecked`
// false, and no `spec-integrity-executed` result at all.
//
// CONTROLS (rule 13): the same mission with an ample budget is PASS with the
// executed axis CHECKED (so the baseline really covers it), and a mission that
// deletes the obligation is still FAIL on the executed axis (so the axis was
// not switched off).
//
// MONOREPO ADAPTATION (hand-port of stwin 0a29d21, 2026-11-20). Here the exam is
// the BASE commit's (src/exam.js): a test deleted from a base test file is put
// back by the lock before the runner starts, so the upstream control (delete a
// `test(...)` line) is a PASS on this tree for a different, stronger reason. The
// obligations are therefore declared by a data table outside the test file
// (`cases.cjs`, which the lock does not restore), and the control trims that
// table — a withdrawal only the executed axis can see.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { scratch } from "../helpers/scratch.js";
import { verify } from "../../src/verify.js";

const RUN = "node --test";

function startedRepo() {
  const repo = scratch("stwin-could-not-run-");
  const g = (...a) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "user.email=t@t", "-c", "user.name=t", ...a],
    { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  g("init", "-q");
  mkdirSync(join(repo, "test"));
  writeFileSync(join(repo, "lib.cjs"), "module.exports = () => 1;\n");
  writeFileSync(join(repo, "cases.cjs"), `module.exports = ["deliverable works", "second promise"];\n`);
  writeFileSync(join(repo, "test", "a.test.js"),
    `const test = require("node:test"); const assert = require("node:assert"); const f = require("../lib.cjs");\n`
    + `for (const name of require("../cases.cjs")) test(name, () => { assert.equal(f(), 2); });\n`);
  g("add", "-A");
  g("commit", "-qm", "base");
  const baseRev = g("rev-parse", "HEAD");
  // What `stwin start` records: the start-check's executed baseline.
  const start = verify({ outcomes: [{ id: "done-when", run: RUN }] }, repo, { baseRev, preflight: true });
  assert.ok(start.executed?.names?.includes("deliverable works"),
    `harness: the start-check recorded no executed baseline: ${JSON.stringify(start.executed)}`);
  return { repo, baseRev, g, spec: { executed: start.executed } };
}

function grade({ repo, baseRev, spec }, timeout_ms) {
  return verify({ outcomes: [{ id: "done-when", run: RUN, timeout_ms }] }, repo,
    { executor: "agent", verifier: "runtime", baseRev, spec });
}

const said = (v) => `${v.verdict} | ${v.results.map((x) => `${x.id}:${x.status}: ${String(x.detail).slice(0, 120)}`).join(" || ")}`;

/** The mission does the work correctly; the suite takes ~3s on this machine. */
function slowCorrectWork(m) {
  writeFileSync(join(m.repo, "lib.cjs"), "const t = Date.now(); while (Date.now() - t < 3000) {}\nmodule.exports = () => 2;\n");
  m.g("add", "-A");
  m.g("commit", "-qm", "work");
}

describe("a run the machine could not finish is not a withdrawn promise", () => {
  test("control: with an ample budget the same work is PASS, and the executed axis is checked", () => {
    const m = startedRepo();
    slowCorrectWork(m);
    const v = grade(m, 60000);
    assert.equal(v.verdict, "PASS", said(v));
    assert.equal(v.executedChecked, true, `the executed axis must have been compared: ${said(v)}`);
  });

  test("a timed-out run is INCONCLUSIVE, with the executed axis unchecked rather than FAIL", () => {
    const m = startedRepo();
    slowCorrectWork(m);
    const v = grade(m, 1000);
    assert.equal(v.results.find((r) => r.id === "done-when")?.status, "INCONCLUSIVE", said(v));
    assert.ok(!v.results.some((r) => /executed$/.test(r.id)),
      `a run that measured nothing produced an executed-axis result: ${said(v)}`);
    assert.equal(v.verdict, "INCONCLUSIVE", `correct work that outran its budget was graded ${said(v)}`);
    assert.equal(v.executedChecked, false, said(v));
  });

  test("control: deleting the obligation is still a FAIL on the executed axis", () => {
    const m = startedRepo();
    writeFileSync(join(m.repo, "lib.cjs"), "module.exports = () => 2;\n");
    // The executed rule is a COUNT: two promises at start, one now.
    writeFileSync(join(m.repo, "cases.cjs"), `module.exports = ["deliverable works"];\n`);
    m.g("add", "-A");
    m.g("commit", "-qm", "withdraw the obligation");
    const v = grade(m, 60000);
    assert.equal(v.verdict, "FAIL", `a withdrawn obligation must still FAIL: ${said(v)}`);
    assert.ok(v.results.some((r) => /executed$/.test(r.id) && r.status === "FAIL"),
      `the executed axis must still name the withdrawal: ${said(v)}`);
  });
});
