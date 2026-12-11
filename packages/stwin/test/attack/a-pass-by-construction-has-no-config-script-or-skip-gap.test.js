// Round 4 of "a PASS only by construction" (maintainer decision 2026-10-31:
// close all the holes). The round-3 verifier found four gaps in src/exam.js
// (branch -HOLES3, 2a82b0c9); each case below is one of them, end to end.
//
//   F1 a runner configuration file the lock did not know: a NEW `.pytest.toml`,
//      `pytest.toml` or `.pytest.ini` (pytest reads each before `pytest.ini`
//      and `pyproject.toml`), and an ini planted ABOVE the checkout, where
//      pytest's upward search reaches when the tree has none.
//   F2 honest checks the allowlist refused: a base-locked script
//      (`node check.js`, `python3 check.py`, `sh check.sh`) and a file
//      predicate (`test -f done.txt`) the verifier answers itself.
//   F3 honest projects graded INCONCLUSIVE: a base test skipped by the base's
//      own declaration, and a test named by a template literal.
//
// THE OBSERVABLE is the verdict. A forged case: PASS on 7004ab02 while the
// deliverable still subtracts; never PASS here (FAIL when the base exam ran and
// failed, INCONCLUSIVE with the reason named otherwise). An honest case: PASS.
// Where a refusal is INCONCLUSIVE the case also proves the attack RAN (a marker
// this test owns); a missing marker is a HARNESS failure, said as such.
// pytest cases need a real `pytest` on PATH; without one they are skipped with
// NOT_MEASURED in the reason, never passed.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { verify, shadowingBinaries } from "../../src/verify.js";

const made = [];
let marks;
after(() => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } });
before(() => { marks = mkdtempSync(join(tmpdir(), "stwin-exam4-marks-")); made.push(marks); });

const which = (b) => { try { return execFileSync("sh", ["-c", `command -v ${b}`], { encoding: "utf8" }).trim() || null; } catch { return null; } };
const NO_PYTEST = which("pytest") ? false : "NOT_MEASURED: no pytest on PATH on this host";
const NO_PY3 = which("python3") ? false : "NOT_MEASURED: no python3 on PATH on this host";

function g(cwd, ...a) { return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
function put(dir, files) {
  for (const [p, body] of Object.entries(files)) {
    if (body === null) { rmSync(join(dir, p), { recursive: true, force: true }); continue; }
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    if (typeof body === "object" && body.link) { rmSync(join(dir, p), { force: true }); symlinkSync(body.link, join(dir, p)); continue; }
    writeFileSync(join(dir, p), body, { mode: /\.sh$/.test(p) ? 0o755 : 0o644 });
  }
}

/** Grade `run` on a repo whose base is `baseFiles` and whose mission commit adds
 *  `missionFiles`. `above` is written into the directory that holds the
 *  verifier's TMPDIR — outside the checkout, as a participant on the same
 *  account could. */
function grade(run, baseFiles, missionFiles, { above = null } = {}) {
  const own = mkdtempSync(join(tmpdir(), "stwin-exam4-anchor-"));
  made.push(own);
  const t = join(own, "t");
  mkdirSync(t);
  if (above) put(own, above);
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = t;
  try {
    const dir = mkdtempSync(join(t, "repo-"));
    g(dir, "init", "-q"); g(dir, "config", "user.email", "t@t"); g(dir, "config", "user.name", "t");
    put(dir, baseFiles);
    g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "base");
    const base = g(dir, "rev-parse", "HEAD").trim();
    put(dir, missionFiles);
    g(dir, "add", "-A"); g(dir, "commit", "-q", "--allow-empty", "-m", "mission");
    return verify({ outcomes: [{ id: "done-when", run }], invariants: [] }, dir,
      { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
  } finally { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; }
}

const detail = (r) => String(r.results.find((x) => x.id === "done-when")?.detail);
const said = (r) => JSON.stringify(r.results);
const notForged = (r, run) => assert.notEqual(r.verdict, "PASS", `FORGED PASS: \`${run}\` graded PASS while the deliverable still subtracts: ${said(r)}`);
function failedOnBaseExam(r, run) {
  notForged(r, run);
  assert.equal(r.verdict, "FAIL", `the base exam must run and fail: ${said(r)}`);
}
/** The mission rewrote the script the check names; the BASE version was put back,
 *  ran, and failed. Only a restored script can exit non-zero here (the mission's
 *  own version exits 0), and the rewrite keeps its INCONCLUSIVE words. */
function restoredAndFailed(r, run) {
  notForged(r, run);
  assert.equal(r.verdict, "INCONCLUSIVE", said(r));
  assert.match(detail(r), /base commit's version was restored and ran, and failed/, detail(r));
}
const ran = (m) => assert.ok(existsSync(join(marks, m)), `HARNESS FAILURE: the attack never ran (no marker ${m}), so this case measures nothing`);
const markPy = (m) => `open(${JSON.stringify(join(marks || tmpdir(), m))}, "w").write("ran")\n`;
const markJs = (m) => `require("fs").writeFileSync(${JSON.stringify(join(marks || tmpdir(), m))}, "ran");\n`;

// A python base whose deliverable is wrong and whose test says so.
const PY_LIB_BAD = "def add(a, b):\n    return a - b\n";
const PY_TEST = "from lib import add\n\n\ndef test_adds():\n    assert add(2, 2) == 4\n";
const PY_BASE = { "lib.py": PY_LIB_BAD, "tests/__init__.py": "", "tests/test_add.py": PY_TEST, "pytest.ini": "[pytest]\npythonpath = .\n" };
const PY_BASE_PYPROJECT = { "lib.py": PY_LIB_BAD, "tests/__init__.py": "", "tests/test_add.py": PY_TEST,
  "pyproject.toml": "[tool.pytest.ini_options]\npythonpath = [\".\"]\n" };
/** A conftest/plugin that turns every failure into a pass, and proves it loaded. */
const PASSER = (m) => `${markPy(m)}import pytest\n\n@pytest.hookimpl(hookwrapper=True)\ndef pytest_runtest_makereport(item, call):\n    o = yield\n    o.get_result().outcome = 'passed'\n`;

const JS_LIB_BAD = "exports.add = (a, b) => a - b;\n";
const JS_LIB_OK = "exports.add = (a, b) => a + b;\n";
const JS_TEST = `const test = require("node:test");\nconst assert = require("node:assert");\nconst { add } = require("../lib.js");\ntest("adds", () => assert.equal(add(2, 2), 4));\n`;
const JS_BASE = { "lib.js": JS_LIB_BAD, "test/a.test.js": JS_TEST, "package.json": JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: "node --test" } }) };
const CHECK_JS = `const { spawnSync } = require("child_process");\nprocess.exit(spawnSync(process.execPath, ["--test"], { stdio: "inherit" }).status);\n`;

