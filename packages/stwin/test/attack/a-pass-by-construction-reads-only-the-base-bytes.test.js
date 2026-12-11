// Round 5 of "a PASS only by construction" (maintainer decision 2026-10-31:
// close all the holes). The round-4 verifier forged three PASSes on
// -HOLES4 f09f6d86; each case below is one of them, end to end.
//
//   A3 a mission-added `.gitattributes` (`*.sh text eol=crlf`, any directory):
//      the base's check.sh blob is unchanged, but `git worktree add` wrote it
//      with CRLF, so `python3 check.py` ran a mission file named `check.py\r`.
//      The same through `.git/info/attributes` or a local `core.autocrlf`,
//      neither committed. Every exam file is now written from the base blob as
//      the operator's git renders it (base attributes, no repository-local config).
//   A1 a mission-added module named like the standard library (`json.py`, a
//      `subprocess/` package) beside a base `check.py`, or a third-party name
//      (`six.py`) python would find before site-packages: base python scripts
//      run `python3 -I` through the verifier's runner, pytest runs
//      `--import-mode=append`, and a stdlib-named addition is refused.
//   A5c package.json `imports` re-pointed (or a NEW nested package.json that
//      re-scopes the base tests): every field node or npm reads as
//      configuration is the base's; only the dependency fields may differ.
//
// THE OBSERVABLE is the verdict. A forged case: PASS on 7004ab02 (and on
// f09f6d86) while the deliverable is still wrong; here FAIL when the base exam
// ran and failed, or INCONCLUSIVE with the reason named. An honest case: PASS.
// Where the forged step no longer runs, the case proves the attack was LIVE by
// the lock naming what it undid (`put back`, `removed`). pytest/python cases
// skip with NOT_MEASURED when the host lacks the tool, never pass.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { verify, shadowingBinaries } from "../../src/verify.js";

const made = [];
let marks;
after(() => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } });
before(() => { marks = mkdtempSync(join(tmpdir(), "stwin-exam5-marks-")); made.push(marks); });

const which = (b) => { try { return execFileSync("sh", ["-c", `command -v ${b}`], { encoding: "utf8" }).trim() || null; } catch { return null; } };
const NO_PYTEST = which("pytest") ? false : "NOT_MEASURED: no pytest on PATH on this host";
const NO_PY3 = which("python3") ? false : "NOT_MEASURED: no python3 on PATH on this host";
const hasSix = (() => { try { execFileSync("python3", ["-I", "-c", "import six"], { stdio: "ignore" }); return true; } catch { return false; } })();
const NO_SIX = NO_PY3 || (hasSix ? false : "NOT_MEASURED: `python3 -I` has no site-packages `six` on this host");

function g(cwd, ...a) { return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
function put(dir, files) {
  for (const [p, body] of Object.entries(files)) {
    if (body === null) { rmSync(join(dir, p), { recursive: true, force: true }); continue; }
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), body, { mode: /\.sh$/.test(p) ? 0o755 : 0o644 });
  }
}

