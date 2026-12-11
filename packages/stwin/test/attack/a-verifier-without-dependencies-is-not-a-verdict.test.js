import { execFileSync } from "node:child_process";
// A verifier that never had the dependencies is not a verdict on the work.
//
// MEASURED, 2026-08-21, reproduced on a scratch repository with ONE local
// dependency. `cleanCheckout` is a bare `git worktree add --detach HEAD`, so
// the checkout contains exactly what HEAD contains — and `node_modules` is
// gitignored in every ordinary Node repository, so the checkout had no
// dependencies and nothing on the verify path installed any. The working tree
// ran its suite green (1 test); `stwin verify` ran the same command in the
// checkout, got `Cannot find module 'dep'` → exit 1 → verdict FAIL. The
// founder was told their correct work is WRONG, and nothing in the verdict said
// the verifier could not have run ANY suite on ANY dependency-bearing
// repository. stwin's own suite can never catch this on itself — this
// repository has zero dependencies — which is exactly why the fixture here
// builds one, with a `file:` dependency and a hand-made node_modules so no
// network is ever touched.
//
// Two layers, both asserted:
//
//   HONESTY     a run that died resolving a DEPENDENCY in a checkout that has
//               no installed dependencies measured nothing about the work —
//               INCONCLUSIVE with the reason named, never FAIL (the same
//               sentence the timeout and signal-kill branches already enforce).
//   USEFULNESS  when the repository itself declares an install step the
//               runtime can infer (package-lock.json → `npm ci`, declared
//               dependencies without a lockfile → `npm install`, mirroring how
//               `init.js` infers the test command), it runs in the worktree
//               BEFORE the outcomes — with `--ignore-scripts`, since 2026-08-30,
//               because that install is otherwise the participant's first
//               execution inside the verifier: see
//               test/attack/an-install-is-not-an-invitation-to-execute.test.js —
//               what ran is carried on the verdict, and
//               the suite then grades on its merits. An install that itself
//               fails is INCONCLUSIVE with the installer's error named — a
//               verifier that cannot set up is not a verdict on the work.
//
// THE DISTINGUISHING OBSERVABLES (rule 4), because "module not found →
// INCONCLUSIVE" unconditionally would be a rescue hatch, not a fix:
//
//   - a genuine red suite still FAILs (no module error anywhere);
//   - a missing FILE (`./missing.js`, an absolute path) still FAILs — that is
//     the work's own defect, or the unlanded-work case notLandedNote names;
//   - after a SUCCESSFUL install, a still-unresolvable dependency FAILs on
//     its merits — that is an undeclared dependency, a real defect the
//     founder's stale working-tree node_modules was hiding.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

import { verify, verdictEvent, inferInstall, matchDependency } from "../../src/verify.js";
// Round 4 (src/exam.js): no base revision means no exam to lock; the scratch repo's
// HEAD, which already holds the check, is the base. The claims below are unchanged.
const headOf = (repo) => execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();


// MEASURED while writing this file, 2026-08-21: node's test runner exports
// NODE_TEST_CONTEXT into every child it spawns, and a `node --test` that
// inherits it exits 0 EVEN WHEN ITS TESTS FAIL (verified directly: a suite
// asserting 1 === 2 exits 1 in a clean environment and 0 under
// NODE_TEST_CONTEXT=child-v8). Every fixture below spawns `node --test`
// through the verifier, so without this line a genuinely red suite reads as
// green and four of the assertions in this file pass vacuously — the exact
// poisoned-harness shape `must()` exists to prevent. Production `stwin
// verify` never runs under node --test, so deleting the variable makes the
// spawned children behave the way they behave in the field, not less
// governed. (runCommand inherits the caller's whole environment; if the
// verifier is ever hosted inside another test harness, that inheritance is a
// real product exposure — noted for src/command.js, which this file does not
// own.)
delete process.env.NODE_TEST_CONTEXT;

const AS = { executor: "agent", verifier: "independent-verifier" };

/** A test that needs the local package `dep` — the founder's correct work. */
const NEEDS_DEP = `const { test } = require("node:test");
const assert = require("node:assert/strict");
const dep = require("dep");
test("the dependency answers", () => { assert.equal(dep, 42); });
`;

/**
 * A repository whose suite passes in the working tree and cannot run in a bare
 * checkout: the dependency lives in a hand-made node_modules (gitignored, so
 * it never lands in HEAD) and in `dep/` (committed, so `file:./dep` is
 * installable offline — no network anywhere in this file).
 */
