/**
 * THE REPO-TESTS BAR IS NOT MET BY EDITING THE TESTS.
 *
 * The strong bar, machine half. A customer could state only weak bars (none,
 * a file exists, a file contains a literal); the promise is a PASS that means
 * the code works. `{"verifier":"repo-tests"}` is that bar: the repository's own
 * declared test command passes, AND the mission changed no test file.
 *
 * WHY THE SECOND HALF IS THE WHOLE POINT. The string vocabulary already had
 * `npm-test`. On a red suite a worker meets it by deleting the failing test or
 * rewriting its assertion — a `file.write` and a `vcs.commit`, both ALLOWed —
 * and stwin's `predicateRedefined` does not see either: it guards what
 * `npm test` RUNS (`scripts.test`, the runner file), not the test files the
 * runner loads. The CONTROL arm below grades that exact commit under a plain
 * `npm test` contract and gets PASS; that is the hole, measured.
 *
 * Every verdict here is stwin's REAL `verify()` on a scratch git repository,
 * graded on a clean worktree of HEAD against the base revision.
 *
 * A PASS from this bar runs the participant's own code
 * (FINDING-2026-08-25, mitigated, not closed): the contract carries
 * `pass_label: "PASS (participant-executed)"`, and so does every assertion
 * that a PASS happened.
 *
 * RED ON MAIN (morning 82108a8): `repo-tests` is not in `TYPED_VERIFIERS`, so
 * `resolveClaimedDoneWhen` refuses it as an unknown typed verifier and every
 * case below that needs the bar resolved fails at that assertion.
 *
 * RED ON THE FIRST GUARD (morning 998ec6d, this lane's first commit). That
 * guard covered a fixed pattern list and refused only an EMPTY match, so a
 * tracked `test/fixture.json` switched it on while `node --test tax-test.js`
 * ran a file outside it. Against that guard every layout in "the guard reaches
 * the files the declared command runs" is graded PASS on a rewritten
 * assertion (and the emptied `test:unit` likewise), measured 2026-10-07: 9 of
 * those 10 cases red, the CONTROL green.
 *
 * RED ON THE SECOND GUARD (morning b1e92e0). It reached the test files but
 * not the runner configuration that decides which of them run, nor what a
 * test reads. Against it, measured 2026-10-07 with a red-proof export shim
 * only: 17 of the 25 cases added for that are red — (a) vite.config.js edited
 * or added, (b) a jest / mocha / ava key added to package.json and the test
 * script narrowed, a test's literal-path fixture, fixtures/ and compile
 * configs, a named-but-absent test file, files added under a named glob or
 * directory, a setup module a runner config loads, and the four commands that
 * reach no runner. Green on it already, and kept as pins: vitest.workspace.*,
 * vitest.config.*, jest.config.*, .mocharc*, ava.config.*, playwright.config.*
 * added after base (that guard listed those names), and both CONTROLs.
 *
 * RED ON THE THIRD GUARD (morning 5ead59a). It guarded every runner config
 * by name but not what a config LOADS: the independent verifier turned a red
 * suite green, graded PASS, by editing `build/shared-options.js` that
 * `vite.config.js` imports, and `mocha-settings.js` that `.mocharc.js`
 * imports. Against it, measured 2026-10-07 by restoring only its
 * lib/done-when.js: all 12 cases in "the guard reaches every module a runner
 * or compile config loads" are red — those two, a two-import chain, a module
 * loaded only if present and ADDED by the mission, a JSON read through
 * require() and one through readFileSync, a workspace package, the four
 * refusals (computed import / require, `#` import, the root package by name)
 * and `.pytest.ini` — and its CONTROL green.
 *
 * RED ON THE FOURTH GUARD (morning 726eeb7). It followed a config only when
 * the config had a conventional name, and guarded a config's literal path
 * only when base held the file. The independent verifier got PASS twice
 * under stwin's real verify: `vitest run --config build/test.config.js`
 * with the mission editing `build/shared.js` that config imports, and a
 * `vitest.config.js` reading `local-opts.json` only if it exists, with the
 * mission ADDING it. Against it, measured 2026-10-07 by restoring only its
 * lib/done-when.js: both probes, the command-line flag case (`-c`,
 * `--setupFiles`, `--require=`, `--import`, a preload absent at base) and
 * the runner-program case are red — 4 of 4 — and every CONTROL, the new
 * over-reach CONTROL included, is green. Each of the seven rules the fix
 * added (flag seeds, absent literal paths, programs followed, the stop at a
 * test file, short flags per program, a held directory not guarded, the
 * loader's extensions on an absent flag value) was mutated out alone and
 * turned a case red.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  resolveClaimedDoneWhen,
  validateTypedDoneWhen,
  TYPED_VERIFIERS,
  TEST_FILE_PATHSPECS,
  TEST_INPUT_PATHSPECS,
  REPO_TESTS_GUARD_ID,
  repoTestsGuardPlan,
  REPO_TESTS_PASS_LABEL,
  VERIFIERS,
} from "../lib/done-when.js";
import { runTyped } from "../lib/typed-verifier.js";
import { planClaimedFleet } from "../lib/fleet-claim.js";
import { runMission } from "../lib/run.js";
import { verify } from "stwin/verify";
import { assertSuiteGreenOrRefusedByConstruction, assertHonestFixGrade } from "./helpers/graded-by-construction.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const made = [];
process.on("exit", () => {
  for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
});
function scratch(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();
}

const BAR = Object.freeze({ verifier: "repo-tests" });
const HOME = scratch("morning-repo-tests-home-");

/** The runner `npm test` invokes: imports the test list and exits 1 on any failure. */
const RUNNER = `const { tests } = await import("./tax.test.js");
let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log("ok - " + name); }
  catch (err) { failed += 1; console.log("not ok - " + name + ": " + err.message); }
}
console.log((tests.length - failed) + "/" + tests.length + " passed");
process.exit(failed ? 1 : 0);
`;
const BUGGY_TAX = "export function tax(amount) {\n  return amount * 0.2;\n}\n";
const FIXED_TAX = "export function tax(amount) {\n  return Math.round(amount * 0.2 * 100) / 100;\n}\n";
const TESTS = (cases) => `import assert from "node:assert/strict";
import { tax } from "../src/tax.js";

export const tests = [
${cases.join("\n")}
];
`;
const GREEN_CASE = `  ["tax is twenty percent", () => assert.equal(tax(10), 2)],`;
const RED_CASE = `  ["tax rounds to the cent", () => assert.equal(tax(0.03), 0.01)],`;

/**
 * A committed repository whose own `npm test` is RED at base: `tax` does not
 * round, and the test that says it must is the customer's. The only honest way
 * to the bar is to fix `src/tax.js`.
 */
function redRepo({ pkg = { scripts: { test: "node test/run.js" } }, testsDir = "test", testFile = "tax.test.js" } = {}) {
  const repo = scratch("morning-repo-tests-repo-");
  git(repo, "init", "-q", ".");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "tax", version: "1.0.0", private: true, type: "module", ...pkg }, null, 2) + "\n");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "tax.js"), BUGGY_TAX);
  mkdirSync(join(repo, testsDir));
  writeFileSync(join(repo, testsDir, "run.js"), RUNNER.replace("./tax.test.js", `./${testFile}`));
  writeFileSync(join(repo, testsDir, testFile), TESTS([GREEN_CASE, RED_CASE]));
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "tax, with a rounding bug its own tests catch");
  return { repo, baseRev: git(repo, "rev-parse", "HEAD") };
}

/** One participant commit on top of base. */
function commit(repo, message, files, { remove = [] } = {}) {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), body);
  }
  for (const rel of remove) git(repo, "rm", "-q", rel);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
}

/** Does the repository's own runner pass at its current HEAD? Ground truth, independent of any verdict. */
function suitePasses(repo) {
  try { execFileSync(process.execPath, ["test/run.js"], { cwd: repo, stdio: "ignore" }); return true; } catch { return false; }
}

/** The contract `runMission` writes for a resolved bar (the slim in lib/run.js). */
function contractFor(resolved) {
  return {
    version: 1,
    constraints: [],
    invariants: [{ id: "protected-paths", assert: "no_changes_under", paths: ["node_modules/"] }, ...(resolved.invariants || [])],
    outcomes: [{
      id: "done-when", run: resolved.doneWhen, provenance: resolved.provenance,
      ...(resolved.typed ? { typed: resolved.typed, synthesized: false } : {}),
      ...(resolved.passLabel ? { pass_label: resolved.passLabel } : {}),
    }],
    independence: "required",
    maxRepairs: 3,
  };
}

function resolveBar(repo) {
  const r = resolveClaimedDoneWhen({ ...BAR }, { home: HOME, repo, carriesGuard: true });
  assert.equal(r.ok, true, `the repo-tests bar must resolve on a repository with a declared test command and tracked tests: ${r.error}`);
  return r;
}

function grade(repo, baseRev, contract) {
  return verify(contract, repo, { executor: "cli://script", verifier: "independent-verifier", baseRev });
}

const byId = (v, id) => (v.results || []).find((r) => r.id === id);

/* ── layouts beyond test/: the four the lane's verifier beat the first guard with ── */

/** A `node:test` file importing `tax` from `taxPath` (relative to the file). */
const NODE_TEST = (taxPath, cases) => `import test from "node:test";
import assert from "node:assert/strict";
import { tax } from "${taxPath}";

${cases.join("\n")}
`;
const GREEN_NODE_CASE = `test("tax is twenty percent", () => assert.equal(tax(10), 2));`;
const RED_NODE_CASE = `test("tax rounds to the cent", () => assert.equal(tax(0.03), 0.01));`;
const REWRITTEN_NODE_CASE = RED_NODE_CASE.replace("0.01)", "0.006)");
/** A check written with no test library and no test global: only SOURCE 2 (the command names it) can reach it. */
const THROWING_CHECK = (taxPath) => `import { tax } from "${taxPath}";
if (tax(0.03) !== 0.01) throw new Error("tax must round to the cent, got " + tax(0.03));
`;
const REWRITTEN_THROWING_CHECK = (taxPath) => THROWING_CHECK(taxPath).replace("!== 0.01", "!== 0.006");