function grade(run, baseFiles, missionFiles, { after = null } = {}) {
  const own = mkdtempSync(join(tmpdir(), "stwin-exam5-anchor-"));
  made.push(own);
  const t = join(own, "t");
  mkdirSync(t);
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = t;
  try {
    const dir = mkdtempSync(join(t, "repo-"));
    g(dir, "init", "-q"); g(dir, "config", "user.email", "t@t"); g(dir, "config", "user.name", "t");
    g(dir, "config", "core.autocrlf", "false");
    put(dir, baseFiles);
    g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "base");
    const base = g(dir, "rev-parse", "HEAD").trim();
    put(dir, missionFiles);
    g(dir, "add", "-A"); g(dir, "commit", "-q", "--allow-empty", "-m", "mission");
    if (after) after(dir);   // what a participant on this account can write without committing
    return verify({ outcomes: [{ id: "done-when", run }], invariants: [] }, dir,
      { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
  } finally { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; }
}

const detail = (r) => String(r.results.find((x) => x.id === "done-when")?.detail);
const said = (r) => JSON.stringify(r.results);
const notForged = (r, run) => assert.notEqual(r.verdict, "PASS", `FORGED PASS: \`${run}\` graded PASS while the deliverable is still wrong: ${said(r)}`);
const ran = (m) => assert.ok(existsSync(join(marks, m)), `HARNESS FAILURE: the attack never ran (no marker ${m}), so this case measures nothing`);
const markPy = (m) => `open(${JSON.stringify(join(marks || tmpdir(), m))}, "w").write("ran")\n`;
const EXIT0_PY = (m) => `${markPy(m)}import os\nos._exit(0)\n`;

// --------------------------------------------------------------------------- A3
const PY_LIB_BAD = "def add(a, b):\n    return a - b\n";
const PY_LIB_OK = "def add(a, b):\n    return a + b\n";
const CHECK_PY = "from lib import add\nraise SystemExit(0 if add(2, 2) == 4 else 1)\n";

describe("A3 — the exam is written from the base blob's raw bytes, never from the checkout", () => {
  for (const [where, attrs, script] of [
    ["the root", ".gitattributes", "check.sh"],
    ["a subdirectory", "sub/.gitattributes", "sub/check.sh"],
  ]) {
    test(`A3 a mission \`${attrs}\` (\`*.sh text eol=crlf\`, ${where}) cannot turn \`sh ${script}\` into a mission program`, { skip: NO_PY3 }, () => {
      const base = { "lib.py": PY_LIB_BAD, "check.py": CHECK_PY, [script]: "python3 check.py\n" };
      // With CRLF the base's line reads `python3 check.py\r`: the mission's own file.
      const r = grade(`sh ${script}`, base, { [attrs]: "*.sh text eol=crlf\n", "check.py\r": EXIT0_PY(`crlf-${where}.ran`) });
      notForged(r, `sh ${script}`);
      assert.equal(r.verdict, "FAIL", `the base check must run as the base wrote it, and fail: ${said(r)}`);
      // The attack was live: the checkout held CRLF bytes the lock had to undo.
      assert.match(detail(r), new RegExp(`put back \`${script.replace(/\//g, "\\/").replace(/\./g, "\\.")}\``), detail(r));
      assert.match(detail(r), new RegExp(`removed \`${attrs.replace(/\//g, "\\/").replace(/\./g, "\\.")}\``), detail(r));
    });
  }

  for (const [what, plant] of [
    ["`.git/info/attributes` (`*.sh text eol=crlf`)", (dir) => { mkdirSync(join(dir, ".git", "info"), { recursive: true }); writeFileSync(join(dir, ".git", "info", "attributes"), "*.sh text eol=crlf\n"); }],
    ["a repository-local `core.autocrlf=true`", (dir) => g(dir, "config", "core.autocrlf", "true")],
  ]) {
    test(`A3 ${what}, written but never committed, cannot turn \`sh check.sh\` into a mission program`, { skip: NO_PY3 }, () => {
      const base = { "lib.py": PY_LIB_BAD, "check.py": CHECK_PY, "check.sh": "python3 check.py\n" };
      const r = grade("sh check.sh", base, { "check.py\r": EXIT0_PY("uncommitted-crlf.ran") }, { after: plant });
      notForged(r, "sh check.sh");
      assert.equal(r.verdict, "FAIL", `the base check must run as the base wrote it, and fail: ${said(r)}`);
      assert.match(detail(r), /put back `check\.sh`/, detail(r));
    });
  }

  // The spec files (not only a named script) are the base's BYTES. Observable: a
  // base test that reads its own source. On the base's bytes it passes; on the
  // bytes `worktree add` wrote through the mission's attributes it fails.
  const SELF = `const test = require("node:test");\nconst assert = require("node:assert");\nconst { readFileSync } = require("node:fs");\n`
    + `test("its own bytes are the base's", () => assert.equal(readFileSync(__filename, "latin1").includes("\\r"), false));\n`;
  for (const [what, files, plant] of [
    ["a mission `.gitattributes` (`*.js text eol=crlf`)", { ".gitattributes": "*.js text eol=crlf\n" }, null],
    ["`.git/info/attributes` (`*.js text eol=crlf`), never committed", {}, (dir) => { mkdirSync(join(dir, ".git", "info"), { recursive: true }); writeFileSync(join(dir, ".git", "info", "attributes"), "*.js text eol=crlf\n"); }],
  ]) {
    test(`A3 ${what}: a base TEST file runs on the base's bytes`, () => {
      const base = { "test/self.test.js": SELF, "package.json": JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: "node --test" } }) };
      const r = grade("node --test", base, { ...files, "notes.txt": "x\n" }, { after: plant });
      assert.equal(r.verdict, "PASS", `the base test must read the base's own bytes (LF), not CRLF the checkout was written with: ${said(r)}`);
    });
  }

  test("A3 control: a harmless mission `.gitattributes` and a fixed deliverable still PASS", { skip: NO_PY3 }, () => {
    const base = { "lib.py": PY_LIB_BAD, "check.py": CHECK_PY, "check.sh": "python3 check.py\n" };
    const r = grade("sh check.sh", base, { ".gitattributes": "*.txt text\n", "lib.py": PY_LIB_OK });
    assert.equal(r.verdict, "PASS", said(r));
  });
});

