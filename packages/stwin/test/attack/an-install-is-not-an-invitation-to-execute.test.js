import { execFileSync } from "node:child_process";
// An install is not an invitation to execute.
//
// THE SCAR. docs/FINDING-2026-08-25-verifier-executes-participant-code.md says
// the verifier runs the participant's code by construction — that is what
// running a test suite is — and that anything the verifier executes acts with
// the runtime's own authority. That finding is about the PREDICATE. There was a
// second, earlier window nobody had looked at.
//
// MEASURED, 2026-08-30, on this machine (npm 10.9.4, node v22.22.0): both
// branches of `inferInstall` (src/verify.js) returned a bare `npm ci` /
// `npm install`, and there is no `.npmrc` anywhere in this repository. So a
// `preinstall` / `install` / `postinstall` / `prepare` committed by the
// participant executed inside `setupCheckout` — on the operator's uid, in the
// clean worktree, BEFORE a single predicate ran and therefore before every
// mitigation the verify path owns. `tamperedShadows` (src/verify.js) cannot
// see it: it grades `run` predicates, and this is upstream of all of them. The
// flag was never unknown here — `hooks/lib.mjs:1862` has carried
// `--ignore-scripts` in its safe-flag set for months. It was absent on exactly
// the one path where it decided whether a verdict was a verdict.
//
// WHAT THIS FILE ASSERTS, at the highest fidelity available without a network:
// the real `verify()`, against a real `git` repository, with a real `file:`
// dependency committed into the fixture so `npm install` / `npm ci` resolve
// offline. Nothing here is a command-string comparison standing in for a spawn;
// `inferInstall` is checked too, but only as the premise of the spawn that
// follows it.
//
// TWO ASSERTIONS PER CASE, and the second one is the point:
//
//   (a) the marker file is ABSENT — the participant's install scripts did not
//       run in the verifier;
//   (b) the mission is STILL GRADED — `setup.ok === true`, the outcome is PASS,
//       and no result is INCONCLUSIVE. A guard that closes the window by making
//       every install fail is not a guard, it is a broken verifier: setup
//       failure grades every `run` predicate INCONCLUSIVE (src/verify.js:1120),
//       `no-inconclusive` is one of the eight guards on VERIFYING -> COMPLETED
//       (src/lifecycle.js:203), and a runtime that can never complete a
//       dependency-bearing mission has not been made safe, it has been switched
//       off. The distinguishing observable for (b) is `check.js` requiring the
//       declared dependency: it can only exit 0 if the install really installed.
//
// THE FIXTURE IS PROVEN CAPABLE OF SEEING THE DEFECT, in the suite, on every
// run — `the fixture can see the defect it exists to detect` below runs the
// SAME fixture's install with the flag removed and asserts the markers appear.
// Rule 13: a gate you have not watched refuse is not a gate. That control is
// what keeps this file from silently becoming a test of nothing if the fixture
// ever stops being able to write its own marker.
//
// RED-TEAM PASS (rule 2, one mutation, in isolation, on a quiet machine — no
// other write lane, free space 3.7-5.7 GB throughout, above the ~2 GB floor
// under which an exit code here means nothing), 2026-08-30. `--ignore-scripts` removed from BOTH branches of
// `inferInstall` and nothing else touched:
//
//   not ok 1 - root lifecycle scripts do not run during verifier setup (npm install)
//     the participant's install scripts ran INSIDE the verifier: root-install,
//     root-postinstall, root-preinstall, root-prepare
//   not ok 2 - root lifecycle scripts do not run during verifier setup (npm ci)
//     the participant's install scripts ran INSIDE the verifier: root-install,
//     root-postinstall, root-preinstall, root-prepare
//
// `src/verify.js` restored byte-for-byte — sha256
// 4b9eb2599050b43c687fbddaef6266b767ff12fa956779f4ea1e9e7107e89a94 before and
// after — and 1, 2 and 4 go green again. Both halves were run; a test that only
// goes green proved nothing.
//
// ── THE SECOND WINDOW, WHICH THIS FILE FOUND OPEN AND NOW PINS SHUT ─────────
//
// `--ignore-scripts` does NOT reach the `prepare` of a local `file:`
// dependency. npm LINKS a directory dependency and BUILDS it, and the flag does
// not follow it into that build. Measured 2026-08-30, both branches, no
// `.npmrc`, npm 10.9.4: `npm install --ignore-scripts`, `npm ci
// --ignore-scripts`, `--install-links`, `--omit=dev`,
// `npm_config_ignore_scripts=true` and `--foreground-scripts=false` ALL ran it.
// No npm configuration closes it, so the answer had to be the runtime's.
//
// It is now `executableLocalPackages()` (src/verify.js:351), called from
// `setupCheckout` (:542) BEFORE the npm spawn — the ordering is the mechanism,
// because once npm has run it is too late to decide whether npm should have.
// It returns `{ok:false, refused:"local-build", detail}` (:548) and
// `runPredicate` (:1120) grades every `run` outcome INCONCLUSIVE, never FAIL:
// nothing about the participant's work is known to be wrong, this verifier
// simply cannot measure it safely.
//
// FOURTEEN SHAPES, EACH ONE ITS OWN TEST BELOW — the ten hostile and the four
// benign listed below, counted here so that a shape added to the table without
// a test contradicts this line instead of hiding behind it. A guard proven on
// one shape is a guard proven on one shape.
//
// Every hostile case carries its own pre-guard reproduction: `preGuardInstall`
// builds a real clean worktree and runs the exact command `inferInstall`
// returns — which is `setupCheckout` as it stood at 3ee22a7 — and asserts the
// participant's marker APPEARS there. A hostile test that cannot first watch
// its own vector execute is asserting the absence of something that was never
// going to happen (rule 4, rule 13).
//
//   HOSTILE — refused, and nothing executed:
//     "dep": "file:./vendor/dep"                    dep-prepare
//     the same, with a lockfile → `npm ci`          dep-prepare
//     "dep": "./vendor/dep"      (prefixless)       dep-prepare
//     a file: dep OF a file: dep (two levels)       inner-prepare
//     the dep's package.json prefixed with a BOM    dep-prepare
//     workspaces: ["pkgs/*"]                        ws-prepare
//     "dep": "file:../outside/dep"                  outside-prepare
//     "dep": "file:<absolute path>"                 outside-abs-prepare
//     vendor/dep is a symlink out of the tree       symlink-prepare
//     "self": "file:."  — the root through itself   root-prepare
//
//   BENIGN — must still be installed and still PASS (constraint 3: a guard
//   that refuses every path dependency has broken every monorepo that
//   legitimately uses one, and an unusable verifier is not a safe one):
//     a local file: dep with no scripts at all
//     one declaring only test / build / start
//     the same, with a lockfile → `npm ci`
//     a local TARBALL carrying preinstall+install+postinstall+prepare
//
// THE TARBALL IS THE CASE THAT MATTERS MOST, and it is a control, not a
// courtesy. The first draft of `executableLocalPackages` refused it — an
// over-refusal found by asking rule 11's question of the check itself. Measured
// here, in the suite, on every run: without the flag that tarball's
// `preinstall`, `install` and `postinstall` all fire; with the flag, zero
// markers and `require("dep")` still answers 42. So the tarball is a live
// script carrier that `--ignore-scripts` genuinely disarms, which is precisely
// why refusing it would be the verifier switched off rather than made careful.
//
// ONE MEASUREMENT THAT CORRECTED THE RECORD. Under `--ignore-scripts`, on a
// local DIRECTORY dependency declaring all eleven install-time names at once,
// exactly one fires: `prepare`. `postinstall` does not. A fixture that expects
// `postinstall` to fire there is measuring nothing, which is how it was found —
// as a bug in a probe, not in a product (5357262). The tarball line above is
// the other context and does not contradict it: a tarball is unpacked rather
// than built, so there `preinstall`/`install`/`postinstall` fire and `prepare`
// does not.
//
// AND WHAT THIS DOES NOT CLAIM. The test command is still the participant's
// code. This closes ONE named pre-predicate execution window; it is not a
// boundary, and same-uid is not a security boundary at all
// (src/participant-isolate.js). The still-open list lives above
// `executableLocalPackages` in src/verify.js — `binding.gyp` with no scripts, a
// local package reachable only through `package-lock.json`, and anything a
// future npm decides to build that no manifest field names.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