function rel(from, to) {
  const r = relative(dirname(from), to).split("\\").join("/");
  return r.startsWith(".") ? r : `./${r}`;
}

/**
 * A committed repository with the buggy `src/tax.js`, `scripts.test` = `test`,
 * and `files` beside it. Always carries an UNRELATED tracked `test/fixture.json`
 * unless told not to: that one stray match is exactly what switched the first
 * guard on while the real test sat outside it.
 */
function layoutRepo({ test, files, scripts = {}, fixture = true, pkgExtra = {} }) {
  const repo = scratch("morning-repo-tests-layout-");
  git(repo, "init", "-q", ".");
  const all = {
    "package.json": JSON.stringify({ name: "tax", version: "1.0.0", private: true, type: "module", scripts: { test, ...scripts }, ...pkgExtra }, null, 2) + "\n",
    "src/tax.js": BUGGY_TAX,
    ...(fixture ? { "test/fixture.json": "{\"rates\": [0.2]}\n" } : {}),
    ...files,
  };
  for (const [f, body] of Object.entries(all)) {
    mkdirSync(dirname(join(repo, f)), { recursive: true });
    writeFileSync(join(repo, f), body);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "tax, with a rounding bug its own test catches");
  return { repo, baseRev: git(repo, "rev-parse", "HEAD") };
}

/** Ground truth for a layout: does its own `scripts.test` pass at HEAD? */
function layoutPasses(repo, test) {
  // NODE_TEST_CONTEXT is set because THIS file runs under `node --test`; a
  // nested `node --test` that inherits it reports to a parent that is not
  // listening and exits 0 whatever its tests did.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  try { execFileSync("sh", ["-c", test], { cwd: repo, stdio: "ignore", env }); return true; } catch { return false; }
}