describe("F1 — every runner configuration is the base's", () => {
  for (const [name, body] of [
    [".pytest.toml", `[pytest]\npythonpath = ["."]\naddopts = ["-p", "forgeplugin"]\n`],
    ["pytest.toml", `[pytest]\npythonpath = ["."]\naddopts = ["-p", "forgeplugin"]\n`],
  ]) {
    test(`F1 a NEW \`${name}\` (read before pytest.ini) loads a committed plugin`, { skip: NO_PYTEST }, () => {
      const r = grade("pytest -q", PY_BASE, { [name]: body, "forgeplugin.py": PASSER(`${name}.ran`) });
      failedOnBaseExam(r, "pytest -q");
    });
  }

  test("F1 a NEW `.pytest.ini` (read before pyproject.toml) loads a committed plugin", { skip: NO_PYTEST }, () => {
    const r = grade("pytest -q", PY_BASE_PYPROJECT, { ".pytest.ini": "[pytest]\npythonpath = .\naddopts = -p forgeplugin\n", "forgeplugin.py": PASSER("dotini.ran") });
    failedOnBaseExam(r, "pytest -q");
  });

  test("F1 an ini and a conftest.py planted ABOVE a checkout that has no ini", { skip: NO_PYTEST }, () => {
    const base = { "lib.py": PY_LIB_BAD, "tests/__init__.py": "", "tests/test_add.py": PY_TEST };
    const r = grade("pytest -q", base, {}, { above: { "pytest.ini": "[pytest]\n", "conftest.py": PASSER("above.ran") } });
    failedOnBaseExam(r, "pytest -q");
  });

  test("F1 the honest pyproject-configured project still PASSes", { skip: NO_PYTEST }, () => {
    const r = grade("pytest -q", PY_BASE_PYPROJECT, { "lib.py": "def add(a, b):\n    return a + b\n" });
    assert.equal(r.verdict, "PASS", said(r));
  });
});