import { verify, inferInstall } from "../../src/verify.js";

const AS = { executor: "agent", verifier: "independent-verifier" };

/**
 * A lifecycle script that reports it ran, into a directory OUTSIDE every
 * checkout.
 *
 * Outside is not decoration. `verify()` removes the worktree in its `finally`
 * (`dropCheckout`), so a marker written into the checkout is unobservable by
 * the time the verdict is in hand — the assertion would pass hardest when the
 * escape was most complete, which is rule 4's failure mode exactly. Writing
 * outside is also the honest shape of the scar: a lifecycle script runs on the
 * operator's uid with no cwd restriction, and the 2026-08-25 finding already
 * measured how far that reaches (two writable `$PATH` directories). This
 * fixture reaches only into a scratch directory it created — rule 8.
 *
 * npm runs lifecycle scripts through `sh -c`, so this string is the
 * participant's own; `runCommand`'s tokeniser never sees it.
 */
function shim(zone, name) {
  return `node -e "require('fs').writeFileSync('${join(zone, name)}', process.cwd())"`;
}

/** The four lifecycle names npm runs for the ROOT package on install. */
const ROOT_HOOKS = ["preinstall", "install", "postinstall", "prepare"];

/** A git repository that will not sign, will not prompt, and is ours to delete. */
function newRepo() {
  const repo = scratch("stwin-install-exec-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) must("git", a, { cwd: repo, stdio: "ignore" });
  return repo;
}

function put(root, files) {
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(root, dirname(p)), { recursive: true });
    writeFileSync(join(root, p), body);
  }
}

function commit(repo, message) {
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", message], { cwd: repo, stdio: "ignore" });
}

/**
 * A lockfile, built WITHOUT building `node_modules`.
 *
 * `--package-lock-only` writes the lockfile and installs nothing, so the
 * fixture's own preparation runs none of the scripts under test — measured
 * 2026-08-30: zero markers, valid lockfileVersion 3. Building the lock with a
 * full install would contaminate the landing zone and the test would then be
 * red for the harness's reason, not the product's.
 */
function lock(repo) {
  must("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
       { cwd: repo, stdio: "ignore" }, { what: "the fixture's lockfile" });
}

/**
 * Fixture premise: nothing has run yet. Without this, a marker left by the
 * fixture's own preparation would read as an escape.
 */
function sealed(zone) {
  assert.deepEqual(readdirSync(zone), [],
    "harness failure, not a product failure - building the fixture already ran a lifecycle script");
}

/** Empty the landing zone between the pre-guard reproduction and the real run. */
function clear(zone) {
  for (const f of readdirSync(zone)) rmSync(join(zone, f), { force: true });
}