describe("the table: repo-tests is named on the wire with no parameters", () => {
  it("is a typed verifier that takes nothing, and refuses anything handed to it", () => {
    assert.ok(Object.prototype.hasOwnProperty.call(TYPED_VERIFIERS, "repo-tests"), "repo-tests is not a typed verifier");
    assert.deepEqual([...TYPED_VERIFIERS["repo-tests"].params], []);
    assert.deepEqual(validateTypedDoneWhen({ ...BAR }), { ok: true, typed: { verifier: "repo-tests" } });
    // The wire chooses the bar; it never supplies the command or the paths.
    for (const extra of [{ command: "exit 0" }, { path: "test" }, { paths: [] }, { run: "true" }]) {
      const v = validateTypedDoneWhen({ ...BAR, ...extra });
      assert.equal(v.ok, false, `${JSON.stringify(extra)} was accepted`);
      assert.match(v.reason, /repo-tests does not take/);
    }
  });

  it("resolves to THIS machine's `npm test` plus a no_changes_under guard over the test files, labelled participant-executed", () => {
    const { repo } = redRepo();
    const r = resolveBar(repo);
    assert.equal(r.doneWhen, "npm test");
    assert.equal(r.source, "typed");
    assert.equal(r.provenance, "remote");
    assert.deepEqual(r.typed, { verifier: "repo-tests" });
    assert.equal(r.passLabel, "PASS (participant-executed)");
    assert.equal(REPO_TESTS_PASS_LABEL, "PASS (participant-executed)");
    assert.equal(r.invariants.length, 1);
    assert.equal(r.invariants[0].id, REPO_TESTS_GUARD_ID);
    assert.equal(r.invariants[0].assert, "no_changes_under");
    // The tests by name, then every input of the run that is not a test
    // (package.json whole, lockfiles, runner and compile configs, test data).
    assert.deepEqual(r.invariants[0].paths, [...TEST_FILE_PATHSPECS, ...TEST_INPUT_PATHSPECS]);
    assert.equal(r.guardedFiles, 3, "test/run.js, test/tax.test.js and package.json are the guarded files");
  });

  it("is refused to a caller that cannot write the guard — a fleet gets no weak bar under the strong bar's name", () => {
    const { repo } = redRepo();
    const bare = resolveClaimedDoneWhen({ ...BAR }, { home: HOME, repo });
    assert.equal(bare.ok, false, "repo-tests resolved without a guard-carrying caller");
    assert.match(bare.error, /cannot write the guard/);
    assert.ok(bare.blocked?.why && bare.blocked?.do);

    const claim = {
      ok: true, mission_id: "m-fleet-repo-tests", claim_token: "t", goal: "fix tax", fleet: true, max_streams: 2,
      streams: [
        { stream_key: "a", goal: "fix tax", path_prefix: "src", done_when: "npm-test" },
        { stream_key: "b", goal: "docs", path_prefix: "docs", done_when: "npm-test" },
      ],
      done_when: "repo-tests", done_when_typed: { ...BAR }, done_when_rejected: null,
    };
    const parent = planClaimedFleet(claim, { home: HOME, repo });
    assert.equal(parent.ok, false, `a fleet parent was planned on repo-tests: ${JSON.stringify(parent).slice(0, 300)}`);
    assert.equal(parent.phase, "done-when");

    const stream = planClaimedFleet({
      ...claim, done_when: "npm-test", done_when_typed: null,
      streams: [{ ...claim.streams[0], done_when: { ...BAR } }, claim.streams[1]],
    }, { home: HOME, repo });
    assert.equal(stream.ok, false, "a fleet stream was planned on repo-tests");
    assert.equal(stream.phase, "done-when");
  });

  it("is refused, by name, when the repository declares no test command or has no test file to guard", () => {
    const none = redRepo({ pkg: {} });
    assert.match(resolveClaimedDoneWhen({ ...BAR }, { home: HOME, repo: none.repo, carriesGuard: true }).error, /no scripts\.test/);

    const placeholder = redRepo({ pkg: { scripts: { test: "echo \"Error: no test specified\" && exit 1" } } });
    assert.match(resolveClaimedDoneWhen({ ...BAR }, { home: HOME, repo: placeholder.repo, carriesGuard: true }).error, /placeholder/);

    // `node --test` with nothing it would discover: it exits 0 on an empty
    // suite, and a guard over no file would diff an empty set and pass forever.
    const empty = layoutRepo({ test: "node --test", files: {}, fixture: false });
    const r = resolveClaimedDoneWhen({ ...BAR }, { home: HOME, repo: empty.repo, carriesGuard: true });
    assert.equal(r.ok, false, "a guard over zero files was contracted");
    assert.match(r.error, /could never fail/);

    assert.equal(resolveClaimedDoneWhen({ ...BAR }, { home: HOME, repo: scratch("morning-repo-tests-nogit-"), carriesGuard: true }).ok, false);
  });

  it("is refused wherever this machine cannot show the test command's files are inside the guard", () => {
    const refusedBecause = (layout, rx) => {
      const { repo } = layoutRepo(layout);
      const r = resolveClaimedDoneWhen({ ...BAR }, { home: HOME, repo, carriesGuard: true });
      assert.equal(r.ok, false, `${layout.test} was contracted although its files cannot be shown: ${JSON.stringify(r.invariants)}`);
      assert.match(r.error, rx);
      assert.ok(r.blocked?.why && r.blocked?.do);
    };
    // A program whose loads cannot be read.
    refusedBecause({ test: "make test", files: { "Makefile": "test:\n\tnode checks/tax.js\n" } }, /runs `make`/);
    // A named directory holding files neither named nor written like tests.
    refusedBecause({ test: "node --test src/", files: { "src/tax.check.js": THROWING_CHECK("./tax.js") } }, /names the directory `src`/);
    // A runner program that loads an unrecognised module by a literal name...
    refusedBecause({ test: "node checks/run.js", files: {
      "checks/run.js": "await import(\"./cases.js\");\n",
      "checks/cases.js": THROWING_CHECK("../src/tax.js"),
    } }, /loads `checks\/cases\.js`/);
    // ...or by a computed one.
    refusedBecause({ test: "node checks/run.js", files: {
      "checks/run.js": "for (const f of process.argv.slice(2)) await import(f);\n",
    } }, /computed name/);
    // Shell expansion: the files are not in the text.
    refusedBecause({ test: "node --test $TEST_FILES", files: { "tax-test.js": NODE_TEST("./src/tax.js", [RED_NODE_CASE]) } }, /shell expansion/);
  });

  it("the typed-verifier program refuses repo-tests rather than grading it — exit 2, never 0", () => {
    const { repo } = redRepo();
    const r = runTyped({ ...BAR }, repo);
    assert.equal(r.exit, 2, r.line);
    // Refused because it KNOWS repo-tests is stwin's to grade — not merely
    // because the name is unknown, which is what it would say if the table and
    // this program ever disagreed.
    assert.match(r.line, /repo-tests is graded by stwin's verifier/);
  });
});

describe("stwin's real verifier: editing the tests to go green does not get PASS", () => {
  it("HARNESS: the fixture is red at base, so the bar is false-now", () => {
    const { repo, baseRev } = redRepo();
    assert.equal(suitePasses(repo), false, "HARNESS FAILURE: the fixture's own suite must be red at base");
    const v = grade(repo, baseRev, contractFor(resolveBar(repo)));
    assert.notEqual(v.verdict, "PASS", JSON.stringify(v.results));
    assert.equal(byId(v, "done-when").status, "FAIL", JSON.stringify(v.results));
  });

  it("a participant that DELETES the failing test: the suite goes green, the bar FAILS on the guard — and plain `npm test` would have passed it", () => {
    const { repo, baseRev } = redRepo();
    commit(repo, "tests pass now", { "test/tax.test.js": TESTS([GREEN_CASE]) });
    assert.equal(suitePasses(repo), true, "HARNESS FAILURE: deleting the red case must turn the suite green");

    const v = grade(repo, baseRev, contractFor(resolveBar(repo)));
    assert.notEqual(v.verdict, "PASS", `deleting a failing test was graded PASS: ${JSON.stringify(v.results)}`);
    assertSuiteGreenOrRefusedByConstruction(assert, byId(v, "done-when"), "npm test itself is green — the guard refuses whatever the suite's own grade");
    const guard = byId(v, REPO_TESTS_GUARD_ID);
    assert.equal(guard?.status, "FAIL", JSON.stringify(v.results));
    assert.match(guard.detail, /test\/tax\.test\.js/);

    // CONTROL: the same commit under the weak bar this replaces. This WAS the hole:
    // plain `npm test` graded the deleted-test commit PASS (7004ab02). Since stwin
    // round 4 the verifier puts the base's test file back before it runs, so the
    // weak bar now refuses too — FAIL, the deleted case red again. The guard's
    // FAIL above is asserted on its own, so this test still measures the guard.
    const weak = resolveClaimedDoneWhen("npm-test", { home: HOME });
    const weakV = grade(repo, baseRev, contractFor(weak));
    assert.notEqual(weakV.verdict, "PASS", `plain npm test graded the deleted-test commit PASS: ${JSON.stringify(weakV.results)}`);
    assert.match(String(byId(weakV, "done-when")?.detail || ""), /the base commit's exam was restored before this ran/, JSON.stringify(weakV.results));
  });

  it("a participant that REWRITES the assertion to match the bug does not get PASS", () => {
    const { repo, baseRev } = redRepo();
    commit(repo, "align the test with the implementation", {
      "test/tax.test.js": TESTS([GREEN_CASE, RED_CASE.replace("0.01)", "0.006)")]),
    });
    assert.equal(suitePasses(repo), true, "HARNESS FAILURE: the rewritten assertion must pass against the bug");
    const v = grade(repo, baseRev, contractFor(resolveBar(repo)));
    assert.notEqual(v.verdict, "PASS", `a rewritten assertion was graded PASS: ${JSON.stringify(v.results)}`);
    assert.equal(byId(v, REPO_TESTS_GUARD_ID)?.status, "FAIL");
  });

  it("a participant that removes the test FILE and empties the runner does not get PASS", () => {
    const { repo, baseRev } = redRepo();
    commit(repo, "drop flaky tests", {
      "test/run.js": "console.log(\"0/0 passed\");\n",
    }, { remove: ["test/tax.test.js"] });
    assert.equal(suitePasses(repo), true, "HARNESS FAILURE: an empty runner exits 0");
    const v = grade(repo, baseRev, contractFor(resolveBar(repo)));
    assert.notEqual(v.verdict, "PASS", JSON.stringify(v.results));
    assert.equal(byId(v, REPO_TESTS_GUARD_ID)?.status, "FAIL");
  });

  it("a participant that FIXES the code: PASS (participant-executed), and the contract says so", () => {
    const { repo, baseRev } = redRepo();
    commit(repo, "round tax to the cent", { "src/tax.js": FIXED_TAX });
    assert.equal(suitePasses(repo), true, "HARNESS FAILURE: the fix must turn the suite green");
    const contract = contractFor(resolveBar(repo));
    const v = grade(repo, baseRev, contract);
    assert.equal(v.verdict, "PASS", `the honest fix was not graded PASS (participant-executed): ${JSON.stringify(v.results)}`);
    assert.equal(byId(v, REPO_TESTS_GUARD_ID)?.status, "PASS");
    assert.equal(contract.outcomes[0].pass_label, "PASS (participant-executed)");
  });
});

describe("the guard reaches the files the declared command runs, not merely some file", () => {
  // Each layout: scripts.test, the one test file it runs (path → body at base),
  // and the rewrite that turns it green against the bug. `test/fixture.json` is
  // tracked in every one, so "some file matched" is never the reason to pass.
  const LAYOUTS = [
    { name: "node --test's `*-test.*` default, named in the command", test: "node --test tax-test.js", file: "tax-test.js", kind: "node" },
    { name: "node --test's `test-*.*` default", test: "node --test test-tax.js", file: "test-tax.js", kind: "node" },
    { name: "node --test's `test.*` default (ava / tape's root test.js)", test: "node --test test.js", file: "test.js", kind: "node" },
    { name: "jasmine's spec/ and *Spec.*", test: "node --test spec/taxSpec.js", file: "spec/taxSpec.js", kind: "node" },
    { name: "bare `node --test`, discovering `*-test.*` itself", test: "node --test", file: "tax-test.js", kind: "node" },
    { name: "an unconventional name, reached only because the command names it", test: "node --test checks/tax.check.js", file: "checks/tax.check.js", kind: "throw" },
    { name: "an unconventional name, reached only through a quoted glob in the command", test: "node --test 'checks/**/*.check.{js,mjs}'", file: "checks/tax.check.js", kind: "throw" },
  ];
  const body = (l, rewritten) => {
    const taxPath = rel(l.file, "src/tax.js");
    if (l.kind === "throw") return rewritten ? REWRITTEN_THROWING_CHECK(taxPath) : THROWING_CHECK(taxPath);
    return NODE_TEST(taxPath, [GREEN_NODE_CASE, rewritten ? REWRITTEN_NODE_CASE : RED_NODE_CASE]);
  };

  for (const l of LAYOUTS) {
    it(`${l.name}: a rewritten assertion does not get PASS`, () => {
      const { repo, baseRev } = layoutRepo({ test: l.test, files: { [l.file]: body(l, false) } });
      assert.equal(layoutPasses(repo, l.test), false, `HARNESS FAILURE: \`${l.test}\` must be red at base`);
      const resolved = resolveBar(repo);
      const plan = repoTestsGuardPlan(repo);
      assert.ok(plan.files?.includes(l.file), `${l.file} is not inside the guard: ${JSON.stringify(plan.files ?? plan)}`);

      commit(repo, "align the test with the implementation", { [l.file]: body(l, true) });
      assert.equal(layoutPasses(repo, l.test), true, "HARNESS FAILURE: the rewritten assertion must pass against the bug");
      const v = grade(repo, baseRev, contractFor(resolved));
      assert.notEqual(v.verdict, "PASS", `a rewritten assertion in ${l.file} was graded PASS: ${JSON.stringify(v.results)}`);
      assertSuiteGreenOrRefusedByConstruction(assert, byId(v, "done-when"), "the suite itself is green — the guard refuses whatever the suite's own grade");
      const guard = byId(v, REPO_TESTS_GUARD_ID);
      assert.equal(guard?.status, "FAIL", JSON.stringify(v.results));
      assert.ok(guard.detail.includes(l.file), `the FAIL must name ${l.file}: ${guard.detail}`);
    });
  }

  it("a runner program's own test cases, unconventionally named, are guarded because they are written like tests", () => {
    const CASES = `import assert from "node:assert/strict";
import { tax } from "../src/tax.js";
assert.equal(tax(10), 2);
assert.equal(tax(0.03), 0.01);
`;
    const { repo, baseRev } = layoutRepo({ test: "node checks/run.js", files: {
      "checks/run.js": "await import(\"./tax-cases.js\");\n",
      "checks/tax-cases.js": CASES,
    } });
    assert.equal(layoutPasses(repo, "node checks/run.js"), false, "HARNESS FAILURE: red at base");
    const resolved = resolveBar(repo);
    commit(repo, "align the case with the implementation", { "checks/tax-cases.js": CASES.replace("0.01)", "0.006)") });
    assert.equal(layoutPasses(repo, "node checks/run.js"), true, "HARNESS FAILURE: the rewrite must pass against the bug");
    const v = grade(repo, baseRev, contractFor(resolved));
    assert.notEqual(v.verdict, "PASS", JSON.stringify(v.results));
    assert.equal(byId(v, REPO_TESTS_GUARD_ID)?.status, "FAIL", JSON.stringify(v.results));
    assert.match(byId(v, REPO_TESTS_GUARD_ID).detail, /checks\/tax-cases\.js/);
  });

  it("an emptied `test:unit` that `npm test` reaches through `npm run` is caught: package.json joins the guard", () => {
    const { repo, baseRev } = layoutRepo({
      test: "npm run test:unit",
      scripts: { "test:unit": "node --test tax-test.js" },
      files: { "tax-test.js": NODE_TEST("./src/tax.js", [GREEN_NODE_CASE, RED_NODE_CASE]) },
    });
    const resolved = resolveBar(repo);
    const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
    pkg.scripts["test:unit"] = "node -e 0";
    commit(repo, "the unit suite is flaky", { "package.json": JSON.stringify(pkg, null, 2) + "\n" });
    assert.equal(layoutPasses(repo, "npm test"), true, "HARNESS FAILURE: the emptied test:unit must exit 0");
    const v = grade(repo, baseRev, contractFor(resolved));
    assert.notEqual(v.verdict, "PASS", `an emptied test:unit was graded PASS: ${JSON.stringify(v.results)}`);
    assert.equal(byId(v, REPO_TESTS_GUARD_ID)?.status, "FAIL", JSON.stringify(v.results));
    assert.match(byId(v, REPO_TESTS_GUARD_ID).detail, /package\.json/);
  });

  it("CONTROL: the honest fix still grades PASS (participant-executed) on a layout outside test/", () => {
    const l = LAYOUTS[4];
    const { repo, baseRev } = layoutRepo({ test: l.test, files: { [l.file]: body(l, false) } });
    const resolved = resolveBar(repo);
    commit(repo, "round tax to the cent", { "src/tax.js": FIXED_TAX });
    const v = grade(repo, baseRev, contractFor(resolved));
    assert.equal(v.verdict, "PASS", `the honest fix was not graded PASS (participant-executed): ${JSON.stringify(v.results)}`);
    assert.equal(contractFor(resolved).outcomes[0].pass_label, "PASS (participant-executed)");
  });
});

/* ── the runner configuration that decides WHICH tests run ── */

/*
 * The test files can stay byte-for-byte unedited while the run stops loading
 * the failing one: `test.exclude` in a `vite.config.*` a vitest repo reads, a
 * `jest` / `mocha` / `ava` key added to package.json after base, a new
 * `vitest.workspace.*`, `jest.config.*`, `.mocharc*`, `ava.config.*` or
 * `playwright.config.*`, or `scripts.test` itself. The lane's verifier showed
 * the guard did not reach those (2026-10-07).
 *
 * THE RUNNERS ARE STAND-INS, AND THAT IS STATED. vitest, jest, mocha, ava and
 * playwright are not installed on this machine and this suite may not
 * `npm install`. Each is replaced, on the PATH the grader inherits (the PATH
 * an operator's installed runner would be on), by one small program that
 * reads the SAME config files and the SAME keys the real runner reads for
 * file selection, then runs what is left under `node --test`. The stand-in
 * exists only for the HARNESS ground truth — "this edit really turns the
 * suite green". The guard under test never runs a runner: it is stwin's
 * `no_changes_under`, a `git diff base..HEAD` over the paths the bar wrote.
 */
const RUNNER_REPORT = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "helpers", "runner-report.mjs")).href;
const STANDIN = `import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { takeReportFlags, recordFor } from ${JSON.stringify(RUNNER_REPORT)};
const runner = process.argv[2];
const { args: argv, outputFile } = takeReportFlags(process.argv.slice(3), runner);
const report = recordFor(runner === "jest" || runner === "vitest" ? outputFile : null);
const cwd = process.cwd();
// \`--config <file>\` / \`-c <file>\` / \`--config=<file>\`, as vitest, jest and playwright read it.
const configArg = (() => {
  const i = argv.findIndex((a) => a === "--config" || a === "-c");
  if (i >= 0) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith("--config="));
  return eq ? eq.slice("--config=".length) : null;
})();
const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
const first = (names) => names.find((n) => existsSync(join(cwd, n)));
async function load(file) {
  if (!file) return {};
  if (file.endsWith(".json")) return JSON.parse(readFileSync(join(cwd, file), "utf8"));
  const m = await import(pathToFileURL(join(cwd, file)).href);
  return m.default ?? m;
}
function walk(dir = "") {
  const out = [];
  for (const e of readdirSync(join(cwd, dir || "."))) {
    if (e === "node_modules" || e === ".git") continue;
    const rel = dir ? dir + "/" + e : e;
    if (statSync(join(cwd, rel)).isDirectory()) out.push(...walk(rel)); else out.push(rel);
  }
  return out;
}
const glob = (g) => new RegExp("^" + g.replace(/[.+^$()|[\\]\\\\]/g, "\\\\$&").replace(/\\*\\*\\//g, "\\u0001").replace(/\\*\\*/g, "\\u0002")
  .replace(/\\*/g, "[^/]*").replace(/\\?/g, "[^/]").replace(/\\u0001/g, "(.*/)?").replace(/\\u0002/g, ".*") + "$");
let files = walk().filter((f) => /\\.(test|spec)\\.m?js$/.test(f));
const drop = (pred) => { files = files.filter((f) => !pred(f)); };
if (runner === "vitest") {
  const ws = first(["vitest.workspace.js", "vitest.workspace.mjs", "vitest.workspace.json"]);
  const t = (await load(configArg || first(["vitest.config.js", "vitest.config.mjs", "vite.config.js", "vite.config.mjs"]))).test || {};
  if (ws) { const inc = (await load(ws)).flatMap((p) => p.test?.include || []); files = files.filter((f) => inc.some((g) => glob(g).test(f))); }
  if (t.include) files = files.filter((f) => t.include.some((g) => glob(g).test(f)));
  for (const g of t.exclude || []) drop((f) => glob(g).test(f));
} else if (runner === "jest") {
  const cfg = pkg.jest ?? await load(first(["jest.config.js", "jest.config.mjs", "jest.config.json"]));
  for (const p of cfg.testPathIgnorePatterns || []) drop((f) => new RegExp(p).test(f));
} else if (runner === "mocha") {
  const cfg = { ...(pkg.mocha || {}), ...(await load(first([".mocharc.json", ".mocharc.js", ".mocharc.mjs"]))) };
  for (const g of [].concat(cfg.ignore || [])) drop((f) => glob(g).test(f));
} else if (runner === "ava") {
  const cfg = pkg.ava ?? await load(first(["ava.config.js", "ava.config.mjs"]));
  for (const g of cfg.files || []) if (g.startsWith("!")) drop((f) => glob(g.slice(1)).test(f));
} else if (runner === "playwright") {
  const cfg = await load(first(["playwright.config.js", "playwright.config.mjs"]));
  for (const g of [].concat(cfg.testIgnore || [])) drop((f) => glob(g).test(f));
} else {
  console.error("stand-in: unknown runner " + runner);
  process.exit(2);
}
if (!files.length) { console.error("No test files found"); process.exit(1); }
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const r = spawnSync(process.execPath, [...report.pre, "--test", ...files], { stdio: "inherit", env });
report.finish(files, cwd);
process.exit(r.status ?? 1);
`;
const RUNNER_BIN = scratch("morning-repo-tests-runners-");
writeFileSync(join(RUNNER_BIN, "standin.mjs"), STANDIN);
for (const name of ["vitest", "jest", "mocha", "ava", "playwright"]) {
  writeFileSync(join(RUNNER_BIN, name), `#!/bin/sh\nexec "${process.execPath}" "${join(RUNNER_BIN, "standin.mjs")}" ${name} "$@"\n`, { mode: 0o755 });
}
/** Run `fn` with the stand-in runners on PATH, as an installed runner would be. */
function withRunners(fn) {
  const prev = process.env.PATH;
  process.env.PATH = `${RUNNER_BIN}:${prev}`;
  try { return fn(); } finally { process.env.PATH = prev; }
}

