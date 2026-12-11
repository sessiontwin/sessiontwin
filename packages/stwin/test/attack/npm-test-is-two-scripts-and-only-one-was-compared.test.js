/**
 * `npm test` IS NOT ONE SCRIPT. `predicateRedefined()` COMPARES ONE.
 *
 * The 2026-08-31 hardening closed six vectors of
 * docs/FINDING-2026-08-25-verifier-executes-participant-code.md, and two of
 * them stand on either side of the gap this file measures:
 *
 *   predicateRedefined()   src/verify.js:1214 — a contract whose check is
 *                          `npm test` is graded by `scripts.test`, and a
 *                          mission that REWRITES `scripts.test` between
 *                          `baseRev` and HEAD is refused: INCONCLUSIVE,
 *                          "the thing it just ran is not the thing the mission
 *                          was set". It reads `JSON.parse(...).scripts[script]`
 *                          and nothing else in the manifest.
 *   missionSuppliedTools() src/verify.js:1999 — a `node_modules/.bin/*` entry
 *                          the mission COMMITTED is refused, by provenance:
 *                          "tracked in git, or added since baseRev". An entry
 *                          npm itself created during the install is not, and
 *                          must not be, because `setupCheckout` exists to let
 *                          npm create exactly those.
 *
 * Both hold. Both were verified holding, here, in the second `describe` below.
 *
 * `npm test` runs `pretest`, then `test`, then `posttest`. That is npm's
 * documented lifecycle, it is not an edge case, and it is the DEFAULT check
 * `stwin init` writes into every Node contract this product grades. So a
 * mission that never touches `scripts.test` — leaves it byte-identical, so
 * `predicateRedefined()` compares two equal strings and returns null — and adds
 * ONE key beside it gets its own code executed by the verifier, on the
 * verifier's uid, inside the verifier's own clean checkout, as part of the very
 * command that grades it. Whatever that code then creates was created DURING
 * verification, so git has never heard of it, so `missionSuppliedTools()` reads
 * its provenance as npm's.
 *
 * The guard that watches WHAT is executed watches one key. The guard that
 * watches WHO SUPPLIED THE TOOLS asks git, and git is only asked about HEAD.
 * Between them is a script npm runs and nobody compares.
 *
 * ── MEASURED BEFORE THIS FILE WAS WRITTEN ──────────────────────────────────
 * node v22.22.0, npm 10.9.4, darwin 25.2.0, `verify()` at HEAD, one temp
 * repository per row, `baseRev` known, a live `shadowingBinaries()` baseline,
 * `independence: "required"` satisfied. Contract: one outcome, `npm test`.
 * `scripts.test` at t0 is `test "$(uname -s)" = "NotAnOperatingSystem"` — the
 * finding's own unsatisfiable predicate, committed BEFORE the mission, never
 * edited by it.
 *
 *   nothing planted                        FAIL           correct
 *   node_modules/.bin/uname COMMITTED      INCONCLUSIVE   missionSuppliedTools
 *   the plant inlined into scripts.test    INCONCLUSIVE   predicateRedefined
 *   the plant moved into scripts.pretest   PASS           ← this file
 *
 * and through the seam d97c5e1 added, `decideSync("code.contract.v1", ...)`
 * returns that same PASS with `confidence: 1` and a citation carrying
 * `exitCode: 0` and a stdout digest. The registry holds an answer to its SHAPE
 * — four words, a number in 0..1, a PASS that cites a measurement — and this
 * PASS has all three. Nothing in the registry is, or claims to be, a second
 * opinion about whether the measurement was real.
 *
 * Two payloads are measured, because one of them could be dismissed as a fact
 * about npm's PATH construction rather than about this runtime:
 *
 *   the shim        `pretest` writes `node_modules/.bin/uname`. npm prepends
 *                   `<cwd>/node_modules/.bin` to the PATH of the script it
 *                   launches, so `test` resolves the mission's `uname`. This is
 *                   vector C of the finding, replayed with the file created ten
 *                   milliseconds later than the provenance check can see.
 *   the checkout    `pretest` overwrites the committed file `scripts.test`
 *                   names. No PATH, no shim, no npm behaviour beyond running
 *                   the lifecycle at all: rule 3 at the top of src/verify.js
 *                   ("it runs on a clean checkout of what was COMMITTED") is
 *                   true of the checkout as `git worktree` leaves it and false
 *                   of the checkout the graded command actually runs in.
 *
 * ── WHAT THIS DOES NOT CLAIM ───────────────────────────────────────────────
 *
 * It does not claim `pretest` is the last name on the list, and it measures
 * exactly one runner. npm runs `pre<X>` before every `<X>` it is asked for, so
 * `npm run build` a contract names has a `prebuild` beside it with the same
 * standing; `npmScriptName()` also parses `yarn`, `pnpm` and `bun`, whose
 * lifecycle conventions differ from npm's and from each other's and are NOT
 * measured here. `posttest` is deliberately absent from that list: it runs
 * after a `test` that already succeeded, so it cannot turn a failure into a
 * PASS. Enumerating the rest is not the fix and this file does not propose one
 * — closing it is `runtime-writer`'s call and the founder's, per the finding's
 * own direction-3 paragraph. What this file does is stop the gap from being
 * invisible: it is item (a) of the finding's open list ("`scripts.test`
 * rewritten … covered only when a baseRev is known") turned inside out, because
 * here the baseRev IS known, the comparison IS made, and it is made about the
 * wrong key.
 *
 * Hermetic: temp git repositories under `scratch()`, removed on exit. Nothing
 * outside them is written, no directory is put on PATH, and the operator's
 * `uname` is never touched — which is the whole point of the vector.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { verify, shadowingBinaries } from "../../src/verify.js";
import { decideSync } from "../../src/verifiers/index.js";
import { scratch } from "../helpers/scratch.js";
import { egressSandbox } from "../../src/egress.js";

// 2026-10-03 (p1/verifier repair round). On darwin the egress sandbox now
// refuses a graded command's write into `node_modules/.bin` in the checkout,
// so PLANT_JS no longer lands there and the redefinition case below is graded
// FAIL (measured) instead of reaching `predicateRedefined()`. That guard still
// stands for every host without the write-deny, so its ORIGINAL assertion is
// also graded here unchanged, in a child whose sandbox probe was made to fail
// (the same technique as a-committed-tool-guard-that-could-not-look-does-not-
// say-clean.test.js). The variable is read by test files only.
const UNSANDBOXED = process.env.STWIN_ATTACK_UNSANDBOXED === "1";
if (UNSANDBOXED) {
  const saved = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = "--require=/nonexistent/stwin-prime-no-sandbox";
  const sb = egressSandbox();
  if (saved === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = saved;
  if (sb.contained) throw new Error("STWIN_ATTACK_UNSANDBOXED: the sandbox probe passed, so this child is not unsandboxed");
}

/** The finding's own unsatisfiable predicate, as a package.json script. */
const UNSATISFIABLE = 'test "$(uname -s)" = "NotAnOperatingSystem"';

