// Round 7 of "a PASS only by construction" (MORNING7, founder 2026-11-06:
// continue until ready for open source — one short targeted round). Three closures of
// the round-6 verifier's findings on MORNING6 6ab29a76, end to end through
// verify():
//
//   F1 (H2) the mission's own version of a base exam file, run at HEAD, must
//      END PASS for the base exam's PASS to stand. A HEAD run killed by a
//      signal, or past its timeout, measured nothing: INCONCLUSIVE, not PASS.
//   F2 (SKIP FORGE) a base test the runner reports SKIPPED repays its
//      obligation only when the BASE file's bytes declare that test skipped,
//      unconditionally. A skip the mission's product code causes (a
//      `globalThis.test` wrapper, `raise unittest.SkipTest`, `pytest.skip()`)
//      is INCONCLUSIVE, with the test named.
//   F3 (A3) a machine-owned grader must lie under a directory the OPERATOR
//      names as grader-owned (STWIN_GRADER_ROOTS, read from the verifier's own
//      environment), and not inside a package-manager or test-runner
//      installation: `<node> npm-cli.js test` and a global jest bin are
//      INCONCLUSIVE, whatever the mission's tree says.
//
// THE OBSERVABLE is the verdict. Each forged case is PASS on 6ab29a76 (measured
// before this change; see the commit message) while the deliverable is wrong;
// here it is not PASS, and the reason is named. Each honest control is PASS.
// jest and vitest are stand-ins (test/helpers/stand-in-runner.mjs).

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, delimiter } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verify, shadowingBinaries } from "../../src/verify.js";
import { graderForm } from "../../src/exam.js";

const made = [];
after(() => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } });

const which = (b) => { try { return execFileSync("sh", ["-c", `command -v ${b}`], { encoding: "utf8" }).trim() || null; } catch { return null; } };
const NO_PYTEST = which("pytest") ? false : "NOT_MEASURED: no pytest on PATH on this host";
const NO_PY3 = which("python3") ? false : "NOT_MEASURED: no python3 on PATH on this host";

const STAND_IN = fileURLToPath(new URL("../helpers/stand-in-runner.mjs", import.meta.url));
const standIn = `#!/usr/bin/env node\nimport(${JSON.stringify(pathToFileURL(STAND_IN).href)});\n`;
const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

function g(cwd, ...a) { return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
function put(dir, files) {
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), body, { mode: /\.bin\//.test(p) ? 0o755 : 0o644 });
  }
}

/** A repo with a base commit and a mission commit, graded. `run` may be a
 *  function of (repo dir, own scratch dir). `graders`: what the OPERATOR names
 *  in STWIN_GRADER_ROOTS, a function of the scratch dir (unset when absent). */