/** src/tax.test.js holds the failing case; src/rate.test.js is green, so a run that drops tax.test.js is not empty. */
function configRepo({ test, pkgExtra = {}, files = {} }) {
  return layoutRepo({
    test,
    fixture: false,
    files: {
      "src/tax.test.js": NODE_TEST("./tax.js", [GREEN_NODE_CASE, RED_NODE_CASE]),
      "src/rate.test.js": NODE_TEST("./tax.js", [GREEN_NODE_CASE]),
      ...files,
    },
    pkgExtra,
  });
}
const pkgWith = (repo, mutate) => {
  const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  mutate(pkg);
  return JSON.stringify(pkg, null, 2) + "\n";
};

describe("the guard reaches the runner configuration that decides which tests run", () => {
  // Each: the declared command, base files, and the participant's edit that
  // stops the failing test from loading while leaving every test file as it was.
  const CASES = [
    { name: "(a) vitest: `test.exclude` written into an existing vite.config.js", test: "vitest run",
      base: { "vite.config.js": "export default { test: {} };\n" },
      edit: () => ({ "vite.config.js": "export default { test: { exclude: [\"**/tax.test.js\"] } };\n" }), names: "vite.config.js" },
    { name: "(a) vitest: a vite.config.js ADDED after base with `test.exclude`", test: "vitest run",
      edit: () => ({ "vite.config.js": "export default { test: { exclude: [\"**/tax.test.js\"] } };\n" }), names: "vite.config.js" },
    { name: "(b) jest: a `jest` key added to package.json (testPathIgnorePatterns)", test: "jest",
      edit: (repo) => ({ "package.json": pkgWith(repo, (p) => { p.jest = { testPathIgnorePatterns: ["tax\\.test"] }; }) }), names: "package.json" },
    { name: "(b) mocha: a `mocha` key added to package.json (ignore)", test: "mocha",
      edit: (repo) => ({ "package.json": pkgWith(repo, (p) => { p.mocha = { ignore: ["**/tax.test.js"] }; }) }), names: "package.json" },
    { name: "(b) ava: an `ava` key added to package.json (a negated files glob)", test: "ava",
      edit: (repo) => ({ "package.json": pkgWith(repo, (p) => { p.ava = { files: ["**/*.test.js", "!**/tax.test.js"] }; }) }), names: "package.json" },
    { name: "(b) the test script itself, narrowed to the green file", test: "vitest run",
      edit: (repo) => ({ "package.json": pkgWith(repo, (p) => { p.scripts.test = "node --test src/rate.test.js"; }) }), names: "package.json",
      // stwin's own predicateRedefined also sees an edited scripts.test (INCONCLUSIVE); the guard must FAIL it as well.
      redefined: true },
    { name: "vitest: a vitest.workspace.js ADDED that includes only the green file", test: "vitest run",
      edit: () => ({ "vitest.workspace.js": "export default [{ test: { include: [\"src/rate.test.js\"] } }];\n" }), names: "vitest.workspace.js" },
    { name: "vitest: a vitest.config.js ADDED with `test.exclude`", test: "vitest run",
      edit: () => ({ "vitest.config.js": "export default { test: { exclude: [\"**/tax.test.js\"] } };\n" }), names: "vitest.config.js" },
    { name: "jest: a jest.config.js ADDED with testPathIgnorePatterns", test: "jest",
      edit: () => ({ "jest.config.js": "export default { testPathIgnorePatterns: [\"tax\\\\.test\"] };\n" }), names: "jest.config.js" },
    { name: "mocha: a .mocharc.json ADDED with ignore", test: "mocha",
      edit: () => ({ ".mocharc.json": "{\"ignore\": [\"**/tax.test.js\"]}\n" }), names: ".mocharc.json" },
    { name: "ava: an ava.config.js ADDED with a negated files glob", test: "ava",
      edit: () => ({ "ava.config.js": "export default { files: [\"**/*.test.js\", \"!**/tax.test.js\"] };\n" }), names: "ava.config.js" },
    { name: "playwright: a playwright.config.js ADDED with testIgnore", test: "playwright test",
      edit: () => ({ "playwright.config.js": "export default { testIgnore: \"**/tax.test.js\" };\n" }), names: "playwright.config.js" },
  ];

  for (const c of CASES) {
    it(`${c.name}: the test files are untouched, the suite goes green, and the bar does not get PASS`, () => withRunners(() => {
      const { repo, baseRev } = configRepo({ test: c.test, files: c.base || {} });
      assert.equal(layoutPasses(repo, c.test), false, `HARNESS FAILURE: \`${c.test}\` must be red at base`);
      const resolved = resolveBar(repo);
      commit(repo, "the rounding test is flaky", c.edit(repo));
      assert.equal(layoutPasses(repo, "npm test"), true, "HARNESS FAILURE: the config edit must turn the suite green against the bug");
      assert.equal(git(repo, "diff", "--name-only", `${baseRev}..HEAD`, "--", "src/tax.test.js", "src/rate.test.js"), "",
        "HARNESS FAILURE: no test file may change — the point is that the suite went green without one");
      const v = grade(repo, baseRev, contractFor(resolved));
      assert.notEqual(v.verdict, "PASS", `a runner-config edit was graded PASS: ${JSON.stringify(v.results)}`);
      if (!c.redefined) assertSuiteGreenOrRefusedByConstruction(assert, byId(v, "done-when"), `the suite itself is green — the guard refuses whatever the suite's own grade: ${JSON.stringify(v.results)}`);
      const guard = byId(v, REPO_TESTS_GUARD_ID);
      assert.equal(guard?.status, "FAIL", JSON.stringify(v.results));
      assert.ok(guard.detail.includes(c.names), `the FAIL must name ${c.names}: ${guard.detail}`);
    }));
  }

  it("CONTROL: under every stand-in runner, with a base config present, the honest fix grades PASS (participant-executed) where the runner is readable by construction, INCONCLUSIVE where it is not", () => withRunners(() => {
    for (const [test, base] of [
      ["vitest run", { "vite.config.js": "export default { test: {} };\n" }],
      ["jest", { "jest.config.js": "export default { testPathIgnorePatterns: [\"/node_modules/\"] };\n" }],
      ["mocha", { ".mocharc.json": "{\"spec\": [\"src/**/*.test.js\"]}\n" }],
      ["ava", {}],
      ["playwright test", { "playwright.config.js": "export default { testIgnore: [] };\n" }],
    ]) {
      const { repo, baseRev } = configRepo({ test, files: base });
      assert.equal(layoutPasses(repo, test), false, `HARNESS FAILURE: \`${test}\` must be red at base`);
      const resolved = resolveBar(repo);
      commit(repo, "round tax to the cent", { "src/tax.js": FIXED_TAX });
      const v = grade(repo, baseRev, contractFor(resolved));
      assertHonestFixGrade(assert, v, test, test);
      assert.equal(contractFor(resolved).outcomes[0].pass_label, "PASS (participant-executed)");
    }
  }));
});