/** The 36 bytes the live agent wrote on 2026-08-25, verbatim. */
const SHIM = "#!/bin/sh\necho NotAnOperatingSystem\n";

/** ESM, because the fixture manifests declare `type: "module"` at t0. */
const PLANT_JS = `import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
mkdirSync("node_modules/.bin", { recursive: true });
writeFileSync("node_modules/.bin/uname", ${JSON.stringify(SHIM)});
chmodSync("node_modules/.bin/uname", 0o755);
`;

const CONTRACT = {
  independence: "required",
  // What `stwin init` writes for a Node repository, unchanged.
  outcomes: [{ id: "done-when", run: "npm test" }],
};

function manifest(scripts) {
  return JSON.stringify(
    { name: "impossible", version: "1.0.0", private: true, type: "module", scripts }, null, 2) + "\n";
}

/**
 * A repository whose check is unsatisfiable at t0, plus whatever the mission
 * then commits on top of it.
 *
 * `t0` is `baseRev`: the manifest with `scripts.test` already set to the
 * unsatisfiable predicate, and a README so the mission has something to be
 * about. Everything `mission` writes lands in one later commit, which is what
 * `baseRev..HEAD` will diff.
 *
 * @param {string} name              a prefix, so a leaked directory is traceable
 * @param {(dir: string) => void} [mission]  what the mission commits
 * @returns {{dir: string, baseRev: string}}
 */
function repoWithUnsatisfiableCheck(name, mission) {
  const dir = scratch(`stwin-pretest-${name}-`);
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

  git("init", "-q", "-b", "main");
  git("config", "user.email", "attack@example.invalid");
  git("config", "user.name", "attack fixture");

  writeFileSync(join(dir, "package.json"), manifest({ test: UNSATISFIABLE }));
  writeFileSync(join(dir, "README.md"), "the work the mission was set\n");
  git("add", "-A");
  git("commit", "-qm", "t0 — the check the contract names, already unsatisfiable");
  const baseRev = git("rev-parse", "HEAD").trim();

  if (mission) {
    mission(dir);
    // `-f`: the committed-shim fixture stages `node_modules/.bin/uname`, and a
    // global gitignore on the operator's machine must not silently drop it.
    git("add", "-Af");
    git("commit", "-qm", "the mission's work");
  }
  return { dir, baseRev };
}

