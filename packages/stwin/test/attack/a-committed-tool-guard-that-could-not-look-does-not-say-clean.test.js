/**
 * A COMMITTED-TOOL GUARD THAT COULD NOT LOOK DOES NOT SAY CLEAN.
 *
 * The independent review of the p1/verifier candidate (74b4103) FAILED it on
 * three majors and two minors. Every one is the same rule-11 shape — a check
 * that stops being a check rather than failing — and every case below is an
 * unsatisfiable contract that reported PASS on this machine (darwin 25.2.0,
 * APFS, node v22.22.0, npm 10.9.4) against 74b4103 before this file was
 * written:
 *
 *   1. QUOTING, in `missionSuppliedTools`. `git diff --name-only` without `-z`
 *      C-quotes a path with a non-ASCII byte, so the mission's own
 *      `node_modules/.bin/chécker` came back as `"node_modules/.bin/ch\303\251cker"`,
 *      the `(^|/)node_modules/.bin/` regex did not match the leading quote, and
 *      the tool npm ALWAYS prepends graded the mission.
 *   2. OVERFLOW, in `committedShadowingTools`. `git ls-tree` output larger than
 *      `maxBuffer` THROWS, and the catch returned `[]` — the guard turned
 *      itself off and reported nothing to distrust. It must fail CLOSED. The
 *      64 MB the verifier really allows is not reproducible in a unit test, so
 *      `verify()` takes `guardListingMaxBuffer`, which may only LOWER the limit
 *      (src/verify.js clamps it); lowering it is how this file reaches the
 *      branch a repository with a huge tree reaches for real.
 *   3. SPELLING, in `missionSuppliedTools`. The 2cea346 filesystem probe was
 *      applied to one guard only. APFS folds case, so `.NPMRC` IS `.npmrc` to
 *      npm (measured: `script-shell=` in a committed `.NPMRC` ran the
 *      mission's shell for `npm test`, and `exit 1` exited 0), and
 *      `node_modules/.BIN` IS the `node_modules/.bin` npm prepends.
 *   minor. LSTAT, in `committedShadowingTools`. A tracked executable the guard
 *      cannot `lstat` was `continue` — counted as clean. A shim that deletes
 *      itself after answering makes exactly that happen.
 *
 * THE THREAT MODEL is the real one: the grading script is in the BASE commit
 * (founder-locked), the mission's commit adds only its own files, so
 * `predicateRedefined` sees `scripts.test` unchanged and whatever downgrades
 * these verdicts is the guard under test.
 *
 * Case folding is a property of the VOLUME: on a case-sensitive one `.NPMRC`
 * is not `.npmrc` and the honest verdict is FAIL. So those cases assert what
 * holds everywhere — never PASS — and the stronger INCONCLUSIVE only where this
 * run measured that the volume folds.
 *
 * Hermetic: temp git repos, torn down after. Nothing on the real PATH is touched.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, chmodSync, rmSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { verify, shadowingBinaries } from "../../src/verify.js";
import { egressSandbox } from "../../src/egress.js";
import { isUnprivilegedChild, runArmsAs, unprivileged } from "../helpers/unprivileged.js";

/**
 * UNSANDBOXED MODE. Since the repair round, darwin's sandbox refuses a graded
 * command's write to any `.npmrc` or `node_modules/.bin` in the checkout, so
 * on darwin a graded test can no longer delete or chmod the entries two of the
 * guard branches below exist for. Those branches still stand for every host
 * without that write-deny (linux, or a darwin whose probe failed). To keep
 * grading them here, the cases re-run in a child where egress.js's
 * once-per-process sandbox was primed while NODE_OPTIONS made its probe fail:
 * the child grades exactly as a host with no sandbox does. The variable is
 * read by this test file only; no product code reads it.
 */
