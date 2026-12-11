/**
 * A PLANE SUITE THAT NEVER BUILT IS NOT A SUITE THAT PASSED.
 *
 * Node 22 swallows a throw in a describe() BODY: the suite prints `not ok`, none
 * of its tests are counted, `# fail 0`, and `node --test` exits 0 (measured,
 * v22.22.0). test/loud-describe.js is the SPA's fix, and
 * test/a-describe-body-that-throws-is-not-a-pass.test.js pins it — but only for
 * test/*.test.js. The suites here, which the `supabase-unit` CI job and
 * `npm run test:supabase` run, slice handlers, migrations and SQL in their
 * describe bodies too, and every one of them took describe from node:test.
 *
 * So: every file in supabase/test/ that uses describe (or suite) takes it from
 * ../../test/loud-describe.js, and the specifier those files use really turns a
 * throwing describe body into a failing, non-zero run.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The one specifier every plane suite imports describe from. */
const SPECIFIER = "../../test/loud-describe.js";

/** Run one fixture test file under `node --test`, in its own temp dir. */
function runFixture(source) {
  const dir = mkdtempSync(join(tmpdir(), "plane-loud-describe-"));
  try {
    const file = join(dir, "fixture.test.mjs");
    writeFileSync(file, source);
    // A child that inherits NODE_TEST_CONTEXT skips files instead of running them.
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
 * Does this module take describe (or suite) from node:test itself? A named
 * import of either, or a default / namespace import of node:test that the file
 * then reads `.describe` / `.suite` from.
 */
function describeFromNodeTest(ast, src) {
  return ast.body.some((s) => {
    if (s.type !== "ImportDeclaration" || s.source.value !== "node:test") return false;
    return s.specifiers.some((sp) => {
      if (sp.type === "ImportSpecifier") {
        return ["describe", "suite"].includes(sp.imported.name ?? sp.imported.value);
      }
      const local = sp.local.name;
      return new RegExp(`\\b${local}\\s*\\.\\s*(describe|suite)\\b`).test(src);
    });
  });
}

async function offendersIn(files) {
  const { parseAst } = await import("rolldown/parseAst");
  const out = [];
  for (const [name, src] of files) {
    const ast = parseAst(src, { lang: "js" });
    if (describeFromNodeTest(ast, src)) out.push(name);
  }
  return out;
}

describe("a plane suite whose describe body throws fails the run", () => {
  it("the specifier plane suites import describe from turns a throwing body into a non-zero exit", () => {
    const url = new URL(SPECIFIER, import.meta.url).href;
    const { status, out } = runFixture([
      'import { it } from "node:test";',
      `import { describe } from ${JSON.stringify(url)};`,
      'describe("fine", () => { it("still runs", () => {}); });',
      'describe("sync", () => { throw new Error("HARNESS: `Deno.serve(` not found in the handler"); });',
      "",
    ].join("\n"));
    assert.notEqual(status, 0, `a throwing describe body still exited 0:\n${out}`);
    assert.match(out, /# fail 1/, out);
    assert.match(out, /# pass 1/, out);
    assert.match(out, /HARNESS: `Deno\.serve\(` not found in the handler/, out);
  });

  // Rule 11: a scan that flags nothing on a planted offender is not a scan.
  it("the scan names a planted node:test describe, and passes the loud one", async () => {
    const found = await offendersIn([
      ["named.test.mjs", 'import { describe, it } from "node:test";\ndescribe("x", () => {});\n'],
      ["aliased.test.mjs", 'import { suite as s } from "node:test";\ns("x", () => {});\n'],
      ["default.test.mjs", 'import t from "node:test";\nt.describe("x", () => {});\n'],
      ["loud.test.mjs", `import { it } from "node:test";\nimport { describe } from "${SPECIFIER}";\n`],
      ["test-only.test.mjs", 'import test from "node:test";\ntest("x", () => {});\n'],
    ]);
    assert.deepEqual(found, ["named.test.mjs", "aliased.test.mjs", "default.test.mjs"]);
  });

  it("no suite in supabase/test takes describe from node:test", async () => {
    const names = readdirSync(HERE).filter((f) => f.endsWith(".test.mjs")).sort();
    assert.ok(names.length > 100, `only ${names.length} suites found in ${HERE}`);
    const offenders = await offendersIn(names.map((n) => [n, readFileSync(join(HERE, n), "utf8")]));
    assert.deepEqual(
      offenders,
      [],
      `${offenders.length} plane suites take describe from node:test — a throw in a `
        + `describe body there exits 0. Import describe from "${SPECIFIER}":\n  `
        + offenders.join("\n  "),
    );
  });
});