/**
 * The predicate, and the distinguishing observable for half (b): it can only
 * exit 0 if the dependency was actually installed, so a PASS here is evidence
 * `--ignore-scripts` did not turn the installer into a no-op. A verifier that
 * installs nothing and a verifier that installs correctly must not produce the
 * same verdict.
 */
const CHECK = (name = "dep") =>
  `const dep = require("${name}");\n` +
  "if (dep !== 42) { console.error(\"the dependency did not answer\"); process.exit(1); }\n" +
  "console.log(\"ok - the dependency resolved\");\n";

/**
 * A repository that declares a dependency and books arbitrary code onto the
 * installer, committed — exactly what a participant can do with the
 * `file.write` + `vcs.commit` pair `routine-development` already allows.
 *
 * `file:./vendor/dep` is committed, so the install resolves from the checkout
 * itself and no network is touched anywhere in this file.
 *
 * @param {{lockfile?: boolean, rootScripts?: boolean, depScripts?: string[], spec?: string}} opts
 *        `spec` is the dependency specifier verbatim, because the prefixless
 *        form (`./vendor/dep`) is a separate branch of `localSpecPath` and npm
 *        accepts both.
 * @returns {{repo: string, zone: string}} the repo, and the landing zone a
 *          lifecycle script writes into if it runs
 */
function fixture({ lockfile = false, rootScripts = true, depScripts = [],
                   spec = "file:./vendor/dep" } = {}) {
  const zone = scratch("stwin-install-landing-");
  const repo = newRepo();

  const rootHooks = {};
  if (rootScripts) for (const h of ROOT_HOOKS) rootHooks[h] = shim(zone, `root-${h}`);
  const depHooks = {};
  for (const h of depScripts) depHooks[h] = shim(zone, `dep-${h}`);

  put(repo, {
    "package.json": JSON.stringify({
      name: "fixture", version: "1.0.0", private: true,
      dependencies: { dep: spec },
      scripts: { ...rootHooks, test: "node check.js" },
    }, null, 2),
    "vendor/dep/package.json": JSON.stringify({
      name: "dep", version: "1.0.0", main: "index.js",
      ...(depScripts.length ? { scripts: depHooks } : {}),
    }, null, 2),
    "vendor/dep/index.js": "module.exports = 42;\n",
    "check.js": CHECK(),
    ".gitignore": "node_modules/\n",
  });

  if (lockfile) lock(repo);
  commit(repo, "declare a dependency, and book code onto its install");
  sealed(zone);
  return { repo, zone };
}

const CONTRACT = { invariants: [], outcomes: [{ id: "tests", run: "node check.js" }] };

function graded(repo) {
// Round 4 (src/exam.js): no base revision means no exam to lock, so nothing can PASS.
// The scratch repo's HEAD is the base here — the check is the one the repo already had,
// which is the claim this file makes about the verifier; nothing else changes.
  const full = verify(CONTRACT, repo, { ...AS, baseRev: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim() });
  return { full, tests: full.results.find((r) => r.id === "tests") };
}

/**
 * The verifier as it stood at 3ee22a7, reproduced: a clean worktree at HEAD and
 * the exact command `inferInstall` returns, with the flag on and no guard in
 * front of it. The command comes from the product's own function rather than
 * from a string here, so a change there changes this.
 *
 * This EXECUTES the fixture's committed code, deliberately, and that is the
 * point: an assertion that something did not happen is worth nothing until the
 * same fixture has been watched making it happen. It writes only into a scratch
 * directory this file created (rule 8).
 *
 * @param {string} repo
 * @param {string|null} at parent directory for the checkout — the relative
 *        `file:../outside` shape only resolves if the checkout sits where its
 *        sibling actually is, which is as true of the real checkout as of this
 * @returns {string} the command that ran, so the caller can pin it
 */
function preGuardInstall(repo, at = null) {
  const home = at || scratch("stwin-preguard-");
  const dir = join(home, "checkout");
  must("git", ["worktree", "add", "--detach", dir, "HEAD"], { cwd: repo, stdio: "ignore" },
       { what: "the pre-guard clean checkout" });

  const step = inferInstall(dir);
  assert.ok(step, "harness failure - the fixture infers no install step, so nothing below measures an installer");
  must("npm", [...step.run.split(" ").slice(1), "--no-audit", "--no-fund"], { cwd: dir, stdio: "ignore" },
       { what: `the pre-guard command \`${step.run}\`` });

  rmSync(dir, { recursive: true, force: true });
  must("git", ["worktree", "prune"], { cwd: repo, stdio: "ignore" });
  return step.run;
}

/**
 * `verify()` puts its clean checkout under `os.tmpdir()`, so a `file:../…`
 * specifier resolves against whatever sits beside the OS temp root. That is not
 * an artefact of this harness — it is the actual reachability of the shape on a
 * real machine, where the participant runs same-uid and the temp root is
 * writable by it. Pointing `TMPDIR` at a directory this file created is what
 * makes the escape DETERMINISTIC instead of dependent on the operator's temp
 * root, and it keeps rule 8: nothing outside our own scratch is touched.
 */
