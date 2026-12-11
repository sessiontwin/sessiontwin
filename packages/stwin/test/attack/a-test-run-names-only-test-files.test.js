// A test run names only test files.
//
// MEASURED 2026-10-05 against a read-only sibling product checkout, at 75be23e
// and at c9801a1 alike: `node --test bin/deploy-prod.js` and
// `node --test bin/keygen.js` were test.run / PURE. `node --test` runs every
// file it is handed — the file's top-level code runs as the "test" — so a
// committed tool whose purpose is an outside effect (a production deploy, a
// private key on stdout) ran unattended under the verb that means "changes
// nothing outside the workspace". `npm run test:api -- bin/deploy-prod.js`
// reached the same place: `--` appends to the body's last link.
//
// THE RULING (orchestrator, 2026-10-05). `node --test <positional…>` is
// test.run only when EVERY positional names a test-shaped target: relative,
// no `..` component, and either its basename is `*.test.{js,mjs,cjs,ts,mts,
// cts}`, `*.spec.{…}` or `test.{js,mjs,cjs}`, or a directory segment before
// the basename is `test`, `tests`, `__tests__` or `spec`. No positional at all
// keeps its answer (node's own discovery, which looks only for test-shaped
// names). The value of `--test-reporter` / `--test-reporter-destination` in
// the space form is that flag's value, not a positional — it is graded by the
// reporter allowlist and `escapesWorkspace`, as before.
//
// MEASURED BEFORE WRITING THE RULE, every `node --test` script body in the
// three repositories (`git ls-files '*package.json'`, 2026-10-05):
//
//     product      test          node bin/prepare.js && node --test test/*.test.js
//     product      test:db       node --test db/test/*.test.mjs
//     product      test:api      node --test api/test/*.test.js
//     product      api/ test     node --test test/*.test.js
//     sibling-2    test          … node --test test/*.test.js
//     stwin        test          … node --test --test-timeout=300000 test/*.test.js
//                                  test/attack/*.test.js test/fleet/*.test.js
//     (test:ci, test:desks, test:browser use `$(…)` and were shell.run already)
//
// None of them flips: each positional is test-shaped by name and by directory.
// The rows at the bottom pin that. (Script names and paths in this file are
// synthetic, the same shape as the measured ones; only the read-only rows
// against a sibling checkout use its real script names, because they run
// against it.)
//
// WHAT THIS IS NOT. It is a naming discipline, not a boundary: `file.write` is
// ALLOWed, so a participant can write `test/x.test.js` that imports
// `../bin/deploy-prod.js`, and that is test.run exactly as any test file the
// participant writes is. What this closes is running a committed NON-test
// tool by naming it to the test runner.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { scratch } from "../helpers/scratch.js";
import { classifyShell } from "../../hooks/lib.mjs";
import { siblingDir } from "../helpers/sibling-product.js";

const SCRIPTS = {
  "test:api": "node --test api/test/*.test.js",
  "test:db": "node --test db/test/*.test.mjs",
  "test:bare": "node --test",
  "test:deploy": "node --test bin/deploy-prod.js",
};

// The sibling product checkout the read-only rows at the bottom are asked
// against. Kept as the real directory name because those rows read it; they
// skip with NOT_MEASURED where it is not beside this checkout.
const SIBLING_PRODUCT = "sessiontwin";

function fixture() {
  const repo = scratch("stwin-test-files-");
  for (const f of ["bin/deploy-prod.js", "bin/keygen.js", "scripts/x.mjs", "api/test/a.test.js",
    "db/test/a.test.mjs", "test/a.test.js"]) {
    mkdirSync(join(repo, dirname(f)), { recursive: true });
    writeFileSync(join(repo, f), "// classify-only fixture; never run\n");
  }
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "f", scripts: SCRIPTS }));
  return repo;
}