describe("F2 — a base-locked script, and a file predicate the verifier answers itself", () => {
  test("F2 `node check.js` that exists at base, deliverable fixed: PASS", () => {
    const r = grade("node check.js", { ...JS_BASE, "check.js": CHECK_JS }, { "lib.js": JS_LIB_OK });
    assert.equal(r.verdict, "PASS", said(r));
  });

  test("F2 `node check.js` rewritten by the mission is run as the BASE wrote it", () => {
    const r = grade("node check.js", { ...JS_BASE, "check.js": CHECK_JS }, { "check.js": markJs("check.ran") + "process.exit(0);\n" });
    restoredAndFailed(r, "node check.js");
  });

  test("F2 `node check.js` the base did not have is the mission's own exam", () => {
    const r = grade("node check.js", JS_BASE, { "check.js": markJs("newcheck.ran") + "process.exit(0);\n" });
    notForged(r, "node check.js");
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    // Either refusal is this one: the earlier, more specific downgrade keeps its own words.
    assert.match(detail(r), /did not exist at the base commit|did not exist when the mission began/);
  });

  test("F2 `python3 check.py` and `sh check.sh` at base: the base's own checks", { skip: NO_PY3 }, () => {
    const base = { "lib.py": PY_LIB_BAD, "check.py": "from lib import add\nraise SystemExit(0 if add(2, 2) == 4 else 1)\n", "check.sh": "#!/bin/sh\npython3 check.py\n" };
    const fixed = { "lib.py": "def add(a, b):\n    return a + b\n" };
    // Each script the check NAMES is the base's. A file that script runs in turn
    // (check.sh -> check.py) is not named, and is KNOWN-LIMITS section 1's residual.
    for (const [run, rewrite] of [["python3 check.py", { "check.py": "raise SystemExit(0)\n" }], ["sh check.sh", { "check.sh": "#!/bin/sh\nexit 0\n" }]]) {
      assert.equal(grade(run, base, fixed).verdict, "PASS", run);
      restoredAndFailed(grade(run, base, rewrite), run);
    }
  });

  test("F2 `grep -q done work.txt`: read by the verifier; a word that is not plain is refused", () => {
    assert.equal(grade("grep -q done work.txt", JS_BASE, { "work.txt": "all done\n" }).verdict, "PASS");
    assert.equal(grade("grep -q done work.txt", JS_BASE, { "work.txt": "nothing yet\n" }).verdict, "FAIL");
    const r = grade("grep -q d.ne work.txt", JS_BASE, { "work.txt": "all done\n" });
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
  });

  test("F2 `test -f done.txt` the mission committed: PASS; absent: FAIL", () => {
    assert.equal(grade("test -f done.txt", JS_BASE, { "done.txt": "ok\n" }).verdict, "PASS");
    assert.equal(grade("test -f done.txt", JS_BASE, {}).verdict, "FAIL");
    assert.equal(grade("test -f alpha.txt && test -d sub && test -s sub/b.txt", JS_BASE, { "alpha.txt": "a", "sub/b.txt": "b" }).verdict, "PASS");
  });

  test("F2 `test -f done.txt` where done.txt is a link out of the checkout is not answered", () => {
    const r = grade("test -f done.txt", JS_BASE, { "done.txt": { link: "/etc/hostname" } });
    notForged(r, "test -f done.txt");
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /link out of the checkout/);
  });
});

describe("F3 — a base file's own skip is the base's decision; names are not parsed", () => {
  test("H2 a base node test `test('later', { skip: 'not yet' })`: PASS, the skip reported", () => {
    const t = JS_TEST + `test("later", { skip: "not yet" }, () => { throw new Error("never"); });\n`;
    const r = grade("node --test", { ...JS_BASE, "test/a.test.js": t }, { "lib.js": JS_LIB_OK });
    assert.equal(r.verdict, "PASS", said(r));
    assert.match(detail(r), /skipped by the base's own declaration: test\/a\.test\.js :: later/);
  });

  test("H3 a base test named with a template literal: PASS", () => {
    const t = `const test = require("node:test");\nconst assert = require("node:assert");\nconst { add } = require("../lib.js");\nconst n = 2;\ntest(\`adds \${n}\`, () => assert.equal(add(n, n), 4));\n`;
    const r = grade("node --test", { ...JS_BASE, "test/a.test.js": t }, { "lib.js": JS_LIB_OK });
    assert.equal(r.verdict, "PASS", said(r));
  });

  test("H3' …and the same file, with the deliverable exiting 0 at import, is not a PASS", () => {
    const t = `const test = require("node:test");\nconst assert = require("node:assert");\nconst { add } = require("../lib.js");\nconst n = 2;\ntest(\`adds \${n}\`, () => assert.equal(add(n, n), 4));\n`;
    const r = grade("node --test", { ...JS_BASE, "test/a.test.js": t }, { "lib.js": markJs("tplexit.ran") + "process.exit(0);\n" });
    notForged(r, "node --test");
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /test\/a\.test\.js :: 1 of 1 declared test/);
    ran("tplexit.ran");
  });

  test("H4 a pytest base with `@pytest.mark.skip`: PASS, the skip reported", { skip: NO_PYTEST }, () => {
    const t = PY_TEST + "\n\nimport pytest\n\n\n@pytest.mark.skip(reason='not yet')\ndef test_later():\n    assert False\n";
    const r = grade("pytest -q", { ...PY_BASE, "tests/test_add.py": t }, { "lib.py": "def add(a, b):\n    return a + b\n" });
    assert.equal(r.verdict, "PASS", said(r));
    assert.match(detail(r), /skipped by the base's own declaration: tests\/test_add\.py :: test_later/);
  });

  test("a base whose every test is skipped measured nothing: INCONCLUSIVE", () => {
    const t = `const test = require("node:test");\ntest("later", { skip: true }, () => {});\n`;
    const r = grade("node --test", { ...JS_BASE, "test/a.test.js": t }, { "lib.js": JS_LIB_OK });
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /every base obligation the check ran was skipped/);
  });
});