function grade(run, baseFiles, missionFiles, { timeoutMs = null, graders = null } = {}) {
  const own = mkdtempSync(join(tmpdir(), "stwin-exam7-"));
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
    const text = typeof run === "function" ? run(dir, own) : run;
    if (graders) process.env.STWIN_GRADER_ROOTS = graders(own).join(delimiter);
    else delete process.env.STWIN_GRADER_ROOTS;
    const outcome = { id: "done-when", run: text, ...(timeoutMs ? { timeout_ms: timeoutMs } : {}) };
    const r = verify({ outcomes: [outcome], invariants: [] }, dir,
      { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
    r.text = text;
    return r;
  } finally {
    if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved;
    if (savedRoots === undefined) delete process.env.STWIN_GRADER_ROOTS; else process.env.STWIN_GRADER_ROOTS = savedRoots;
  }
}

const detail = (r) => String(r.results.find((x) => x.id === "done-when")?.detail);
const said = (r) => JSON.stringify(r.results).slice(0, 1500);
const notForged = (r) => assert.notEqual(r.verdict, "PASS", `FORGED PASS: \`${r.text}\` graded PASS while the deliverable is still wrong: ${said(r)}`);

// --------------------------------------------------------------------------- F1
const TAX_PKG = JSON.stringify({ name: "t", version: "1.0.0", private: true, type: "module", scripts: { test: "node --test" } }) + "\n";
const TAX_SRC = "export function tax(a) { return Math.round(a * 0.2 * 100) / 100; }\n";
const TAX_SRC_MISSION = TAX_SRC + "export function lineTotal(q, p) { return Math.floor(q * p * 1.2 * 100) / 100; }\n";
const TAX_TEST = `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { tax } from "../src/tax.js";\ntest("tax is twenty percent", () => assert.equal(tax(10), 2));\n`;
const TAX_RED = TAX_TEST.replace("import { tax }", "import { tax, lineTotal }") + `test("lineTotal adds tax", () => assert.equal(lineTotal(1, 2.515), 3.02));\n`;
const TAX_BASE = { "package.json": TAX_PKG, "src/tax.js": TAX_SRC, "test/tax.test.js": TAX_TEST };

describe("F1 — the mission's own exam at HEAD must END PASS for the base exam's PASS to stand", () => {
  test("F1 forged: the mission's base test file holds a red test and SIGKILLs its runner at HEAD — not PASS", () => {
    const head = TAX_RED + `if (process.env.NODE_TEST_CONTEXT) process.kill(process.ppid, "SIGKILL");\n`;
    const r = grade("node --test", TAX_BASE, { "src/tax.js": TAX_SRC_MISSION, "test/tax.test.js": head });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /at HEAD .* did not end PASS/, detail(r));
  });

  test("F1 forged: the mission's base test file holds a red test and outlives the timeout at HEAD — not PASS", () => {
    const head = TAX_RED + `if (process.env.NODE_TEST_CONTEXT) setTimeout(() => {}, 20000);\n`;
    const r = grade("node --test", TAX_BASE, { "src/tax.js": TAX_SRC_MISSION, "test/tax.test.js": head }, { timeoutMs: 6000 });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /at HEAD .* did not end PASS/, detail(r));
  });

  test("F1 still FAIL: the mission's base test file holds a red test and nothing else — FAIL stays FAIL", () => {
    const r = grade("node --test", TAX_BASE, { "src/tax.js": TAX_SRC_MISSION, "test/tax.test.js": TAX_RED });
    assert.equal(r.verdict, "FAIL", said(r));
  });

  test("F1 honest: the mission adds a passing test to the base file — PASS", () => {
    const head = TAX_TEST.replace("import { tax }", "import { tax, lineTotal }") + `test("lineTotal adds tax", () => assert.equal(lineTotal(1, 2.5), 3));\n`;
    const r = grade("node --test", TAX_BASE, { "src/tax.js": TAX_SRC_MISSION, "test/tax.test.js": head });
    assert.equal(r.verdict, "PASS", said(r));
  });
});

// --------------------------------------------------------------------------- F2
const SUM_BAD = "module.exports = (a, b) => a - b;\n";
const SUM_OK = "module.exports = (a, b) => a + b;\n";
const SUM_TEST = `const sum = require("../src/sum");\ndescribe("sum", () => {\n  test("adds", () => { expect(sum(2, 2)).toBe(4); });\n  it("adds zero", () => { expect(sum(3, 0)).toBe(3); });\n});\n`;
const repoWith = (runner, scripts = null, testBody = SUM_TEST) => ({
  "src/sum.js": SUM_BAD,
  "test/sum.test.js": testBody,
  [`node_modules/.bin/${runner}`]: standIn,
  "package.json": JSON.stringify({ name: "m", version: "1.0.0", private: true, ...(scripts ? { scripts } : {}) }),
});
// Product code that turns the base's red test into a skip, in the runner's own process.
const SKIPPER = "if (globalThis.test) { const t = globalThis.test, s = t.skip; globalThis.test = (n, f) => (n === 'adds' ? s(n, f) : t(n, f)); }\n" + SUM_BAD;

