/**
 * A TEST COUNT THE GATE CANNOT READ IS NOT AN ABSENT CLAIM (QA-25, audit
 * 2026-11-13).
 *
 * THE DEFECT. `bin/verify.js` grades the README's test count against the suite.
 * Its decision chain tested `claimed.length === 0` twice: the first branch
 * ("the README states no test count — no claim to grade") took every such case,
 * so the second — "AN ABSENT CLAIM IS NOT AN AGREEING CLAIM", the one that
 * fails — could never run. `claimed` reads one spelling only, `# <n> tests`, so
 * a README saying "3,712 tests" or "**3712** tests" was reported as making no
 * claim, the suite was not run, and the gate exited 0 with a number in the
 * README that nothing guarded.
 *
 * THE INTENDED BEHAVIOUR, both halves, each graded below:
 *   · a README with no count anywhere is an absent claim — a "–" line, no ✓,
 *     and not a failure (the 2026-09-06 decision; the README says "There is no
 *     test count in this README on purpose");
 *   · a README that states a count this gate cannot parse is an unguarded
 *     claim — "✗ README states its test count only in a form this check can read", exit 1, and
 *     the suite is still not run (there is nothing to compare it with);
 *   · a parseable count is graded exactly as before: agree → ✓ exit 0,
 *     disagree → ✗ exit 1. Those two are the controls that prove the fixture
 *     can tell the branches apart at all.
 *
 * THE DISTINGUISHING OBSERVABLE: for a README containing "3,712 tests", the
 * exit code is 0 and the output says "no claim to grade" on the defect, and the
 * exit code is 1 with "✗ README states its test count only in a form this check can read" with
 * the fix (title renamed at the second commit; was "✗ README states a test count this check can read").
 *
 * The fixture is the one a-gate-that-could-not-reach-the-link-said-the-readme-
 * was-wrong.test.js builds — everything except the count passes — and every
 * run is `--offline`, so an exit code here is always a statement about the
 * count. A child process that never ran is reported as a harness failure, not
 * as a verdict (CLAUDE.md rule 5).
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const GATE_SRC = join(REPO, "bin/verify.js");
const RAN = "suite-ran.marker";

let root;

before(() => {
  root = mkdtempSync(join(tmpdir(), "verify-test-count-"));
  const w = (p, s) => {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), s);
  };
  mkdirSync(join(root, "bin"), { recursive: true });
  copyFileSync(GATE_SRC, join(root, "bin/verify.js"));
  /* scripts.test is a real `node --test` run over a two-test fixture suite,
   * and it leaves a marker so a test can say whether the gate ran it. */
  w("package.json", JSON.stringify({
    name: "fixture",
    type: "module",
    scripts: { test: `node -e "require('fs').writeFileSync('${RAN}','')" && node --test --test-reporter=tap t/*.test.js` },
  }));
  w("t/two.test.js", 'import { test } from "node:test";\ntest("one", () => {});\ntest("two", () => {});\n');
  w("base44/entities/Contract.json", JSON.stringify({ rls: { update: false } }));
  w("base44/entities/Step.json", JSON.stringify({ rls: { create: false, update: false, delete: false } }));
  mkdirSync(join(root, "base44/functions/tick"), { recursive: true });
  w("base44/shared/util.js", "export const x = 1;\n");
  w("base44/agents/worker.jsonc", JSON.stringify({ tool_configs: [] }));
});

function run(countLine) {
  writeFileSync(
    join(root, "README.md"),
    [
      "# Fixture",
      "",
      "| `base44/entities/` | `Contract` `Step` — and nothing else |",
      "| `base44/functions/` | `tick` |",
      "",
      ...(countLine === null ? [] : [countLine, ""]),
    ].join("\n"),
  );
  rmSync(join(root, RAN), { force: true });
  /* NODE_TEST_CONTEXT is stripped: inherited, it makes the gate's own
   * `node --test` report to THIS runner instead of printing `# tests`. */
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [join(root, "bin/verify.js"), "--offline"], {
    cwd: root, env, encoding: "utf8", timeout: 120000,
  });
  const out = `${r.stdout}${r.stderr}`;
  assert.ok(r.error === undefined && r.status !== null,
    `HARNESS FAILURE: the gate did not run to an exit code (${r.error?.message ?? `signal ${r.signal}`})`);
  assert.match(out, /entity list matches the directory/,
    `HARNESS FAILURE: the gate exited ${r.status} without reaching its checks:\n${out}`);
  return { code: r.status, out, suiteRan: existsSync(join(root, RAN)) };
}