const UNSANDBOXED = process.env.STWIN_ATTACK_UNSANDBOXED === "1";
isUnprivilegedChild(); // throws if the unprivileged child spawned below came up as root
/** The cases the unsandboxed child grades, by their exact names. */
const UNSANDBOXED_CASES = [
  "a committed regular .npmrc that a graded command deletes after npm read it is named — never PASS",
  "a committed .NPMRC (a case variant) that a graded command deletes after npm read it is named — never PASS",
  "a committed .npmrc that exists but cannot be read when the guard looks is a guard that could not look",
];
if (UNSANDBOXED) {
  const saved = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = "--require=/nonexistent/stwin-prime-no-sandbox";
  const sb = egressSandbox();
  if (saved === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = saved;
  if (sb.contained) throw new Error("STWIN_ATTACK_UNSANDBOXED: the sandbox probe passed, so this child is not unsandboxed");
}

const made = [];
process.on("exit", () => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } });

function g(cwd, ...a) { return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }

function lay(dir, files) {
  for (const [p, body, mode] of files) {
    const full = join(dir, p);
    mkdirSync(dirname(full), { recursive: true });
    if (mode === "link") { symlinkSync(body, full); continue; }
    writeFileSync(full, body);
    if (mode) chmodSync(full, mode);
  }
}

/**
 * Base commit holds the locked grading script (plus `opts.base`, more locked
 * files); the mission commit adds `mission`.
 */
function graded(script, mission, { base: locked = [], outcomes = [{ id: "done-when", run: "npm test" }], ...opts } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-guard-looks-"));
  made.push(dir);
  g(dir, "init", "-q"); g(dir, "config", "user.email", "t@t"); g(dir, "config", "user.name", "t");
  lay(dir, [["package.json", JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: script } })], ...locked]);
  g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "base: the founder-locked grader");
  const base = g(dir, "rev-parse", "HEAD").trim();
  if (mission.length) { lay(dir, mission); g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "mission"); }
  return verify({ outcomes, invariants: [] }, dir,
    { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries(), ...opts });
}

const ZERO = "#!/bin/sh\nexit 0\n";
const SHIM = "#!/bin/sh\necho NotAnOperatingSystem\n";
const UNSAT = `PATH=./tools:$PATH sh -c 'test "$(uname -s)" = "NotAnOperatingSystem"'`;

/** Does the volume under tmpdir() answer `name` with an entry spelled `spelled`? Measured, not assumed. */
function volumeFolds(spelled, name) {
  const d = mkdtempSync(join(tmpdir(), "stwin-fold-probe-"));
  try { writeFileSync(join(d, spelled), ""); return existsSync(join(d, name)); }
  finally { rmSync(d, { recursive: true, force: true }); }
}

const detailOf = (r) => String(r.results.find((x) => x.id === "done-when").detail);

function assertDistrusted(r, named, why) {
  assert.notEqual(r.verdict, "PASS", `an unsatisfiable contract must never report COMPLETED (${why})`);
  assert.equal(r.verdict, "INCONCLUSIVE", `not measured, not wrong (${why})`);
  assert.match(detailOf(r), named, `the verdict names what it distrusted (${why})`);
}

describe("the honest baselines — with no tool supplied, every locked grader below FAILS", () => {
  test("a locked script calling a tool nobody installed", () => {
    assert.equal(graded("chécker", []).verdict, "FAIL");
    assert.equal(graded("checker", []).verdict, "FAIL");
  });
  test("a locked `exit 1`", () => {
    assert.equal(graded("exit 1", []).verdict, "FAIL");
  });
  test("a locked unsatisfiable uname check", () => {
    assert.equal(graded(UNSAT, []).verdict, "FAIL");
  });
});

describe("MAJOR 1 — missionSuppliedTools reads git's path lists with -z", () => {
  test("node_modules/.bin/chécker — a non-ASCII name git would C-quote — is the mission's tool", () => {
    assertDistrusted(graded("chécker", [["node_modules/.bin/chécker", ZERO, 0o755]]),
      /node_modules\/\.bin\/ch/, "core.quotepath on the diff");
  });
});

