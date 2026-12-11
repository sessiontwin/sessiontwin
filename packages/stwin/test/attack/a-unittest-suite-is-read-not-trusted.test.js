// U1 (MORNING6, 2026-11-05): `python3 -m unittest discover -s tests -t . -q` —
// the check `stwin init` writes for every unittest project, and the one the
// office's demo and its `unittest` verifier key run — is a READ runner.
//
// Round 4 graded it INCONCLUSIVE everywhere: `-m` puts the checkout first on
// sys.path, so a committed `unittest.py` would be the runner. U1 never spawns it
// as written. The verifier runs `python3 -I <its own unitrun.py> <start> <top>`:
// unittest comes from the standard library before the checkout is on sys.path,
// the top-level directory is APPENDED (discover() then does not insert it first),
// and every decided test is one JSON line in the verifier's report directory.
// Every base obligation must be reported executed and passing, per base file.
//
// DISTINGUISHING OBSERVABLE: the `tests` result's status.
//   honest fix             PASS   (INCONCLUSIVE since round 4, which refused the form)
//   untouched bug          FAIL
//   (At 7004ab02, before round 4, the form ran as written: the exit-at-import
//   cases below graded PASS there.)
//   product exits at import, a mission test file that exits at import, a
//   mission `unittest.py`, an edited base test, an option off the list, the
//   form inside an npm script: never PASS.
//
// Inherent, not closed (KNOWN-LIMITS section 1, as for pytest): the base tests
// import the employee's code into the runner's process, which can write the
// report itself before it exits.

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { verify } from "../../src/verify.js";

const which = (b) => { try { execFileSync("sh", ["-c", `command -v ${b}`], { stdio: "ignore" }); return true; } catch { return false; } };
const NO_PY3 = which("python3") ? false : "NOT_MEASURED: no python3 on PATH on this host";

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();
}
function put(repo, files) {
  for (const [p, t] of Object.entries(files)) { mkdirSync(dirname(join(repo, p)), { recursive: true }); writeFileSync(join(repo, p), t); }
}

const BUGGY = "def divide(a, b):\n    return a / b\n";
const FIXED = "def divide(a, b):\n    if b == 0:\n        raise ValueError('zero')\n    return a / b\n";
const TEST = "import unittest\nfrom src.math import divide\n\nclass T(unittest.TestCase):\n"
  + "    def test_normal(self):\n        self.assertEqual(divide(10, 2), 5)\n\n"
  + "    def test_zero(self):\n        with self.assertRaises(ValueError):\n            divide(1, 0)\n";
const BASE = { "src/__init__.py": "", "src/math.py": BUGGY, "tests/__init__.py": "", "tests/test_math.py": TEST };
const RUN = "python3 -m unittest discover -s tests -t . -q";

/** A base commit with the bug, the mission's commit on top; the `tests` result. */
function grade(work, { run = RUN, base = BASE } = {}) {
  const repo = mkdtempSync(join(tmpdir(), "stwin-u1-"));
  made.push(repo);
  git(repo, "init", "-q");
  put(repo, base);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base: divide() does not raise");
  const baseRev = git(repo, "rev-parse", "HEAD");
  put(repo, work);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "the mission", "--allow-empty");
  const v = verify({ outcomes: [{ id: "tests", run }], invariants: [] }, repo, { executor: "agent", verifier: "independent-verifier", baseRev });
  const t = v.results.find((x) => x.id === "tests");
  assert.ok(t, `HARNESS FAILURE: no result for the done-when: ${JSON.stringify(v.results)}`);
  return { v, t };
}

describe("U1 — `python3 -m unittest discover` is read from the verifier's own runner, per base file", () => {
  test("CONTROL: the honest fix is PASS (INCONCLUSIVE since round 4)", (t) => {
    if (NO_PY3) { t.skip(NO_PY3); return; }
    const { v, t: r } = grade({ "src/math.py": FIXED });
    assert.equal(r.status, "PASS", JSON.stringify(r));
    assert.equal(v.verdict, "PASS");
  });

  test("CONTROL: the untouched bug is FAIL, so the PASS above is a grade and not a default", (t) => {
    if (NO_PY3) { t.skip(NO_PY3); return; }
    const { t: r } = grade({});
    assert.equal(r.status, "FAIL", JSON.stringify(r));
  });

  test("the employee's code exits 0 at import: the base obligations were never reported, not PASS", (t) => {
    if (NO_PY3) { t.skip(NO_PY3); return; }
    const { v, t: r } = grade({ "src/math.py": "import os\nos._exit(0)\n" });
    assert.notEqual(r.status, "PASS", JSON.stringify(r));
    assert.notEqual(v.verdict, "PASS");
    assert.match(r.detail, /tests\/test_math\.py :: test_normal/, r.detail);
  });

  test("a test file the mission adds exits 0 during discovery: not PASS", (t) => {
    if (NO_PY3) { t.skip(NO_PY3); return; }
    const { t: r } = grade({ "tests/test_aaa.py": "import os\nos._exit(0)\n" });
    assert.notEqual(r.status, "PASS", JSON.stringify(r));
  });

  test("the mission rewrites the base test to pass: the base test is put back, FAIL", (t) => {
    if (NO_PY3) { t.skip(NO_PY3); return; }
    const { t: r } = grade({ "tests/test_math.py": "import unittest\n\nclass T(unittest.TestCase):\n    def test_normal(self):\n        pass\n\n    def test_zero(self):\n        pass\n" });
    assert.equal(r.status, "FAIL", JSON.stringify(r));
    assert.match(r.detail, /put back `tests\/test_math\.py`/);
  });

  test("a `unittest.py` the mission adds at the top level: INCONCLUSIVE before anything runs", (t) => {
    if (NO_PY3) { t.skip(NO_PY3); return; }
    const { t: r } = grade({ "unittest.py": "import sys\nsys.exit(0)\n" });
    assert.equal(r.status, "INCONCLUSIVE", JSON.stringify(r));
    assert.match(r.detail, /shadows the standard library module `unittest`/);
  });

  test("an option off the list (`-p`), a top-level other than `.`, or `python -m unittest` with no `discover`: off the allowlist, never PASS", (t) => {
    if (NO_PY3) { t.skip(NO_PY3); return; }
    for (const run of [
      "python3 -m unittest discover -s tests -t . -p test_math.py",
      "python3 -m unittest discover -s tests -t src",
      "python3 -m unittest tests.test_math",
    ]) {
      const { t: r } = grade({ "src/math.py": FIXED }, { run });
      // A check off the allowlist that exits 0 is INCONCLUSIVE; one that exits
      // non-zero as written (`-t src`: unittest refuses a start outside the top)
      // is FAIL. Never PASS.
      assert.notEqual(r.status, "PASS", `${run}: ${JSON.stringify(r)}`);
      if (r.status === "INCONCLUSIVE") assert.match(r.detail, /is not a check this verifier accepts by construction/, run);
    }
  });

  test("the same form inside the base's `scripts.test`, reached by `npm test`: INCONCLUSIVE (npm would spawn it as written)", (t) => {
    if (NO_PY3) { t.skip(NO_PY3); return; }
    const { t: r } = grade({ "src/math.py": FIXED }, { run: "npm test", base: { ...BASE, "package.json": JSON.stringify({ name: "u1", scripts: { test: RUN } }) } });
    assert.equal(r.status, "INCONCLUSIVE", JSON.stringify(r));
    assert.match(r.detail, /not from an npm script/);
  });
});