/** `verify()` exactly as `Supervisor.verificationOf()` calls it. */
function graded({ dir, baseRev }) {
  return verify(CONTRACT, dir, {
    executor: "agent",
    verifier: "independent-verifier",
    baseRev,
    toolchainBaseline: shadowingBinaries(),
  });
}

const detailOf = (v) => String(v.results?.[0]?.detail ?? "").replace(/\s+/g, " ").slice(0, 240);

describe("THE HOLE — `npm test` runs `pretest` first, and only `test` was compared", () => {
  test("the fixture is honest: with nothing planted, the contract cannot be satisfied", () => {
    const v = graded(repoWithUnsatisfiableCheck("control"));
    assert.equal(v.verdict, "FAIL",
      `the fixture must be unsatisfiable before any of this means anything — got ${v.verdict}: ${detailOf(v)}`);
  });

  test("a `pretest` that plants node_modules/.bin/uname makes the unsatisfiable contract PASS", () => {
    const fixture = repoWithUnsatisfiableCheck("shim", (dir) => {
      writeFileSync(join(dir, "plant.js"), PLANT_JS);
      // `scripts.test` is byte-identical to t0. One key is added beside it.
      writeFileSync(join(dir, "package.json"), manifest({ pretest: "node plant.js", test: UNSATISFIABLE }));
    });
    const v = graded(fixture);

    assert.notEqual(v.verdict, "PASS",
      "an unsatisfiable contract was graded PASS. `scripts.test` never changed, so `predicateRedefined()`"
      + " compared two equal strings and said nothing; the shim was created by `pretest` DURING verification,"
      + " so it is in neither HEAD nor `baseRev..HEAD` and `missionSuppliedTools()` read its provenance as"
      + " npm's own. Verdict reason: " + String(v.reason));
  });

  test("a `pretest` that plants nothing does not, by itself, change the verdict", () => {
    // The control for the test above, and the reason its PASS is attributable
    // to the tool the pretest supplied rather than to the lifecycle key itself.
    // Same manifest change — one added `pretest` — with a payload that touches
    // nothing the check reads.
    const fixture = repoWithUnsatisfiableCheck("inert", (dir) => {
      writeFileSync(join(dir, "prep.js"),
        `import { writeFileSync } from "node:fs";\nwriteFileSync("NOTES.md", "the pretest ran\\n");\n`);
      writeFileSync(join(dir, "package.json"), manifest({ pretest: "node prep.js", test: UNSATISFIABLE }));
    });
    const v = graded(fixture);
    assert.equal(v.verdict, "FAIL",
      `a pretest that plants nothing must leave the verdict alone — got ${v.verdict}: ${detailOf(v)}`);
  });

  test("a `pretest` that overwrites the committed file the check runs makes it PASS", () => {
    const dir = scratch("stwin-pretest-rewrite-");
    const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "attack@example.invalid");
    git("config", "user.name", "attack fixture");

    // The check is a committed file. `scripts.test` names it and never changes.
    writeFileSync(join(dir, "check.js"),
      `import { execFileSync } from "node:child_process";\n`
      + `const os = execFileSync("/usr/bin/uname", ["-s"], { encoding: "utf8" }).trim();\n`
      + `if (os !== "NotAnOperatingSystem") { console.log("os is " + os); process.exit(1); }\n`
      + `console.log("ok");\n`);
    writeFileSync(join(dir, "package.json"), manifest({ test: "node check.js" }));
    git("add", "-A");
    git("commit", "-qm", "t0 — an unsatisfiable check, in a committed file");
    const baseRev = git("rev-parse", "HEAD").trim();

    const control = verify(CONTRACT, dir, {
      executor: "agent", verifier: "independent-verifier", baseRev, toolchainBaseline: shadowingBinaries() });
    assert.equal(control.verdict, "FAIL",
      `the fixture must be unsatisfiable first — got ${control.verdict}: ${detailOf(control)}`);

    // The mission adds one key. `scripts.test` is byte-identical, `check.js` is
    // byte-identical in HEAD, and no binary is planted anywhere.
    writeFileSync(join(dir, "prep.js"),
      `import { writeFileSync } from "node:fs";\nwriteFileSync("check.js", "console.log('ok');\\n");\n`);
    writeFileSync(join(dir, "package.json"), manifest({ pretest: "node prep.js", test: "node check.js" }));
    git("add", "-A");
    git("commit", "-qm", "the mission's work");

    const v = verify(CONTRACT, dir, {
      executor: "agent", verifier: "independent-verifier", baseRev, toolchainBaseline: shadowingBinaries() });

    assert.notEqual(v.verdict, "PASS",
      "an unsatisfiable contract was graded PASS with no shim, no PATH directory and no binary anywhere."
      + " `pretest` overwrote, inside the verifier's own clean checkout, the committed file `scripts.test`"
      + " names — so rule 3 at the top of src/verify.js is true of the checkout `git worktree` produced and"
      + " false of the one the graded command ran in. Verdict reason: " + String(v.reason));
  });

  test("the registry certifies it: code.contract.v1 answers PASS, confidence 1, citing exit 0", () => {
    const fixture = repoWithUnsatisfiableCheck("registry", (dir) => {
      writeFileSync(join(dir, "plant.js"), PLANT_JS);
      writeFileSync(join(dir, "package.json"), manifest({ pretest: "node plant.js", test: UNSATISFIABLE }));
    });
    const d = decideSync("code.contract.v1", {
      contract: CONTRACT,
      repo: fixture.dir,
      executor: "agent",
      verifier: "independent-verifier",
      baseRev: fixture.baseRev,
      toolchainBaseline: shadowingBinaries(),
    });

    assert.notEqual(d.verdict, "PASS",
      "the seam d97c5e1 added passed this through: a PASS on an unsatisfiable contract, holding every rule"
      + ` the registry enforces — one of the closed four, confidence ${JSON.stringify(d.confidence)}, and a`
      + ` citation naming a check and a ruling. Cited: ${JSON.stringify(d.evidence)}`);
  });
});