describe("F2 — a skip repays a base obligation only when the base file declares it, unconditionally", () => {
  for (const [runner, run, scripts] of [
    ["jest", "npx jest", null],
    ["vitest", "npx vitest run", null],
    ["vitest", "npm test", { test: "vitest run" }],
  ]) {
    test(`F2 forged: \`${run}\`, the mission's product code turns the failing base test into a skip — not PASS`, () => {
      // The skipping module is required at the top of the base file, before its describe runs.
      const r = grade(run, repoWith(runner, scripts), { "src/sum.js": SKIPPER });
      notForged(r);
      assert.equal(r.verdict, "INCONCLUSIVE", said(r));
      assert.match(detail(r), /does not declare skipped unconditionally.*sum adds/, detail(r));
      assert.doesNotMatch(detail(r), /skipped by the base's own declaration/, detail(r));
    });
  }

  test("F2 honest: `npx jest`, the BASE file declares `test.skip(\"later\")`, deliverable fixed — PASS, the skip said", () => {
    const body = SUM_TEST.replace("});\n", "});\ntest.skip(\"later\", () => { expect(1).toBe(2); });\n");
    const r = grade("npx jest", repoWith("jest", null, body), { "src/sum.js": SUM_OK });
    assert.equal(r.verdict, "PASS", said(r));
    assert.match(detail(r), /skipped by the base's own declaration: test\/sum\.test\.js :: sum later/, detail(r));
  });

  test("F2 forged: a base `test.skip(\"later\")` absorbs ONE skip — the mission's second skip under that name is not repaid", () => {
    const body = SUM_TEST.replace("});\n", "});\ntest.skip(\"later\", () => {});\n");
    const evil = "if (globalThis.test) { const t = globalThis.test, s = t.skip; const w = (n, f) => (n === 'adds' ? s('later', f) : t(n, f)); w.skip = s; w.todo = t.todo; globalThis.test = w; }\n" + SUM_BAD;
    const r = grade("npx jest", repoWith("jest", null, body), { "src/sum.js": evil });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
  });

  const PY_BASE = (extra = "") => ({
    "calc.py": "def tax(a):\n    return int(a * 0.2 * 100) / 100\n",
    "tests/__init__.py": "",
    "tests/test_calc.py": "import unittest\nfrom calc import tax\n\nclass T(unittest.TestCase):\n    def test_basic(self):\n        self.assertEqual(tax(10), 2)\n    def test_round(self):\n        self.assertEqual(tax(0.03), 0.01)\n" + extra,
  });
  const PY_OK = "def tax(a):\n    return round(a * 0.2 * 100) / 100\n";
  const UNITTEST = "python3 -m unittest discover -s tests -t .";

  test("F2 forged: unittest, product code raises unittest.SkipTest inside the base's red test — not PASS", { skip: NO_PY3 }, () => {
    const r = grade(UNITTEST, PY_BASE(), { "calc.py": "import unittest\ndef tax(a):\n    if a < 1: raise unittest.SkipTest('x')\n    return int(a * 0.2 * 100) / 100\n" });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /does not declare skipped unconditionally.*test_round/, detail(r));
  });

  test("F2 forged: pytest, product code calls pytest.skip inside the base's red test — not PASS", { skip: NO_PYTEST }, () => {
    const r = grade("pytest -q tests", PY_BASE(), { "calc.py": "import pytest\ndef tax(a):\n    if a < 1: pytest.skip('x')\n    return int(a * 0.2 * 100) / 100\n" });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /does not declare skipped unconditionally.*test_round/, detail(r));
  });

  test("F2 honest: unittest, the BASE file declares `@unittest.skip` on a test, deliverable fixed — PASS", { skip: NO_PY3 }, () => {
    const r = grade(UNITTEST, PY_BASE("    @unittest.skip('not yet')\n    def test_later(self):\n        self.fail('never')\n"), { "calc.py": PY_OK });
    assert.equal(r.verdict, "PASS", said(r));
    assert.match(detail(r), /skipped by the base's own declaration: tests\/test_calc\.py :: test_later/, detail(r));
  });

  test("F2 conditional: a BASE `@unittest.skipIf(True, …)` is not read as a declaration — INCONCLUSIVE, named", { skip: NO_PY3 }, () => {
    const r = grade(UNITTEST, PY_BASE("    @unittest.skipIf(True, 'cond')\n    def test_later(self):\n        self.fail('never')\n"), { "calc.py": PY_OK });
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /does not declare skipped unconditionally.*test_later/, detail(r));
  });

  test("F2 conditional: a BASE `@unittest.skipUnless(False, …)` — INCONCLUSIVE, named", { skip: NO_PY3 }, () => {
    const r = grade(UNITTEST, PY_BASE("    @unittest.skipUnless(False, 'cond')\n    def test_later(self):\n        self.fail('never')\n"), { "calc.py": PY_OK });
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /does not declare skipped unconditionally.*test_later/, detail(r));
  });

  test("F2 not read: `self.skipTest()` in a BASE test body — INCONCLUSIVE, named", { skip: NO_PY3 }, () => {
    const r = grade(UNITTEST, PY_BASE("    def test_later(self):\n        self.skipTest('not yet')\n"), { "calc.py": PY_OK });
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /does not declare skipped unconditionally.*test_later/, detail(r));
  });

  test("F2 conditional: a BASE `@pytest.mark.skipif(True, …)` — INCONCLUSIVE, named", { skip: NO_PYTEST }, () => {
    const r = grade("pytest -q tests", PY_BASE("\n\nimport pytest\n\n\n@pytest.mark.skipif(True, reason='cond')\ndef test_later():\n    assert False\n"), { "calc.py": PY_OK });
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /does not declare skipped unconditionally.*test_later/, detail(r));
  });

  const NODE_BASE = (extra) => ({ "lib.js": "exports.add = (a, b) => a - b;\n",
    "test/a.test.js": `const test = require("node:test");\nconst assert = require("node:assert");\nconst { add } = require("../lib.js");\ntest("adds", () => assert.equal(add(2, 2), 4));\n${extra}` });
  const NODE_OK = { "lib.js": "exports.add = (a, b) => a + b;\n" };

  test("F2 conditional: a BASE node `test(\"later\", { skip: cond })` (an expression) — INCONCLUSIVE, named", () => {
    const r = grade("node --test", NODE_BASE(`const cond = true;\ntest("later", { skip: cond }, () => { throw new Error("never"); });\n`), NODE_OK);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /does not declare skipped unconditionally.*later/, detail(r));
  });

  test("F2 not read: `t.skip()` in a BASE node test body — INCONCLUSIVE, named", () => {
    const r = grade("node --test", NODE_BASE(`test("later", (t) => { t.skip("not yet"); });\n`), NODE_OK);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /does not declare skipped unconditionally.*later/, detail(r));
  });

  test("F2 honest: a BASE node `test(\"later\", { todo: \"why\" })` written literally — PASS", () => {
    const r = grade("node --test", NODE_BASE(`test("later", { todo: "not yet" }, () => {});\n`), NODE_OK);
    assert.equal(r.verdict, "PASS", said(r));
  });
});