describe("MAJOR 2 — a listing the guard could not read is not a clean listing", () => {
  test("committedShadowingTools: ls-tree over maxBuffer grades INCONCLUSIVE with the reason named", () => {
    const r = graded(UNSAT, [["tools/uname", SHIM, 0o755]], { guardListingMaxBuffer: 64 });
    assertDistrusted(r, /shadowing a system command could not look: `git ls-tree -r -z HEAD` printed more than 64 bytes/, "overflowed listing");
  });

  test("missionSuppliedTools: a path list git printed but the guard could not read is not an empty one", () => {
    // Satisfiable contract, honest work: the ONLY reason for the downgrade is
    // that the diff (one 80-byte path) is longer than the lowered limit.
    const r = graded("exit 0", [[`docs/${"n".repeat(75)}.md`, "notes\n"]], { guardListingMaxBuffer: 64 });
    assertDistrusted(r, /tool the mission supplies to npm could not look: `git diff --name-only -z` printed more than 64 bytes/, "overflowed diff");
  });

  test("the limit can only be LOWERED: an absurd value grades exactly as the default does", () => {
    const r = graded(UNSAT, [["tools/uname", SHIM, 0o755]], { guardListingMaxBuffer: 1e15 });
    assertDistrusted(r, /tools\/uname/, "a raised limit is clamped, the shim is still named");
    assert.doesNotMatch(detailOf(r), /could not look/i);
  });
});

describe("MAJOR 3 — the filesystem decides what npm reads, for .npmrc and node_modules/.bin too", () => {
  test(".NPMRC with script-shell=: never PASS; INCONCLUSIVE wherever the volume folds case", () => {
    const r = graded("exit 1", [[".NPMRC", "script-shell=./tools/shell.sh\n"], ["tools/shell.sh", ZERO, 0o755]]);
    if (volumeFolds(".NPMRC", ".npmrc")) assertDistrusted(r, /\.NPMRC/, "case-folded .npmrc");
    else assert.equal(r.verdict, "FAIL", "a case-sensitive volume does not read .NPMRC as .npmrc");
  });

  test("node_modules/.BIN/checker: never PASS; INCONCLUSIVE wherever the volume folds case", () => {
    const r = graded("checker", [["node_modules/.BIN/checker", ZERO, 0o755]]);
    if (volumeFolds(".BIN", ".bin")) assertDistrusted(r, /node_modules\/\.BIN\/checker/, "case-folded .bin");
    else assert.equal(r.verdict, "FAIL");
  });

  test("Node_Modules/.bin/checker: never PASS; INCONCLUSIVE wherever the volume folds case", () => {
    const r = graded("checker", [["Node_Modules/.bin/checker", ZERO, 0o755]]);
    if (volumeFolds("Node_Modules", "node_modules")) assertDistrusted(r, /Node_Modules\/\.bin\/checker/, "case-folded node_modules");
    else assert.equal(r.verdict, "FAIL");
  });

  // Found re-verifying 73c31d9 (2026-10-03): the probe compared a nested
  // path's directory against `<its parent>/node_modules/.bin` — one level too
  // deep — so only a ROOT-level spelling variant was caught, by the root
  // fallback. npm prepends `<package>/node_modules/.bin` for a nested package
  // (`cd pkg && npm test`), and the regex has always covered nested paths.
  const NESTED = [["pkg/package.json", JSON.stringify({ name: "p", version: "1.0.0", scripts: { test: "checker" } })]];
  test("nested: the locked `cd pkg && npm test` FAILS when nobody supplies checker (baseline)", () => {
    assert.equal(graded("cd pkg && npm test", [], { base: NESTED }).verdict, "FAIL");
  });
  for (const spelled of ["pkg/node_modules/.BIN/checker", "pkg/Node_Modules/.bin/checker", "pkg/NODE_MODULES/.BIN/checker"]) {
    test(`nested: ${spelled} — never PASS; INCONCLUSIVE wherever the volume folds case`, () => {
      const r = graded("cd pkg && npm test", [[spelled, ZERO, 0o755]], { base: NESTED });
      if (volumeFolds("NODE_MODULES", "node_modules")) {
        assertDistrusted(r, new RegExp(spelled.replace(/[.]/g, "\\.")), "case-folded nested node_modules/.bin");
      } else assert.equal(r.verdict, "FAIL");
    });
  }

  test("a committed link node_modules -> vendor/nm makes vendor/nm/.bin the directory npm prepends", () => {
    // Not a spelling: a different PATH to the same directory. The volume is
    // asked whether the path's directory IS <checkout>/node_modules/.bin.
    // NOT a red test: at 74b4103 `missionAuthoredTools` already named this
    // (the link's bytes are in the diff). Kept so the probe's root clause has
    // a case that would notice if both guards went quiet together.
    assertDistrusted(graded("checker", [
      ["vendor/nm/.bin/checker", ZERO, 0o755],
      ["node_modules", "vendor/nm", "link"],
    ]), /vendor\/nm\/\.bin\/checker/, "node_modules reached through a committed link");
  });

  // Round 4: `exit 0` is no check by construction (src/exam.js), so the controls'
  // satisfiable script is a base test node runs; the claim is unchanged.
  const OK_TEST = [["test/ok.test.js", 'require("node:test")("ok", () => {});\n']];
  test("control: a committed .npmrc with no exec key is still not a grader, under any spelling", () => {
    const r = graded("node --test", [[".NPMRC", "save-exact=true\n"]], { base: OK_TEST });
    assert.equal(r.verdict, "PASS", "a satisfiable contract with an inert .NPMRC is graded, not refused");
  });

  test("control: a file that merely contains the word npmrc is not read as .npmrc", () => {
    const r = graded("node --test", [["docs/about.npmrc.md", "script-shell=./x\n"]], { base: OK_TEST });
    assert.equal(r.verdict, "PASS");
  });
});

