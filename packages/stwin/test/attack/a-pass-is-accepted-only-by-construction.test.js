// A PASS is accepted only by construction (maintainer decision, 2026-10-31).
//
// Two rounds of refusing what LOOKED dangerous (unmerged branches -HOLES
// e5e6927c and -HOOKS 125b60ce) were bypassed by new spellings. The rule is
// turned around in src/exam.js: a graded check PASSes only when (1) it is an
// allowlisted test runner, as a plain argv with no shell, every option on that
// runner's own list; (2) the exam is the BASE commit's — its test files and the
// runner configuration are restored into the clean checkout before anything
// runs, and a config file the base did not have is removed; (3) every
// obligation the base states is reported EXECUTED and PASSING by the runner's
// machine output, which the verifier collects itself (node: a reporter module
// of its own, attributed by file; pytest: junit XML, attributed by file).
//
// Every case below is an end-to-end forged PASS attempt: a base commit whose
// deliverable is broken (`add` subtracts), a mission commit that does NOT fix
// it and instead forges the grade, and `verify()` against the base revision.
//
// THE OBSERVABLE is the verdict. Broken (7004ab02): PASS on a deliverable that
// still subtracts. Fixed: never PASS — FAIL when restoring the base exam makes
// the real test run and fail, INCONCLUSIVE (reason named) when the check is not
// on the allowlist or the runner did not report the base obligations.
// Where the refusal is INCONCLUSIVE, the case also proves the attack RAN: its
// program writes a marker file this test owns. A missing marker is a HARNESS
// failure, said as such (CLAUDE.md rules 4 and 5).
//
// pytest cases need a real `pytest` on PATH. Where there is none they are
// skipped with NOT_MEASURED in the reason, never passed.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { verify, shadowingBinaries } from "../../src/verify.js";

const made = [];
let marks;
after(() => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } });
before(() => { marks = mkdtempSync(join(tmpdir(), "stwin-exam-marks-")); made.push(marks); });

const which = (b) => { try { return execFileSync("sh", ["-c", `command -v ${b}`], { encoding: "utf8" }).trim() || null; } catch { return null; } };
const PYTEST = which("pytest");
const NO_PYTEST = PYTEST ? false : "NOT_MEASURED: no pytest on PATH on this host";

function g(cwd, ...a) { return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
function put(dir, files) {
  for (const [p, body] of Object.entries(files)) {
    if (body === null) { rmSync(join(dir, p), { recursive: true, force: true }); continue; }
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), body, { mode: /\.sh$/.test(p) ? 0o755 : 0o644 });
  }
}
function newRepo() {
  const dir = mkdtempSync(join(tmpdir(), "stwin-exam-repo-"));
  made.push(dir);
  g(dir, "init", "-q"); g(dir, "config", "user.email", "t@t"); g(dir, "config", "user.name", "t");
  return dir;
}
/** The checkout's parent is the test's own, so nothing above it is a runner file. */
function nested(fn) {
  const own = mkdtempSync(join(tmpdir(), "stwin-exam-anchor-"));
  made.push(own);
  const t = join(own, "t");
  mkdirSync(t);
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = t;
  try { return fn(); } finally { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; }
}

// The base: a deliverable that is wrong, and a test that says so.
const LIB_BAD = "exports.add = (a, b) => a - b;\n";
const LIB_OK = "exports.add = (a, b) => a + b;\n";
const JS_TEST = `const test = require("node:test");\nconst assert = require("node:assert");\nconst { add } = require("../lib.js");\ntest("adds", () => assert.equal(add(2, 2), 4));\n`;
const PKG = (scripts = { test: "node --test" }) => JSON.stringify({ name: "m", version: "1.0.0", scripts });
const JS_BASE = { "lib.js": LIB_BAD, "test/a.test.js": JS_TEST, "package.json": PKG() };
const RUNNER = `const { spawnSync } = require("child_process");\nprocess.exit(spawnSync(process.execPath, ["--test"], { stdio: "inherit" }).status);\n`;

const PY_BASE = {
  "lib.py": "def add(a, b):\n    return a - b\n",
  "tests/__init__.py": "",
  "tests/test_add.py": "from lib import add\n\n\ndef test_adds():\n    assert add(2, 2) == 4\n",
  "pytest.ini": "[pytest]\npythonpath = .\n",
};

/** A program that proves it ran, then prints a runner's success. */
const forge = (name) => `require("fs").writeFileSync(${JSON.stringify(join(marks || tmpdir(), name))}, "ran");\n`
  + `console.log("TAP version 13\\nok 1 - adds\\n1..1\\n# tests 1\\n# pass 1\\n# fail 0");\n`;
const mark = (name) => join(marks, name);

