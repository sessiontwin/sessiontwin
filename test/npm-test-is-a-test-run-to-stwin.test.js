/**
 * `npm test` IS A TEST RUN TO THE RUNTIME THAT GOVERNS WORK ON THIS REPOSITORY.
 *
 * THE DEFECT, measured 2026-10-28 (lane B of the production-readiness walk):
 * after 6de2406 made `npm test` a stranger's first command, its body became
 *
 *     node bin/prepare.js && f=$(node bin/test-here.mjs --select) && node --test …
 *       --test-reporter=./bin/test-here.mjs … $f; node bin/test-here.mjs --verdict $?
 *
 * and stwin's classifier (`classifyShell`, ../stwin/hooks/lib.mjs) answered
 * `shell.run` / IRREVERSIBLE for `npm test` here. Two stwin attack tests went
 * red against this checkout ("../sessiontwin: `npm test` is still test.run"),
 * and a participant working on this repository could no longer run its own
 * suite unattended: R1 (`never-irreversible`) queues a human for shell.run at
 * any confidence.
 *
 * WHY THE FIX IS HERE AND NOT IN STWIN. Every construct the two-half body
 * needed is one stwin refuses ON PURPOSE, as a forged-PASS route:
 *   · `$(…)` — the files the runner is handed are decided at run time by a
 *     program, so "a test run names only test files" cannot be read off the text;
 *   · `--test-reporter=./bin/test-here.mjs` — a reporter that is a module path is
 *     code loaded into the runner (only node's built-in reporters are exempt);
 *   · `; node bin/test-here.mjs --verdict $?` — the LAST program, a repository
 *     file, chooses the exit status that is graded: the shape "a chain ending in
 *     the node file", refused in a-composed-test-script-is-a-test-only-when-
 *     every-part-is. Accepting it would let any repository file turn a red run
 *     green.
 * So `npm test` is rewritten into the one shape stwin grades as a test run —
 * an `&&`-chain of `node <tracked file>` preambles whose FINAL link is
 * `node --test` with built-in reporters and test-shaped files — and keeps what
 * the stranger needed from it (bin/test-here.mjs, its header).
 *
 * THE OBSERVABLE: `classifyShell("npm test", <this checkout>)` — `test.run` on
 * the fixed body, `shell.run` on the two-half body. It is stwin's real module,
 * read from ../stwin (a prerequisite in test/prerequisites.json: without it
 * this file is NOT_MEASURED by `npm test`, and FAILS under test:all/test:ci
 * rather than skipping — an absent oracle is not a pass).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageDir } from "../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const STWIN_HOOKS = join(packageDir("stwin", ROOT), "hooks", "lib.mjs");
const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts || {};

async function classifier() {
  assert.ok(existsSync(STWIN_HOOKS),
    `harness failure: ${STWIN_HOOKS} is not on disk — stwin's classifier is the oracle here, and without it nothing was measured`);
  const { classifyShell } = await import(pathToFileURL(STWIN_HOOKS).href);
  assert.equal(typeof classifyShell, "function", "harness failure: packages/stwin/hooks/lib.mjs exports no classifyShell");
  return classifyShell;
}

test("stwin classifies this repository's `npm test` (and `npm t`) as test.run / PURE", async () => {
  const classifyShell = await classifier();
  // Control: the oracle can say no. A body it refuses must read shell.run, or
  // a classifier that answers test.run for everything would pass this file.
  assert.equal(classifyShell("node bin/prepare.js; node --test test/*.test.js", ROOT).kind, "shell.run",
    "control: a `;` chain typed raw must be shell.run — the oracle is not answering");
  assert.deepEqual(classifyShell("npm test", ROOT), { kind: "test.run", reversibility: "PURE" },
    `stwin does not grade \`npm test\` here as a test run. scripts.test is:\n  ${scripts.test}`);
  assert.equal(classifyShell("npm t", ROOT).kind, "test.run");
});

test("the runner stwin reads is TAP: `npm test` hands node --test the tap reporter on stdout", () => {
  // stwin's verifier counts what ran from TAP (`ok N - name`, `# tests N`;
  // src/spec.js parseExecuted). A body that classified as test.run but printed
  // only `spec` would leave that count empty, and an empty count is not
  // compared — the withdrawn-test check would stop being a check.
  assert.match(String(scripts.test), /--test-reporter=tap --test-reporter-destination=stdout(\s|$)/, scripts.test);
});