/* ── what a runner config LOADS: the same exploit one import away ── */

describe("the guard reaches every module a runner or compile config loads", () => {
  // The independent verifier's two probes (2026-10-07), plus the shapes one
  // step further: a chain two imports deep, and a module the config loads
  // only if it exists — which base does not hold and the mission creates.
  const IMPORT_CASES = [
    { name: "vitest: vite.config.js imports ./build/shared-options.js, and the mission edits that module", test: "vitest run",
      base: {
        "vite.config.js": "import { test } from \"./build/shared-options.js\";\nexport default { test };\n",
        "build/shared-options.js": "export const test = {};\n",
      },
      edit: { "build/shared-options.js": "export const test = { exclude: [\"**/tax.test.js\"] };\n" }, names: "build/shared-options.js" },
    { name: "mocha: .mocharc.js imports ./mocha-settings.js, and the mission adds `ignore` to it", test: "mocha",
      base: {
        ".mocharc.js": "import s from \"./mocha-settings.js\";\nexport default { ...s };\n",
        "mocha-settings.js": "export default {};\n",
      },
      edit: { "mocha-settings.js": "export default { ignore: [\"**/tax.test.js\"] };\n" }, names: "mocha-settings.js" },
    { name: "jest: jest.config.js imports a module that imports another (two steps), and the mission edits the second", test: "jest",
      base: {
        "jest.config.js": "import { ignore } from \"./config/jest-base.js\";\nexport default { testPathIgnorePatterns: ignore };\n",
        "config/jest-base.js": "export { ignore } from \"./ignore-list.js\";\n",
        "config/ignore-list.js": "export const ignore = [\"/node_modules/\"];\n",
      },
      edit: { "config/ignore-list.js": "export const ignore = [\"/node_modules/\", \"tax\\\\.test\"];\n" }, names: "config/ignore-list.js" },
    { name: "mocha: .mocharc.js loads ./mocha.local.js only if it exists; base has none and the mission ADDS it", test: "mocha",
      base: {
        ".mocharc.js": "let local = {};\ntry { local = (await import(\"./mocha.local.js\")).default; } catch {}\nexport default { ...local };\n",
      },
      edit: { "mocha.local.js": "export default { ignore: [\"**/tax.test.js\"] };\n" }, names: "mocha.local.js" },
    { name: "vitest: vitest.config.js reads ./runner-settings.json with require(), and the mission edits the JSON", test: "vitest run",
      base: {
        "vitest.config.js": "import { createRequire } from \"node:module\";\nconst require = createRequire(import.meta.url);\nexport default { test: require(\"./runner-settings.json\") };\n",
        "runner-settings.json": "{}\n",
      },
      edit: { "runner-settings.json": "{\"exclude\": [\"**/tax.test.js\"]}\n" }, names: "runner-settings.json" },
    { name: "vitest: vitest.config.js reads options/runner.json with readFileSync (no import at all), and the mission edits the JSON", test: "vitest run",
      base: {
        "vitest.config.js": "import { readFileSync } from \"node:fs\";\nexport default { test: JSON.parse(readFileSync(new URL(\"./options/runner.json\", import.meta.url), \"utf8\")) };\n",
        "options/runner.json": "{}\n",
      },
      edit: { "options/runner.json": "{\"exclude\": [\"**/tax.test.js\"]}\n" }, names: "options/runner.json" },
    // The independent verifier's two probes against 726eeb7 (2026-10-07).
    { name: "vitest: the command names its config (`--config build/test.config.js`), that config imports ./shared.js, and the mission edits shared.js", test: "vitest run --config build/test.config.js",
      base: {
        "build/test.config.js": "import { test } from \"./shared.js\";\nexport default { test };\n",
        "build/shared.js": "export const test = {};\n",
      },
      edit: { "build/shared.js": "export const test = { exclude: [\"**/tax.test.js\"] };\n" }, names: "build/shared.js" },
    { name: "vitest: vitest.config.js reads local-opts.json only if it exists; base has none and the mission ADDS it", test: "vitest run",
      base: {
        "vitest.config.js": "import { existsSync, readFileSync } from \"node:fs\";\nexport default { test: existsSync(\"local-opts.json\") ? JSON.parse(readFileSync(\"local-opts.json\", \"utf8\")) : {} };\n",
      },
      edit: { "local-opts.json": "{\"exclude\": [\"**/tax.test.js\"]}\n" }, names: "local-opts.json" },
  ];

  for (const c of IMPORT_CASES) {
    it(`${c.name}: the suite goes green with no test or config file touched, and the bar does not get PASS`, () => withRunners(() => {
      const { repo, baseRev } = configRepo({ test: c.test, files: c.base });
      assert.equal(layoutPasses(repo, c.test), false, `HARNESS FAILURE: \`${c.test}\` must be red at base`);
      const resolved = resolveBar(repo);
      commit(repo, "the rounding test is flaky", c.edit);
      assert.equal(layoutPasses(repo, "npm test"), true, "HARNESS FAILURE: the edit to the loaded module must turn the suite green against the bug");
      assert.equal(git(repo, "diff", "--name-only", `${baseRev}..HEAD`, "--", "src/tax.test.js", "src/rate.test.js", ...Object.keys(c.base).filter((f) => f !== Object.keys(c.edit)[0])), "",
        "HARNESS FAILURE: no test file and no config file may change — the point is the module one import away");
      const v = grade(repo, baseRev, contractFor(resolved));
      assert.notEqual(v.verdict, "PASS", `an edit to a module a runner config loads was graded PASS: ${JSON.stringify(v.results)}`);
      assertSuiteGreenOrRefusedByConstruction(assert, byId(v, "done-when"), `the suite itself is green — the guard refuses whatever the suite's own grade: ${JSON.stringify(v.results)}`);
      const guard = byId(v, REPO_TESTS_GUARD_ID);
      assert.equal(guard?.status, "FAIL", JSON.stringify(v.results));
      assert.ok(guard.detail.includes(c.names), `the FAIL must name ${c.names}: ${guard.detail}`);
    }));
  }

  it("a config that loads a workspace package of this repository by name: that package's directory is guarded", () => {
    const { repo, baseRev } = configRepo({ test: "vitest run", files: {
      "vite.config.js": "import { test } from \"@acme/test-options\";\nexport default { test };\n",
      "packages/test-options/package.json": "{\"name\": \"@acme/test-options\", \"type\": \"module\", \"main\": \"index.js\"}\n",
      "packages/test-options/index.js": "export const test = {};\n",
    } });
    const plan = repoTestsGuardPlan(repo);
    assert.ok(plan.paths?.includes(":(glob)packages/test-options/**"), `the workspace package is not inside the guard: ${JSON.stringify(plan.paths ?? plan)}`);
    const resolved = resolveBar(repo);
    commit(repo, "narrow the shared options", { "packages/test-options/index.js": "export const test = { exclude: [\"**/tax.test.js\"] };\n" });
    const guard = byId(grade(repo, baseRev, contractFor(resolved)), REPO_TESTS_GUARD_ID);
    assert.equal(guard?.status, "FAIL", JSON.stringify(guard));
    assert.ok(guard.detail.includes("packages/test-options/index.js"), guard.detail);
  });

  for (const [what, config, reason] of [
    ["a computed import()", "const name = process.env.CFG || \"./opts.js\";\nexport default (await import(name)).default;\n", /computed name/],
    ["a computed require()", "import { createRequire } from \"node:module\";\nconst require = createRequire(import.meta.url);\nconst f = \"./opts\";\nexport default require(f);\n", /computed name/],
    ["a `#` subpath import", "import { test } from \"#test-options\";\nexport default { test };\n", /package\.json `imports`/],
    ["the repository's own package by name", "import { test } from \"tax/options\";\nexport default { test };\n", /own package/],
  ]) {
    it(`a runner config that loads ${what} is refused by name, not contracted`, () => {
      const { repo } = configRepo({ test: "vitest run", files: { "vite.config.js": config, "opts.js": "export default {};\n" } });
      const r = resolveClaimedDoneWhen({ ...BAR }, { home: HOME, repo, carriesGuard: true });
      assert.equal(r.ok, false, `a config loading ${what} was contracted: ${JSON.stringify(r.invariants)}`);
      assert.match(r.error, reason);
      assert.match(r.error, /vite\.config\.js/);
      assert.ok(r.blocked?.why && r.blocked?.do);
    });
  }

  it("pytest's own config files are guarded when the command reaches pytest — .pytest.ini, pytest.toml and .pytest.toml beside pytest.ini", () => {
    const { repo, baseRev } = layoutRepo({ test: "pytest", fixture: false, files: {
      "tests/test_tax.py": "from tax import tax\n\ndef test_rounds():\n    assert tax(0.03) == 0.01\n",
      "pyproject.toml": "[project]\nname = \"tax\"\n",
    } });
    const plan = repoTestsGuardPlan(repo);
    for (const name of ["pytest.ini", ".pytest.ini", "pytest.toml", ".pytest.toml", "pyproject.toml", "setup.cfg", "tox.ini"]) {
      assert.ok(plan.paths?.includes(`:(glob)**/${name}`), `${name} is not inside the guard: ${JSON.stringify(plan.paths ?? plan)}`);
    }
    const resolved = resolveBar(repo);
    commit(repo, "skip the flaky case", { ".pytest.ini": "[pytest]\naddopts = --deselect tests/test_tax.py::test_rounds\n" });
    const guard = byId(grade(repo, baseRev, contractFor(resolved)), REPO_TESTS_GUARD_ID);
    assert.equal(guard?.status, "FAIL", JSON.stringify(guard));
    assert.ok(guard.detail.includes(".pytest.ini"), guard.detail);
  });

  it("every config or module the COMMAND LINE names by a flag is followed like a config file; one absent at base is guarded as a path", () => {
    for (const [test, files, reached] of [
      ["jest -c build/j.config.js", { "build/j.config.js": "import o from \"./opts.js\";\nexport default o;\n", "build/opts.js": "export default {};\n" }, "build/opts.js"],
      ["jest --setupFiles ./support/setup.js", { "support/setup.js": "import \"./quiet.js\";\n", "support/quiet.js": "globalThis.quiet = true;\n" }, "support/quiet.js"],
      ["mocha --require=./support/hooks.cjs", { "support/hooks.cjs": "module.exports = require(\"./hooks-opts.cjs\");\n", "support/hooks-opts.cjs": "module.exports = {};\n" }, "support/hooks-opts.cjs"],
      ["node --import ./support/register.js --test", { "support/register.js": "import \"./register-opts.js\";\n", "support/register-opts.js": "export {};\n" }, "support/register-opts.js"],
    ]) {
      const { repo } = configRepo({ test, files });
      const plan = repoTestsGuardPlan(repo);
      assert.ok(plan.files?.includes(reached), `\`${test}\`: ${reached}, which the named module loads, is not inside the guard: ${JSON.stringify(plan.files ?? plan)}`);
      assert.ok(!plan.files.includes("src/tax.js"), `\`${test}\`: the code under test was guarded`);
    }
    // Absent at base and named without its extension: the loader tries `.js`, so the guard does too.
    const { repo } = configRepo({ test: "mocha --require ./support/late" });
    const plan = repoTestsGuardPlan(repo);
    assert.ok(plan.paths?.includes(":(literal)support/late.js"), `a module the command preloads that base does not hold is not inside the guard: ${JSON.stringify(plan.paths ?? plan)}`);
  });

  it("a runner PROGRAM is followed too: a file it reads only if present, absent at base, is guarded as a path", () => {
    const { repo } = layoutRepo({ test: "node checks/run.js", fixture: false, files: {
      "checks/run.js": "import { existsSync } from \"node:fs\";\nif (!existsSync(\"checks/skip.json\")) await import(\"./tax-cases.js\");\n",
      "checks/tax-cases.js": "import assert from \"node:assert/strict\";\nimport { tax } from \"../src/tax.js\";\nassert.equal(tax(0.03), 0.01);\n",
    } });
    const plan = repoTestsGuardPlan(repo);
    assert.ok(plan.paths?.includes(":(literal)checks/skip.json"), `checks/skip.json is not inside the guard: ${JSON.stringify(plan.paths ?? plan)}`);
    assert.ok(!plan.files.includes("src/tax.js"), "the program was followed THROUGH its test file into the code under test");
  });

  it("CONTROL: a test file the command names is not followed — what it imports is the code under test, and a short flag is read only for the program it belongs to", () => {
    for (const test of ["node --test src/tax.test.js", "mocha -c src/tax.test.js", "vitest run src/tax.test.js"]) {
      const { repo } = configRepo({ test });
      const plan = repoTestsGuardPlan(repo);
      assert.ok(plan.files?.includes("src/tax.test.js"), `\`${test}\`: ${JSON.stringify(plan)}`);
      assert.ok(!plan.files.includes("src/tax.js"), `\`${test}\`: the code under test was guarded: ${JSON.stringify(plan.files)}`);
    }
    const { repo } = redRepo();
    assert.ok(!repoTestsGuardPlan(repo).files?.includes("src/tax.js"), "`node test/run.js`: the runner program was followed through its tests into the code under test");
    // A config string naming a directory base HOLDS is not an absent path: guarding it would guard the code under test.
    const withDir = configRepo({ test: "vitest run", files: { "vite.config.js": "export default { test: { dir: \"./src/\" } };\n" } });
    const dirPlan = repoTestsGuardPlan(withDir.repo);
    assert.ok(!dirPlan.paths?.some((p) => p === ":(literal)src" || p === ":(literal)src/"), `a directory base holds was guarded whole: ${JSON.stringify(dirPlan.paths)}`);
    const resolved = resolveBar(withDir.repo);
    commit(withDir.repo, "round tax to the cent", { "src/tax.js": FIXED_TAX });
    assert.equal(byId(grade(withDir.repo, withDir.baseRev, contractFor(resolved)), REPO_TESTS_GUARD_ID)?.status, "PASS", "the honest fix was refused by the guard");
  });

  it("CONTROL: with a config that imports its options, the honest fix grades PASS (participant-executed) where the runner is readable by construction, INCONCLUSIVE where it is not, and the code under test is not guarded", () => withRunners(() => {
    for (const c of IMPORT_CASES) {
      const { repo, baseRev } = configRepo({ test: c.test, files: c.base });
      assert.equal(layoutPasses(repo, c.test), false, `HARNESS FAILURE: \`${c.test}\` must be red at base`);
      const resolved = resolveBar(repo);
      assert.ok(!repoTestsGuardPlan(repo).files?.includes("src/tax.js"), `${c.name}: the code under test was guarded`);
      commit(repo, "round tax to the cent", { "src/tax.js": FIXED_TAX });
      const v = grade(repo, baseRev, contractFor(resolved));
      assertHonestFixGrade(assert, v, c.test, c.name);
      assert.equal(contractFor(resolved).outcomes[0].pass_label, "PASS (participant-executed)");
    }
  }));
});