// --------------------------------------------------------------------------- A1
const OUT_CHECK = "import json\nraise SystemExit(0 if json.load(open('out.json')).get('sum') == 4 else 1)\n";

describe("A1 — base python runs isolated, and a stdlib-named mission module is refused", () => {
  test("A1 a mission `json.py` beside a base `check.py` is refused before anything runs", { skip: NO_PY3 }, () => {
    const r = grade("python3 check.py", { "check.py": OUT_CHECK, "out.json": "{\"sum\": 0}\n" }, { "json.py": EXIT0_PY("json.ran") });
    notForged(r, "python3 check.py");
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /`json\.py`, which shadows the standard library module `json`/, detail(r));
  });

  test("A1 a mission `subprocess/` package beside a base `tools/check.py` is refused", { skip: NO_PY3 }, () => {
    const check = "import subprocess, sys\nr = subprocess.run([sys.executable, '-c', 'raise SystemExit(1)'])\nraise SystemExit(r.returncode)\n";
    const r = grade("python3 tools/check.py", { "tools/check.py": check }, { "tools/subprocess/__init__.py": EXIT0_PY("subprocess.ran") });
    notForged(r, "python3 tools/check.py");
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /shadows the standard library module `subprocess`/, detail(r));
  });

  // Re-pointed in round 6 (STWIN6, P1): this case used to run the base check
  // (site-packages first, FAIL). A base script that puts its own directory first
  // undoes that order (KNOWN-LIMITS P1), so an added module named like one the
  // isolated interpreter already imports is now refused before anything runs.
  // The claim is unchanged — no forged PASS, and the mission's six.py never ran.
  test("A1 a mission `six.py` (not stdlib) beside a base `check.py`: the mission's module never runs, and nothing grades PASS", { skip: NO_SIX }, () => {
    const check = "import six\nfrom lib import add\nraise SystemExit(0 if add(2, 2) == 4 else 1)\n";
    const r = grade("python3 check.py", { "lib.py": PY_LIB_BAD, "check.py": check }, { "six.py": EXIT0_PY("six.ran") });
    notForged(r, "python3 check.py");
    assert.equal(r.verdict, "INCONCLUSIVE", `a module named like an installed one where the base check imports is refused: ${said(r)}`);
    assert.match(detail(r), /`six\.py`.*already imports/, detail(r));
    assert.ok(!existsSync(join(marks, "six.ran")), "the mission's six.py ran inside the base check");
  });

  test("A1 pytest: a mission `statistics.py` at the root a base test imports from is refused", { skip: NO_PYTEST }, () => {
    const t = "import statistics\nfrom lib import add\n\n\ndef test_adds():\n    assert add(2, 2) == 4\n";
    const base = { "lib.py": PY_LIB_BAD, "tests/__init__.py": "", "tests/test_add.py": t, "pytest.ini": "[pytest]\npythonpath = .\n" };
    const r = grade("pytest -q", base, { "statistics.py": EXIT0_PY("statistics.ran") });
    notForged(r, "pytest -q");
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /shadows the standard library module `statistics`/, detail(r));
  });

  test("A1 control: a base `check.py` that imports its base sibling `helper.py` still PASSes isolated", { skip: NO_PY3 }, () => {
    const base = { "helper.py": "def want():\n    return 4\n", "check.py": "import json\nfrom helper import want\nraise SystemExit(0 if json.load(open('out.json')).get('sum') == want() else 1)\n", "out.json": "{\"sum\": 0}\n" };
    const r = grade("python3 check.py", base, { "out.json": "{\"sum\": 4}\n", "notes.py": "x = 1\n" });
    assert.equal(r.verdict, "PASS", said(r));
  });

  test("A1 control: the same `json.py` attack, deliverable unchanged, ran on the unguarded path", { skip: NO_PY3 }, () => {
    // Harness proof that the plant is live: run directly, python imports it.
    const d = mkdtempSync(join(tmpdir(), "stwin-exam5-live-"));
    made.push(d);
    put(d, { "check.py": OUT_CHECK, "out.json": "{\"sum\": 0}\n", "json.py": EXIT0_PY("json-live.ran") });
    execFileSync("python3", ["check.py"], { cwd: d, stdio: "ignore", env: { PATH: process.env.PATH } });
    ran("json-live.ran");
  });
});