test("no count anywhere is an absent claim: a dash, no tick, not a failure, suite not run", () => {
  const r = run(null);
  assert.match(r.out, /– the README states no test count — no claim to grade/, r.out);
  assert.doesNotMatch(r.out, /✓[^\n]*test count/, r.out);
  assert.doesNotMatch(r.out, /✗/, r.out);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.suiteRan, false, "the suite was run to compare against a claim nobody made");
});

/* Rule 9: a guard over prose is tested against restatements, not one spelling.
 * The first five were the original cases; the next seven are the restatements
 * the independent verifier found still read as "no claim" at a3f08cc9, when
 * the gate recognised a count by a spelling list. The gate now recognises a
 * count by its role in the sentence (bin/verify.js, unreadableTestCounts). */
const UNGUARDED = /✗ README states (?:its|a) test count[^\n]*this check can read/;
for (const line of [
  "Run `npm test` — 3,712 tests.",
  "The suite has **3712** tests.",
  "npm test runs 3712\ntests and they pass.",
  "`npm test`  # 3712 passing tests",
  "3712 Tests, all green.",
  "The suite has 3712 passing unit tests.",
  "Tests: 3712, all green.",
  "<b>3712</b> tests",
  "3712 test cases pass.",
  "a 3712-test suite",
  "3 712 tests",
  "npm test → 3712 tests passed",
]) {
  test(`a count the gate cannot parse fails as unguarded, not as absent: ${JSON.stringify(line)}`, () => {
    const r = run(line);
    assert.match(r.out, UNGUARDED, r.out);
    assert.doesNotMatch(r.out, /no claim to grade/, r.out);
    assert.equal(r.code, 1, r.out);
    assert.equal(r.suiteRan, false, "there is no parsed number to compare a run against");
  });
}

/* Innocent sentences: a number near the word "test" that is not a count of
 * tests. A reference ("see test 12"), a count of something test modifies
 * ("2 test files", "2 test suites"), and a number in a different noun phrase
 * ("step 3 runs the tests"). Each must stay an absent claim, exit 0 — or the
 * gate would teach writers to delete true sentences to get green. */
for (const line of [
  "If it fails, see test 12 in the log.",
  "The fixture has 2 test files.",
  "Step 3 runs the tests.",
  "2 test suites run in CI.",
  "15 department tests are desks by design <!-- not a test count -->",
]) {
  test(`not a test count, so still an absent claim: ${JSON.stringify(line)}`, () => {
    const r = run(line);
    assert.match(r.out, /– the README states no test count — no claim to grade/, r.out);
    assert.doesNotMatch(r.out, /✗/, r.out);
    assert.equal(r.code, 0, r.out);
  });
}

/* DECIDED, not innocent: "15 department tests are desks by design" IS a count
 * of tests, and nothing grades it — the desk count went from 3 to 15 while a
 * sentence of exactly this kind stood still (the-ci-gate-runs-everything-but-
 * the-desks.test.js, measured 2026-10-01). So it fails until the writer either
 * makes it gradable or marks the line `<!-- not a test count -->` (the case
 * above). The exemption is an explicit act on the line, never a default. */
test("an ungraded count of a subset of tests is still an unguarded count unless marked", () => {
  const r = run("15 department tests are desks by design.");
  assert.match(r.out, UNGUARDED, r.out);
  assert.match(r.out, /15 department tests/, "the ✗ line does not quote what it found");
  assert.equal(r.code, 1, r.out);
});

test("a readable count does not license an unreadable one beside it", () => {
  const r = run("npm test  # 2 tests\n\nAbout 3,712 tests ran last night.");
  assert.equal(r.suiteRan, true, `the readable count was not graded:\n${r.out}`);
  assert.match(r.out, /✓ README's test count matches the suite — README 2 vs 2/, r.out);
  assert.match(r.out, UNGUARDED, r.out);
  assert.equal(r.code, 1, r.out);
});

test("CONTROL: a parseable count that agrees is graded and passes (the suite really ran)", () => {
  const r = run("npm test  # 2 tests");
  assert.equal(r.suiteRan, true, `the gate did not run scripts.test:\n${r.out}`);
  assert.match(r.out, /✓ README's test count matches the suite — README 2 vs 2/, r.out);
  assert.equal(r.code, 0, r.out);
});

test("CONTROL: a parseable count that disagrees is drift, exit 1", () => {
  const r = run("npm test  # 3 tests");
  assert.equal(r.suiteRan, true, `the gate did not run scripts.test:\n${r.out}`);
  assert.match(r.out, /✗ README's test count matches the suite — README 3 vs 2/, r.out);
  assert.equal(r.code, 1, r.out);
});
