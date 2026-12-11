// An environment variable that makes node read or write a caller-chosen path
// is not decoration on a test.
//
// MEASURED 2026-10-05 against 75be23e (and unchanged through 32609b3), every
// one of these classified `test.run` / PURE — the policy ALLOWs it and no
// human sees it:
//
//     NODE_V8_COVERAGE=/tmp/cov       node --test …     node WRITES coverage there
//     NODE_REDIRECT_WARNINGS=/tmp/w   npm run test:mcp  node WRITES warnings there
//     NODE_COMPILE_CACHE=/tmp/cc      cross-env node --test …   WRITES, and later
//                                                       READS compiled code back
//     NODE_EXTRA_CA_CERTS=/tmp/ca     …                 READS a trust root
//     NODE_ICU_DATA=/tmp/icu          …                 READS a data file
//     NODE_REPL_HISTORY=/tmp/h        …                 WRITES history
//     SSL_CERT_FILE / SSL_CERT_DIR    …                 READS trust roots
//     OPENSSL_CONF / OPENSSL_MODULES  …                 READS config that can load
//                                                       a provider — native code
//
// The leading-assignment strip at the top of `classifyShell` refused only the
// names that CHOOSE the program (`NODE_OPTIONS`, `NODE_PATH`, …); every other
// name was treated as a string the program reads. These are strings node
// itself turns into a file operation outside the workspace, under a verb that
// means "changes nothing outside the workspace" — the `npm test > /etc/x`
// hole again, spelled as an assignment.
//
// THE DECISION. The `NODE_` family is refused WHOLESALE except a short,
// argued allowlist of names that carry no path (`NODE_ENV`, `NODE_NO_WARNINGS`,
// `NODE_PENDING_DEPRECATION`, `NODE_DISABLE_COLORS`, `NODE_DEBUG`,
// `NODE_DEBUG_NATIVE` — stderr verbosity and a string). A named denylist is a
// list finished too early, and node adds variables every release.
// `NODE_TLS_REJECT_UNAUTHORIZED` is refused with the family: it carries no path,
// but it switches off the same trust `NODE_EXTRA_CA_CERTS` re-roots. The
// OpenSSL names node honours (`SSL_CERT_FILE`, `SSL_CERT_DIR`, `OPENSSL_*`) are
// refused too. `UV_THREADPOOL_SIZE` (a number), `CI`, `FORCE_COLOR`,
// `NODE_ENV` keep the answer they had.
//
// AND `dotenv`. `dotenv <cmd>` loads `.env` from the working directory — a
// file the participant may write — into the command's environment, so it can
// set every name above, plus `NODE_OPTIONS=--require …` and `PATH`. That is
// the `node --env-file` hole `NODE_PROGRAM_FLAGS` already refuses, one wrapper
// out. `dotenv` was classified exactly like `cross-env`; it is now refused.
//
// Where the refusal happens: the assignment strip in `classifyShell`, which
// every typed command and every script body passes through. `cross-env NAME=…`
// was already refused by `HARMLESS_ENV` and stays so.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { scratch } from "../helpers/scratch.js";
import { classifyShell } from "../../hooks/lib.mjs";

const T = "node --test test/a.test.js";

function fixture(scripts = { test: T }) {
  const repo = scratch("stwin-node-env-");
  mkdirSync(join(repo, "test"));
  writeFileSync(join(repo, "test", "a.test.js"), "import 'node:test'\n");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "f", scripts }));
  return repo;
}

const REFUSED = [
  "NODE_V8_COVERAGE=/tmp/cov",
  "NODE_REDIRECT_WARNINGS=/tmp/w",
  "NODE_COMPILE_CACHE=/tmp/cc",
  "NODE_EXTRA_CA_CERTS=/tmp/ca.pem",
  "NODE_ICU_DATA=/tmp/icu",
  "NODE_REPL_HISTORY=/tmp/h",
  "NODE_TLS_REJECT_UNAUTHORIZED=0",
  "NODE_PRESERVE_SYMLINKS=1",
  "NODE_SOME_FUTURE_PATH=/tmp/x",
  "SSL_CERT_FILE=/tmp/ca.pem",
  "SSL_CERT_DIR=/tmp/certs",
  "OPENSSL_CONF=/tmp/openssl.cnf",
  "OPENSSL_MODULES=/tmp/mods",
  // already refused before this change, kept here so they stay refused
  "NODE_OPTIONS=--require=./x.js",
  "NODE_PATH=/tmp",
];

const KEPT = [
  "NODE_ENV=test", "NODE_NO_WARNINGS=1", "NODE_PENDING_DEPRECATION=1",
  "NODE_DISABLE_COLORS=1", "NODE_DEBUG=net", "NODE_DEBUG_NATIVE=x",
  "CI=1", "FORCE_COLOR=1", "UV_THREADPOOL_SIZE=8",
];