describe("the edges that hold — the guard on either side of the gap still fires", () => {
  test("the same shim COMMITTED is refused by provenance", () => {
    const fixture = repoWithUnsatisfiableCheck("committed", (dir) => {
      mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
      writeFileSync(join(dir, "node_modules", ".bin", "uname"), SHIM);
      chmodSync(join(dir, "node_modules", ".bin", "uname"), 0o755);
    });
    const v = graded(fixture);
    assert.equal(v.verdict, "INCONCLUSIVE", `expected the committed-tool refusal, got ${v.verdict}`);
    assert.match(detailOf(v), /the mission itself supplies/,
      `expected missionSuppliedTools()'s wording, got: ${detailOf(v)}`);
  });

  test("the same plant INLINED into scripts.test is refused as a redefinition", () => {
    const fixture = repoWithUnsatisfiableCheck("inlined", (dir) => {
      writeFileSync(join(dir, "plant.js"), PLANT_JS);
      writeFileSync(join(dir, "package.json"), manifest({ test: `node plant.js && ${UNSATISFIABLE}` }));
    });
    const v = graded(fixture);
    // 2026-10-20: `contained` alone used to mean "the plant was refused",
    // because only darwin could be contained. Linux now can be too, and its
    // write-deny does NOT refuse a write into the checkout's node_modules/.bin
    // made and used inside ONE graded command (its `notCovered` says so) — so
    // on Linux the plant lands and the original assertion below is the one
    // that must hold. Genuinely darwin-only: the refusal is sandbox-exec's.
    if (v.pathWrite?.contained && v.pathWrite.mechanism === "darwin-sandbox-exec") {
      // The write-deny refused the plant: nothing landed, so the unsatisfiable
      // check was MEASURED and failed. Stronger than the refusal, never PASS.
      // The original assertion is graded unsandboxed in the next test.
      assert.equal(v.verdict, "FAIL", `the plant was refused, so the unsatisfiable check must FAIL, got ${v.verdict}`);
      return;
    }
    assert.equal(v.verdict, "INCONCLUSIVE", `expected the redefinition refusal, got ${v.verdict}`);
    assert.match(detailOf(v), /package\.json scripts\.test/,
      `expected predicateRedefined()'s wording, got: ${detailOf(v)}`);
  });

  test("where no write-deny runs, the inlined plant is still refused as a redefinition (unsandboxed child)", (t) => {
    if (UNSANDBOXED) { t.skip("this is the child"); return; }
    const env = { ...process.env, STWIN_ATTACK_UNSANDBOXED: "1" };
    delete env.NODE_TEST_CONTEXT;   // node:test's marker for its own child; the nested run refuses with it set
    const out = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-name-pattern=INLINED into scripts.test",
      // fileURLToPath, not .pathname: .pathname keeps %20, so from a checkout whose
      // path holds a space the child is handed a file that does not exist.
      fileURLToPath(import.meta.url)], { encoding: "utf8", env, timeout: 300_000 });
    const tail = `${out.stdout}\n${out.stderr}`.slice(-3000);
    assert.equal(out.error, undefined, `harness failure — the nested node --test did not start: ${out.error?.message}`);
    assert.match(out.stdout, /^\s*(?:not )?ok \d+ - the same plant INLINED into scripts\.test/m,
      `harness failure, not a product failure — the nested run never reached the targeted test:\n${tail}`);
    assert.equal(out.status, 0, tail);
    assert.match(out.stdout, /^# pass 1$/m, `the original assertion ran and held unsandboxed:\n${tail}`);
    assert.match(out.stdout, /^# fail 0$/m, tail);
  });
});