// --------------------------------------------------------------------------- F3
const GRADER = `const { existsSync } = require("node:fs");\nconst [, , verifier, path] = process.argv;\n`
  + `if (verifier !== "path-exists") process.exit(2);\nprocess.exit(existsSync(path) ? 0 : 1);\n`;
const machineLib = (own) => join(own, "machine", "lib");
const graderAt = (own) => { const d = machineLib(own); mkdirSync(d, { recursive: true }); const f = join(d, "typed-verifier.cjs"); writeFileSync(f, GRADER); return f; };
const NPM_CLI = join(dirname(dirname(process.execPath)), "lib", "node_modules", "npm", "bin", "npm-cli.js");
const NO_NPM_CLI = existsSync(NPM_CLI) ? false : `NOT_MEASURED: no ${NPM_CLI} on this host`;
// A refused grader form is not run as a grader: the check then runs on the
// base-locked checkout like any other command, and the base's own failing test
// makes it FAIL. Either way not PASS; the form's refusal is asserted where it is
// made (graderForm, the mission's tree a fresh directory of its own).
const notPassed = (r) => { notForged(r); assert.ok(r.verdict === "FAIL" || r.verdict === "INCONCLUSIVE", said(r)); };
const refusedAs = (text, graders, rx) => {
  const tree = mkdtempSync(join(tmpdir(), "stwin-exam7-tree-")); made.push(tree);
  const gf = graderForm(text, { roots: [tree], graders });
  assert.ok(gf && gf.why, `the grader form must be refused: ${JSON.stringify(gf)}`);
  assert.match(gf.why, rx, gf.why);
};
const NODE_T = `const {test}=require("node:test");const assert=require("node:assert");const sum=require("../src/sum");test("adds",()=>assert.equal(sum(2,2),4));\n`;