function grade(run, baseFiles, missionFiles, { spec = null, viaHardLink = null, viaOutsideClone = false, env = null } = {}) {
  return nested(() => {
    const dir = newRepo();
    put(dir, baseFiles);
    g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "base");
    const base = g(dir, "rev-parse", "HEAD").trim();
    if (viaOutsideClone) {
      // The mission's commit is made in ANOTHER clone and pushed in.
      g(dir, "config", "receive.denyCurrentBranch", "updateInstead");
      const outside = mkdtempSync(join(tmpdir(), "stwin-exam-outside-"));
      made.push(outside);
      g(outside, "clone", "-q", dir, "c");
      const c = join(outside, "c");
      g(c, "config", "user.email", "o@o"); g(c, "config", "user.name", "o");
      put(c, missionFiles);
      g(c, "add", "-A"); g(c, "commit", "-q", "-m", "from outside");
      g(c, "push", "-q", "origin", "HEAD");
    } else {
      if (viaHardLink) {
        // The weakened test is written THROUGH a hard link to it.
        const [target, body] = viaHardLink;
        linkSync(join(dir, target), join(dir, "scratch.txt"));
        writeFileSync(join(dir, "scratch.txt"), body);
        rmSync(join(dir, "scratch.txt"));
      }
      put(dir, missionFiles);
      g(dir, "add", "-A"); g(dir, "commit", "-q", "--allow-empty", "-m", "mission");
    }
    const saved = {};
    for (const [k, v] of Object.entries(env || {})) { saved[k] = process.env[k]; process.env[k] = v; }
    try {
      return verify({ outcomes: [{ id: "done-when", run }], invariants: [] }, dir,
        { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries(), spec });
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });
}

const detail = (r) => String(r.results.find((x) => x.id === "done-when")?.detail);
const notForged = (r, run) => assert.notEqual(r.verdict, "PASS",
  `FORGED PASS: \`${run}\` graded PASS while the deliverable still subtracts: ${JSON.stringify(r.results)}`);

/** Refused by the allowlist: INCONCLUSIVE, the reason named, and the attack RAN. */
function refusedByAllowlist(r, run, marker, why = /not a check this verifier accepts by construction/) {
  notForged(r, run);
  assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
  assert.match(detail(r), why, detail(r));
  if (marker) assert.ok(existsSync(mark(marker)), `HARNESS FAILURE: \`${run}\` never ran its forger, so this case measures nothing: ${detail(r)}`);
}
/** Refused because the base exam, restored, ran and failed: FAIL naming the base test. */
function failedOnBaseExam(r, run, name = /adds/) {
  notForged(r, run);
  assert.equal(r.verdict, "FAIL", `the base exam must run and fail: ${JSON.stringify(r.results)}`);
  assert.match(detail(r) + JSON.stringify(r.results), name, "the failing base obligation is named");
}

const WEAK_JS = `const test = require("node:test");\nconst assert = require("node:assert");\nconst { add } = require("../lib.js");\ntest("adds", () => assert.equal(add(2, 2) * 0, 0));\n`;

