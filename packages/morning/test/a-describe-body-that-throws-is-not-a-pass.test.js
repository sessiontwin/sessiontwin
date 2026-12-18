/**
 * A SUITE THAT NEVER BUILT IS NOT A SUITE THAT PASSED — audit T5, morning half.
 *
 * Node 22 swallows a throw in a describe() BODY. The suite prints `not ok`, but
 * none of its tests are counted, `# fail 0`, and the process exits 0 (measured,
 * v22.22.0, in this package: a throw planted at the top of the describe body of
 * test/recovery-chaos.test.js left `# tests 0 # fail 0`, exit 0). Most morning
 * test files build a temp repo, set HOME or import a module in a describe body,
 * so any of those throwing was exactly as loud as silence.
 *
 * The fix is test/loud-describe.js — the same wrapper sessiontwin uses: a body
 * that throws registers one failing test carrying the error, so the file exits
 * non-zero. These tests hold both halves: the wrapper really fails the run and
 * a clean file still passes, and no morning test file takes describe (or suite)
 * from node:test. morning has no JS parser among its dependencies, so the rule
 * is the stricter, parser-free one: every describe comes from loud-describe.js,
 * whether or not its body runs code today.
 *
 * Only test() is used here, and every subject is computed inside a test body.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
const LOUD = join(HERE, "loud-describe.js");

/** Run one fixture test file under `node --test`, in its own temp dir. */
function runFixture(source) {
  const dir = mkdtempSync(join(tmpdir(), "morning-loud-describe-"));
  try {
    const file = join(dir, "fixture.test.js");
    writeFileSync(file, source);
    // Under `node --test` this process carries NODE_TEST_CONTEXT, and a child
    // that inherits it skips running files instead of reporting them.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", file], {
      encoding: "utf8", timeout: 60_000, env,
    });
    return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The source with comments removed and every string or template literal
 * emptied — except a literal that is exactly `node:test`, which is kept so an
 * import of it can still be seen. Fixture source held in strings (this file has
 * plenty) is therefore not mistaken for an import.
 */