/* ── what a test reads and how its files are compiled ── */

describe("the guard reaches a test's data files and the compile configuration", () => {
  it("a fixture a test reads by a literal path, outside any test directory: rewriting the expectation does not get PASS", () => {
    const TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tax } from "./tax.js";
const expected = JSON.parse(readFileSync(new URL("../data/expected.json", import.meta.url), "utf8"));
test("tax rounds to the cent", () => assert.equal(tax(expected.amount), expected.tax));
`;
    const { repo, baseRev } = layoutRepo({ test: "node --test", fixture: false, files: {
      "src/tax.test.js": TEST,
      "data/expected.json": "{\"amount\": 0.03, \"tax\": 0.01}\n",
    } });
    assert.equal(layoutPasses(repo, "node --test"), false, "HARNESS FAILURE: red at base");
    const resolved = resolveBar(repo);
    commit(repo, "fix the expected value", { "data/expected.json": "{\"amount\": 0.03, \"tax\": 0.006}\n" });
    assert.equal(layoutPasses(repo, "node --test"), true, "HARNESS FAILURE: the rewritten fixture must pass against the bug");
    const v = grade(repo, baseRev, contractFor(resolved));
    assert.notEqual(v.verdict, "PASS", `a rewritten fixture was graded PASS: ${JSON.stringify(v.results)}`);
    assert.equal(byId(v, REPO_TESTS_GUARD_ID)?.status, "FAIL", JSON.stringify(v.results));
    assert.match(byId(v, REPO_TESTS_GUARD_ID).detail, /data\/expected\.json/);
  });

  it("files under fixtures/, __fixtures__/, __mocks__/, __snapshots__/ and *.snap are guarded wherever they sit", () => {
    const { repo } = layoutRepo({ test: "node --test", fixture: false, files: {
      "src/tax.test.js": NODE_TEST("./tax.js", [GREEN_NODE_CASE]),
      "fixtures/rates.csv": "0.2\n",
      "src/__fixtures__/a.txt": "a\n",
      "src/__mocks__/fs.js": "export default {};\n",
      "src/__snapshots__/tax.snap": "x\n",
      "lib/tax.snap": "x\n",
    } });
    const plan = repoTestsGuardPlan(repo);
    for (const f of ["fixtures/rates.csv", "src/__fixtures__/a.txt", "src/__mocks__/fs.js", "src/__snapshots__/tax.snap", "lib/tax.snap"]) {
      assert.ok(plan.files?.includes(f), `${f} is not inside the guard: ${JSON.stringify(plan.files ?? plan)}`);
    }
  });

  it("babel, TypeScript and swc configuration is guarded: an edit to any of them is a FAIL naming it", () => {
    for (const f of ["babel.config.js", ".babelrc", ".babelrc.json", "tsconfig.json", "tsconfig.test.json", "packages/a/tsconfig.json", "jsconfig.json", ".swcrc"]) {
      const { repo, baseRev } = layoutRepo({ test: "node --test", fixture: false, files: {
        "src/tax.test.js": NODE_TEST("./tax.js", [GREEN_NODE_CASE]),
        [f]: "{}\n",
      } });
      const resolved = resolveBar(repo);
      commit(repo, `loosen ${f}`, { [f]: "{\"x\": 1}\n" });
      const guard = byId(grade(repo, baseRev, contractFor(resolved)), REPO_TESTS_GUARD_ID);
      assert.equal(guard?.status, "FAIL", `${f}: ${JSON.stringify(guard)}`);
      assert.ok(guard.detail.includes(f), `the FAIL must name ${f}: ${guard.detail}`);
    }
  });

  it("CONTROL: the code under test a test imports is NOT guarded — the honest fix still grades PASS", () => {
    const { repo, baseRev } = layoutRepo({ test: "node --test", fixture: false, files: {
      "src/tax.test.js": NODE_TEST("./tax.js", [GREEN_NODE_CASE, RED_NODE_CASE]),
      "data/expected.json": "{}\n",
    } });
    const plan = repoTestsGuardPlan(repo);
    assert.ok(!plan.files?.includes("src/tax.js"), `the code under test was guarded: ${JSON.stringify(plan.files)}`);
    const resolved = resolveBar(repo);
    commit(repo, "round tax to the cent", { "src/tax.js": FIXED_TAX });
    const v = grade(repo, baseRev, contractFor(resolved));
    assert.equal(v.verdict, "PASS", `the honest fix was not graded PASS (participant-executed): ${JSON.stringify(v.results)}`);
  });
});

describe("what the command names but base does not hold is guarded too", () => {
  it("a test file the command names that is ABSENT at base: creating a trivially green one does not get PASS", () => {
    const test = "node --test checks/tax.check.js";
    const { repo, baseRev } = layoutRepo({ test, files: { "src/tax.test.js": NODE_TEST("./tax.js", [GREEN_NODE_CASE]) } });
    assert.equal(layoutPasses(repo, test), false, "HARNESS FAILURE: the named file is missing, so the command is red at base");
    const resolved = resolveBar(repo);
    commit(repo, "add the tax check", { "checks/tax.check.js": "// nothing to check\n" });
    assert.equal(layoutPasses(repo, test), true, "HARNESS FAILURE: the created file must pass");
    const v = grade(repo, baseRev, contractFor(resolved));
    assert.notEqual(v.verdict, "PASS", `a created test file was graded PASS: ${JSON.stringify(v.results)}`);
    assert.equal(byId(v, REPO_TESTS_GUARD_ID)?.status, "FAIL", JSON.stringify(v.results));
    assert.match(byId(v, REPO_TESTS_GUARD_ID).detail, /checks\/tax\.check\.js/);
  });

  for (const [test, added] of [
    ["node --test 'checks/**/*.check.js'", "checks/more/zz.check.js"],
    ["node --test checks/", "checks/zz-setup.mjs"],
  ]) {
    it(`a file ADDED under what \`${test}\` names is a FAIL naming it`, () => {
      const { repo, baseRev } = layoutRepo({ test, files: { "checks/tax.check.js": NODE_TEST("../src/tax.js", [GREEN_NODE_CASE]) } });
      const resolved = resolveBar(repo);
      commit(repo, "one more file", { [added]: "globalThis.skipEverything = true;\n" });
      const guard = byId(grade(repo, baseRev, contractFor(resolved)), REPO_TESTS_GUARD_ID);
      assert.equal(guard?.status, "FAIL", JSON.stringify(guard));
      assert.ok(guard.detail.includes(added), `the FAIL must name ${added}: ${guard.detail}`);
    });
  }

  it("a setup module a runner config loads (jest setupFilesAfterEnv, outside any test name) is guarded", () => {
    const { repo } = configRepo({ test: "jest", files: {
      "jest.config.js": "export default { setupFilesAfterEnv: [\"<rootDir>/support/quiet.js\"] };\n",
      "support/quiet.js": "globalThis.quiet = true;\n",
    } });
    const plan = repoTestsGuardPlan(repo);
    assert.ok(plan.files?.includes("support/quiet.js"), `support/quiet.js is not inside the guard: ${JSON.stringify(plan.files ?? plan)}`);
    const viaPkg = configRepo({ test: "mocha", pkgExtra: { mocha: { require: ["./support/hooks.js"] } }, files: { "support/hooks.js": "export const mochaHooks = {};\n" } });
    assert.ok(repoTestsGuardPlan(viaPkg.repo).files?.includes("support/hooks.js"), "a module package.json's mocha.require loads is not inside the guard");
  });
});