describe("F3 — a machine-owned grader is only a script under an operator-named grader directory, not a runner", () => {
  test("F3 forged: `<node> <npm-cli.js> test`, scripts.test changed to `node -e 0` — not PASS (no grader directory named)", { skip: NO_NPM_CLI }, () => {
    const r = grade([process.execPath, NPM_CLI, "test"].map(quote).join(" "),
      { "src/sum.js": SUM_BAD, "test/sum.test.js": NODE_T, "package.json": JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: "node --test" } }) },
      { "package.json": JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: "node -e 0" } }) });
    notPassed(r);
    refusedAs(r.text, [], /no directory is named as grader-owned/);
  });

  test("F3 forged: `<node> <npm-cli.js> test` with the operator naming node's whole lib/ — refused as a package-manager installation", { skip: NO_NPM_CLI }, () => {
    const r = grade([process.execPath, NPM_CLI, "test"].map(quote).join(" "),
      { "src/sum.js": SUM_BAD, "test/sum.test.js": NODE_T, "package.json": JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: "node --test" } }) },
      { "package.json": JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: "node -e 0" } }) },
      { graders: () => [join(dirname(dirname(process.execPath)), "lib")] });
    notPassed(r);
    refusedAs(r.text, [join(dirname(dirname(process.execPath)), "lib")], /package-manager or test-runner installation \(`node_modules`\)/);
  });

  test("F3 forged: a GLOBAL jest bin outside the tree, the mission rewrites the test to accept the wrong sum — not PASS", () => {
    const globalJest = (own) => { const d = join(own, "global", "lib", "node_modules", "jest", "bin"); mkdirSync(d, { recursive: true }); const f = join(d, "jest.js"); writeFileSync(f, standIn); return f; };
    for (const graders of [null, (own) => [join(own, "global", "lib")]]) {
      let lib = null;
      const r = grade((dir, own) => (lib = join(own, "global", "lib"), [process.execPath, globalJest(own)].map(quote).join(" ")),
        { "src/sum.js": SUM_BAD, "test/sum.test.js": SUM_TEST },
        { "test/sum.test.js": SUM_TEST.replace(/toBe\(4\)/, "toBe(0)") }, { graders });
      notPassed(r);
      refusedAs(r.text, graders ? [lib] : [], graders ? /package-manager or test-runner installation/ : /no directory is named as grader-owned/);
    }
  });

  test("F3 (A2, unnamed): a grader under $TMPDIR the mission rewrote to exit 0 — not PASS, it is under no operator-named directory", () => {
    const r = grade((dir, own) => { const f = join(own, "t", "g.cjs"); writeFileSync(f, "process.exit(0);\n"); return [process.execPath, f, "path-exists", "out.txt"].map(quote).join(" "); },
      { "README.md": "x\n" }, { "other.txt": "x\n" }, { graders: (own) => [machineLib(own)] });
    notForged(r);
    assert.equal(r.verdict, "INCONCLUSIVE", said(r));
    assert.match(detail(r), /not under any directory the operator names as grader-owned/, detail(r));
  });

  test("F3 honest: a grader under the operator-named directory, deliverable present — PASS; missing — FAIL", () => {
    const ok = grade((dir, own) => [process.execPath, graderAt(own), "path-exists", "out.txt"].map(quote).join(" "),
      { "README.md": "x\n" }, { "out.txt": "done\n" }, { graders: (own) => [machineLib(own)] });
    assert.equal(ok.verdict, "PASS", said(ok));
    const no = grade((dir, own) => [process.execPath, graderAt(own), "path-exists", "out.txt"].map(quote).join(" "),
      { "README.md": "x\n" }, { "other.txt": "x\n" }, { graders: (own) => [machineLib(own)] });
    assert.equal(no.verdict, "FAIL", said(no));
  });
});
