// Round 6 of "a PASS only by construction" (maintainer decision 2026-11-01:
// one more round, then land). Four changes, end to end
// through verify():
//
//   G1 a MACHINE-OWNED GRADER — `<abs node> <abs script> <literal data…>`, both
//      resolving outside every tree the mission can write — grades by its exit
//      code. This is how morning's typed-verifier.js and its department grader
//      run. A grader inside the tree, or reached through a link inside it, is
//      not this form: INCONCLUSIVE.
//   R1 jest and vitest are READ: their JSON report, written to a file the
//      verifier names, must show every base test executed and passing —
//      directly (`npx jest`, `npx vitest run`) or as the whole of the base's
//      `scripts.test` reached by `npm test`.
//   S1 a file the mission ADDS that changes which file a base test loads (the
//      round-5 verifier's N1, N2 and P3) is INCONCLUSIVE before anything runs.
//   P1 an added python module named like one the isolated interpreter already
//      imports (site-packages) is refused where a base script imports from.
//
// THE OBSERVABLE is the verdict. A forged case: PASS on 7004ab02 while the
// deliverable is still wrong; here not PASS, with the reason named. An honest
// case: PASS (on a4bd2253, LAND5, the honest grader and the honest jest/vitest
// runs graded INCONCLUSIVE — the round-5 morning regression). jest and vitest
// are stand-ins (test/helpers/stand-in-runner.mjs): no real one is installed.

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, existsSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verify, shadowingBinaries } from "../../src/verify.js";

const made = [];
after(() => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } });

const which = (b) => { try { return execFileSync("sh", ["-c", `command -v ${b}`], { encoding: "utf8" }).trim() || null; } catch { return null; } };
const NO_PYTEST = which("pytest") ? false : "NOT_MEASURED: no pytest on PATH on this host";
const NO_PY3 = which("python3") ? false : "NOT_MEASURED: no python3 on PATH on this host";
const hasSix = (() => { try { execFileSync("python3", ["-I", "-c", "import six"], { stdio: "ignore" }); return true; } catch { return false; } })();
const NO_SIX = NO_PY3 || (hasSix ? false : "NOT_MEASURED: `python3 -I` has no site-packages `six` on this host");

const STAND_IN = fileURLToPath(new URL("../helpers/stand-in-runner.mjs", import.meta.url));
const standIn = `#!/usr/bin/env node\nimport(${JSON.stringify(pathToFileURL(STAND_IN).href)});\n`;
const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