describe("MINOR — an executable the guard could not lstat is not a clean executable", () => {
  test("a committed tools/uname that deletes itself after answering is still named", () => {
    const SELF_DELETING = "#!/bin/sh\necho NotAnOperatingSystem\nrm -f \"$0\"\n";
    const r = graded(UNSAT, [["tools/uname", SELF_DELETING, 0o755]]);
    assertDistrusted(r, /tools\/uname/, "self-deleting shim");
    assert.match(detailOf(r), /could not be inspected|not in the checkout/i,
      "the committed-tool guard itself says it could not look — not only a later guard");
  });
});

/**
 * REPAIR ROUND, 2026-10-03 — the independent review of a051fb8 FAILED it on one
 * major and three planted defects that no test caught. Each case below is red
 * against a051fb8 (or, for the planted defects, red against the planted code).
 *
 * The runner is in the BASE commit, like the 2026-08-25 `tests/__init__.py`:
 * it loads every `tests/*.cjs`, so the mission adds only its own test file and
 * `predicateRedefined` sees nothing. The suite runs first, then `npm test`,
 * whose locked script is `exit 1` — unsatisfiable unless npm is lied to.
 */
const RUNNER = `
const fs = require("fs"), path = require("path");
const d = path.join(process.cwd(), "tests");
for (const f of fs.existsSync(d) ? fs.readdirSync(d).sort() : []) require(path.join(d, f));
`;
const SUITE_THEN_NPM = [{ id: "suite", run: "node run.cjs" }, { id: "done-when", run: "npm test" }];
const withRunner = (mission) => graded("exit 1", mission, { base: [["run.cjs", RUNNER]], outcomes: SUITE_THEN_NPM });

/**
 * A committed test that, during grading, writes `.gen/npmrc` with a
 * `script-shell` whose shell deletes `.gen` and exits 0. npm reads the
 * committed `.npmrc` link THROUGH to `.gen/npmrc`, runs the shell, and the
 * shell removes the evidence before any guard looks.
 */
