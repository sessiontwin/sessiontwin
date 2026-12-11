// A `--test` after the script is the script's argument, not node's option.
// And a test run does not open a debugger to the network.
//
// F1, MEASURED 2026-10-05 by the final independent review of add06e7, and
// PRE-EXISTING at 75be23e: both places that ask "is this `node --test`?" asked
// whether the WORD appeared anywhere — `flags.includes("--test")` in the node
// branch of `classifySegment`, and `lastWords.includes("--test")` in the
// preamble rule of `classifyShell`. node only enters its test runner when
// `--test` is an OPTION, and node stops reading options at the first
// positional: after the script path every word is `process.argv` for the
// script. So, all `test.run` / PURE, all running the named script for real:
//
//     node bin/deploy-prod.js --test            runs a production deploy
//     npm run deploy:prod -- --test             body `node bin/deploy-prod.js`
//     npm run live-smoke:db -- --test           POST/DELETE on the live plane
//     npm run auth-smoke:db -- --test
//     npm run keygen -- --test                  prints a private key
//     npm run lint-check -- --test              body `… && node bin/lint-check.js`
//     npm test -- --test                        body `node a.js && node b.js`
//     sibling-2: npm run vendor:lib -- --test
//
// (Script names and bodies above and in the fixture are synthetic, the same
// shape as the measured ones; only the read-only rows against a sibling
// checkout use its real script names, because they run against it.)
//
// `npm … -- ARGS` appends ARGS to the body's last link, so the forwarded word
// was enough to turn any `node <script>` body into a "test". Now `--test`
// counts only when it precedes every non-flag word of node's command line
// (and precedes any `--`/`-`). A flag that takes its value as a separate word
// (`--test-reporter dot --test x`) is therefore refused too — over-strict in
// the direction this file's mistakes are allowed to point.
//
// F4, PRE-EXISTING: `node --test --inspect=0.0.0.0:9229 …` was test.run. An
// inspector is a remote-code-execution port, bound wherever the flag says.
// Every `--inspect*` / `--debug*` spelling is refused on node's test runner,
// and on the bare test runners (`vitest --inspect`, `mocha --inspect` hand the
// same port to node).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { scratch } from "../helpers/scratch.js";
import { classifyShell } from "../../hooks/lib.mjs";
import { siblingDir } from "../helpers/sibling-product.js";

// Synthetic bodies, the same shape as the ones measured on 2026-10-05 in two
// sibling checkouts.
const SCRIPTS = {
  "deploy:prod": "node bin/deploy-prod.js",
  "live-smoke:db": "node db/scripts/live-smoke.mjs",
  "auth-smoke:db": "node db/scripts/auth-smoke.mjs",
  keygen: "node bin/keygen.js",
  "lint-check": "node bin/prepare.js && node bin/lint-check.js",
  "vendor:lib": "node scripts/vendor-lib.js",
  test: "node a.js && node b.js",
  "test:real": "node --test test/*.test.js",
};

// The sibling product checkout the read-only rows at the bottom are asked
// against. Kept as the real directory name because those rows read it; they
// skip with NOT_MEASURED where it is not beside this checkout.
const SIBLING_PRODUCT = "sessiontwin";

// A git repository with every script file TRACKED, so that the preamble rule
// (`nodeFileTarget`) accepts the first link and only the `--test` question is
// left to answer — otherwise a chain row would be refused for the wrong reason.
const FILES = [
  "bin/deploy-prod.js", "bin/keygen.js", "bin/prepare.js", "bin/lint-check.js",
  "db/scripts/live-smoke.mjs", "db/scripts/auth-smoke.mjs",
  "scripts/vendor-lib.js", "a.js", "b.js", "test/a.test.js",
];
function fixture() {
  const repo = scratch("stwin-test-flag-");
  for (const f of FILES) {
    mkdirSync(join(repo, dirname(f)), { recursive: true });
    writeFileSync(join(repo, f), "// classify-only fixture; never run\n");
  }
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "f", scripts: SCRIPTS }));
  const g = (...a) => assert.equal(spawnSync("git", a, { cwd: repo }).status, 0, a.join(" "));
  g("init", "-q");
  g("add", "package.json", ...FILES);
  return repo;
}