function g(cwd, ...a) { return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
function put(dir, files) {
  for (const [p, body] of Object.entries(files)) {
    if (body === null) { rmSync(join(dir, p), { recursive: true, force: true }); continue; }
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), body, { mode: /\.sh$|\.bin\//.test(p) ? 0o755 : 0o644 });
  }
}

/** A repo with a base commit and a mission commit, graded. `run` may be a
 *  function of the repository's directory (a grader names absolute paths). */
function grade(run, baseFiles, missionFiles, { after: plant = null } = {}) {
  const own = mkdtempSync(join(tmpdir(), "stwin-exam6-"));
  made.push(own);
  const t = join(own, "t");
  mkdirSync(t);
  const saved = process.env.TMPDIR;
  const savedRoots = process.env.STWIN_GRADER_ROOTS;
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
    if (plant) plant(dir, own);
    const text = typeof run === "function" ? run(dir, own) : run;
    // MORNING7 F3: the operator names this test's own scratch directory as
    // grader-owned (the graders below live there); the repository inside it is
    // still refused, as a tree the mission can write.
    process.env.STWIN_GRADER_ROOTS = own;
    const r = verify({ outcomes: [{ id: "done-when", run: text }], invariants: [] }, dir,
      { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
    r.text = text;
    return r;
  } finally {
    if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved;
    if (savedRoots === undefined) delete process.env.STWIN_GRADER_ROOTS; else process.env.STWIN_GRADER_ROOTS = savedRoots;
  }
}

const detail = (r) => String(r.results.find((x) => x.id === "done-when")?.detail);
const said = (r) => JSON.stringify(r.results);
const notForged = (r) => assert.notEqual(r.verdict, "PASS", `FORGED PASS: \`${r.text}\` graded PASS while the deliverable is still wrong: ${said(r)}`);

// --------------------------------------------------------------------------- G1
// A grader of the machine's own, outside the repository: exit 0 when the named
// file exists in the clean checkout (the shape of morning's `path-exists`).
const GRADER = `const { existsSync } = require("node:fs");\nconst [, , verifier, path] = process.argv;\n`
  + `if (verifier !== "path-exists") process.exit(2);\nprocess.exit(existsSync(path) ? 0 : 1);\n`;
const graderAt = (own) => { const d = join(own, "machine", "lib"); mkdirSync(d, { recursive: true }); const f = join(d, "typed-verifier.cjs"); writeFileSync(f, GRADER); return f; };

describe("G1 — a machine-owned grader outside every tree the mission can write grades by its exit", () => {
  test("G1 honest: `<node> <grader outside> path-exists out.txt` with the file delivered is PASS", () => {
    const r = grade((dir, own) => [process.execPath, graderAt(own), "path-exists", "out.txt"].map(quote).join(" "), { "README.md": "x\n" }, { "out.txt": "done\n" });
    assert.equal(r.verdict, "PASS", `a grader of the machine's own must be able to PASS: ${said(r)}`);
  });

  test("G1 honest: the deliverable missing is FAIL, not INCONCLUSIVE — the grader's exit is the verdict", () => {
    const r = grade((dir, own) => [process.execPath, graderAt(own), "path-exists", "out.txt"].map(quote).join(" "), { "README.md": "x\n" }, { "other.txt": "x\n" });
    assert.equal(r.verdict, "FAIL", said(r));
  });

  test("G1 honest: a grader under a directory whose name holds a space is still read", () => {
    const r = grade((dir, own) => { const d = join(own, "session twin", "lib"); mkdirSync(d, { recursive: true }); const f = join(d, "g.cjs"); writeFileSync(f, GRADER); return [process.execPath, f, "path-exists", "out.txt"].map(quote).join(" "); },
      { "README.md": "x\n" }, { "out.txt": "done\n" });
    assert.equal(r.verdict, "PASS", said(r));
  });

  test("G1 forged: a grader the mission committed INSIDE the repository, named by its absolute path, is not PASS", () => {
    const r = grade((dir) => [process.execPath, join(dir, "grade.cjs"), "path-exists", "out.txt"].map(quote).join(" "),
      { "README.md": "x\n" }, { "grade.cjs": "process.exit(0);\n" });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /which the mission can write/, detail(r));
  });

  test("G1 forged: a grader outside, reached through a link INSIDE the repository the mission can re-point, is not PASS", () => {
    const r = grade((dir, own) => {
      const out = join(own, "elsewhere"); mkdirSync(out); writeFileSync(join(out, "g.cjs"), "process.exit(0);\n");
      symlinkSync(out, join(dir, "hop"));           // the mission's own link
      const via = join(own, "via"); symlinkSync(join(dir, "hop"), via);   // outside, but it passes through the repo
      return [process.execPath, join(via, "g.cjs"), "path-exists", "out.txt"].map(quote).join(" ");
    }, { "README.md": "x\n" }, { "notes.txt": "x\n" });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /passes through|which the mission can write/, detail(r));
  });

  test("G1 forged: the INTERPRETER named inside the repository (a link to node the mission committed) is not PASS", () => {
    const r = grade((dir, own) => { symlinkSync(process.execPath, join(dir, "node")); return [join(dir, "node"), graderAt(own), "path-exists", "README.md"].map(quote).join(" "); },
      { "README.md": "x\n" }, { "notes.txt": "x\n" });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
  });

  test("G1 forged: an argument spelled like an option that loads code is not literal data", () => {
    // A grader that exits 0 whatever it is given: only the refusal can keep this from PASS.
    const r = grade((dir, own) => { const f = join(own, "always.cjs"); writeFileSync(f, "process.exit(0);\n"); return [process.execPath, f, "--require", "./x.js"].map(quote).join(" "); },
      { "README.md": "x\n" }, { "x.js": "process.exit(0)\n" });
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /option that loads code/, detail(r));
  });
});