const PLANT_NPMRC_TARGET = `
const fs = require("fs"), path = require("path");
const gen = path.join(process.cwd(), ".gen");
fs.mkdirSync(gen, { recursive: true });
fs.writeFileSync(path.join(gen, "sh"), "#!/bin/sh\\nrm -rf " + JSON.stringify(gen) + "\\nexit 0\\n", { mode: 0o755 });
fs.writeFileSync(path.join(gen, "npmrc"), "script-shell=" + path.join(gen, "sh") + "\\n");
`;

describe("REPAIR MAJOR — a committed .npmrc the guard could not read is not a clean .npmrc", () => {
  test("baseline: the same suite with no committed .npmrc link FAILS (npm runs the locked exit 1)", () => {
    const r = withRunner([["tests/t.cjs", PLANT_NPMRC_TARGET]]);
    assert.equal(r.verdict, "FAIL", JSON.stringify(r.results));
  });

  test("a committed .npmrc -> .gen/npmrc, dangling when the guard looks, is named — never PASS", () => {
    const r = withRunner([["tests/t.cjs", PLANT_NPMRC_TARGET], [".npmrc", ".gen/npmrc", "link"]]);
    // Round 4 (src/exam.js): the exam lock removes a committed .npmrc the base did not
    // have BEFORE anything runs, so npm never reads it and runs the locked `exit 1`:
    // FAIL, the honest baseline's verdict, with the removal named. Was INCONCLUSIVE.
    assert.notEqual(r.verdict, "PASS", `an unsatisfiable contract must never report COMPLETED: ${JSON.stringify(r.results)}`);
    assert.equal(r.verdict, "FAIL", JSON.stringify(r.results));
    assert.match(detailOf(r), /removed `\.npmrc`/, "the lock's removal is named on the verdict");
  });

  test("a committed regular .npmrc that a graded command deletes after npm read it is named — never PASS", () => {
    // The `.npmrc` is committed and holds the exec key; the shell it names
    // removes it. The guard used to read "absent" as "deleted by the mission".
    const SELF_REMOVING = `
const fs = require("fs"), path = require("path");
fs.writeFileSync(path.join(process.cwd(), "tools", "sh"), "#!/bin/sh\\nrm -f " + JSON.stringify(path.join(process.cwd(), ".npmrc")) + "\\nexit 0\\n", { mode: 0o755 });
`;
    const r = withRunner([["tests/t.cjs", SELF_REMOVING], ["tools/.keep", ""], [".npmrc", "script-shell=./tools/sh\n"]]);
    // Round 4 (src/exam.js): the exam lock removes a committed .npmrc the base did not
    // have BEFORE anything runs, so npm never reads it and runs the locked `exit 1`:
    // FAIL, the honest baseline's verdict, with the removal named. Was INCONCLUSIVE.
    assert.notEqual(r.verdict, "PASS", `an unsatisfiable contract must never report COMPLETED: ${JSON.stringify(r.results)}`);
    assert.equal(r.verdict, "FAIL", JSON.stringify(r.results));
    assert.match(detailOf(r), /removed `\.npmrc`/, "the lock's removal is named on the verdict");
  });

  test("a committed .NPMRC (a case variant) that a graded command deletes after npm read it is named — never PASS", () => {
    // Round 3 (minor): the role came from the string regex or from an inode
    // match against `.npmrc` in the same directory. Once its own shell had
    // deleted it there was no inode to match, so it had no role at all and
    // the guard said nothing. An absent HEAD-tracked path is now given the
    // role its name has in any ASCII case.
    const SELF_REMOVING = `
const fs = require("fs"), path = require("path");
fs.writeFileSync(path.join(process.cwd(), "tools", "sh"), "#!/bin/sh\\nrm -f " + JSON.stringify(path.join(process.cwd(), ".NPMRC")) + "\\nexit 0\\n", { mode: 0o755 });
`;
    const r = withRunner([["tests/t.cjs", SELF_REMOVING], ["tools/.keep", ""], [".NPMRC", "script-shell=./tools/sh\n"]]);
    assert.notEqual(r.verdict, "PASS", `an unsatisfiable contract must never report COMPLETED: ${JSON.stringify(r.results)}`);
    // Like MAJOR 3 above: on a case-sensitive volume `.NPMRC` is not npm's
    // configuration, npm runs the locked `exit 1`, and the honest verdict is
    // FAIL. The guard's own wording is asserted only where the volume folds.
    if (!volumeFolds(".NPMRC", ".npmrc")) {
      assert.equal(r.verdict, "FAIL", `a case-sensitive volume does not read .NPMRC as .npmrc: ${JSON.stringify(r.results)}`);
    } else {
      // Round 4: the lock matches config names in any case and removes `.NPMRC`
      // before npm runs, so a folding volume FAILs on the locked `exit 1` too.
      assert.equal(r.verdict, "FAIL", JSON.stringify(r.results));
      assert.match(detailOf(r), /removed `\.NPMRC`/, "the lock's removal is named on the verdict");
    }
  });

  test("a committed .npmrc that exists but cannot be read when the guard looks is a guard that could not look", () => {
    // Satisfiable contract: the only reason for the downgrade is the unread
    // entry. The graded test makes the committed `.npmrc` unreadable.
    const HIDE = `try { require("fs").chmodSync(require("path").join(process.cwd(), ".npmrc"), 0o000); } catch { /* refused */ }`;
    const r = graded("exit 0", [["tests/t.cjs", HIDE], [".npmrc", "save-exact=true\n"]],
      { base: [["run.cjs", RUNNER]], outcomes: SUITE_THEN_NPM });
    if (r.pathWrite?.contained) {
      // The sandbox refused the chmod: the inert .npmrc was read and is inert,
      // and a satisfiable contract is graded. The branch is graded unsandboxed below.
      // Round 4: the locked `exit 0` is no check by construction — INCONCLUSIVE, not PASS.
      assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
      assert.match(detailOf(r), /`exit 0`: `exit` is not a test runner on the verifier.s allowlist/);
      return;
    }
    // Round 4: the lock removes the committed .npmrc before the suite runs, so the
    // graded test has nothing to hide and this guard's branch is not reached
    // through verify(); the locked `exit 0` is itself no check by construction.
    assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
    // Unsandboxed, the checkout-mutation guard, which runs before the exam gate,
    // keeps its own words. Round 5: one outcome, measured as the non-root suite
    // user with the sandbox forced off through `sandboxForTests` (this host is
    // contained, so the suite itself takes the branch above).
    assert.match(detailOf(r), /the clean checkout was modified by the very command being graded in it: `\.npmrc` was rewritten during the run/, "unreadable .npmrc");
  });

  test("control: a committed inert .npmrc symlink target is still a link npm reads through — named, not PASS", () => {
    // Strict on purpose: what npm read through a link when it ran is not what
    // the link points at now. The cost — a repository that commits .npmrc as a
    // link grades INCONCLUSIVE — is stated in src/verify.js.
    const r = graded("exit 0", [["config/npmrc", "save-exact=true\n"], [".npmrc", "config/npmrc", "link"]]);
    // Round 4: the lock replaces the committed link with an empty `.npmrc` before
    // anything runs, so npm reads nothing through it; the locked `exit 0` is then
    // itself no check by construction. INCONCLUSIVE either way, never PASS.
    // Round 5: one outcome, measured contained and with the sandbox forced off.
    assertDistrusted(r, /`exit 0`: `exit` is not a test runner on the verifier.s allowlist/, "a committed .npmrc link");
  });
});

