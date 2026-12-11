/**
 * A SUITE THAT NEVER BUILT IS NOT A SUITE THAT PASSED.
 *
 * Node 22 swallows a throw in a describe() BODY. The suite prints `not ok`, but
 * none of its tests are counted, `# fail 0`, and the process exits 0 — under
 * `node --test` and under plain `node` alike (measured, v22.22.0):
 *
 *     describe("x", () => { throw new Error("HARNESS: boom"); it(...) });
 *     # tests 0   # fail 0   exit 0
 *
 * So every HARNESS assertion a test file makes while it slices source in a
 * describe body — `blockAt(MAIN, "function recordRuntimeError(")`, a
 * readFileSync of a view that was renamed, a JSON.parse of a manifest — is
 * exactly as loud as silence. The audit proved it: rewriting
 * src/main.jsx recordRuntimeError as an arrow took the four "executed" tests in
 * spa-a-render-throw-does-not-blank-the-product.test.js from 10 to 6 with
 * `fail 0` and exit 0, and 72 test files run code in a describe body.
 *
 * The fix is test/loud-describe.js: node:test's describe, except a body that
 * throws registers one failing test carrying the error, so the file exits 1.
 * These tests hold both halves: the wrapper really fails the run, and no test
 * file that runs code in a describe body takes describe from node:test.
 */
import { describe, it } from "node:test";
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
  const dir = mkdtempSync(join(tmpdir(), "loud-describe-"));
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

const HOOKS = new Set(["it", "test", "describe", "suite", "before", "after", "beforeEach", "afterEach"]);
const isFn = (n) => n?.type === "ArrowFunctionExpression"
  || n?.type === "FunctionExpression" || n?.type === "FunctionDeclaration";
const rootName = (c) => c?.type === "Identifier" ? c.name
  : c?.type === "MemberExpression" ? rootName(c.object) : null;
/** describe(...), describe.skip(...), suite(...), or `<namespace>.describe(...)`. */
const isDescribeCall = (n) => n.type === "CallExpression" && (
  ["describe", "suite"].includes(rootName(n.callee))
  || (n.callee.type === "MemberExpression" && ["describe", "suite"].includes(n.callee.property?.name))
);

function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) { for (const x of node) walk(x, visit); return; }
  if (visit(node) === false) return;
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (v && typeof v === "object") walk(v, visit);
  }
}

/**
 * Lines of describe() bodies that RUN something — a call that is not a hook, a
 * `new`, an await, a throw — outside the it/before/after callbacks. Any of
 * those can throw, and a throw there is the silent kind.
 */
function codeInDescribeBodies(ast, src) {
  const lines = [];
  walk(ast, (n) => {
    if (!isDescribeCall(n)) return;
    const cb = n.arguments.find(isFn);
    if (!cb) return;
    const body = cb.body.type === "BlockStatement" ? cb.body.body : [cb.body];
    for (const stmt of body) {
      let runs = false;
      walk(stmt, (x) => {
        if (isFn(x)) return false;
        if ((x.type === "CallExpression" && !HOOKS.has(rootName(x.callee)))
          || x.type === "NewExpression" || x.type === "AwaitExpression"
          || x.type === "ThrowStatement" || x.type === "TaggedTemplateExpression") runs = true;
      });
      if (runs) lines.push(src.slice(0, stmt.start).split("\n").length);
    }
  });
  return lines;
}

/** Does this file take describe (or suite) from node:test itself? */
function describeFromNodeTest(ast) {
  return ast.body.some((s) => s.type === "ImportDeclaration" && s.source.value === "node:test"
    && s.specifiers.some((sp) => sp.type !== "ImportSpecifier"
      || ["describe", "suite"].includes(sp.imported.name ?? sp.imported.value)));
}

describe("a describe body that throws fails the run", () => {
  it("test/loud-describe.js turns a throwing describe body into a failing test and a non-zero exit", () => {
    const url = pathToFileURL(LOUD).href;
    const { status, out } = runFixture([
      'import { it } from "node:test";',
      `import { describe } from ${JSON.stringify(url)};`,
      'describe("fine", () => { it("still runs", () => {}); });',
      'describe("sync", () => { throw new Error("HARNESS: `function recordRuntimeError(` not found"); });',
      'describe("async", async () => { await null; throw new Error("HARNESS: later"); });',
      "",
    ].join("\n"));
    assert.notEqual(status, 0, `a throwing describe body still exited 0:\n${out}`);
    assert.match(out, /# fail 2/, out);
    assert.match(out, /# pass 1/, out);
    assert.match(out, /HARNESS: `function recordRuntimeError\(` not found/, out);
    assert.match(out, /HARNESS: later/, out);
  });

  // Rule 11 in the other direction: a wrapper that fails every suite is not a
  // guard. A clean file, skip and todo included, still exits 0.
  it("a describe body that does not throw still passes, skip and todo included", () => {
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

  it("no test file that runs code in a describe body takes describe from node:test", async () => {
    const { parseAst } = await import("rolldown/parseAst");
    const offenders = [];
    for (const name of readdirSync(HERE).filter((f) => f.endsWith(".test.js")).sort()) {
      const src = readFileSync(join(HERE, name), "utf8");
      const ast = parseAst(src, { lang: "js" });
      const lines = codeInDescribeBodies(ast, src);
      if (lines.length && describeFromNodeTest(ast)) offenders.push(`${name}:${lines.join(",")}`);
    }
    assert.deepEqual(
      offenders,
      [],
      `${offenders.length} test files run code in a describe() body with node:test's describe — `
        + "a throw there exits 0. Import describe from ./loud-describe.js:\n  "
        + offenders.join("\n  "),
    );
  });
});