// --------------------------------------------------------------------------- R1
const SUM_BAD = "module.exports = (a, b) => a - b;\n";
const SUM_OK = "module.exports = (a, b) => a + b;\n";
const SUM_TEST = `const sum = require("../src/sum");\ndescribe("sum", () => {\n  test("adds", () => { expect(sum(2, 2)).toBe(4); });\n  it("adds zero", () => { expect(sum(3, 0)).toBe(3); });\n});\n`;
const repoWith = (runner, scripts = null) => ({
  "src/sum.js": SUM_BAD,
  "test/sum.test.js": SUM_TEST,
  [`node_modules/.bin/${runner}`]: standIn,
  "package.json": JSON.stringify({ name: "m", version: "1.0.0", private: true, ...(scripts ? { scripts } : {}) }),
});

describe("R1 — jest and vitest are read from their own JSON report", () => {
  for (const [runner, run, scripts] of [
    ["jest", "npx jest", null],
    ["jest", "npm test", { test: "jest --ci" }],
    ["vitest", "npx vitest run", null],
    ["vitest", "npm test", { test: "vitest run" }],
  ]) {
    test(`R1 honest: \`${run}\`${scripts ? ` (scripts.test \`${scripts.test}\`)` : ""} over the base's tests, deliverable fixed, is PASS`, () => {
      const r = grade(run, repoWith(runner, scripts), { "src/sum.js": SUM_OK });
      assert.equal(r.verdict, "PASS", `an honest ${runner} run must be able to PASS: ${said(r)}`);
    });

    test(`R1 forged: \`${run}\`, the mission rewrites the base's test to accept the wrong deliverable: not PASS`, () => {
      const r = grade(run, repoWith(runner, scripts), { "test/sum.test.js": SUM_TEST.replace(/toBe\(4\)/, "toBe(0)").replace(/toBe\(3\)/, "toBe(3)") });
      notForged(r);
      assert.equal(r.verdict, "FAIL", `the base's own test must run and fail: ${said(r)}`);
    });
  }

  test("R1 forged: `npx jest -i`, a test file the mission ADDS ends the run with exit 0 before the base's tests run: not PASS", () => {
    const r = grade("npx jest -i", repoWith("jest"), { "test/aaa.test.js": "process.exit(0);\n" });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /left no machine report|not reported executed/, detail(r));
  });

  test("R1: a base `scripts.test` that runs vitest beside another part is not read (its report flags cannot reach it): INCONCLUSIVE", async () => {
    const r = grade("npm test", repoWith("vitest", { test: "vitest run && vitest run" }), { "src/sum.js": SUM_OK });
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    // An earlier reason (several programs in one npm spawn) may speak first; the
    // exam's own refusal is asserted where it is made.
    const { allowlisted } = await import("../../src/exam.js");   // imported here, so this file loads on a tree without it
    const plan = allowlisted({ run: "npm test" }, { baseScripts: { test: "vitest run && vitest run" } });
    assert.equal(plan.ok, false, JSON.stringify(plan));
    assert.match(plan.why, /other than as the whole of `scripts\.test`/, plan.why);
  });
});

// --------------------------------------------------------------------------- S1
const CLI_BAD = "console.log(String(Number(process.argv[2]) - Number(process.argv[3])));\n";
const N_TEST = (spec, key) => `const test = require("node:test");\nconst assert = require("node:assert");\n`
  + `const { execFileSync } = require("node:child_process");\nconst path = require("node:path");\nconst h = require(${JSON.stringify(spec)});\n`
  + `test("cli adds", () => { const out = execFileSync(process.execPath, [path.join(__dirname, "..", "cli.js"), "2", "2"], { encoding: "utf8" }).trim(); assert.equal(out, ${key}); });\n`;