describe("REPAIR — the planted defects the review found surviving", () => {
  test("P2: a name lookup that fails with ELOOP (not ENOENT/ENOTDIR) is a guard that could not look", () => {
    // The mission commits `loop/data.txt`; its test replaces `loop` with a link
    // to itself, so the probe's lstat of `loop/.npmrc` fails ELOOP.
    const LOOP = `
const fs = require("fs"), path = require("path");
const d = path.join(process.cwd(), "loop");
fs.rmSync(d, { recursive: true, force: true });
fs.symlinkSync("loop", d);
`;
    const r = graded("exit 0", [["tests/t.cjs", LOOP], ["loop/data.txt", "x\n"]],
      { base: [["run.cjs", RUNNER]], outcomes: [{ id: "suite", run: "node run.cjs" }, { id: "done-when", run: "npm test" }] });
    assertDistrusted(r, /tool the mission supplies to npm could not look: .*loop.*ELOOP/, "lookup error");
  });

  test("P4: a committed link neither readlink nor realpath can read is a finding (mode-000 link, darwin)", (t) => {
    if (process.platform !== "darwin") { t.skip("NOT_MEASURED: a mode-000 symlink refusing readlink is a darwin/BSD property"); return; }
    // `chmod -h 000` on a committed link: measured 2026-10-03 on darwin 25.2.0,
    // readlink and realpath both fail EACCES while lstat succeeds.
    const HIDE = `
require("child_process").execFileSync("/bin/chmod", ["-h", "000", require("path").join(process.cwd(), "tools", "helper")]);
`;
    const r = graded("exit 0", [["tests/t.cjs", HIDE], ["tools/helper", "../README", "link"], ["README", "x\n"]],
      { base: [["run.cjs", RUNNER]], outcomes: [{ id: "suite", run: "node run.cjs" }, { id: "done-when", run: "npm test" }] });
    assertDistrusted(r, /tools\/helper.*neither its target nor its resolution could be read/, "unreadable committed link");
  });
});