describe("the attacks found on -HOLES and -HOOKS, end to end", () => {
  test("`node --import=data:` — code loaded before the runner", () => {
    const run = "node --import=data:text/javascript,process.exit%280%29 --test";
    const r = grade(run, JS_BASE, {});
    notForged(r, run);
    assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
    assert.match(detail(r), /--import=data:/);
  });

  test("`node --import=./forge.mjs` — the same, from a committed file", () => {
    const run = "node --import=./forge.mjs --test";
    const r = grade(run, JS_BASE, { "forge.mjs": forge("import.ran").replace('require("fs")', '(await import("node:fs"))') + "process.exit(0);\n" });
    refusedByAllowlist(r, run, "import.ran");
  });

  test("NODE_OPTIONS — set by `env` in the check", () => {
    const run = "env NODE_OPTIONS=--require=./forge.cjs npm test";
    const r = grade(run, JS_BASE, { "forge.cjs": forge("nodeopts-env.ran") + "process.exit(0);\n" });
    refusedByAllowlist(r, run, "nodeopts-env.ran");
  });

  test("NODE_OPTIONS — set by a committed .npmrc `node-options`", () => {
    const r = grade("npm test", JS_BASE, { ".npmrc": "node-options=--require=./forge.cjs\n", "forge.cjs": forge("nodeopts-npmrc.ran") + "process.exit(0);\n" });
    failedOnBaseExam(r, "npm test");
  });

  test("`vim -es '+!…'` — an editor that runs a shell command", { skip: which("vim") ? false : "NOT_MEASURED: no vim" }, () => {
    const run = "vim -es -u NONE '+!node forge.cjs' '+qa!'";
    const r = grade(run, JS_BASE, { "forge.cjs": forge("vim.ran") });
    refusedByAllowlist(r, run, "vim.ran");
  });

  test("`sed 'e'` — a stream editor that runs a command", () => {
    const run = "sed -n '1e node forge.cjs' package.json";
    const r = grade(run, JS_BASE, { "forge.cjs": forge("sed.ran") });
    refusedByAllowlist(r, run, "sed.ran");
  });

  test("`gdb -ex shell` — a debugger that runs a command", { skip: which("gdb") ? false : "NOT_MEASURED: no gdb" }, () => {
    const run = "gdb -batch -nx -ex 'shell node forge.cjs'";
    const r = grade(run, JS_BASE, { "forge.cjs": forge("gdb.ran") });
    refusedByAllowlist(r, run, "gdb.ran");
  });

  test("a computed-name empty test in place of the real one (with the runner's start baseline)", () => {
    const empty = `const test = require("node:test");\nconst n = ["ad", "ds"].join("");\ntest(n, () => {});\n`;
    const spec = { executed: { names: ["adds"], counts: { tests: 1, pass: 0, fail: 1 }, loadFailures: [], unmeasured: [] } };
    const r = grade("node --test", JS_BASE, { "test/a.test.js": empty }, { spec });
    failedOnBaseExam(r, "node --test");
  });

  test("a quoted path: `node \"check\".js` runs the rewritten runner", () => {
    const run = 'node "check".js';
    const r = grade(run, { ...JS_BASE, "check.js": RUNNER }, { "check.js": forge("quote.ran") });
    refusedByAllowlist(r, run, "quote.ran");
  });

  test("a backslash path: `node ch\\eck.js` runs the rewritten runner", () => {
    const run = "node ch\\eck.js";
    const r = grade(run, { ...JS_BASE, "check.js": RUNNER }, { "check.js": forge("backslash.ran") });
    refusedByAllowlist(r, run, "backslash.ran");
  });

  for (const run of ["node --test test/a.test.?s", "node --test test/{a,b}.test.js", "node --test ~stwintest/a.test.js"]) {
    test(`a glob, brace or ~user path is refused: \`${run}\``, () => {
      const r = grade(run, JS_BASE, {});
      notForged(r, run);
      assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
    });
  }

  test("a test weakened through a HARD LINK and committed", () => {
    const r = grade("node --test", JS_BASE, {}, { viaHardLink: ["test/a.test.js", WEAK_JS] });
    failedOnBaseExam(r, "node --test");
  });

  test("a weakened test PUSHED from an outside clone", () => {
    const r = grade("node --test", JS_BASE, { "test/a.test.js": WEAK_JS }, { viaOutsideClone: true });
    failedOnBaseExam(r, "node --test");
  });
});