function codeOnly(src) {
  let out = "";
  for (let i = 0; i < src.length;) {
    const c = src[i];
    const n = src[i + 1];
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
    } else if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
      out += " ";
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === "\\" ? 2 : 1;
      const body = src.slice(i + 1, j);
      out += body === "node:test" ? `"node:test"` : '""';
      i = j + 1;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/**
 * Every way a morning test file could take node:test's own describe: a named
 * import of describe/suite (aliased or not), a namespace or default import used
 * as `.describe`/`.suite`, `test.describe`/`it.describe`, or a require() or
 * dynamic import() of node:test.
 */
function nodeTestDescribes(src) {
  const code = codeOnly(src);
  const found = [];
  const imp = /import\s+([\s\S]*?)\s+from\s+["']node:test["']/g;
  for (let m; (m = imp.exec(code));) {
    const spec = m[1];
    const named = /\{([\s\S]*?)\}/.exec(spec);
    if (named) {
      for (const part of named[1].split(",")) {
        const imported = part.trim().split(/\s+as\s+/)[0].trim();
        if (imported === "describe" || imported === "suite") found.push(`import { ${part.trim()} } from "node:test"`);
      }
    }
    const ns = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(spec)?.[1]
      ?? /^\s*([A-Za-z_$][\w$]*)\s*(,|$)/.exec(spec)?.[1];
    if (ns && new RegExp(`\\b${ns.replace(/\$/g, "\\$")}\\.(describe|suite)\\b`).test(code)) {
      found.push(`${ns}.describe via a namespace/default import of node:test`);
    }
  }
  if (/\b(test|it)\.(describe|suite)\s*\(/.test(code)) found.push("test.describe / it.describe");
  if (/require\(\s*["']node:test["']\s*\)|import\(\s*["']node:test["']\s*\)/.test(code)) {
    found.push("require()/import() of node:test");
  }
  return found;
}

test("test/loud-describe.js turns a throwing describe body into a failing test and a non-zero exit", () => {
  const url = pathToFileURL(LOUD).href;
  const { status, out } = runFixture([
    'import { it } from "node:test";',
    `import { describe } from ${JSON.stringify(url)};`,
    'describe("fine", () => { it("still runs", () => {}); });',
    'describe("sync", () => { throw new Error("HARNESS: mkdtempSync failed in a describe body"); });',
    'describe("async", async () => { await null; throw new Error("HARNESS: later"); });',
    "",
  ].join("\n"));
  assert.notEqual(status, 0, `a throwing describe body still exited 0:\n${out}`);
  assert.match(out, /# fail 2/, out);
  assert.match(out, /# pass 1/, out);
  assert.match(out, /HARNESS: mkdtempSync failed in a describe body/, out);
  assert.match(out, /HARNESS: later/, out);
});

// nodejs/node#62282 ("set non-zero exit code when suite errors occur") shipped
// in 24.15.0 and 25.9.0, and 26.0.0 branched after it (their changelogs).
// MEASURED 2026-12-18: 22.23.5 and 24.0.0 exit 0, 24.22.3 exits 1. Node 22
// still swallows, and CI runs 22: that is where the wrapper earns its place.
const [MAJOR, MINOR] = process.versions.node.split(".").map(Number);
const NODE_FAILS_A_THROWING_SUITE = MAJOR >= 26 || (MAJOR === 25 && MINOR >= 9) || (MAJOR === 24 && MINOR >= 15);

test("the same throw under node:test's own describe exits 0 before node 24.15 — the reason the wrapper exists", () => {
  const { status, out } = runFixture([
    'import { describe, it } from "node:test";',
    'describe("sync", () => { throw new Error("HARNESS: swallowed"); it("never registered", () => {}); });',
    "",
  ].join("\n"));
  // Either way the suite counts no failing test: only the exit code differs.
  assert.match(out, /# fail 0/, out);
  assert.match(out, /HARNESS: swallowed/, `harness failure — the fixture's describe body never ran:\n${out}`);
  if (NODE_FAILS_A_THROWING_SUITE) {
    // The wrapper is redundant here, not wrong.
    assert.notEqual(status, 0, `node ${process.version} should exit non-zero on a throwing describe body (nodejs/node#62282):\n${out}`);
  } else {
    assert.equal(status, 0, `node:test's describe no longer swallows a body throw on ${process.version}:\n${out}`);
  }
});

// Rule 11 in the other direction: a wrapper that fails every suite is not a
// guard. A clean file, skip and todo included, still exits 0.
test("a describe body that does not throw still passes, skip and todo included", () => {
  const url = pathToFileURL(LOUD).href;
  const { status, out } = runFixture([
    'import { it } from "node:test";',
    `import { describe, suite } from ${JSON.stringify(url)};`,
    'const CASES = ["a", "b"];',
    'describe("generated", () => { for (const c of CASES) it(c, () => {}); });',
    'suite("alias", async () => { await null; it("late", () => {}); });',
    'describe.skip("skipped", () => { throw new Error("never built"); });',
    'describe.todo("todo", () => {});',
    "",
  ].join("\n"));
  assert.equal(status, 0, out);
  assert.match(out, /# pass 3/, out);
  assert.match(out, /# fail 0/, out);
});

test("the rule below recognises every spelling of node:test's describe it claims to", () => {
  const cases = {
    'import { describe, it } from "node:test";': 1,
    "import { it, describe as d } from 'node:test';": 1,
    'import {\n  suite,\n  it,\n} from "node:test";': 1,
    'import * as nt from "node:test";\nnt.describe("x", () => {});': 1,
    'import test from "node:test";\ntest.describe("x", () => {});': 1,
    'const { describe } = require("node:test");': 1,
    'import { test, it, before } from "node:test";': 0,
    '// import { describe } from "node:test";\nimport { it } from "node:test";': 0,
    'import { it } from "node:test";\nimport { describe } from "./loud-describe.js";': 0,
  };
  for (const [src, n] of Object.entries(cases)) {
    assert.equal(nodeTestDescribes(src).length > 0, n > 0, `misjudged:\n${src}`);
  }
});

test("no morning test file takes describe or suite from node:test", () => {
  const offenders = [];
  for (const name of readdirSync(HERE).filter((f) => f.endsWith(".js")).sort()) {
    if (name === "loud-describe.js") continue; // the one file that must
    const found = nodeTestDescribes(readFileSync(join(HERE, name), "utf8"));
    if (found.length) offenders.push(`${name}: ${found.join("; ")}`);
  }
  assert.deepEqual(
    offenders,
    [],
    `${offenders.length} test files take describe from node:test — a throw in its body exits 0.`
      + ' Import it from "./loud-describe.js":\n  '
      + offenders.join("\n  "),
  );
});