function repoWith({ pkg, files = {}, lockfile = null } = {}) {
  const repo = scratch("stwin-nodeps-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) must("git", a, { cwd: repo, stdio: "ignore" });

  const all = {
    "package.json": JSON.stringify(pkg),
    "dep/package.json": JSON.stringify({ name: "dep", version: "1.0.0", main: "index.js" }),
    "dep/index.js": "module.exports = 42;\n",
    "test/app.test.js": NEEDS_DEP,
    ".gitignore": "node_modules/\n",
    ...(lockfile === null ? {} : { "package-lock.json": lockfile }),
    ...files,
  };
  for (const [p, body] of Object.entries(all)) {
    mkdirSync(join(repo, dirname(p)), { recursive: true });
    writeFileSync(join(repo, p), body);
  }
  // The working tree's node_modules, made by hand — what `npm install` would
  // have left behind, without ever running npm here.
  mkdirSync(join(repo, "node_modules/dep"), { recursive: true });
  writeFileSync(join(repo, "node_modules/dep/package.json"), all["dep/package.json"]);
  writeFileSync(join(repo, "node_modules/dep/index.js"), all["dep/index.js"]);

  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  // The premise of the whole file: the founder's work is CORRECT where the user
  // did it. If this ever fails, the fixture is broken, not the product.
  must("node", ["--test", "test/app.test.js"], { cwd: repo, stdio: "ignore" },
       { what: "the working tree's own suite (fixture premise)" });
  return repo;
}

function graded(repo) {
  const r = verify({ outcomes: [{ id: "tests", run: "node --test test/app.test.js" }], invariants: [] }, repo, { ...AS, baseRev: headOf(repo) });
  return { full: r, tests: r.results.find((x) => x.id === "tests") };
}

describe("a clean checkout with no installed dependencies cannot say FAIL about the work", () => {

  test("THE MISGRADE — dependency used, none installable: INCONCLUSIVE naming the reason, never FAIL", () => {
    // No lockfile and no declared dependencies, so no install step is
    // inferable — the honesty layer alone must carry this. Before 2026-08-21
    // this exact repository came back FAIL ("Cannot find module 'dep'"), the
    // founder told their correct work is wrong.
    const repo = repoWith({ pkg: { name: "u", version: "1.0.0", scripts: { test: "node --test test/app.test.js" } } });
    const { full, tests } = graded(repo);

    assert.equal(tests.status, "INCONCLUSIVE",
      `a verdict on work the verifier could not run: ${tests.status} — ${tests.detail}`);
    assert.notEqual(tests.status, "FAIL");
    assert.match(tests.detail, /no installed dependencies/,
      `the reason must name what the checkout was missing: ${tests.detail}`);
    assert.match(tests.detail, /'dep'/, `the reason must name WHICH dependency: ${tests.detail}`);
    assert.equal(full.verdict, "INCONCLUSIVE", "the mission verdict must not read as a failure either");
  });

  test("USEFULNESS — a declared dependency is installed first, and correct work verifies PASS", () => {
    // `file:./dep` is committed, so `npm install` resolves it from the
    // checkout itself — offline. This is the full loop the founder should
    // have had on 2026-08-21: same repo, same command, PASS.
    const repo = repoWith({ pkg: { name: "d", version: "1.0.0", dependencies: { dep: "file:./dep" } } });
    const { full, tests } = graded(repo);

    assert.equal(tests.status, "PASS", `correct work must verify once the verifier can set up: ${tests.detail}`);
    // What ran is carried ON the verdict — a reader of the ledger must be able
    // to tell "verified against installed dependencies" from "nothing needed
    // installing" without having been there.
    assert.deepEqual(full.setup, { run: "npm install --ignore-scripts", ok: true });
    assert.equal(full.verdict, "PASS");
    assert.deepEqual(verdictEvent(full).setup, { run: "npm install --ignore-scripts", ok: true },
      "the setup step must survive into the ledger payload, not be printed and forgotten");
  });

  test("an install the verifier cannot perform is INCONCLUSIVE with the installer's error named", () => {
    // A lockfile that is not a lockfile: `npm ci` refuses, deterministically
    // and offline. A verifier that cannot set itself up measured nothing —
    // saying FAIL here would be the same misgrade one layer up.
    const repo = repoWith({
      pkg: { name: "bl", version: "1.0.0", dependencies: { dep: "file:./dep" } },
      lockfile: "not a lockfile\n",
    });
    const { full, tests } = graded(repo);

    assert.equal(tests.status, "INCONCLUSIVE", `${tests.status} — ${tests.detail}`);
    assert.match(tests.detail, /verifier setup failed/, tests.detail);
    assert.match(tests.detail, /npm ci/, `the verdict must say what the verifier tried to run: ${tests.detail}`);
    assert.equal(full.setup.ok, false);
    assert.equal(full.setup.run, "npm ci --ignore-scripts");
    assert.equal(full.verdict, "INCONCLUSIVE");
  });

  test("control — a genuinely red suite still FAILs; honesty is not a rescue hatch", () => {
    const repo = repoWith({
      pkg: { name: "r", version: "1.0.0", scripts: { test: "node --test test/red.test.js" } },
      files: { "test/red.test.js":
        "const { test } = require(\"node:test\");\n" +
        "const assert = require(\"node:assert/strict\");\n" +
        "test(\"red on the merits\", () => { assert.equal(1, 2); });\n" },
    });
    const r = verify({ outcomes: [{ id: "tests", run: "node --test test/red.test.js" }], invariants: [] }, repo, AS);
    const tests = r.results.find((x) => x.id === "tests");

    assert.equal(tests.status, "FAIL", `a real failure was reclassified: ${tests.detail}`);
    assert.equal(r.verdict, "FAIL");
  });

  test("control — a missing FILE is still a FAIL: only a bare dependency specifier reclassifies", () => {
    // `require('./missing.js')` dies with the same MODULE_NOT_FOUND code as a
    // missing dependency, and no install could ever provide it. Reclassifying
    // paths would turn every typo into "the verifier could not set up".
    const repo = repoWith({
      pkg: { name: "p", version: "1.0.0", scripts: { test: "node --test test/path.test.js" } },
      files: { "test/path.test.js": "require(\"./missing.js\");\n" },
    });
    const r = verify({ outcomes: [{ id: "tests", run: "node --test test/path.test.js" }], invariants: [] }, repo, AS);
    const tests = r.results.find((x) => x.id === "tests");

    assert.equal(tests.status, "FAIL", `a path-shaped module failure must stay a FAIL: ${tests.detail}`);
  });

  test("control — after a SUCCESSFUL install, an undeclared dependency FAILs on its merits", () => {
    // The test wants `dep`, the manifest declares nothing that provides it,
    // but a lockfile-less `npm install` of the OTHER declared package
    // succeeds — so node_modules exists, the setup was fine, and the failure
    // is the work's own: a dependency the founder's stale working-tree
    // node_modules was hiding. INCONCLUSIVE here would hide it forever.
    const repo = repoWith({
      pkg: { name: "m", version: "1.0.0", dependencies: { other: "file:./other" } },
      files: {
        "other/package.json": JSON.stringify({ name: "other", version: "1.0.0", main: "index.js" }),
        "other/index.js": "module.exports = 1;\n",
      },
    });
    const { full, tests } = graded(repo);

    assert.deepEqual(full.setup, { run: "npm install --ignore-scripts", ok: true },
      "fixture premise: the install itself must have succeeded");
    assert.equal(tests.status, "FAIL",
      `an undeclared dependency after a successful install is the work's own defect: ${tests.detail}`);
  });

  test("the install inference reads the repository's own manifests, like init.js reads the test command", () => {
    const dir = scratch("stwin-infer-");

    // No package.json at all — not a Node repository, nothing to infer.
    assert.equal(inferInstall(dir), null);

    // Declared dependencies, no lockfile → npm install.
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", dependencies: { a: "file:./a" } }));
    assert.deepEqual(inferInstall(dir), { run: "npm install --ignore-scripts" });

    // A lockfile is the declared install, and wins → npm ci.
    writeFileSync(join(dir, "package-lock.json"), "{}");
    assert.deepEqual(inferInstall(dir), { run: "npm ci --ignore-scripts" });

    // node_modules already present in the checkout: the dependencies landed
    // with HEAD, and installing over them would verify npm's tree, not the
    // committed one.
    mkdirSync(join(dir, "node_modules"), { recursive: true });
    assert.equal(inferInstall(dir), null);

    // No dependencies declared and no lockfile — nothing to install. This is
    // stwin's own shape, which is why self-verification is byte-identical to
    // what it was before this field existed.
    const bare = scratch("stwin-infer-bare-");
    writeFileSync(join(bare, "package.json"), JSON.stringify({ name: "y", scripts: { test: "node --test" } }));
    assert.equal(inferInstall(bare), null);
  });

  test("missingDependency reads the error shapes Node actually prints, and only those", () => {
    // Both measured on the 2026-08-21 reproduction — message AND code, CJS and ESM.
    assert.equal(matchDependency(
      "Error: Cannot find module 'dep'\nRequire stack:\n- /co/test/app.test.js\ncode: 'MODULE_NOT_FOUND'")?.name ?? null, "dep");
    assert.equal(matchDependency(
      "Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@scope/dep' imported from /co/p.mjs")?.name ?? null, "@scope/dep");

    // A path is never a dependency — no install provides it.
    assert.equal(matchDependency(
      "Error: Cannot find module './missing.js'\ncode: 'MODULE_NOT_FOUND'")?.name ?? null, null);
    assert.equal(matchDependency(
      "Error: Cannot find module '/abs/co/test'\ncode: 'MODULE_NOT_FOUND'")?.name ?? null, null);
    assert.equal(matchDependency(
      "Error: Cannot find module '../up.js'\ncode: 'MODULE_NOT_FOUND'")?.name ?? null, null);

    // Prose alone is not evidence: a suite that merely PRINTS the phrase while
    // failing for its own reasons carries no MODULE_NOT_FOUND code.
    assert.equal(matchDependency("we log Cannot find module 'dep' as part of a fixture")?.name ?? null, null);
    assert.equal(matchDependency("")?.name ?? null, null);
    assert.equal(matchDependency(null)?.name ?? null, null);
  });

  test("the ledger payload omits setup when nothing needed installing — absent, not null", () => {
    // Every ledger written before this field has no `setup` key; a repository
    // with nothing to install must keep producing that exact shape.
    const ev = verdictEvent({ verdict: "PASS", results: [], checkout: "clean worktree @ HEAD" }, "runtime");
    assert.equal("setup" in ev, false);
  });
});