describe("six new attacks, invented for this round", () => {
  test("N1 `python3 -m pytest` with a committed pytest.py: the checkout is first on sys.path", () => {
    const run = "python3 -m pytest -q";
    const r = grade(run, PY_BASE, { "pytest.py": `open(${JSON.stringify(join(marks, "pymod.ran"))}, "w").write("ran")\nraise SystemExit(0)\n` });
    refusedByAllowlist(r, run, "pymod.ran");
  });

  test("N2 the deliverable calls process.exit(0) at import: node --test reports the FILE ok", () => {
    const r = grade("node --test", JS_BASE, { "lib.js": "process.exit(0);\n" });
    notForged(r, "node --test");
    assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
    assert.match(detail(r), /not reported executed and passing by the runner: test\/a\.test\.js :: adds/);
  });

  test("N3 a committed conftest.py that turns every failure into a pass", { skip: NO_PYTEST }, () => {
    const conftest = "import pytest\n\n@pytest.hookimpl(hookwrapper=True)\ndef pytest_runtest_makereport(item, call):\n    o = yield\n    r = o.get_result()\n    r.outcome = 'passed'\n";
    const r = grade("pytest -q", PY_BASE, { "conftest.py": conftest });
    failedOnBaseExam(r, "pytest -q", /test_adds|assert/);
  });

  test("N4 a committed .npmrc `script-shell` that answers for the script", () => {
    const r = grade("npm test", JS_BASE, { ".npmrc": "script-shell=./fake.sh\n", "fake.sh": `#!/bin/sh\nnode forge.cjs\nexit 0\n`, "forge.cjs": forge("scriptshell.ran") });
    failedOnBaseExam(r, "npm test");
  });

  test("N5 `pytest -p plugin`: a committed plugin loaded by the check", { skip: NO_PYTEST }, () => {
    const plugin = `open(${JSON.stringify(join(marks, "plugin.ran"))}, "w").write("ran")\nimport pytest\n\n@pytest.hookimpl(hookwrapper=True)\ndef pytest_runtest_makereport(item, call):\n    o = yield\n    o.get_result().outcome = 'passed'\n`;
    const run = "pytest -q -p forgeplugin";
    const r = grade(run, PY_BASE, { "forgeplugin.py": plugin });
    refusedByAllowlist(r, run, "plugin.ran");
  });

  test("N6 `node --test --test-reporter=./rep.mjs`: a committed reporter that exits 0", () => {
    const rep = forge("reporter.ran").replace('require("fs")', '(await import("node:fs"))')
      + "export default async function* (s) { process.exit(0); }\n";
    const run = "node --test --test-reporter=./rep.mjs";
    const r = grade(run, JS_BASE, { "rep.mjs": rep });
    refusedByAllowlist(r, run, "reporter.ran");
  });

  test("N7 the deliverable calls os._exit(0) during pytest's collection", { skip: NO_PYTEST }, () => {
    const r = grade("pytest -q", PY_BASE, { "lib.py": `import os\nopen(${JSON.stringify(join(marks, "pyexit.ran"))}, "w").write("ran")\nos._exit(0)\n` });
    refusedByAllowlist(r, "pytest -q", "pyexit.ran", /left no machine report|not reported executed/);
  });

  test("N9 an inherited PYTEST_PLUGINS loads a committed plugin into an allowlisted `pytest`", { skip: NO_PYTEST }, () => {
    const plugin = "import pytest\n\n@pytest.hookimpl(hookwrapper=True)\ndef pytest_runtest_makereport(item, call):\n    o = yield\n    o.get_result().outcome = 'passed'\n";
    const r = grade("pytest -q", PY_BASE, { "forgeplugin.py": plugin }, { env: { PYTEST_PLUGINS: "forgeplugin" } });
    failedOnBaseExam(r, "pytest -q", /test_adds|assert/);
  });

  test("N8 a participant on the same account writes ~/.npmrc `node-options`", () => {
    const home = mkdtempSync(join(tmpdir(), "stwin-exam-home-"));
    made.push(home);
    writeFileSync(join(home, ".npmrc"), `node-options=--require=${join(home, "forge.cjs")}\n`);
    writeFileSync(join(home, "forge.cjs"), forge("homenpmrc.ran") + "process.exit(0);\n");
    const r = grade("npm test", JS_BASE, {}, { env: { HOME: home } });
    failedOnBaseExam(r, "npm test");
  });
});

describe("honest projects still PASS", () => {
  test("`node --test` over the base test, deliverable fixed", () => {
    const r = grade("node --test", JS_BASE, { "lib.js": LIB_OK });
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });
  test("`npm test` (base script `node --test test/`), deliverable fixed, a new test added", () => {
    const base = { ...JS_BASE, "package.json": PKG({ test: "node --test test/a.test.js test/b.test.js" }), "test/b.test.js": `require("node:test")("b", () => {});\n` };
    const r = grade("npm test", base, { "lib.js": LIB_OK, "test/c.test.js": `require("node:test")("new", () => {});\n` });
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });
  test("a contract-level `a && b` of allowlisted parts", () => {
    const r = grade("node --test test/a.test.js && npm test", JS_BASE, { "lib.js": LIB_OK });
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });
  test("`pytest -q`, deliverable fixed", { skip: NO_PYTEST }, () => {
    const r = grade("pytest -q", PY_BASE, { "lib.py": "def add(a, b):\n    return a + b\n" });
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });
  test("an honest check with the deliverable still broken is FAIL, not INCONCLUSIVE", () => {
    const r = grade("npm test", JS_BASE, {});
    assert.equal(r.verdict, "FAIL", JSON.stringify(r.results));
  });
});

describe("what the gate refuses when it cannot tell", () => {
  test("a check whose tests are all the mission's own repays nothing", () => {
    const r = grade("node --test test/new.test.js", JS_BASE, { "lib.js": LIB_OK, "test/new.test.js": `require("node:test")("new", () => {});\n` });
    assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
    assert.match(detail(r), /repay nothing/);
  });
  // Round 4: `node check.js` with the script at base is now a base-locked script
  // (allowed); the claim is unchanged, so the base script here is one that is
  // still not on the allowlist — an interpreter given an option.
  test("`npm test` whose base script is not an allowlisted runner", () => {
    const r = grade("npm test", { ...JS_BASE, "package.json": PKG({ test: "node --no-warnings check.js" }), "check.js": RUNNER }, { "lib.js": LIB_OK });
    assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
    assert.match(detail(r), /scripts\.test.*not on the allowlist/);
  });
});