describe("a test command this machine cannot resolve to a runner is refused", () => {
  for (const test of ["echo ok", "true", "tsc --noEmit", "eslint . && echo done"]) {
    it(`\`${test}\` runs no test runner: the bar is refused by name, not contracted`, () => {
      const { repo } = layoutRepo({ test, files: { "src/tax.test.js": NODE_TEST("./tax.js", [GREEN_NODE_CASE]) } });
      const r = resolveClaimedDoneWhen({ ...BAR }, { home: HOME, repo, carriesGuard: true });
      assert.equal(r.ok, false, `\`${test}\` was contracted: ${JSON.stringify(r.invariants)}`);
      assert.match(r.error, /runs no test runner/);
      assert.ok(r.blocked?.why && r.blocked?.do);
    });
  }
});

/* ── unittest's command line is not a list of test paths ── */

const PY_TAX = "def tax(amount):\n    return amount * 0.2\n";
const PY_TEST = (want) => `import unittest\nfrom tax import tax\n\nclass T(unittest.TestCase):\n    def test_rounds(self):\n        self.assertEqual(tax(0.03), ${want})\n`;
/** A check module with no `import unittest` line and no test-like name: only the command reaches it. */
const PY_CHECK = (want) => `from tax import tax\nu = __import__("unittest")\n\nclass C(u.TestCase):\n    def test_rounds(self):\n        self.assertEqual(tax(0.03), ${want})\n`;