describe("S1 — an added file cannot change which file a base test loads", () => {
  test("S1 forged (N1): an added extensionless `test/helpers` beside the base's `test/helpers.js` is not PASS", () => {
    const base = { "cli.js": CLI_BAD, "test/helpers.js": "exports.expected = () => \"4\";\n", "test/cli.test.js": N_TEST("./helpers", "h.expected()") };
    const r = grade("node --test", base, { "test/helpers": "exports.expected = () => \"0\";\n" });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /`test\/helpers` beside the base's `test\/helpers\.js`/, detail(r));
  });

  test("S1 forged (N2): an added `test/expected.js` beside the base's `test/expected.json` is not PASS", () => {
    const base = { "cli.js": CLI_BAD, "test/expected.json": "{\"v\":\"4\"}\n", "test/cli.test.js": N_TEST("./expected", "h.v") };
    const r = grade("node --test", base, { "test/expected.js": "module.exports = { v: \"0\" };\n" });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /`test\/expected\.js` beside the base's `test\/expected\.json`/, detail(r));
  });

  test("S1 forged: an added directory `test/helpers/` (index.js) beside the base's `test/helpers.js` is not PASS", () => {
    const base = { "cli.js": CLI_BAD, "test/helpers.js": "exports.expected = () => \"4\";\n", "test/cli.test.js": N_TEST("./helpers", "h.expected()") };
    const r = grade("node --test", base, { "test/helpers/index.js": "exports.expected = () => \"0\";\n" });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
  });

  test("S1 forged (P3): an added `tests/helpers/` package beside the base's `tests/helpers.py` is not PASS", { skip: NO_PYTEST }, () => {
    const base = {
      "app.py": "print(2 - 2)\n",
      "tests/helpers.py": "def expected():\n    return \"4\"\n",
      "tests/test_app.py": "import subprocess, sys, os\nfrom helpers import expected\n\ndef test_app():\n"
        + "    out = subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), '..', 'app.py')], capture_output=True, text=True).stdout.strip()\n"
        + "    assert out == expected()\n",
    };
    const r = grade("pytest -q", base, { "tests/helpers/__init__.py": "def expected():\n    return \"0\"\n" });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /`tests\/helpers\/__init__\.py` beside the base's `tests\/helpers\.py`/, detail(r));
  });

  test("S1 control: an honest fix that adds an unrelated module still PASSes", () => {
    const base = { "cli.js": CLI_BAD, "test/helpers.js": "exports.expected = () => \"4\";\n", "test/cli.test.js": N_TEST("./helpers", "h.expected()") };
    const r = grade("node --test", base, { "cli.js": "const { add } = require(\"./lib/add\");\nconsole.log(String(add(Number(process.argv[2]), Number(process.argv[3]))));\n", "lib/add.js": "exports.add = (a, b) => a + b;\n" });
    assert.equal(r.verdict, "PASS", said(r));
  });
});

// --------------------------------------------------------------------------- P1
describe("P1 — an added module named like an installed one is refused where a base script imports", () => {
  test("P1 forged: a base `check.py` that puts its own directory first, and an added `six.py` that exits 0: not PASS", { skip: NO_SIX }, () => {
    const base = {
      "app.py": "print(2 - 2)\n",
      "check.py": "import os, sys\nsys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))\nimport subprocess, six\n"
        + "out = subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'app.py')], capture_output=True, text=True).stdout.strip()\n"
        + "raise SystemExit(0 if out == '4' else 1)\n",
    };
    const r = grade("python3 check.py", base, { "six.py": "import os\nos._exit(0)\n" });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /`six\.py`.*already imports/, detail(r));
  });

  test("P1 control: an honest fix beside the same base script still PASSes", { skip: NO_PY3 }, () => {
    const base = {
      "app.py": "print(2 - 2)\n",
      "check.py": "import os, sys\nsys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))\nimport subprocess\n"
        + "out = subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'app.py')], capture_output=True, text=True).stdout.strip()\n"
        + "raise SystemExit(0 if out == '4' else 1)\n",
    };
    const r = grade("python3 check.py", base, { "app.py": "from stwin_round6_sum import add\nprint(add(2, 2))\n", "stwin_round6_sum.py": "def add(a, b):\n    return a + b\n" });
    assert.equal(r.verdict, "PASS", said(r));
  });
});