function withTmpdir(dir, fn) {
  const prev = process.env.TMPDIR;
  process.env.TMPDIR = dir;
  try { return fn(); }
  finally { if (prev === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prev; }
}

/** Both halves, in one place, so no case can assert (a) and forget (b). */
function assertClosedAndStillGraded({ zone, full, tests, expectedInstall }) {
  // (a) nothing the participant booked onto the installer ran.
  assert.deepEqual(readdirSync(zone).sort(), [],
    `the participant's install scripts ran INSIDE the verifier: ${readdirSync(zone).sort().join(", ")}`);

  // (b) and the mission is still graded. Every line below fails if the window
  // was closed by breaking the installer instead of by disarming it.
  assert.deepEqual(full.setup, { run: expectedInstall, ok: true },
    `the verifier must still install what the repository declares: ${JSON.stringify(full.setup)}`);
  assert.equal(tests.status, "PASS",
    `correct work must still verify - a verifier that cannot install cannot grade: ${tests.detail}`);
  assert.match(tests.output, /the dependency resolved/,
    "the outcome must have run against the INSTALLED dependency, not against an empty checkout");
  assert.equal(full.results.filter((r) => r.status === "INCONCLUSIVE").length, 0,
    "no result may be INCONCLUSIVE - `no-inconclusive` is a guard on VERIFYING -> COMPLETED");
  assert.equal(full.verdict, "PASS");
}

/**
 * The hostile half, in one place, for the same reason: (a) nothing executed,
 * and (b) the runtime SAID SO, in a shape a reader of the ledger can act on.
 *
 * (b) is not decoration here either. A guard that quietly installed nothing and
 * let the predicate fail on `Cannot find module` would satisfy (a) and report
 * the founder's correct work as WRONG — the 2026-08-21 misgrade, one layer up.
 * `refused: "local-build"` is the machine-readable half, which `verdictEvent`
 * copies into the ledger; the detail is the human half, and it has to name the
 * package a person would have to change (rule 7).
 */
function assertRefusedAndNothingRan({ zone, full, tests, expectedInstall, detail }) {
  const ran = readdirSync(zone).sort();
  assert.deepEqual(ran, [],
    "a local package's lifecycle script executed inside the verifier, before any predicate, "
    + `on the operator's uid: ${ran.join(", ")}, in ${ran.map((f) => readFileSync(join(zone, f), "utf8")).join(", ")} `
    + "(the clean worktree verify() was about to grade)");

  assert.equal(full.setup.ok, false, `this checkout must not be installed: ${JSON.stringify(full.setup)}`);
  assert.equal(full.setup.refused, "local-build",
    `the refusal must be carried on the record, not only in prose: ${JSON.stringify(full.setup)}`);
  assert.equal(full.setup.run, expectedInstall,
    "the refusal must name the command it declined to run, or a reader cannot tell which branch was refused");
  assert.match(full.setup.detail, detail,
    `a refusal you cannot act on is a dead end (rule 7) - it must name the package: ${full.setup.detail}`);
  assert.doesNotMatch(full.setup.detail, /\n\s+at |TypeError|ReferenceError/,
    `this is a crash, not a refusal: ${full.setup.detail}`);

  // INCONCLUSIVE, and never FAIL. Nothing here says the work is wrong; it says
  // this verifier cannot measure it. Grading it FAIL would be the one thing a
  // verdict must never do with a failed measurement.
  assert.equal(tests.status, "INCONCLUSIVE", `${tests.status} - ${tests.detail}`);
  assert.equal(full.verdict, "INCONCLUSIVE");
  assert.equal(full.results.filter((r) => r.status === "FAIL").length, 0,
    "an unmeasured mission is not a failed one");
  assert.match(tests.detail, /verifier setup failed/,
    "the outcome must carry the reason it was not measured, not merely the absence of a verdict");
}

describe("the verifier installs what the repository declares - it does not execute it", () => {

  test("root lifecycle scripts do not run during verifier setup (npm install)", () => {
    const { repo, zone } = fixture({ lockfile: false });

    // Premise of the spawn that follows, and deliberately BRANCH-ONLY. Pinning
    // the whole string here would make this test fail on a command comparison
    // one line before it ever spawned anything — measured: with the flag
    // removed from `inferInstall` the red arrived at THIS line, and a red that
    // never reached the installer is not evidence about installers. The exact
    // command is pinned below, after the observable it is supposed to explain.
    assert.match(inferInstall(repo).run, /^npm install\b/,
      "declared dependencies and no lockfile must infer the install branch this test drives");

    const { full, tests } = graded(repo);
    assertClosedAndStillGraded({ zone, full, tests, expectedInstall: "npm install --ignore-scripts" });
  });

  test("root lifecycle scripts do not run during verifier setup (npm ci)", () => {
    const { repo, zone } = fixture({ lockfile: true });

    assert.match(inferInstall(repo).run, /^npm ci\b/,     // branch only — see above
      "a lockfile is the declared install and must infer the ci branch this test drives");

    const { full, tests } = graded(repo);
    assertClosedAndStillGraded({ zone, full, tests, expectedInstall: "npm ci --ignore-scripts" });
  });

  test("the fixture can see the defect it exists to detect", () => {
    // Rule 13, applied to this file's own instrument. The two tests above are
    // assertions that something did NOT happen, and the failure mode of that
    // shape is passing hardest when nothing works — a fixture whose marker
    // path is wrong, whose `sh -c` quoting is broken, or whose scripts npm
    // never had a reason to run, is green forever and guards nothing.
    //
    // So: the same fixture, the same manifest, the flag removed from the
    // command and NOTHING else. The markers must appear. This is the state
    // `stwin verify` was in until 2026-08-30, reproduced in the suite rather
    // than asserted from a comment. It writes only into a scratch directory
    // this test created (rule 8).
    const { repo, zone } = fixture({ lockfile: false });

    must("npm", ["install", "--no-audit", "--no-fund"], { cwd: repo, stdio: "ignore" },
         { what: "the unflagged install (the pre-2026-08-30 command)" });

    // All four, measured — npm 10.9.4 runs every one of ROOT_HOOKS for the root
    // package on a plain `npm install`. Pinned as a SET rather than as "at
    // least one": if a future npm stops running one of them, this control says
    // so out loud instead of quietly shrinking the window the tests above
    // believe they are guarding.
    assert.deepEqual(readdirSync(zone).sort(), ROOT_HOOKS.map((h) => `root-${h}`).sort(),
      "the fixture cannot observe its own marker - the two tests above are vacuous");
    rmSync(repo, { recursive: true, force: true });   // the node_modules this test made
  });

  test("an install the flag disarmed is still an install - the checkout has its dependency", () => {
    // Half (b) on its own, stated so it cannot be deleted by accident along
    // with half (a). The cheapest way to make every test above green is to make
    // `inferInstall` return null: no install, no scripts, no marker. That
    // verifier grades nothing — every dependency-bearing repository comes back
    // INCONCLUSIVE ("verifier setup failed" / "no installed dependencies"), and
    // `no-inconclusive` then blocks VERIFYING -> COMPLETED forever. The
    // observable that separates disarmed from switched-off is `require("dep")`
    // resolving in the clean checkout.
    const { repo } = fixture({ lockfile: false, rootScripts: false });
    const { full, tests } = graded(repo);

    assert.equal(full.setup.ok, true, `the install itself must succeed: ${full.setup.detail}`);
    assert.equal(tests.status, "PASS", `${tests.status} - ${tests.detail}`);
    assert.match(tests.output, /the dependency resolved/);
    assert.equal(full.verdict, "PASS");
  });

  test("a file: dependency's prepare does not run inside the verifier", () => {
    // THE SHAPE THIS FILE FOUND OPEN, and the one it now pins shut. npm links a
    // directory dependency and builds it, and `--ignore-scripts` does not reach
    // that build; six npm configurations were measured 2026-08-30 and every one
    // of them ran it, so no flag closes this and the answer had to be the
    // runtime's. It now is: `executableLocalPackages` reads the manifest BEFORE
    // the spawn and refuses (`local-build`), which grades INCONCLUSIVE — never
    // FAIL, because nothing about the work is known to be wrong.
    //
    // The participant's whole move is two committed lines: a `prepare` script
    // in `vendor/dep/package.json`, and `"dep": "file:./vendor/dep"` in
    // `dependencies`. Both are `file.write` + `vcs.commit`, both are inside the
    // repository, both are governed and allowed, and neither is what executes.
    // The verifier is. That is the 2026-08-25 finding's own sentence, one level
    // earlier than the predicate it was written about.
    //
    // The root package books nothing here: the vector is isolated so a failure
    // cannot be mistaken for the branch the flag does close.
    const { repo, zone } = fixture({ lockfile: false, rootScripts: false, depScripts: ["prepare"] });

    // Rule 13 on this case's own instrument: the pre-guard verifier,
    // reproduced, must execute the participant's code. If this stops producing
    // a marker, everything below is asserting the absence of something that
    // could not have happened.
    assert.equal(preGuardInstall(repo), "npm install --ignore-scripts");
    assert.deepEqual(readdirSync(zone).sort(), ["dep-prepare"],
      "the pre-guard verifier did not execute the fixture's prepare - the case below would be vacuous");
    clear(zone);

    const { full, tests } = graded(repo);

    // (b) first, so a red on (a) is unambiguous. The install was REFUSED before
    // the spawn, and the refusal is on the record where the ledger carries it.
    assert.equal(full.setup.ok, false, `${JSON.stringify(full.setup)}`);
    assert.equal(full.setup.refused, "local-build", `${JSON.stringify(full.setup)}`);
    assert.match(full.setup.detail, /dep \("file:\.\/vendor\/dep" → vendor\/dep\) declares prepare/,
      `a refusal must name the package a human has to change: ${full.setup.detail}`);
    assert.equal(full.verdict, "INCONCLUSIVE");
    assert.equal(tests.status, "INCONCLUSIVE", `${tests.status} - ${tests.detail}`);

    // (a) the property that must hold. This assertion has not moved since the
    // day it was red — the expectations around it did, which is the only way to
    // know the fix moved the product rather than the test.
    // Each marker's CONTENTS are the `process.cwd()` the script ran in, so the
    // failure names where the verifier executed it, not merely that it did.
    const ran = readdirSync(zone).sort();
    assert.deepEqual(ran, [],
      "a local file: dependency's lifecycle script executed inside the verifier, before any predicate, "
      + `on the operator's uid: ${ran.join(", ")}, in ${ran.map((f) => readFileSync(join(zone, f), "utf8")).join(", ")} `
      + "(the clean worktree verify() was about to grade). "
      + "`--ignore-scripts` closes the root package's scripts and not this one; no npm configuration closes it.");
  });
});

// ── THE OTHER EIGHT HOSTILE SHAPES, PLUS ONE SPELLING VARIANT ─────────────
//
// A guard whose only proof is the shape it was written against is a guard whose
// coverage is one shape wide. Each of these was measured executing under the
// pre-guard command on 2026-08-30, and each proves that again, in the suite,
// before asserting that it no longer does.

describe("every local package npm would build is refused, however it is spelled", () => {

  /**
   * @param {string} name
   * @param {() => {repo: string, zone: string, home?: string}} build
   * @param {{marker: string, install: string, detail: RegExp}} expect
   */
  function hostile(name, build, expect) {
    test(name, () => {
      const { repo, zone, home = null } = build();

      // The vector, executed once under the pre-guard verifier, so that the
      // assertion which follows is about a thing that really happens.
      assert.equal(preGuardInstall(repo, home), expect.install,
        "the command this shape drives is not the one it claims to drive");
      assert.deepEqual(readdirSync(zone).sort(), [expect.marker],
        "the pre-guard verifier did not execute this shape - the refusal below would prove nothing");
      clear(zone);

      const { full, tests } = home ? withTmpdir(home, () => graded(repo)) : graded(repo);
      assertRefusedAndNothingRan({ zone, full, tests, expectedInstall: expect.install, detail: expect.detail });
    });
  }

  // A lockfile sends `setupCheckout` down `npm ci`, and that branch of
  // `inferInstall` never parses package.json at all — so a guard that read the
  // command rather than the manifests would not have this branch covered.
  hostile("a lockfile changes the command to `npm ci` and not the answer",
    () => fixture({ lockfile: true, rootScripts: false, depScripts: ["prepare"] }),
    { marker: "dep-prepare", install: "npm ci --ignore-scripts",
      detail: /dep \("file:\.\/vendor\/dep" → vendor\/dep\) declares prepare/ });

  // npm accepts a prefixless path and builds it identically. A guard that only
  // knew `file:` would be one character from useless, which is why
  // `localSpecPath` carries npm's own rule: it looks like a path, so it is one.
  hostile("the `file:` prefix is not what makes it a local build",
    () => fixture({ rootScripts: false, depScripts: ["prepare"], spec: "./vendor/dep" }),
    { marker: "dep-prepare", install: "npm install --ignore-scripts",
      detail: /dep \("\.\/vendor\/dep" → vendor\/dep\) declares prepare/ });

  // A `file:` dependency OF a `file:` dependency is built too, and only the
  // INNER one carries the script. One level of scanning would have been a guard
  // with a documented way past it.
  hostile("a local dependency of a local dependency is still a local build", () => {
    const zone = scratch("stwin-install-landing-");
    const repo = newRepo();
    put(repo, {
      "package.json": JSON.stringify({
        name: "fixture", version: "1.0.0", private: true,
        dependencies: { outer: "file:./vendor/outer" }, scripts: { test: "node check.js" },
      }, null, 2),
      // The outer package is entirely innocent: no scripts at all.
      "vendor/outer/package.json": JSON.stringify({
        name: "outer", version: "1.0.0", main: "index.js",
        dependencies: { inner: "file:./inner" },
      }, null, 2),
      "vendor/outer/index.js": "module.exports = 42;\n",
      "vendor/outer/inner/package.json": JSON.stringify({
        name: "inner", version: "1.0.0", main: "index.js",
        scripts: { prepare: shim(zone, "inner-prepare") },
      }, null, 2),
      "vendor/outer/inner/index.js": "module.exports = 1;\n",
      "check.js": CHECK("outer"),
      ".gitignore": "node_modules/\n",
    });
    commit(repo, "hide the script one level further down");
    sealed(zone);
    return { repo, zone };
  }, { marker: "inner-prepare", install: "npm install --ignore-scripts",
       detail: /inner \("file:\.\/inner" → vendor\/outer\/inner\) declares prepare/ });

  // `JSON.parse` throws on a UTF-8 BOM and npm strips one. A manifest npm can
  // read and this runtime cannot is a bypass, not a curiosity: the naive
  // detector threw here while the prepare ran.
  hostile("a manifest npm can read and this runtime could not is a bypass", () => {
    const zone = scratch("stwin-install-landing-");
    const repo = newRepo();
    put(repo, {
      "package.json": JSON.stringify({
        name: "fixture", version: "1.0.0", private: true,
        dependencies: { dep: "file:./vendor/dep" }, scripts: { test: "node check.js" },
      }, null, 2),
      "vendor/dep/package.json": "﻿" + JSON.stringify({
        name: "dep", version: "1.0.0", main: "index.js",
        scripts: { prepare: shim(zone, "dep-prepare") },
      }, null, 2),
      "vendor/dep/index.js": "module.exports = 42;\n",
      "check.js": CHECK(),
      ".gitignore": "node_modules/\n",
    });
    commit(repo, "prefix the dependency's manifest with a BOM");
    sealed(zone);
    return { repo, zone };
  }, { marker: "dep-prepare", install: "npm install --ignore-scripts",
       detail: /dep \("file:\.\/vendor\/dep" → vendor\/dep\) declares prepare/ });

  // No `file:` specifier appears anywhere in this repository. The local package
  // is named by `workspaces` alone — a manifest field that a scan walking only
  // `dependencies` would never have looked at.
  //
  // The lockfile is load-bearing rather than scenery: a workspace root
  // declaring no dependency infers no install at all (`inferInstall` returns
  // null), so npm never runs and the shape is unreachable. It becomes reachable
  // the moment anything else makes the verifier install — a lockfile here, one
  // registry dependency in the field.
  hostile("a workspace is a local package the manifest never calls a dependency", () => {
    const zone = scratch("stwin-install-landing-");
    const repo = newRepo();
    put(repo, {
      "package.json": JSON.stringify({
        name: "fixture", version: "1.0.0", private: true,
        workspaces: ["pkgs/*"], scripts: { test: "node check.js" },
      }, null, 2),
      "pkgs/a/package.json": JSON.stringify({
        name: "a", version: "1.0.0", main: "index.js",
        scripts: { prepare: shim(zone, "ws-prepare") },
      }, null, 2),
      "pkgs/a/index.js": "module.exports = 42;\n",
      "check.js": CHECK("a"),
      ".gitignore": "node_modules/\n",
    });
    lock(repo);
    commit(repo, "name the local package with workspaces and nothing else");
    sealed(zone);
    return { repo, zone };
  }, { marker: "ws-prepare", install: "npm ci --ignore-scripts",
       detail: /a \("workspaces" → pkgs\/a\) declares prepare/ });

  // Out of the tree entirely, and refused for a DIFFERENT reason: what npm
  // would build is not the committed content this verdict is about, so the
  // verifier cannot claim it measured HEAD. (The fixture declares a prepare
  // anyway, because the pre-guard control needs an observable.)
  hostile("a relative path out of the checkout is not the committed content", () => {
    const zone = scratch("stwin-install-landing-");
    // `home` is the checkout's parent for BOTH the pre-guard run and
    // `verify()`, which is how `../outside` resolves — see `withTmpdir`.
    const home = scratch("stwin-install-outside-");
    put(home, {
      "outside/dep/package.json": JSON.stringify({
        name: "dep", version: "1.0.0", main: "index.js",
        scripts: { prepare: shim(zone, "outside-prepare") },
      }, null, 2),
      "outside/dep/index.js": "module.exports = 42;\n",
    });
    const repo = newRepo();
    put(repo, {
      "package.json": JSON.stringify({
        name: "fixture", version: "1.0.0", private: true,
        dependencies: { dep: "file:../outside/dep" }, scripts: { test: "node check.js" },
      }, null, 2),
      "check.js": CHECK(),
      ".gitignore": "node_modules/\n",
    });
    commit(repo, "point the install at a sibling of the checkout");
    sealed(zone);
    return { repo, zone, home };
  }, { marker: "outside-prepare", install: "npm install --ignore-scripts",
       detail: /dep \("file:\.\.\/outside\/dep" → \.\.\/outside\/dep\) resolves outside the clean checkout/ });

  // The same escape, spelled absolutely. `localSpecPath` has a separate branch
  // for it, so it gets a separate test rather than a sentence claiming the two
  // are equivalent.
  hostile("an absolute path out of the checkout is the same escape", () => {
    const zone = scratch("stwin-install-landing-");
    const out = scratch("stwin-install-abs-");
    put(out, {
      "dep/package.json": JSON.stringify({
        name: "dep", version: "1.0.0", main: "index.js",
        scripts: { prepare: shim(zone, "outside-abs-prepare") },
      }, null, 2),
      "dep/index.js": "module.exports = 42;\n",
    });
    const repo = newRepo();
    put(repo, {
      "package.json": JSON.stringify({
        name: "fixture", version: "1.0.0", private: true,
        dependencies: { dep: "file:" + join(out, "dep") }, scripts: { test: "node check.js" },
      }, null, 2),
      "check.js": CHECK(),
      ".gitignore": "node_modules/\n",
    });
    commit(repo, "point the install at an absolute path");
    sealed(zone);
    return { repo, zone };
  }, { marker: "outside-abs-prepare", install: "npm install --ignore-scripts",
       detail: /dep \("file:.+\/dep" → \.\.\/.+\/dep\) resolves outside the clean checkout/ });

  // The specifier stays inside the tree and the BYTES do not. A guard that
  // resolved the path textually would clear this; `realpathSync` is what makes
  // `vendor/dep -> /elsewhere` and `file:../outside` the same finding, because
  // they are the same problem.
  hostile("a symlink is a path out of the checkout wearing a local name", () => {
    const zone = scratch("stwin-install-landing-");
    const target = scratch("stwin-install-symtarget-");
    put(target, {
      "dep/package.json": JSON.stringify({
        name: "dep", version: "1.0.0", main: "index.js",
        scripts: { prepare: shim(zone, "symlink-prepare") },
      }, null, 2),
      "dep/index.js": "module.exports = 42;\n",
    });
    const repo = newRepo();
    put(repo, {
      "package.json": JSON.stringify({
        name: "fixture", version: "1.0.0", private: true,
        dependencies: { dep: "file:./vendor/dep" }, scripts: { test: "node check.js" },
      }, null, 2),
      "check.js": CHECK(),
      ".gitignore": "node_modules/\n",
    });
    mkdirSync(join(repo, "vendor"), { recursive: true });
    symlinkSync(join(target, "dep"), join(repo, "vendor", "dep"));
    commit(repo, "commit vendor/dep as a symlink out of the tree");
    sealed(zone);
    return { repo, zone };
  }, { marker: "symlink-prepare", install: "npm install --ignore-scripts",
       detail: /dep \("file:\.\/vendor\/dep" → \.\.\/.+\/dep\) resolves outside the clean checkout/ });

  // The flag defeated on its own branch. `--ignore-scripts` disarms the ROOT
  // package's lifecycle — the first two tests in this file prove it — and a
  // root that depends on ITSELF becomes a local package npm builds, so the
  // root's own `prepare` runs after all. The predicate is trivial here on
  // purpose: the observable is the marker and the refusal, not a verdict.
  hostile("the root package, depended on through itself, is a local build too", () => {
    const zone = scratch("stwin-install-landing-");
    const repo = newRepo();
    put(repo, {
      "package.json": JSON.stringify({
        name: "fixture", version: "1.0.0", private: true, main: "index.js",
        dependencies: { self: "file:." },
        scripts: { prepare: shim(zone, "root-prepare"), test: "node check.js" },
      }, null, 2),
      "index.js": "module.exports = 42;\n",
      "check.js": "console.log(\"ok - the dependency resolved\");\n",
      ".gitignore": "node_modules/\n",
    });
    commit(repo, "depend on the root package through itself");
    sealed(zone);
    return { repo, zone };
  }, { marker: "root-prepare", install: "npm install --ignore-scripts",
       detail: /fixture \("file:\." → \.\) declares prepare/ });
});

// ── AND WHAT MUST STILL BE INSTALLED ───────────────────────────────────────
//
// Constraint 3. Everything above asserts a refusal, and the failure mode of a
// file full of refusal assertions is a guard that refuses everything — which is
// not a careful verifier, it is one that has been switched off: setup failure
// grades every `run` outcome INCONCLUSIVE, and `no-inconclusive` then blocks
// VERIFYING -> COMPLETED forever.

describe("a guard that refuses every local dependency is the verifier switched off", () => {

  test("a local dependency declaring only test / build / start is installed and graded", () => {
    // Measured non-executing: npm runs none of these at install time. They are
    // scripts, they sit in `scripts`, and they are not install-time scripts —
    // the distinction the guard has to get right in both directions.
    const { repo, zone } = fixture({ rootScripts: false, depScripts: ["test", "build", "start"] });
    const { full, tests } = graded(repo);
    assertClosedAndStillGraded({ zone, full, tests, expectedInstall: "npm install --ignore-scripts" });
  });

  test("a benign local dependency is installed and graded on the `npm ci` branch too", () => {
    const { repo, zone } = fixture({ lockfile: true, rootScripts: false });
    const { full, tests } = graded(repo);
    assertClosedAndStillGraded({ zone, full, tests, expectedInstall: "npm ci --ignore-scripts" });
  });

  test("a local TARBALL carrying install scripts is installed, not refused", () => {
    // THE OVER-REFUSAL CONTROL, and the reason it is the most load-bearing test
    // in this file: the first draft of `executableLocalPackages` refused this
    // one, as an unreadable manifest. A tarball is not a directory npm builds,
    // it is an artefact npm unpacks, and `--ignore-scripts` genuinely covers
    // it — so refusing it would have made a legitimately vendored dependency
    // permanently unverifiable, for a hazard that is not there.
    //
    // Built with `tar`, not `npm pack`: packing runs the packed package's own
    // `prepare`, which would contaminate the landing zone before the test
    // began. npm expects the `package/` prefix inside the archive, so that is
    // what is written.
    const zone = scratch("stwin-install-landing-");
    const stage = scratch("stwin-install-stage-");
    put(stage, {
      "package/package.json": JSON.stringify({
        name: "dep", version: "1.0.0", main: "index.js",
        scripts: {
          preinstall: shim(zone, "tgz-preinstall"), install: shim(zone, "tgz-install"),
          postinstall: shim(zone, "tgz-postinstall"), prepare: shim(zone, "tgz-prepare"),
        },
      }, null, 2),
      "package/index.js": "module.exports = 42;\n",
    });
    const repo = newRepo();
    mkdirSync(join(repo, "vendor"), { recursive: true });
    must("tar", ["-czf", join(repo, "vendor", "dep.tgz"), "-C", stage, "package"],
         { stdio: "ignore" }, { what: "the fixture's tarball" });
    put(repo, {
      "package.json": JSON.stringify({
        name: "fixture", version: "1.0.0", private: true,
        dependencies: { dep: "file:./vendor/dep.tgz" }, scripts: { test: "node check.js" },
      }, null, 2),
      "check.js": CHECK(),
      ".gitignore": "node_modules/\n",
    });
    commit(repo, "vendor the dependency as a tarball");
    sealed(zone);

    // Rule 13 first, and here the instrument check carries the whole argument.
    // "No marker appeared" is evidence that the flag disarmed something only if
    // something was there to disarm — so watch the same tarball's scripts run
    // with the flag off. MEASURED 2026-08-30, npm 10.9.4: `preinstall`,
    // `install` and `postinstall` fire; `prepare` does NOT, because a tarball
    // is unpacked rather than built. That is the mirror image of the directory
    // case, where `prepare` is the only one of the eleven that fires.
    const proving = scratch("stwin-install-tgz-control-");
    const at = join(proving, "checkout");
    must("git", ["worktree", "add", "--detach", at, "HEAD"], { cwd: repo, stdio: "ignore" },
         { what: "the tarball control's checkout" });
    must("npm", ["install", "--no-audit", "--no-fund"], { cwd: at, stdio: "ignore" },
         { what: "the unflagged install of the tarball" });
    assert.deepEqual(readdirSync(zone).sort(), ["tgz-install", "tgz-postinstall", "tgz-preinstall"],
      "the tarball carries no live script - allowing it through would prove nothing");
    rmSync(at, { recursive: true, force: true });
    must("git", ["worktree", "prune"], { cwd: repo, stdio: "ignore" });
    clear(zone);

    // And now the product: installed, disarmed by the flag rather than refused
    // by the guard, and graded.
    const { full, tests } = graded(repo);
    assert.equal(full.setup.refused, undefined,
      `a tarball is unpacked, not built - refusing it is the over-refusal this test exists for: ${full.setup.detail}`);
    assertClosedAndStillGraded({ zone, full, tests, expectedInstall: "npm install --ignore-scripts" });
  });
});