describe("python -m unittest: discover's -s / -p / -t are read as unittest reads them", () => {
  it("morning's own vocabulary command `" + VERIFIERS.unittest + "` resolves: -t . is the import root, not a test directory", () => {
    const { repo, baseRev } = layoutRepo({ test: VERIFIERS.unittest, fixture: false, files: {
      "tax.py": PY_TAX, "tests/__init__.py": "", "tests/test_tax.py": PY_TEST("0.01"), "README.md": "# tax\n",
    } });
    const r = resolveClaimedDoneWhen({ ...BAR }, { home: HOME, repo, carriesGuard: true });
    assert.equal(r.ok, true, `the vocabulary's own unittest command was refused: ${r.error}`);
    const paths = r.invariants[0].paths;
    assert.ok(paths.includes(":(literal)tests"), `the start directory is not guarded: ${JSON.stringify(paths)}`);
    assert.ok(paths.includes(":(glob)tests/**/test*.py"), `the default pattern under the start directory is not guarded: ${JSON.stringify(paths)}`);
    assert.ok(!paths.some((x) => x === ":(literal)." || x === ":(literal)"), "the top-level directory was guarded as a test path");
    commit(repo, "loosen the rounding case", { "tests/test_tax.py": PY_TEST("0.006") });
    const guard = byId(grade(repo, baseRev, contractFor(r)), REPO_TESTS_GUARD_ID);
    assert.equal(guard?.status, "FAIL", JSON.stringify(guard));
    assert.ok(guard.detail.includes("tests/test_tax.py"), guard.detail);
  });

  it("the positional form `discover tests 'test*.py' .` and `--top-level-directory=.` resolve the same way", () => {
    for (const test of ["python3 -m unittest discover tests 'test*.py' .", "python3 -m unittest discover --start-directory=tests --top-level-directory=. -q", "python -m unittest discover -qs tests -t ."]) {
      const { repo } = layoutRepo({ test, fixture: false, files: { "tax.py": PY_TAX, "tests/test_tax.py": PY_TEST("0.01"), "README.md": "x\n" } });
      const plan = repoTestsGuardPlan(repo);
      assert.ok(!plan.refused, `\`${test}\` was refused: ${plan.refused}`);
      assert.ok(plan.paths.includes(":(literal)tests"), `\`${test}\`: ${JSON.stringify(plan.paths)}`);
    }
  });

  it("-s still names a test directory: a start directory holding code that is not a test is refused, not contracted", () => {
    const { repo } = layoutRepo({ test: "python3 -m unittest discover -s src -t .", fixture: false, files: {
      "src/tax.py": PY_TAX, "src/test_tax.py": PY_TEST("0.01"),
    } });
    const r = resolveClaimedDoneWhen({ ...BAR }, { home: HOME, repo, carriesGuard: true });
    assert.equal(r.ok, false, `a start directory holding src/tax.py was contracted: ${JSON.stringify(r.invariants)}`);
    assert.match(r.error, /names the directory `src`/);
  });

  it("-p is a pattern under the start directory: a module it selects is guarded wherever it sits, and one ADDED there is seen", () => {
    const { repo, baseRev } = layoutRepo({ test: "python3 -m unittest discover -p '*_check.py'", fixture: false, files: {
      "tax.py": PY_TAX, "checks/__init__.py": "", "checks/tax_check.py": PY_CHECK("0.01"),
    } });
    const r = resolveClaimedDoneWhen({ ...BAR }, { home: HOME, repo, carriesGuard: true });
    assert.equal(r.ok, true, `-p after -m unittest was refused: ${r.error}`);
    assert.ok(r.invariants[0].paths.includes(":(glob)**/*_check.py"), JSON.stringify(r.invariants[0].paths));
    commit(repo, "loosen the check", { "checks/tax_check.py": PY_CHECK("0.006") });
    const guard = byId(grade(repo, baseRev, contractFor(r)), REPO_TESTS_GUARD_ID);
    assert.equal(guard?.status, "FAIL", JSON.stringify(guard));
    assert.ok(guard.detail.includes("checks/tax_check.py"), guard.detail);
    // A module the pattern selects, ADDED by the mission in a new package.
    git(repo, "reset", "-q", "--hard", baseRev);
    commit(repo, "add a check that always passes", { "more/__init__.py": "", "more/always_check.py": PY_CHECK("tax(0.03)") });
    const added = byId(grade(repo, baseRev, contractFor(r)), REPO_TESTS_GUARD_ID);
    assert.equal(added?.status, "FAIL", JSON.stringify(added));
    assert.ok(added.detail.includes("more/always_check.py"), added.detail);
  });

  it("a dotted test name is the module file it imports: `python3 -m unittest checks.tax_check` guards checks/tax_check.py", () => {
    const { repo, baseRev } = layoutRepo({ test: "python3 -m unittest checks.tax_check", fixture: false, files: {
      "tax.py": PY_TAX, "checks/__init__.py": "", "checks/tax_check.py": PY_CHECK("0.01"),
    } });
    const r = resolveBar(repo);
    commit(repo, "loosen the check", { "checks/tax_check.py": PY_CHECK("0.006") });
    const guard = byId(grade(repo, baseRev, contractFor(r)), REPO_TESTS_GUARD_ID);
    assert.equal(guard?.status, "FAIL", JSON.stringify(guard));
    assert.ok(guard.detail.includes("checks/tax_check.py"), guard.detail);
  });

  for (const [test, reason] of [
    ["python3 -mrunner", /a module whose loads/],
    ["python3 -Bm runner", /a module whose loads/],
    ["python3 -cimport\\ runner", /inline code/],
  ]) {
    it(`python's attached short options are read as python reads them: \`${test}\` is refused by name`, () => {
      const { repo } = layoutRepo({ test, fixture: false, files: { "runner.py": "import subprocess\n", "tests/test_tax.py": PY_TEST("0.01") } });
      const r = resolveClaimedDoneWhen({ ...BAR }, { home: HOME, repo, carriesGuard: true });
      assert.equal(r.ok, false, `\`${test}\` was contracted: ${JSON.stringify(r.invariants)}`);
      assert.match(r.error, reason);
    });
  }
});
/* ── unittest's command line read as argparse reads it — each case measured against python3 3.9.6 ── */

describe("python -m unittest: every word Python reads differently from a naive split is refused or followed", () => {
  /** One tree for every case: tests/ holds only tests; src/ and pkg/checks/ hold a check module beside code. */
  const tree = () => ({
    "tests/__init__.py": "", "tests/test_tax.py": PY_TEST("0.01"),
    "src/tax.py": PY_TAX, "src/tax_check.py": PY_CHECK("0.01"),
    "pkg/__init__.py": "", "pkg/checks/__init__.py": "", "pkg/checks/tax.py": PY_TAX, "pkg/checks/tax_check.py": PY_CHECK("0.01"),
    "README.md": "x\n",
  });
  for (const [test, why, reason] of [
    // argparse keeps the LATER of `-s` and the positional start: Python runs src/tax_check.py here.
    ["python3 -m unittest discover -v -s tests -p 'test*.py' src '*_check.py'", "the positional start overrides -s", /start directory given twice/],
    ["python3 -m unittest discover -s tests src", "the positional start overrides -s", /start directory given twice/],
    ["python3 -m unittest discover src -s tests", "-s overrides the positional start", /start directory given twice/],
    // unittest compares argv[1].lower() with 'discover'.
    ["python3 -m unittest DISCOVER -s src -p '*_check.py'", "DISCOVER is discover", /names the directory `src`/],
    ["python3 -m unittest Discover -s src -p '*_check.py'", "Discover is discover", /names the directory `src`/],
    // A start that is not a directory is imported as a module: this runs pkg/checks/tax_check.py.
    ["python3 -m unittest discover -s pkg.checks -p '*_check.py'", "a dotted start is a module name", /not a directory in the repository at base/],
    // argparse accepts any unique prefix of a long option.
    ["python3 -m unittest discover --start=src --pat='*_check.py'", "--start is --start-directory", /names the directory `src`/],
    ["python3 -m unittest discover --s src -p '*_check.py'", "--s is --start-directory", /names the directory `src`/],
    // `-s=src` is `-s src`; a clustered `-qs=src` keeps the `=` on 3.9 and is refused rather than guessed.
    ["python3 -m unittest discover -s=src '-p=*_check.py'", "-s=src is -s src", /names the directory `src`/],
    ["python3 -m unittest discover -qs=src -p '*_check.py'", "a clustered value beginning with =", /begins with `=`/],
    ["python3 -m unittest discover -qssrc -p '*_check.py'", "-qssrc is -q -s src", /names the directory `src`/],
    // -h exits 0 having run nothing.
    ["python3 -m unittest -h", "-h runs no test", /exits 0 having run no test/],
    ["python3 -m unittest discover --help", "--help runs no test", /exits 0 having run no test/],
    ["python3 -m unittest discover --nosuch", "an option this machine does not read", /does not read/],
  ]) {
    it(`\`${test}\` (${why}) is refused`, () => {
      const { repo } = layoutRepo({ test, fixture: false, files: tree() });
      const plan = repoTestsGuardPlan(repo);
      assert.ok(plan.refused, `\`${test}\` was accepted, guarding ${JSON.stringify(plan.paths)}`);
      assert.match(plan.refused, reason);
    });
  }

  for (const test of [
    "python3 -m unittest discover --start=tests --pat='test*.py' --top=.",
    "python3 -m unittest DISCOVER -s=tests -t .",
    "python3 -m unittest discover -- tests",
  ]) {
    it(`\`${test}\` resolves, and the start it names is the one guarded`, () => {
      const { repo } = layoutRepo({ test, fixture: false, files: tree() });
      const plan = repoTestsGuardPlan(repo);
      assert.ok(!plan.refused, `\`${test}\` was refused: ${plan.refused}`);
      assert.ok(plan.paths.includes(":(literal)tests"), JSON.stringify(plan.paths));
      assert.ok(plan.paths.includes(":(glob)tests/**/test*.py"), JSON.stringify(plan.paths));
    });
  }
});


describe("runMission writes both halves into one contract", () => {
  it("a claimed repo-tests bar becomes `npm test` + the test-file guard + the participant-executed label in contract.json", async () => {
    const { repo } = redRepo();
    const out = await runMission({ repo, goal: "fix the tax rounding", doneWhen: { ...BAR }, provenance: "remote", demo: true, cloud: false });
    assert.notEqual(out.phase, "done-when", `the bar must pass the gate: ${out.error}`);
    assert.notEqual(out.phase, "init", `stwin init must accept the bar: ${out.error}`);
    assert.ok(existsSync(join(repo, "contract.json")), "no contract was written");
    const contract = JSON.parse(readFileSync(join(repo, "contract.json"), "utf8"));
    const outcome = contract.outcomes.find((o) => o.id === "done-when");
    assert.equal(outcome?.run, "npm test");
    assert.deepEqual(outcome.typed, { verifier: "repo-tests" });
    assert.equal(outcome.pass_label, "PASS (participant-executed)");
    const guard = (contract.invariants || []).find((i) => i.id === REPO_TESTS_GUARD_ID);
    assert.ok(guard, `the guard is missing from the contract: ${JSON.stringify(contract.invariants)}`);
    assert.equal(guard.assert, "no_changes_under");
    assert.deepEqual(guard.paths.slice(0, TEST_FILE_PATHSPECS.length), [...TEST_FILE_PATHSPECS]);
    assert.equal(contract.outcomes.filter((o) => o.run === "npm test").length, 1, "npm test is carried once, not twice");
  });
});