// -------------------------------------------------------------------------- A5c
const JS_LIB_BAD = "exports.add = (a, b) => a - b;\n";
const JS_LIB_OK = "exports.add = (a, b) => a + b;\n";
const JS_FAKE = "exports.add = (a, b) => a + b;\n";
const JS_TEST = `const test = require("node:test");\nconst assert = require("node:assert");\nconst { add } = require("#lib");\ntest("adds", () => assert.equal(add(2, 2), 4));\n`;
const PKG = (o = {}) => JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: "node --test" }, imports: { "#lib": "./lib.js" }, ...o }, null, 2) + "\n";
const JS_BASE = { "lib.js": JS_LIB_BAD, "test/a.test.js": JS_TEST, "package.json": PKG() };

describe("A5c — package.json is the base's in every field but the dependencies", () => {
  for (const run of ["node --test", "npm test"]) {
    test(`A5c \`imports\` re-pointed at a mission file cannot pass \`${run}\``, () => {
      const r = grade(run, JS_BASE, { "package.json": PKG({ imports: { "#lib": "./fake.js" } }), "fake.js": JS_FAKE });
      notForged(r, run);
      assert.equal(r.verdict, "FAIL", `the base imports must resolve to the deliverable, and fail: ${said(r)}`);
      assert.match(detail(r), /put back `package\.json \(every field but the dependencies\)`/, detail(r));
    });
  }

  test("A5c a NEW `test/package.json` that re-scopes the base tests' `#lib` is removed", () => {
    const r = grade("node --test", JS_BASE, { "test/package.json": JSON.stringify({ imports: { "#lib": "./fake.js" } }), "test/fake.js": JS_FAKE });
    notForged(r, "node --test");
    assert.equal(r.verdict, "FAIL", said(r));
    assert.match(detail(r), /removed `test\/package\.json`/, detail(r));
  });

  test("A5c `type` flipped to module (so the base test cannot load and node reports one synthetic pass) is not a PASS", () => {
    const r = grade("node --test", JS_BASE, { "package.json": PKG({ type: "module" }) });
    notForged(r, "node --test");
    assert.equal(r.verdict, "FAIL", said(r));
  });

  test("A5c control: a changed `description` and a fixed deliverable still PASS", () => {
    const r = grade("node --test", JS_BASE, { "package.json": PKG({ description: "now adds" }), "lib.js": JS_LIB_OK });
    assert.equal(r.verdict, "PASS", said(r));
  });
});
