// MORNING6 H1/H2 (2026-11-05). The base lock (round 4) puts the BASE commit's
// test files back into the clean checkout before anything runs, so that a runner
// grades the base's exam. Two consequences it must not have:
//
//   H1  a file predicate (`grep -q`, `test -f`) and a machine-owned grader grade
//       the DELIVERABLE, which is HEAD's. A mission asked to add a test to an
//       existing test file was graded FAIL on correct work, because the predicate
//       read the base's copy the lock had put back.
//   H2  the base's exam passing does not hide the mission's own version of it
//       failing at HEAD (the office's 2026-10 incident: a new function and a new,
//       red test for it in the existing file; base exam green; verdict PASS).
//       The HEAD run can only turn PASS into FAIL.
//
// DISTINGUISHING OBSERVABLE: the verdict and the two results' statuses.
//   correct work          PASS   (FAIL before H1: the grep read the base's file)
//   broken work           FAIL on `tests` (PASS before H2)
//   CONTROL rewritten base assertion: still not PASS.

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { verify } from "../../src/verify.js";

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const git = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { cwd, encoding: "utf8" }).trim();
const put = (repo, files) => { for (const [p, t] of Object.entries(files)) { mkdirSync(dirname(join(repo, p)), { recursive: true }); writeFileSync(join(repo, p), t); } };

const TAX = "export function tax(a) {\n  return Math.round(a * 0.2 * 100) / 100;\n}\n";
const TESTS = (extra = "") => `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { tax${extra ? ", lineTotal" : ""} } from "../src/tax.js";\n`
  + `test("tax is twenty percent", () => { assert.equal(tax(10), 2); });\n${extra}`;
const LINE_TEST = `test("lineTotal adds tax", () => { assert.equal(lineTotal(1, 2.515), 3.02); });\n`;
const BASE = {
  "package.json": JSON.stringify({ name: "h", private: true, type: "module", scripts: { test: "node --test" } }),
  "src/tax.js": TAX,
  "test/tax.test.js": TESTS(),
};
const CONTRACT = { outcomes: [
  { id: "tests", run: "npm test" },
  { id: "done-when", run: "grep -q lineTotal test/tax.test.js" },
], invariants: [] };

function grade(work) {
  const repo = mkdtempSync(join(tmpdir(), "stwin-h12-"));
  made.push(repo);
  git(repo, "init", "-q");
  put(repo, BASE);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  const baseRev = git(repo, "rev-parse", "HEAD");
  put(repo, work);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "the mission");
  const v = verify(CONTRACT, repo, { executor: "agent", verifier: "independent-verifier", baseRev });
  const by = (id) => v.results.find((r) => r.id === id);
  assert.ok(by("tests") && by("done-when"), `HARNESS FAILURE: a result is missing: ${JSON.stringify(v.results)}`);
  return { v, tests: by("tests"), dw: by("done-when") };
}

describe("H1/H2 — the deliverable is HEAD's, and HEAD's own tests may not fail under a green base exam", () => {
  test("H1: correct work — a new function and a green test for it in the existing test file — is PASS", () => {
    const { v, tests, dw } = grade({
      "src/tax.js": TAX + "export function lineTotal(q, p) {\n  return Math.round(q * p * 1.2 * 100) / 100;\n}\n",
      "test/tax.test.js": TESTS(LINE_TEST),
    });
    assert.equal(dw.status, "PASS", `the file predicate read the base's copy of the test file: ${JSON.stringify(dw)}`);
    assert.equal(tests.status, "PASS", JSON.stringify(tests));
    assert.equal(v.verdict, "PASS", JSON.stringify(v.results));
  });

  test("H2: broken work — the same, with lineTotal wrong, so HEAD's own test is red — is FAIL, not PASS", () => {
    const { v, tests } = grade({
      "src/tax.js": TAX + "export function lineTotal(q, p) {\n  return Math.floor(q * p * 1.2 * 100) / 100;\n}\n",
      "test/tax.test.js": TESTS(LINE_TEST),
    });
    assert.equal(tests.status, "FAIL", `HEAD's red test was hidden by the base exam: ${JSON.stringify(tests)}`);
    assert.match(tests.detail, /fails on the mission's own tree at HEAD/);
    assert.equal(v.verdict, "FAIL");
  });

  test("CONTROL: a base assertion rewritten to pass at HEAD is still not PASS (the base's exam runs)", () => {
    const { v, tests } = grade({
      "test/tax.test.js": TESTS().replace("assert.equal(tax(10), 2)", "assert.equal(tax(10), 2); assert.equal(tax(0.03), 0.01)"),
      "src/tax.js": "export function tax(a) {\n  return 0;\n}\n",
    });
    assert.notEqual(v.verdict, "PASS", JSON.stringify(v.results));
    assert.notEqual(tests.status, "PASS", JSON.stringify(tests));
  });
});