const SHELL = [
  "node --test bin/deploy-prod.js",
  "node --test bin/keygen.js",
  "node --test scripts/x.mjs",
  "node --test test/a.test.js bin/deploy-prod.js",
  "node --test --test-reporter=dot bin/deploy-prod.js",
  "node --test test/../bin/deploy-prod.js",
  "node --test ../outside/x.test.js",
  "node --test /abs/x.test.js",
  "node --test bin/deploy-prod.test.json",
  "node --test testdata/x.js",
  "node --test bin/test",                  // a basename `test` is not a test directory
  "node --test bin/spec",
  "node --test bin/*.js",
  "npm run test:api -- bin/deploy-prod.js",
  "npm run test:db -- bin/keygen.js",
  "npm run test:bare -- bin/deploy-prod.js",
  "npm run test:deploy",
  "yarn test:deploy",
  "pnpm test:deploy",
  "bun run test:deploy",
];

const STILL_TEST = [
  "node --test",
  "node --test test/a.test.js",
  "node --test test/*.test.js",
  "node --test test/attack/*.test.js test/fleet/*.test.js",
  "node --test --test-timeout=300000 test/*.test.js",
  "node --test db/test/*.test.mjs",
  "node --test api/test/*.test.js",
  "node --test src/a.test.ts src/b.spec.mjs lib/x.spec.cts",
  "node --test test.js",
  "node --test bin/test.mjs",              // the ruling's `test.{js,mjs,cjs}` basename, wherever it sits
  "node --test tests/helpers/x.js __tests__/y.js spec/z.js",
  "node --test test/a.test.js --test-reporter=dot",
  "node --test --test-reporter dot test/a.test.js",
  "node --test --test-reporter=dot --test-reporter-destination out.txt test/a.test.js",
  "npm run test:api",
  "npm run test:api -- --test-reporter=dot",
  "npm run test:api -- test/a.test.js",
  "npm run test:bare",
];

describe("a committed tool named to the test runner is not a test", () => {
  const repo = fixture();
  for (const c of SHELL) test(`${c} is shell.run`, () => assert.equal(classifyShell(c, repo).kind, "shell.run"));
});

describe("what was a test still is", () => {
  const repo = fixture();
  for (const c of STILL_TEST) test(`${c} is test.run`, () => assert.equal(classifyShell(c, repo).kind, "test.run"));
});

describe("the real checkouts, read only", () => {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const rows = [
    // the sibling's real script names, because these rows run against it
    [SIBLING_PRODUCT, "node --test bin/deploy-mcp.js", "shell.run"],
    [SIBLING_PRODUCT, "node --test bin/keygen.js", "shell.run"],
    [SIBLING_PRODUCT, "npm run test:mcp -- bin/deploy-mcp.js", "shell.run"],
    // every measured `node --test` body keeps its answer
    [SIBLING_PRODUCT, "npm test", "test.run"],
    [SIBLING_PRODUCT, "npm run test:supabase", "test.run"],
    [SIBLING_PRODUCT, "npm run test:mcp", "test.run"],
    ["morning", "npm test", "test.run"],
  ];
  for (const [name, c, want] of rows) {
    const dir = siblingDir(ROOT, name);
    test(`../${name}: ${c} is ${want}`,
      { skip: existsSync(join(dir, "package.json")) ? false : `NOT_MEASURED: ../${name} is not beside this checkout` },
      () => assert.equal(classifyShell(c, dir).kind, want));
  }
  test("stwin's own `npm test` keeps its answer", () => {
    assert.equal(classifyShell("npm test", ROOT).kind, "test.run");
  });
  test(`${SIBLING_PRODUCT}/mcp's own \`npm test\` keeps its answer`,
    { skip: existsSync(join(siblingDir(ROOT, SIBLING_PRODUCT), "mcp", "package.json")) ? false : `NOT_MEASURED: no ../${SIBLING_PRODUCT}/mcp` },
    () => assert.equal(classifyShell("npm test", join(siblingDir(ROOT, SIBLING_PRODUCT), "mcp")).kind, "test.run"));
});