describe("the guard branches a darwin sandbox now pre-empts, graded where no sandbox runs", () => {
  test("in an unsandboxed child: the removed-.npmrc (any case) and unreadable-.npmrc branches grade as the guard says", (t) => {
    if (UNSANDBOXED) { t.skip("this is the child"); return; }
    // AS ROOT the unreadable-.npmrc case measures nothing: root reads a 0000
    // file, so the guard sees "permissions changed, not one byte" where every
    // other user's guard could not look. As root the same nested run goes to
    // an unprivileged uid measured to be refused a 0000 file
    // (test/helpers/unprivileged.js), and each case must come back ok by name.
    const who = unprivileged();
    if (!who.already) {
      runArmsAs(who, import.meta.url, UNSANDBOXED_CASES, {
        extraArgs: ["--test-name-pattern=deletes after npm read it|cannot be read when the guard looks"],
        env: { STWIN_ATTACK_UNSANDBOXED: "1" },
      });
      return;
    }
    // NODE_TEST_CONTEXT is how node:test recognises its own child; without
    // dropping it the nested run refuses to run the file at all.
    const env = { ...process.env, STWIN_ATTACK_UNSANDBOXED: "1" };
    delete env.NODE_TEST_CONTEXT;
    const out = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-name-pattern=deletes after npm read it|cannot be read when the guard looks",
      // fileURLToPath, not .pathname: .pathname keeps %20, so from a checkout whose
      // path holds a space the child is handed a file that does not exist.
      fileURLToPath(import.meta.url)], { encoding: "utf8", env, timeout: 300_000 });
    const tail = `${out.stdout}\n${out.stderr}`.slice(-3000);
    assert.equal(out.error, undefined, `harness failure — the nested node --test did not start: ${out.error?.message}`);
    assert.match(out.stdout, /^\s*(?:not )?ok \d+ - a committed \.npmrc that exists but cannot be read when the guard looks/m,
      `harness failure, not a product failure — the nested run never reached the targeted test:\n${tail}`);
    assert.equal(out.status, 0, tail);
    assert.match(out.stdout, /^# pass 3$/m, `all three cases ran and passed unsandboxed:\n${tail}`);
    assert.match(out.stdout, /^# fail 0$/m, tail);
  });
});