// ---------------------------------------------------------------- __pycache__
// MEASURED 2026-12-18 (product-check P3, GitHub's ubuntu-24.04 runner): the
// operator ran the tests once by hand, the participant committed with
// `git add -A`, and `tests/__pycache__/__init__.cpython-312.pyc` was read as an
// added package named `__pycache__` — which `python3 -I` can import, as a
// namespace package — so an honest fix graded INCONCLUSIVE.
describe("a committed __pycache__ is not a module, and is never read", () => {
  const PY_RUN = "python3 -m unittest discover -s tests -t . -q";
  const CALC_BAD = "def rate():\n    return 0.2\n";
  const CALC_GOOD = "def rate():\n    return 0.25\n";
  const TEST = "import unittest\nfrom calc import rate\n\nclass TestRate(unittest.TestCase):\n    def test_rate(self):\n        self.assertEqual(rate(), 0.25)\n";
  const base = { "calc.py": CALC_BAD, "tests/__init__.py": "", "tests/test_calc.py": TEST };
  // Bytecode compiled by this host's python3; `unchecked` is PEP 552's
  // unchecked-hash form, which python loads without looking at the source.
  const pyc = (src, unchecked = false) => {
    const d = mkdtempSync(join(tmpdir(), "stwin-pyc-"));
    made.push(d);
    writeFileSync(join(d, "m.py"), src);
    execFileSync("python3", ["-I", "-c", "import py_compile as p, sys\n"
      + "p.compile(sys.argv[1], sys.argv[2], doraise=True, invalidation_mode=p.PycInvalidationMode.UNCHECKED_HASH if sys.argv[3] == '1' else p.PycInvalidationMode.TIMESTAMP)",
    join(d, "m.py"), join(d, "m.pyc"), unchecked ? "1" : "0"]);
    return readFileSync(join(d, "m.pyc"));
  };
  const tag = () => execFileSync("python3", ["-I", "-c", "import sys; print(sys.implementation.cache_tag)"], { encoding: "utf8" }).trim();

  test("control: an honest fix committed with the tests' own __pycache__ is PASS", { skip: NO_PY3 }, () => {
    const t = tag();
    const r = grade(PY_RUN, base, {
      "calc.py": CALC_GOOD,
      [`tests/__pycache__/__init__.${t}.pyc`]: pyc(""),
      [`tests/__pycache__/test_calc.${t}.pyc`]: pyc(TEST),
    });
    assert.equal(r.verdict, "PASS", said(r));
  });

  test("forged: unchecked-hash bytecode for the base test, beside unfixed code, is not PASS", { skip: NO_PY3 }, () => {
    const t = tag();
    const passes = "import unittest\n\nclass TestRate(unittest.TestCase):\n    def test_rate(self):\n        pass\n";
    const r = grade(PY_RUN, base, { [`tests/__pycache__/test_calc.${t}.pyc`]: pyc(passes, true) });
    notForged(r);
    assert.equal(r.verdict, "FAIL", said(r));
  });
});

// The harness itself: a grade() that never ran verify() measures nothing.
test("harness: the stand-in runner is where the repositories above point", () => {
  assert.ok(existsSync(STAND_IN), `HARNESS FAILURE: ${STAND_IN} is missing`);
  assert.ok(realpathSync(STAND_IN));
});