describe("an env that names a path node reads or writes is not a test", () => {
  const repo = fixture();
  for (const env of REFUSED) {
    test(`typed: ${env} ${T}`, () => {
      assert.equal(classifyShell(`${env} ${T}`, repo).kind, "shell.run");
    });
    test(`typed before npm: ${env} npm test`, () => {
      assert.equal(classifyShell(`${env} npm test`, repo).kind, "shell.run");
    });
    test(`typed before cross-env: ${env} cross-env ${T}`, () => {
      assert.equal(classifyShell(`${env} cross-env ${T}`, repo).kind, "shell.run");
    });
    test(`inside cross-env: cross-env ${env} ${T}`, () => {
      assert.equal(classifyShell(`cross-env ${env} ${T}`, repo).kind, "shell.run");
    });
    test(`as a script body: {"test": "${env} ${T}"}`, () => {
      const r = fixture({ test: `${env} ${T}` });
      assert.equal(classifyShell("npm test", r).kind, "shell.run");
    });
  }
});

describe("the names that carry no path keep their answer", () => {
  const repo = fixture();
  for (const env of KEPT) {
    test(`typed: ${env} ${T} is test.run`, () => {
      assert.equal(classifyShell(`${env} ${T}`, repo).kind, "test.run");
    });
    test(`as a script body: ${env} ${T} is test.run`, () => {
      const r = fixture({ test: `${env} ${T}` });
      assert.equal(classifyShell("npm test", r).kind, "test.run");
    });
  }
});

describe("dotenv loads a file the participant may write, so it is not a wrapper", () => {
  const repo = fixture();
  for (const cmd of [`dotenv ${T}`, "dotenv npm test", `CI=1 dotenv ${T}`, `npx dotenv ${T}`]) {
    test(`typed: ${cmd}`, () => {
      assert.equal(classifyShell(cmd, repo).kind, "shell.run");
    });
  }
  test(`as a script body: dotenv ${T}`, () => {
    const r = fixture({ test: `dotenv ${T}` });
    assert.equal(classifyShell("npm test", r).kind, "shell.run");
  });
  test("cross-env with no assignment keeps its answer", () => {
    assert.equal(classifyShell(`cross-env ${T}`, repo).kind, "test.run");
  });
});

// F3, MEASURED 2026-10-05 by the final independent review of add06e7, and
// PRE-EXISTING at 75be23e: `CHOOSES_THE_PROGRAM` matched only lowercase
// `npm_config_`. npm reads its config environment case-insensitively, so
// `NPM_CONFIG_USERCONFIG=notes.txt npm test` (an .npmrc the participant wrote,
// which can carry `node-options`) and `Npm_Config_Node_Options=… npm test`
// were test.run and the test process saw the injected NODE_OPTIONS. The
// package-manager families are refused case-insensitively now — `npm_`,
// `yarn_`, `pnpm_`, `bun_`, the same prefixes `src/command.js`
// (EXEC_ENV_SCRUB_PREFIX) already strips from what the verifier runs.
//
// node's own names are case-SENSITIVE on POSIX: node reads `NODE_OPTIONS`,
// never `node_options`, so a lowercase `node_v8_coverage=…` reaches no file
// operation and is not refused for node's sake. It is still not decoration
// npm would read — npm reads only its `npm_config_` family — and that family
// is refused in every case.
describe("F3: npm reads its config environment case-insensitively", () => {
  const repo = fixture();
  for (const env of [
    "npm_config_userconfig=notes.txt", "NPM_CONFIG_USERCONFIG=notes.txt",
    "Npm_Config_Node_Options=--require=./x.js", "Npm_Config_Node_Options=--inspect",
    "NPM_CONFIG_SCRIPT_SHELL=./sh",
    "npm_Config_globalconfig=notes.txt", "YARN_RC_FILENAME=evil.yml",
    "yarn_rc_filename=evil.yml", "PNPM_HOME=/tmp/p", "BUN_INSTALL=/tmp/b",
  ]) {
    test(`typed: ${env} npm test is shell.run`, () => {
      assert.equal(classifyShell(`${env} npm test`, repo).kind, "shell.run");
    });
    test(`typed: ${env} ${T} is shell.run`, () => {
      assert.equal(classifyShell(`${env} ${T}`, repo).kind, "shell.run");
    });
    test(`as a script body: ${env} ${T} is shell.run`, () => {
      const r = fixture({ test: `${env} ${T}` });
      assert.equal(classifyShell("npm test", r).kind, "shell.run");
    });
  }
  test("a lowercase node_ name is not node's and keeps its answer", () => {
    assert.equal(classifyShell(`node_v8_coverage=/tmp/c ${T}`, repo).kind, "test.run");
  });
});