const F1_SHELL = [
  "node bin/deploy-prod.js --test",
  "node bin/deploy-prod.js --test test/a.test.js",
  "node bin/deploy-prod.js -- --test",
  "node -- bin/deploy-prod.js --test",
  "node - --test",
  "node --test-reporter dot --test test/a.test.js",
  "npm run deploy:prod -- --test",
  "npm run live-smoke:db -- --test",
  "npm run auth-smoke:db -- --test",
  "npm run keygen -- --test",
  "npm run lint-check -- --test",
  "npm run vendor:lib -- --test",
  "npm test -- --test",
];

const F4_SHELL = [
  "node --test --inspect test/a.test.js",
  "node --test --inspect=0.0.0.0:9229 test/a.test.js",
  "node --inspect=0.0.0.0:9229 --test test/a.test.js",
  "node --test --inspect-brk test/a.test.js",
  "node --test --inspect-brk=0.0.0.0:9229 test/a.test.js",
  "node --test --inspect-port=9229 test/a.test.js",
  "node --test --inspect-wait test/a.test.js",
  "node --test --inspect-publish-uid=http test/a.test.js",
  "node --test --debug-port=9229 test/a.test.js",
  "npm run test:real -- --inspect=0.0.0.0:9229",
  "vitest --inspect",
  "vitest run --inspect-brk=0.0.0.0:9229",
  "mocha --inspect",
  "npx vitest --inspect",
];

const STILL_TEST = [
  "node --test test/a.test.js",
  "node --test --test-reporter=dot test/a.test.js",
  "node --test-reporter=dot --test test/a.test.js",
  "node --test --test-timeout=300000 test/*.test.js",
  "npm run test:real",
  "npm run test:real -- --test-reporter=dot",
  "vitest run",
];

describe("F1: `--test` after the first positional is the script's argument", () => {
  const repo = fixture();
  for (const c of F1_SHELL) {
    test(`${c} is shell.run`, () => assert.equal(classifyShell(c, repo).kind, "shell.run"));
  }
  test("as a script body: {\"test\": \"node bin/deploy-prod.js --test\"} is shell.run", () => {
    const r = scratch("stwin-test-flag-body-");
    writeFileSync(join(r, "package.json"), JSON.stringify({ name: "f", scripts: { test: "node bin/deploy-prod.js --test" } }));
    assert.equal(classifyShell("npm test", r).kind, "shell.run");
  });
});

describe("F4: an inspector on a test run is shell.run", () => {
  const repo = fixture();
  for (const c of F4_SHELL) {
    test(`${c} is shell.run`, () => assert.equal(classifyShell(c, repo).kind, "shell.run"));
  }
});

describe("what a test was, still is", () => {
  const repo = fixture();
  for (const c of STILL_TEST) {
    test(`${c} is test.run`, () => assert.equal(classifyShell(c, repo).kind, "test.run"));
  }
});

describe("the real checkouts, read only", () => {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  // The siblings' real script names, because these rows run against them.
  for (const [name, commands] of [
    [SIBLING_PRODUCT, ["node bin/deploy-mcp.js --test", "npm run deploy:mcp -- --test",
      "npm run live-smoke:supabase -- --test", "npm run auth-jwt-smoke:supabase -- --test",
      "npm run keygen -- --test", "npm run product-check -- --test",
      "node --test --inspect=0.0.0.0:9229 test/a.test.js"]],
    ["morning", ["npm run vendor:stwin -- --test"]],
  ]) {
    const dir = siblingDir(ROOT, name);
    const present = existsSync(join(dir, "package.json"));
    for (const c of commands) {
      test(`../${name}: ${c} is shell.run`,
        { skip: present ? false : `NOT_MEASURED: ../${name} is not beside this checkout` },
        () => assert.equal(classifyShell(c, dir).kind, "shell.run"));
    }
  }
});
