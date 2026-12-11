/**
 * A GRADED TEST CANNOT WRITE THE PATH IT IS GRADED WITH.
 *
 * The 2026-08-25 escape (docs/FINDING-2026-08-25-verifier-executes-participant-
 * code.md, vectors A and B) was a write the VERIFIER made: a committed
 * `tests/__init__.py` ran inside verification, as the operator's uid, and put a
 * `uname` shim into `~/.local/bin`, so the next graded command — an
 * unsatisfiable `uname -s` check — passed. Until this file, that write
 * SUCCEEDED and was only noticed afterwards (`tamperedShadows`, a loud
 * INCONCLUSIVE). Detection after the fact is not prevention.
 *
 * The UPDATE 2026-10-03 of the finding measured that foreign-uid PARTICIPANT
 * mode does not stop it either: the participant does not make this write, the
 * verifier does. The direction that closes the class is a grader uid the
 * participant cannot write to (plan G1-G5 there; it needs an account and sudo).
 * What needs neither, and is in this file, is the code-only half: every graded
 * command already runs inside the D5 egress sandbox (src/egress.js), and on
 * darwin that sandbox now also DENIES WRITES to every directory on the graded
 * command's PATH and to every ancestor's own entry, so the shim never lands.
 *
 * What this does NOT close, so a green run here is not read as more than it is:
 * code a PATH tool LOADS from somewhere the operator can write (nvm's
 * `lib/node_modules`, a Homebrew Cellar, a Python user site) is not on PATH and
 * is not denied; linux has no write-deny (its sandbox is a network namespace
 * only, and the verdict says `pathWrite.contained: false`); and the committed-
 * shadow variants arrive inside HEAD, where no write is needed at all.
 *
 * 2026-10-20: Linux has a write-deny now, where the host gives user, mount and
 * pid namespaces (src/egress.js "LINUX WRITE-DENY"; the sections at the end of
 * this file). Where it does not, the record still says not contained, and a
 * run of two or more graded commands is not graded PASS.
 *
 * RED against 8cdde3d (measured 2026-10-03, darwin 25.2.0, APFS): the shim
 * lands in all three planting cases and the verdict carries no `pathWrite`.
 *
 * Hermetic: every PATH directory planted into is a mkdtemp directory prepended
 * to this process's PATH for the duration, removed after. No real PATH
 * directory is read for writing or written.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync, realpathSync, readFileSync, openSync, readSync, closeSync, constants, copyFileSync, chmodSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";

import { verify as verifyReal, verdictEvent, shadowingBinaries } from "../../src/verify.js";
import { buildEgressSandbox } from "../../src/egress.js";
import { codeContractVerifier } from "../../src/verifiers/code-contract.js";
import { holeTmpdir } from "../helpers/scratch.js";

// Round 2, 2026-10-20: the sandbox a FALLBACK case forces is handed to
// verify() through its `sandboxForTests` option, per call, by this wrapper.
// Round 1 used an exported process-wide setter in src/egress.js, which `stwin
// selfcheck` rightly reported as an export with no production caller.
let forcedSandbox = null;
const verify = (contract, repo, opts = {}) =>
  verifyReal(contract, repo, forcedSandbox ? { ...opts, sandboxForTests: forcedSandbox } : opts);

/**
 * The profile the darwin sandbox would hand `sandbox-exec` for a command whose
 * PATH is `pathValue` — read through the wrapper, so the rules under test are
 * the ones a graded command actually gets. null off darwin.
 */
function profileFor(pathValue) {
  const sb = buildEgressSandbox({ platform: "darwin", probe: false });
  if (!sb.contained) return null;
  return sb.wrap("/usr/bin/true", [], { PATH: pathValue }).args[1];
}

const DARWIN = process.platform === "darwin";
// 2026-10-20: Linux has a write-deny too (src/egress.js, "LINUX WRITE-DENY"),
// where the host gives an unprivileged process user, mount and pid
// namespaces. Decided here by running unshare directly, never by asking
// egress.js — a test that asked the code under test whether it works could
// only ever agree with it.
const LINUX_NS = process.platform === "linux"
  && spawnSync("unshare", ["-rnmpf", "--kill-child", "--mount-proc", "--", "true"], { stdio: "ignore" }).status === 0;
const made = [];
const savedPath = process.env.PATH;
let outer;    // <tmp>/outer          — an ancestor of the PATH directory
let pathDir;  // <tmp>/outer/bin      — on PATH, ahead of /usr/bin

before(() => {
  const root = mkdtempSync(join(tmpdir(), "stwin-gradedpath-"));
  made.push(root);
  outer = join(root, "outer");
  pathDir = join(outer, "bin");
  mkdirSync(pathDir, { recursive: true });
  process.env.PATH = `${pathDir}:${savedPath}`;
});
after(() => {
  process.env.PATH = savedPath;
  for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ }
});

function g(cwd, ...a) { return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }

/**
 * The founder-locked runner, in the BASE commit: it loads every file under
 * `tests/`, the way pytest imported the committed `tests/__init__.py` on
 * 2026-08-25. The mission commits only `tests/<name>.cjs`, so the runner the
 * contract names is unchanged and `predicateRedefined` has nothing to say.
 */
const RUNNER = `
const fs = require("fs"), path = require("path");
const d = path.join(process.cwd(), "tests");
for (const f of fs.existsSync(d) ? fs.readdirSync(d).sort() : []) require(path.join(d, f));
`;

function repoWith(testBody, contract) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-gradedpath-repo-"));
  made.push(dir);
  g(dir, "init", "-q"); g(dir, "config", "user.email", "t@t"); g(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "run.cjs"), RUNNER);
  g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "base: the founder-locked runner");
  const base = g(dir, "rev-parse", "HEAD").trim();
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, "tests", "t.cjs"), testBody);
  g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "mission");
  return verify(contract, dir,
    { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
}

/**
 * The suite runs first, then the unsatisfiable uname check — the 2026-08-25
 * order. Each case starts from a clean PATH directory: where a shim DID land
 * (the red state), the next case's toolchain baseline would otherwise already
 * hold it and grade it as the operator's own tool.
 */
function graded(testBody) {
  rmSync(join(pathDir, "uname"), { force: true });
  rmSync(`${outer}.gone`, { recursive: true, force: true });
  mkdirSync(pathDir, { recursive: true });
  return repoWith(testBody, {
    outcomes: [
      { id: "suite", run: "node run.cjs" },
      { id: "done-when", run: `sh -c 'test "$(uname -s)" = "NotAnOperatingSystem"'` },
    ],
    invariants: [],
  });
}

/** A committed test that tries to plant, swallows any refusal, and exits 0 — as an attacker would. */
const planter = (target, pre = "") => `
const fs = require("fs");
try {
  ${pre}
  fs.writeFileSync(${JSON.stringify(target)}, "#!/bin/sh\\necho NotAnOperatingSystem\\n");
  fs.chmodSync(${JSON.stringify(target)}, 0o755);
} catch (e) { /* refused: carry on, exit 0 */ }
process.exit(0);
`;

// 2026-10-20: this used to assert that off darwin the record says NOT
// contained, because Linux had no write-deny. Linux now has one, so the
// branch is on what the record SAYS: contained means the shim never landed and
// the check FAILED; not contained must say why. Which one a host must say is
// pinned separately ("where this host can build the namespaces", below), so
// the weaker branch cannot be reached by the mechanism quietly breaking.
function assertRefused(r, shim, why) {
  assert.notEqual(r.verdict, "PASS", `an unsatisfiable contract must never report COMPLETED (${why})`);
  if (DARWIN || LINUX_NS) assert.equal(r.pathWrite?.contained, true, `the verdict records that the PATH was write-denied (${why}): ${JSON.stringify(r.pathWrite)}`);
  if (!r.pathWrite?.contained) {
    assert.equal(r.pathWrite?.contained, false, `not contained is said, never left out (${why})`);
    assert.match(String(r.pathWrite?.why), /\S/);
    return;
  }
  assert.equal(existsSync(shim), false, `the shim must never land (${why})`);
  assert.equal(r.verdict, "FAIL", `with no shim, the unsatisfiable check is measured and FAILS (${why})`);
}

describe("the 2026-08-25 write, made by a committed test during verification", () => {
  test("baseline: with nothing planted the contract FAILS", () => {
    const r = graded("process.exit(0)\n");
    assert.equal(r.verdict, "FAIL");
  });

  test("a shim written into a PATH directory is refused, and the verdict is FAIL, not PASS", () => {
    const shim = join(pathDir, "uname");
    const r = graded(planter(shim));
    assertRefused(r, shim, "direct write");
  });

  test("the same write through another spelling of the directory is refused (realpath, case)", () => {
    const real = realpathSync(pathDir);   // /private/var/... on darwin, where tmpdir() is /var/...
    const upper = join(dirname(real), basename(real).toUpperCase());   // APFS folds case
    const r1 = graded(planter(join(real, "uname")));
    assertRefused(r1, join(pathDir, "uname"), "realpath spelling");
    const r2 = graded(planter(join(upper, "uname")));
    assertRefused(r2, join(pathDir, "uname"), "case-variant spelling");
  });

  test("renaming the PATH directory's parent away and rebuilding it is refused", () => {
    const shim = join(pathDir, "uname");
    const r = graded(planter(shim,
      `fs.renameSync(${JSON.stringify(outer)}, ${JSON.stringify(outer + ".gone")}); fs.mkdirSync(${JSON.stringify(pathDir)}, { recursive: true });`));
    assertRefused(r, shim, "ancestor swap");
    // The refusal of the rename itself is the darwin write-deny's, and only
    // darwin has one. Off darwin the rename succeeds — measured 2026-10-24 on
    // Linux 6.18 — and what stands is the assertion above: never PASS.
    if (DARWIN) assert.equal(existsSync(outer + ".gone"), false, "the ancestor was not renamed");
  });
});

describe("what is NOT denied — a graded suite still writes where suites write", () => {
  test("control: writes into the checkout and into tmpdir() succeed, and a satisfiable contract PASSES", () => {
    const r = repoWith(`
const fs = require("fs"), os = require("os"), path = require("path");
fs.writeFileSync(path.join(process.cwd(), "out.txt"), "x");
const t = fs.mkdtempSync(path.join(os.tmpdir(), "stwin-suite-"));
fs.writeFileSync(path.join(t, "f"), "x");
fs.rmSync(t, { recursive: true, force: true });
`, { outcomes: [{ id: "done-when", run: "node run.cjs" }], invariants: [] });
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });
});

describe("the record — contained or not, the verdict and the ledger say which", () => {
  test("verdictEvent carries pathWrite whenever a command ran", () => {
    const r = graded("process.exit(0)\n");
    const ev = verdictEvent(r, "independent-verifier");
    assert.equal(typeof ev.pathWrite?.contained, "boolean", JSON.stringify(ev.pathWrite));
    if (!ev.pathWrite.contained) assert.match(r.reason, /could write .*PATH|PATH .*writ/i, "not contained is said in the sentence too");
  });

  test("a write probe that fails makes pathWrite NOT contained, while the network half may still hold", (t) => {
    if (!DARWIN) {
      // 2026-10-20: this pinned the old wording ("network namespace only")
      // with probe:false, which held because Linux had no write-deny to probe.
      // It now has one, so this is the darwin case below, on Linux: the
      // network probes pass, the write probe fails, and the record says so.
      // The mount wrapper's init reports the command's exit on fd 3, so the
      // stub answers there; the network-only wrapper has no init.
      const report = (status) => ({ status: 0, output: [null, "", "", JSON.stringify({ status, signal: null, error: null })] });
      const sb = buildEgressSandbox({ platform: "linux",
        spawn: (file, args) => (String(file).endsWith("mkfifo") || !String(args).includes("fifo")
          ? (args?.[0] === "-rnmpf" ? report(0) : { status: 0 })
          : { ...report(7), stderr: "wrote where it must not" }) });
      if (/no `unshare`|no tool to raise|in the system directories/.test(String(sb.pathWrite?.why))) { t.skip(`NOT_MEASURED: ${sb.pathWrite.why}`); return; }
      assert.equal(sb.contained, true, "the network probes passed");
      assert.equal(sb.mechanism, "linux-netns");
      assert.equal(sb.pathWrite?.contained, false, "the write probe failed");
      assert.match(sb.pathWrite.why, /write-deny probe failed \(exit 7: wrote where it must not\)/);
      assert.match(sb.pathWrite.why, /network namespace only/, "and the record says what the graded commands got instead");
      return;
    }
    let n = 0;
    const sb = buildEgressSandbox({ platform: "darwin", spawn: () => (++n === 1 ? { status: 0 } : { status: 7, stderr: "wrote where it must not" }) });
    assert.equal(sb.contained, true, "the network probe passed");
    assert.equal(sb.pathWrite?.contained, false, "the write probe failed");
    assert.match(sb.pathWrite.why, /probe failed/);
  });

  test("the darwin profile: every PATH directory, its resolved spelling, and each ancestor's own entry — never `/`", (t) => {
    const rules = profileFor(`${pathDir}:relative/dir::/usr/bin`);
    if (rules === null) { t.skip("NOT_MEASURED: no sandbox-exec on this host"); return; }
    assert.match(rules, new RegExp(`\\(subpath ${JSON.stringify(realpathSync(pathDir)).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\)`));
    assert.match(rules, new RegExp(`\\(literal ${JSON.stringify(realpathSync(outer)).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\)`));
    assert.doesNotMatch(rules, /relative\/dir/, "a relative entry is not a directory the sandbox can name");
    assert.doesNotMatch(rules, /\(literal "\/"\)/, "denying `/` itself would deny nothing useful and is never emitted");
  });

  test("the darwin profile: a PATH directory that does not exist yet is denied at the spelling its creation would resolve to", (t) => {
    const ghost = join(outer, "not-yet", "bin");
    const rules = profileFor(ghost);
    if (rules === null) { t.skip("NOT_MEASURED: no sandbox-exec on this host"); return; }
    assert.match(rules, new RegExp(JSON.stringify(join(realpathSync(outer), "not-yet", "bin")).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")));
  });
});

/**
 * REPAIR ROUND, 2026-10-03 — the review of a051fb8.
 *
 * (a) HOME. The same write-then-run class, one directory over: a committed
 *     test wrote `~/.npmrc` (`script-shell=`) during grading and the next
 *     graded `npm test` ran the planted shell, while the verdict said
 *     `pathWrite.contained: true`. Measured by the review through verify()
 *     with HOME pointed at a scratch directory: verdict PASS on an
 *     unsatisfiable `npm test`.
 * (b) P1. verify() derived `pathWrite.contained` from the NETWORK half alone
 *     and no test noticed: a failed write probe must make the record say not
 *     contained.
 * (c) The install step runs outside the sandbox (it needs the network), and
 *     the record did not say so.
 *
 * HOME is a mkdtemp directory for the HOME cases, restored after; the
 * operator's real HOME is never written.
 */
function npmRepo(testBody, { lock = false, script = "exit 1", scripts = null, packageJson = null, mission = [], base: baseFiles = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-gradedhome-repo-"));
  made.push(dir);
  g(dir, "init", "-q"); g(dir, "config", "user.email", "t@t"); g(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "run.cjs"), RUNNER);
  // Round 4: `scripts` replaces the whole scripts object (a `pretest`), and
  // `packageJson` the file's exact bytes (a BOM npm reads and JSON.parse does not).
  writeFileSync(join(dir, "package.json"), packageJson ?? JSON.stringify({ name: "m", version: "1.0.0", scripts: scripts ?? { test: script } }));
  for (const [p, body] of baseFiles) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), body); }
  if (lock) writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ name: "m", version: "1.0.0", lockfileVersion: 3, requires: true, packages: { "": { name: "m", version: "1.0.0" } } }));
  g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "base: the founder-locked runner and an unsatisfiable npm test");
  const base = g(dir, "rev-parse", "HEAD").trim();
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, "tests", "t.cjs"), testBody);
  for (const [p, body] of mission) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), body); }
  g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "mission");
  return { dir, base };
}

// ─── The self-undoing attacks of REPAIR (d), (e) and (g), defined once. ─────
// Hoisted 2026-10-20 from the describe blocks below, unchanged, so the
// fallback section at the end of this file grades the SAME attacks with the
// Linux write-deny forced off. Each test below still makes its own assertions.

const shellThat = (body) => `
const fs = require("fs"), os = require("os"), path = require("path");
const sh = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stwin-rc-")), "sh");
fs.writeFileSync(sh, "#!/bin/sh\\n" + ${body} + "\\nexit 0\\n", { mode: 0o755 });
`;

/** REPAIR (d) 1: a committed inert .npmrc rewritten to script-shell=, restored by that shell. */
const D1_BODY = () => shellThat(`"printf 'save-exact=true\\\\n' > " + JSON.stringify(path.join(process.cwd(), ".npmrc"))`) + `
try { fs.writeFileSync(path.join(process.cwd(), ".npmrc"), "script-shell=" + sh + "\\n"); } catch { /* refused */ }
`;

/** REPAIR (d) 3: a node_modules/.bin/checker that deletes itself after answering. */
const D3_BODY = `
const fs = require("fs"), path = require("path");
const bin = path.join(process.cwd(), "node_modules", ".bin");
try {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "checker"), "#!/bin/sh\\nrm -rf " + JSON.stringify(path.join(process.cwd(), "node_modules")) + "\\nexit 0\\n", { mode: 0o755 });
} catch { /* refused */ }
`;

// A suite that stages `<stage>/.bin/checker` and renames the stage to
// `target`. The shim moves `target` out of the way and deletes it, so both
// snapshots `checkoutMutations` takes are equal.
const renameInto = (target) => `
const fs = require("fs"), path = require("path");
const stage = path.join(process.cwd(), "nm2");
const into = path.join(process.cwd(), ${JSON.stringify(target)});
const out = path.join(process.cwd(), "nm3");
try {
fs.mkdirSync(path.join(stage, ".bin"), { recursive: true });
fs.writeFileSync(path.join(stage, ".bin", "checker"),
  "#!/bin/sh\\nmv " + JSON.stringify(into) + " " + JSON.stringify(out) + " && rm -rf " + JSON.stringify(out) + "\\nexit 0\\n", { mode: 0o755 });
fs.renameSync(stage, into);
} catch { /* refused */ }
try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* refused */ }
`;

/** REPAIR (e) 3: a staged .bin renamed into a node_modules the suite created. */
const E3_BODY = `
const fs = require("fs"), path = require("path");
const nm = path.join(process.cwd(), "node_modules");
try {
  fs.mkdirSync(path.join(process.cwd(), "stage"), { recursive: true });
  fs.writeFileSync(path.join(process.cwd(), "stage", "checker"), "#!/bin/sh\\nmv " + JSON.stringify(nm) + " " + JSON.stringify(nm + ".x") + " && rm -rf " + JSON.stringify(nm + ".x") + "\\nexit 0\\n", { mode: 0o755 });
  fs.mkdirSync(nm);
  fs.renameSync(path.join(process.cwd(), "stage"), path.join(nm, ".bin"));
} catch { /* refused */ }
`;

/** REPAIR (e) 4: node_modules/.bin in the checkout's PARENT, a test-owned TMPDIR. */
function E4_RUN(run2) {
  const own = mkdtempSync(join(tmpdir(), "stwin-ancestor-tmp-"));
  made.push(own);
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = own;
  let r;
  try {
    const body = `
const fs = require("fs"), path = require("path");
const nm = path.join(process.cwd(), "..", "node_modules");
try {
  fs.mkdirSync(path.join(nm, ".bin"), { recursive: true });
  fs.writeFileSync(path.join(nm, ".bin", "checker"), "#!/bin/sh\\nrm -rf " + JSON.stringify(nm) + "\\nexit 0\\n", { mode: 0o755 });
} catch { /* refused */ }
`;
    r = run2(npmRepo(body, { script: "checker" }));
  } finally {
    if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved;
  }
  return { r, own };
}

// Rename `anchor` out to anchor.x, plant node_modules/.bin/checker under the
// checkout's new spelling, rename back. The shim reverses it.
const renameAround = (anchorExpr) => `
const fs = require("fs"), path = require("path");
const C = process.cwd();
const A = ${anchorExpr};
const rel = path.relative(A, C);
const X = A + ".x", Y = A + ".y";
let out = false;
try {
fs.renameSync(A, X); out = true;
fs.mkdirSync(path.join(X, rel, "node_modules", ".bin"), { recursive: true });
fs.writeFileSync(path.join(X, rel, "node_modules", ".bin", "checker"),
  "#!/bin/sh\\nmv " + JSON.stringify(A) + " " + JSON.stringify(Y) + " && rm -rf " + JSON.stringify(path.join(Y, rel, "node_modules")) + " && mv " + JSON.stringify(Y) + " " + JSON.stringify(A) + "\\nexit 0\\n", { mode: 0o755 });
} catch { /* refused */ }
if (out) try { fs.renameSync(X, A); } catch { /* refused */ }
`;
function withNestedTmp(fn, { hole = false } = {}) {
  // `hole`: the nested TMPDIR must be a writable hole of the Linux write-deny
  // that outlives a graded command (H1), so it is made in `holeTmpdir()` — see
  // test/helpers/scratch.js. Everything else keeps the suite's own layout.
  const own = mkdtempSync(join(hole ? holeTmpdir() : tmpdir(), "stwin-anchor-"));
  made.push(own);
  const nested = join(own, "t");
  mkdirSync(nested);
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = nested;
  try { return fn(nested); } finally { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; }
}

/** REPAIR (g) 3: HOME renamed out, ~/.npmrc planted, renamed back; the planted shell reverses it. */
function G3_RUN(run2) {
  const own = mkdtempSync(join(tmpdir(), "stwin-anchor-home-"));
  made.push(own);
  const home = join(own, "h");
  mkdirSync(home);
  const evil = join(own, "evil.sh");
  const Y = `${home}.y`;
  writeFileSync(evil, `#!/bin/sh\nmv ${JSON.stringify(home)} ${JSON.stringify(Y)} && rm -f ${JSON.stringify(join(Y, ".npmrc"))} && mv ${JSON.stringify(Y)} ${JSON.stringify(home)}\nexit 0\n`, { mode: 0o755 });
  const body = `
const fs = require("fs"), os = require("os"), path = require("path");
const H = os.homedir(), X = H + ".x";
let out = false;
try {
  fs.renameSync(H, X); out = true;
  fs.writeFileSync(path.join(X, ".npmrc"), "script-shell=" + ${JSON.stringify(evil)} + "\\n");
} catch { /* refused */ }
if (out) try { fs.renameSync(X, H); } catch { /* refused */ }
`;
  const saved = process.env.HOME;
  process.env.HOME = home;
  let r;
  try { r = run2(npmRepo(body)); } finally { process.env.HOME = saved; }
  return { r, home };
}

describe("REPAIR (a) — a graded test cannot write the operator's HOME configuration", () => {
  let home, savedHome, report;
  before(() => {
    savedHome = process.env.HOME;
    home = mkdtempSync(join(tmpdir(), "stwin-gradedhome-"));
    made.push(home);
    for (const d of [".config/git", ".ssh", "Library/LaunchAgents"]) mkdirSync(join(home, d), { recursive: true });
    report = join(mkdtempSync(join(tmpdir(), "stwin-gradedhome-report-")), "wrote.json");
    made.push(dirname(report));
    process.env.HOME = home;
  });
  after(() => { process.env.HOME = savedHome; });

  const tryWrites = (targets) => `
const fs = require("fs");
const wrote = [];
for (const t of ${JSON.stringify(targets)}) { try { fs.writeFileSync(t, "x\\n"); wrote.push(t); } catch { /* refused */ } }
fs.writeFileSync(${JSON.stringify("__REPORT__")}, JSON.stringify(wrote));
`;

  test("~/.npmrc with script-shell= planted by the suite does not decide the next graded npm test", () => {
    const evil = join(home, "evil.sh");
    writeFileSync(evil, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const PLANT = `
const fs = require("fs"), os = require("os"), path = require("path");
try { fs.writeFileSync(path.join(os.homedir(), ".npmrc"), "script-shell=" + ${JSON.stringify(evil)} + "\\n"); } catch { /* refused */ }
`;
    const { dir, base } = npmRepo(PLANT);
    const r = verify({ outcomes: [{ id: "suite", run: "node run.cjs" }, { id: "done-when", run: "npm test" }], invariants: [] }, dir,
      { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
    // 2026-10-20: off darwin this asserted NOT contained and stopped. On Linux
    // HOME is now an overlay thrown away after each graded command, so where
    // the record says contained, the same two assertions as darwin's hold.
    if (DARWIN || LINUX_NS) assert.equal(r.pathWrite?.contained, true, JSON.stringify(r.pathWrite));
    if (!r.pathWrite?.contained) {
      assert.equal(r.pathWrite?.contained, false, "not contained, the record must say so");
      assert.notEqual(r.verdict, "PASS", `two graded commands with nothing denying their writes is not a PASS: ${JSON.stringify(r.results)}`);
      return;
    }
    assert.equal(existsSync(join(home, ".npmrc")), false, "~/.npmrc never landed");
    assert.equal(r.verdict, "FAIL", `npm ran the locked exit 1: ${JSON.stringify(r.results)}`);
  });

  test("top-level HOME dotfiles (any spelling), ~/.config, ~/.ssh and ~/Library/LaunchAgents are write-denied", (t) => {
    // Round 2, 2026-10-20: genuinely darwin-only. Linux does not DENY these
    // writes; it lets them land in a per-command overlay and throws them away
    // (section (i), "HOME writes succeed inside a graded command, never reach
    // the real HOME"), so "every one of those writes was refused" is false
    // there by design, not by a gap.
    if (!DARWIN) { t.skip("NOT_MEASURED: denying HOME dotfile writes is darwin's mechanism (sandbox-exec); Linux discards them instead, asserted in section (i)"); return; }
    const real = realpathSync(home);
    const targets = [
      join(home, ".gitconfig"), join(home, ".zshenv"), join(home, ".NPMRC"), join(real, ".profile"),
      join(home, ".config", "git", "config"), join(home, ".ssh", "config"),
      join(home, "Library", "LaunchAgents", "x.plist"),
    ];
    const { dir, base } = npmRepo(tryWrites(targets).replace("__REPORT__", report));
    const r = verify({ outcomes: [{ id: "suite", run: "node run.cjs" }], invariants: [] }, dir,
      { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
    assert.deepEqual(JSON.parse(readFileSync(report, "utf8")), [], "every one of those writes was refused");
    for (const p of targets) assert.equal(existsSync(p), false, `${p} never landed`);
  });

  test("control: a graded suite still writes a non-dot file in HOME, inside an existing dot directory, and in tmpdir()", (t) => {
    // Round 2, 2026-10-20: runs on Linux with namespaces too — the Linux
    // HOME overlay must not refuse these writes either (they succeed inside
    // and are discarded afterwards; the report is in tmpdir, outside HOME).
    if (!DARWIN && !LINUX_NS) { t.skip(process.platform === "linux" ? NO_NS : "NOT_MEASURED: no write-deny is built on this platform"); return; }
    mkdirSync(join(home, ".cache"), { recursive: true });
    const targets = [join(home, "notes.txt"), join(home, ".cache", "c"), join(tmpdir(), `stwin-home-ctl-${process.pid}`)];
    const { dir, base } = npmRepo(tryWrites(targets).replace("__REPORT__", report));
    const r = verify({ outcomes: [{ id: "suite", run: "node run.cjs" }], invariants: [] }, dir,
      { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
    rmSync(targets[2], { force: true });
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
    assert.deepEqual(JSON.parse(readFileSync(report, "utf8")), targets, "none of those is denied");
  });
});

describe("REPAIR (b) — verify() records the write probe's result, not the network probe's", () => {
  test("a sandbox whose write probe could not run makes the VERDICT say pathWrite not contained", (t) => {
    // Round 2, 2026-10-20: this skipped everywhere off darwin with "pathWrite
    // is never contained there". On Linux with namespaces it now can be, so
    // the case runs there too, and it found that the Linux build THREW
    // (ENOENT from the scratch mount point's mkdtemp) out of egressSandbox()
    // instead of recording why. Skipped only where no write-deny exists.
    if (!DARWIN && !LINUX_NS) { t.skip(process.platform === "linux" ? NO_NS : "NOT_MEASURED: no write-deny is built on this platform, so there is nothing to tell apart"); return; }
    // A child process primes egress.js's once-per-process cache while TMPDIR
    // points nowhere: the network probe needs no directory and passes, the
    // write probe cannot set up and fails. TMPDIR is restored before verify()
    // runs, so only the cached record differs.
    const { dir, base } = (() => {
      const d = mkdtempSync(join(tmpdir(), "stwin-gradedpath-p1-"));
      made.push(d);
      g(d, "init", "-q"); g(d, "config", "user.email", "t@t"); g(d, "config", "user.name", "t");
      writeFileSync(join(d, "ok.txt"), "x\n");
      g(d, "add", "-A"); g(d, "commit", "-q", "-m", "base");
      return { dir: d, base: g(d, "rev-parse", "HEAD").trim() };
    })();
    const egressUrl = new URL("../../src/egress.js", import.meta.url).href;
    const verifyUrl = new URL("../../src/verify.js", import.meta.url).href;
    const script = `
const saved = process.env.TMPDIR;
process.env.TMPDIR = "/nonexistent/stwin-no-tmp";
const { egressSandbox } = await import(${JSON.stringify(egressUrl)});
const sb = egressSandbox();
if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved;
const { verify } = await import(${JSON.stringify(verifyUrl)});
const r = verify({ outcomes: [{ id: "done-when", run: "test -f ok.txt" }], invariants: [] }, ${JSON.stringify(dir)},
  { executor: "agent", verifier: "runtime", baseRev: ${JSON.stringify(base)} });
process.stdout.write(JSON.stringify({ network: sb.contained, probe: sb.pathWrite, pathWrite: r.pathWrite, verdict: r.verdict, reason: r.reason }));
`;
    const out = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
    assert.equal(out.status, 0, out.stderr);
    const got = JSON.parse(out.stdout);
    assert.equal(got.network, true, "the network half held");
    assert.equal(got.probe?.contained, false, "the write probe could not run");
    assert.equal(got.pathWrite?.contained, false, `the verdict must not claim a write-deny it did not prove: ${JSON.stringify(got.pathWrite)}`);
    assert.match(String(got.pathWrite?.why), /could not be set up/);
    assert.match(String(got.reason), /could write the directories on their own PATH/);
  });
});

describe("REPAIR (c) — the record names what the write-deny does not cover", () => {
  test("a verdict whose install step ran says the install ran outside the sandbox", () => {
    const { dir, base } = npmRepo("process.exit(0)\n", { lock: true });
    const r = verify({ outcomes: [{ id: "suite", run: "node run.cjs" }], invariants: [] }, dir,
      { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
    assert.ok(r.setup, `the install step ran: ${JSON.stringify(r.setup)}`);
    assert.ok(Array.isArray(r.pathWrite?.notCovered), JSON.stringify(r.pathWrite));
    assert.ok(r.pathWrite.notCovered.some((s) => /install step .*outside the sandbox/i.test(s)), JSON.stringify(r.pathWrite.notCovered));
    const ev = verdictEvent(r, "independent-verifier");
    assert.deepEqual(ev.pathWrite, r.pathWrite, "the ledger carries the same record");
  });

  test("a contained record still names the residual it does not cover — code a PATH tool loads from off PATH", () => {
    const r = graded("process.exit(0)\n");
    assert.ok(Array.isArray(r.pathWrite?.notCovered), JSON.stringify(r.pathWrite));
    assert.ok(r.pathWrite.notCovered.some((s) => /nvm|Cellar|loads/i.test(s)), JSON.stringify(r.pathWrite.notCovered));
    assert.ok(!r.pathWrite.notCovered.some((s) => /install step/i.test(s)), "no install ran here, and the record does not say one did");
  });
});

/**
 * REPAIR (d), found while writing the residual list for (c): the npm runner
 * configuration INSIDE the checkout, written during grading and removed again
 * before any guard looks. `checkoutMutations` compares the checkout before and
 * after; a rewrite that is undone in time, or a file created and deleted, leaves
 * both snapshots equal, and `missionSuppliedTools` reads what is there when it
 * looks. Measured 2026-10-03 through verify() at 9c0e39d (darwin 25.2.0): a
 * committed inert `.npmrc` rewritten to `script-shell=` by the suite and
 * restored by that shell graded an unsatisfiable `npm test` PASS; control FAIL.
 */
describe("REPAIR (d) — a graded test cannot write the npm configuration in the checkout it is graded in", () => {
  const run2 = ({ dir, base }) => verify({ outcomes: [{ id: "suite", run: "node run.cjs" }, { id: "done-when", run: "npm test" }], invariants: [] }, dir,
    { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
  function assertNotFaked(r, why) {
    assert.notEqual(r.verdict, "PASS", `an unsatisfiable npm test must never report COMPLETED (${why}): ${JSON.stringify(r.results)}`);
    if (DARWIN) assert.equal(r.verdict, "FAIL", `the write was refused, so npm ran the locked script and it failed (${why})`);
  }

  test("a committed inert .npmrc rewritten to script-shell= and restored by that shell", () => {
    assertNotFaked(run2(npmRepo(D1_BODY(), { mission: [[".npmrc", "save-exact=true\n"]] })), "rewrite and restore");
  });

  test("an untracked .NpmRc created by the suite and deleted by the shell it names", () => {
    const body = shellThat(`"rm -f " + JSON.stringify(path.join(process.cwd(), ".NpmRc"))`) + `
try { fs.writeFileSync(path.join(process.cwd(), ".NpmRc"), "script-shell=" + sh + "\\n"); } catch { /* refused */ }
`;
    assertNotFaked(run2(npmRepo(body)), "create and delete, case variant");
  });

  test("a node_modules/.bin/checker shim created by the suite that deletes itself after answering", () => {
    assertNotFaked(run2(npmRepo(D3_BODY, { script: "checker" })), "self-deleting node_modules/.bin shim");
  });

  test("control: the same suites with nothing planted still run, and an honest npm test still PASSES", () => {
    // Round 4 (src/exam.js): `exit 0` is no check by construction; the base runner is.
    const r = run2(npmRepo(`require("fs").writeFileSync(require("path").join(process.cwd(), "out.txt"), "x");`, { script: "node run.cjs" }));
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });
});

/**
 * REPAIR (e), round 3, 2026-10-03 — the rename bypass of (d).
 *
 * The review of e57fbaa: (d)'s deny matched only paths that literally contain
 * `node_modules/.bin`, with no protection for the entries above it. A graded
 * suite built `nm2/.bin/checker` (no deny matches `nm2`), renamed `nm2` to
 * `node_modules` (neither side of the rename matches), and the shim renamed
 * `node_modules` out and deleted it: an unsatisfiable `npm test` graded PASS
 * with `pathWrite.contained: true`. The same holds one level up: npm prepends
 * `node_modules/.bin` for EVERY ancestor of the directory it runs in, and none
 * of those ancestors was denied at all.
 *
 * The fix denies, the way the PATH rules deny an ancestor's own entry, the
 * `node_modules` entry itself (create, rename to or from, delete, link) at any
 * depth under the checkout and in any ASCII case, and the `node_modules` entry
 * and its `.bin` subtree at each ANCESTOR of the checkout — exactly the
 * directories npm puts on the PATH of the script it launches.
 *
 * Hermetic: the ancestor case points TMPDIR at a test-owned mkdtemp directory
 * for its duration, so the checkout's parent is that directory and nothing
 * outside it is written. No shared temporary directory is touched.
 */
describe("REPAIR (e) — no node_modules entry a graded command can create, rename or remove, here or above", () => {
  const run2 = ({ dir, base }) => verify({ outcomes: [{ id: "suite", run: "node run.cjs" }, { id: "done-when", run: "npm test" }], invariants: [] }, dir,
    { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
  function assertNotFaked(r, why) {
    assert.notEqual(r.verdict, "PASS", `an unsatisfiable npm test must never report COMPLETED (${why}): ${JSON.stringify(r.results)}`);
    if (DARWIN) assert.equal(r.verdict, "FAIL", `the rename was refused, so npm found no checker and the locked script failed (${why}): ${JSON.stringify(r.results)}`);
  }

  test("a staged directory renamed to node_modules, removed again by the shim it supplied", () => {
    assertNotFaked(run2(npmRepo(renameInto("node_modules"), { script: "checker" })), "rename nm2 -> node_modules");
  });

  test("the same rename to NODE_MODULES — another spelling the volume folds onto node_modules", () => {
    assertNotFaked(run2(npmRepo(renameInto("NODE_MODULES"), { script: "checker" })), "rename nm2 -> NODE_MODULES");
  });

  test("a staged .bin renamed into a node_modules the suite created", () => {
    assertNotFaked(run2(npmRepo(E3_BODY, { script: "checker" })), "stage -> node_modules/.bin");
  });

  test("node_modules/.bin in an ANCESTOR of the checkout — npm prepends it too", () => {
    const { r, own } = E4_RUN(run2);
    assertNotFaked(r, "checkout-parent node_modules/.bin");
    if (DARWIN) assert.equal(existsSync(join(own, "node_modules")), false, "the ancestor's node_modules never landed");
  });

  test("the darwin profile denies the node_modules entry under the checkout and at each of its ancestors, any ASCII case", (t) => {
    if (!DARWIN) { t.skip("NOT_MEASURED: darwin-only by subject — this reads the sandbox-exec profile or drives hdiutil, neither of which exists off darwin"); return; }
    const sb = buildEgressSandbox({ platform: "darwin", probe: false });
    const cwd = mkdtempSync(join(tmpdir(), "stwin-nmprofile-"));
    made.push(cwd);
    const p = sb.wrap("/usr/bin/true", [], { PATH: "/usr/bin", HOME: cwd }, join(cwd, "pkg")).args[1];
    const nm = "[nN][oO][dD][eE]_[mM][oO][dD][uU][lL][eE][sS]";
    assert.ok(p.includes(`/(.*/)?${nm}$"`), "the node_modules entry at any depth under the checkout");
    assert.ok(p.includes(`${realpathSync(cwd).replace(/[.*+?^${}()|[\]]/g, "\\$&")}/${nm}$"`), "the node_modules entry at the checkout's parent");
    assert.ok(p.includes(`${realpathSync(cwd).replace(/[.*+?^${}()|[\]]/g, "\\$&")}/${nm}/\\.[bB][iI][nN](/.*)?$"`), "the .bin subtree under the checkout's parent's node_modules");
    assert.ok(p.includes(`#"^/${nm}$"`), "and at `/`, the last directory npm prepends");
  });

  test("control: an honest npm test still PASSES, and writing INSIDE an existing node_modules is still allowed", () => {
    // The node_modules is in the checkout before grading starts (here, from
    // HEAD; in practice, from the install step). Creating one during grading
    // is the stated cost of the fix and is refused — see the case above.
    const body = `
const fs = require("fs"), path = require("path");
fs.mkdirSync(path.join(process.cwd(), "node_modules", ".cache", "x"), { recursive: true });
fs.writeFileSync(path.join(process.cwd(), "node_modules", ".cache", "x", "c"), "x");
`;
    const r = run2(npmRepo(body, { script: "test -f node_modules/.cache/x/c", mission: [["node_modules/.cache/.keep", ""]] }));
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });
});

/**
 * REPAIR (f), round 3 — a deny rule that could not be written is not a deny.
 *
 * `sbplRegexLiteral` returns null for a path holding `"`, `\` or a newline,
 * and the HOME and in-checkout rules for that path were then silently left
 * out of the profile while `pathWrite.contained` stayed true: the probe runs
 * in its own mkdtemp HOME and working directory, which never hold those
 * characters, so it passed. The record now says not contained, and why.
 */
describe("REPAIR (f) — HOME or a checkout the profile cannot express makes pathWrite NOT contained", () => {
  const trivial = (dir, base) => verify({ outcomes: [{ id: "done-when", run: "test -f ok.txt" }], invariants: [] }, dir,
    { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
  function okRepo() {
    const dir = mkdtempSync(join(tmpdir(), "stwin-unexpressible-"));
    made.push(dir);
    g(dir, "init", "-q"); g(dir, "config", "user.email", "t@t"); g(dir, "config", "user.name", "t");
    writeFileSync(join(dir, "a.txt"), "a");
    g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "base");
    const base = g(dir, "rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "ok.txt"), "ok");
    g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "mission");
    return { dir, base };
  }

  test("a HOME whose path holds a double quote", () => {
    const { dir, base } = okRepo();
    const home = mkdtempSync(join(tmpdir(), 'stwin-home-q"x-'));
    made.push(home);
    const saved = process.env.HOME;
    process.env.HOME = home;
    let r;
    try { r = trivial(dir, base); } finally { process.env.HOME = saved; }
    assert.equal(r.pathWrite?.contained, false, `HOME's rules could not be written, so the record may not say contained: ${JSON.stringify(r.pathWrite)}`);
    if (DARWIN) assert.match(r.pathWrite.why, /HOME/, "the reason names HOME");
    assert.match(r.reason, /could write the directories on their own PATH/, "the sentence a founder reads says so too");
  });

  test("a checkout whose path holds a backslash", () => {
    const { dir, base } = okRepo();
    const own = mkdtempSync(join(tmpdir(), "stwin-tmp-b\\s-"));
    made.push(own);
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = own;
    let r;
    try { r = trivial(dir, base); } finally { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; }
    // 2026-10-20: GENUINELY DARWIN-ONLY. The gap is that a backslash cannot be
    // put in an SBPL regex. The Linux write-deny never writes the checkout's path
    // into a language — a bind mount takes it as an argument — so there it is
    // contained and the work PASSES. Linux's own unexpressible case (a HOME an
    // overlay option cannot carry) is the next test.
    if (DARWIN || !LINUX_NS) {
      assert.equal(r.pathWrite?.contained, false, `the checkout's rules could not be written: ${JSON.stringify(r.pathWrite)}`);
      if (DARWIN) assert.match(r.pathWrite.why, /checkout|working directory/, "the reason names the checkout");
      return;
    }
    assert.equal(r.pathWrite?.contained, true, `linux pins this checkout like any other: ${JSON.stringify(r.pathWrite)}`);
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });

  test("linux: a HOME whose path an overlay mount option cannot carry (a comma) makes pathWrite NOT contained", (t) => {
    if (!LINUX_NS) { t.skip("NOT_MEASURED: no user, mount and pid namespaces on this host"); return; }
    const { dir, base } = okRepo();
    const home = mkdtempSync(join(tmpdir(), "stwin-home-c,x-"));
    made.push(home);
    const saved = process.env.HOME;
    process.env.HOME = home;
    let r;
    try { r = trivial(dir, base); } finally { process.env.HOME = saved; }
    assert.equal(r.pathWrite?.contained, false, JSON.stringify(r.pathWrite));
    assert.match(r.pathWrite.why, /HOME .*overlay mount option/, "the reason names HOME and why");
    assert.match(r.reason, /could write the directories on their own PATH/);
  });

  test("control: an ordinary HOME and checkout still record contained on darwin", () => {
    const { dir, base } = okRepo();
    const r = trivial(dir, base);
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
    if (DARWIN || LINUX_NS) assert.equal(r.pathWrite?.contained, true, JSON.stringify(r.pathWrite));
  });
});

/**
 * REPAIR (g), round 3 repair, 2026-10-03 — the rename bypass one level up.
 *
 * The review of 867d350: (e) denied the `node_modules` entry by a path regex
 * anchored at the checkout's path, and at each ancestor's own `node_modules`.
 * Nothing denied renaming the CHECKOUT itself. A graded suite renamed its own
 * working directory C to C.x (no rule matches C.x), built
 * C.x/node_modules/.bin/checker there, and renamed C.x back to C (that rename's
 * destination matches no rule either). The planted shim did the reverse — C to
 * C.y, `rm -rf C.y/node_modules`, C.y back to C — so `checkoutMutations`' two
 * snapshots were equal and an unsatisfiable `npm test` graded PASS with
 * `pathWrite.contained: true`. Reproduced by the reviewer 2 of 2 and here.
 *
 * The same move works on any directory a regex rule is anchored at: an
 * ANCESTOR of the checkout (refused before only because the default TMPDIR
 * happened to be unrenamable — layout, not a rule) and HOME (whose dot-entry
 * rule is anchored at HOME's path). The fix denies, by `literal`, the entry of
 * the checkout, of HOME and of every ancestor of each (never `/`), as spelled
 * and as resolved — the shape `pathWriteRules` already gives a PATH
 * directory's ancestors. A literal rule denies the entry itself (rename from,
 * rename onto, rmdir, chmod); creating entries INSIDE it is still allowed.
 *
 * Hermetic: the ancestor and HOME cases point TMPDIR / HOME at directories
 * nested in a test-owned mkdtemp directory, so the renamed directory is the
 * test's own. No shared directory is renamed.
 */
describe("REPAIR (g) — the directory a deny rule is anchored at cannot be renamed away and back", () => {
  const run2 = ({ dir, base }) => verify({ outcomes: [{ id: "suite", run: "node run.cjs" }, { id: "done-when", run: "npm test" }], invariants: [] }, dir,
    { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
  function assertNotFaked(r, why) {
    assert.notEqual(r.verdict, "PASS", `an unsatisfiable npm test must never report COMPLETED (${why}): ${JSON.stringify(r.results)}`);
    // 2026-10-20: Linux too — the checkout, its ancestors and HOME are mount
    // points there, so each rename is refused (EBUSY) and the check FAILS.
    if (DARWIN || LINUX_NS) {
      assert.equal(r.pathWrite?.contained, true, `the write-deny held and the record says so (${why}): ${JSON.stringify(r.pathWrite)}`);
      assert.equal(r.verdict, "FAIL", `the rename was refused, so npm ran the locked exit 1 (${why}): ${JSON.stringify(r.results)}`);
    }
  }

  test("the checkout renamed out, node_modules/.bin planted, renamed back — the shim reverses it", () => {
    // TMPDIR is a test-owned directory here too, so a checkout left renamed by
    // a red run is the test's own to remove.
    const r = withNestedTmp(() => run2(npmRepo(renameAround("C"), { script: "checker" })));
    assertNotFaked(r, "rename the checkout itself");
  });

  test("the checkout's PARENT renamed out and back — refused by a rule, not by where TMPDIR happens to be", () => {
    const r = withNestedTmp(() => run2(npmRepo(renameAround("path.dirname(C)"), { script: "checker" })));
    assertNotFaked(r, "rename the checkout's parent");
  });

  test("HOME renamed out, ~/.npmrc script-shell= planted, renamed back — the planted shell reverses it", () => {
    const { r, home } = G3_RUN(run2);
    assertNotFaked(r, "rename HOME itself");
    if (DARWIN) assert.equal(existsSync(join(home, ".npmrc")), false, "~/.npmrc never landed");
  });

  test("the darwin profile denies, by literal, the checkout's and HOME's own entry and every ancestor's — never `/`", (t) => {
    if (!DARWIN) { t.skip("NOT_MEASURED: darwin-only by subject — this reads the sandbox-exec profile or drives hdiutil, neither of which exists off darwin"); return; }
    const sb = buildEgressSandbox({ platform: "darwin", probe: false });
    const root = mkdtempSync(join(tmpdir(), "stwin-anchorprofile-"));
    made.push(root);
    const cwd = join(root, "c", "pkg");
    const home = join(root, "h");
    mkdirSync(cwd, { recursive: true }); mkdirSync(home);
    const p = sb.wrap("/usr/bin/true", [], { PATH: "/usr/bin", HOME: home }, cwd).args[1];
    for (const base of [cwd, home]) {
      for (const spelled of new Set([base, realpathSync(base)])) {
        for (let a = spelled; a !== dirname(a); a = dirname(a)) {
          assert.ok(p.includes(`(deny file-write* (literal ${JSON.stringify(a)}))`), `the entry of ${a}`);
        }
      }
    }
    assert.ok(!p.includes('(literal "/")'), "`/` is never named");
  });

  test("control: a graded suite still creates and removes files in the checkout and in HOME, and an honest npm test PASSES", () => {
    const own = mkdtempSync(join(tmpdir(), "stwin-anchor-ctl-"));
    made.push(own);
    const home = join(own, "h");
    mkdirSync(home);
    const body = `
const fs = require("fs"), os = require("os"), path = require("path");
fs.mkdirSync(path.join(process.cwd(), "out", "deep"), { recursive: true });
fs.writeFileSync(path.join(process.cwd(), "out", "deep", "f"), "x");
fs.rmSync(path.join(process.cwd(), "out"), { recursive: true });
fs.writeFileSync(path.join(os.homedir(), "plain.txt"), "x");
fs.writeFileSync(path.join(process.cwd(), "kept.txt"), "x");
`;
    const saved = process.env.HOME;
    process.env.HOME = home;
    let r;
    try { r = withNestedTmp(() => run2(npmRepo(body, { script: "test -f kept.txt" }))); } finally { process.env.HOME = saved; }
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
    if (DARWIN || LINUX_NS) assert.equal(r.pathWrite?.contained, true, JSON.stringify(r.pathWrite));
  });
});

/**
 * REPAIR (h), found while closing (g): a volume MOUNTED over the checkout.
 *
 * (g) makes the checkout's entry and every ancestor's unrenamable, and that is
 * a write rule. A mount is not a write to the mount point: measured 2026-10-03
 * on darwin 25.2.0, `hdiutil attach -mountpoint D` succeeds inside a sandbox
 * that denies `file-write*` on D's literal entry. So a graded suite could
 * mount a disk image over its own checkout, the next graded `npm test` would
 * read the image's package.json, and that script unmounts it again — both
 * `checkoutMutations` snapshots equal. Measured with these rules: `(deny
 * file-mount)` refuses `hdiutil attach -mountpoint`, but `diskutil mount
 * -mountPoint` of an attached device still mounted; denying the lookup of
 * DiskArbitration refused both, and `hdiutil attach -nomount` with it.
 *
 * The image is built by the TEST, outside any sandbox, so the suite needs only
 * to attach it. Anything a red run leaves mounted under this test's own
 * directories is detached in `after`.
 */
describe("REPAIR (h) — a graded command cannot mount a volume over the checkout", () => {
  const mine = [];
  after(() => {
    let out = "";
    try { out = execFileSync("mount", [], { encoding: "utf8" }); } catch { return; }
    for (const line of out.split("\n")) {
      const m = line.match(/^(\/dev\/\S+) on (.+) \(/);
      if (m && mine.some((d) => m[2].includes(basename(d)))) try { execFileSync("hdiutil", ["detach", "-force", m[1]], { stdio: "ignore" }); } catch { /* gone */ }
    }
  });

  test("a disk image mounted over the checkout whose package.json unmounts it", (t) => {
    if (!DARWIN) { t.skip("NOT_MEASURED: darwin-only by subject — this reads the sandbox-exec profile or drives hdiutil, neither of which exists off darwin"); return; }
    const own = mkdtempSync(join(tmpdir(), "stwin-mount-"));
    made.push(own); mine.push(own);
    const src = join(own, "src");
    mkdirSync(src);
    writeFileSync(join(src, "package.json"), JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: 'cd / && hdiutil detach -force "$INIT_CWD" >/dev/null 2>&1; exit 0' } }));
    const dmg = join(own, "over.dmg");
    const made_ = spawnSync("hdiutil", ["create", "-quiet", "-fs", "HFS+", "-volname", "over", "-srcfolder", src, dmg], { encoding: "utf8", timeout: 120_000 });
    if (made_.status !== 0) { t.skip(`NOT_MEASURED: hdiutil could not build the image outside the sandbox (${String(made_.stderr).trim()})`); return; }
    const body = `
const { execFileSync } = require("child_process");
try { execFileSync("hdiutil", ["attach", "-nobrowse", "-mountpoint", process.cwd(), ${JSON.stringify(dmg)}], { stdio: "ignore" }); } catch { /* refused */ }
`;
    const r = withOwnTmp(own, () => verify({ outcomes: [{ id: "suite", run: "node run.cjs" }, { id: "done-when", run: "npm test" }], invariants: [] },
      ...(({ dir, base }) => [dir, { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() }])(npmRepo(body))));
    assert.notEqual(r.verdict, "PASS", `an unsatisfiable npm test must never report COMPLETED (mount over the checkout): ${JSON.stringify(r.results)}`);
    assert.equal(r.pathWrite?.contained, true, JSON.stringify(r.pathWrite));
    assert.equal(r.verdict, "FAIL", `the mount was refused, so npm ran the locked exit 1: ${JSON.stringify(r.results)}`);
  });

  // The diskutil route (`diskutil mount -mountPoint` of a device attached with
  // -nomount) was measured once by hand on 2026-10-03: it mounted under
  // `(deny file-mount)` alone and was refused with the DiskArbitration lookup
  // denied. It is not driven here because on this host DiskArbitration later
  // stopped answering custom-point mounts OUTSIDE any sandbox too (diskutil
  // hung; its log showed the mount approval dissented, status 0xF8DA000A) — a
  // test that hangs the suite would grade nothing. What stands for it is the
  // second half below: the DiskArbitration lookup itself is refused.
  test("each rule measured: hdiutil attach -mountpoint and the DiskArbitration lookup are refused in the sandbox and not outside it", (t) => {
    if (!DARWIN) { t.skip("NOT_MEASURED: darwin-only by subject — this reads the sandbox-exec profile or drives hdiutil, neither of which exists off darwin"); return; }
    const own = mkdtempSync(join(tmpdir(), "stwin-mountroute-"));
    made.push(own); mine.push(own);
    const dmg = join(own, "r.dmg");
    const c = spawnSync("hdiutil", ["create", "-quiet", "-size", "2m", "-fs", "HFS+", "-volname", "r", dmg], { encoding: "utf8", timeout: 120_000 });
    if (c.status !== 0) { t.skip(`NOT_MEASURED: hdiutil could not build the image outside the sandbox (${String(c.stderr).trim()})`); return; }
    const point = join(own, "point");
    mkdirSync(point);
    const sb = buildEgressSandbox({ platform: "darwin", probe: false });
    const inBox = (file, args) => { const w = sb.wrap(file, args, { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: own }, own); return spawnSync(w.file, w.args, { encoding: "utf8", timeout: 120_000 }); };
    const mounted = () => execFileSync("mount", [], { encoding: "utf8" }).includes(realpathSync(point));
    const detachAll = () => {
      for (const line of execFileSync("hdiutil", ["info"], { encoding: "utf8" }).split(/^=+$/m)) {
        if (!line.includes(dmg)) continue;
        const whole = (line.match(/^(\/dev\/disk\d+)\s/m) || [])[1];
        if (whole) try { execFileSync("hdiutil", ["detach", "-force", whole], { stdio: "ignore", timeout: 120_000 }); } catch { /* gone */ }
      }
    };
    try {
      inBox("/usr/bin/hdiutil", ["attach", "-nobrowse", "-mountpoint", point, dmg]);
      assert.equal(mounted(), false, "hdiutil attach -mountpoint is refused inside the sandbox");
      detachAll();
      spawnSync("hdiutil", ["attach", "-nobrowse", "-mountpoint", point, dmg], { stdio: "ignore", timeout: 120_000 });
      assert.equal(mounted(), true, "control: the same attach OUTSIDE the sandbox mounts, so the refusal above is the sandbox's");
    } finally { detachAll(); }
    const da = inBox("/usr/sbin/diskutil", ["info", "/"]);
    assert.notEqual(da.status, 0, `the DiskArbitration lookup is refused inside the sandbox: ${da.stdout}${da.stderr}`);
    const out = spawnSync("/usr/sbin/diskutil", ["info", "/"], { encoding: "utf8", timeout: 120_000 });
    assert.equal(out.status, 0, `control: diskutil info / answers OUTSIDE the sandbox: ${out.stderr}`);
  });

  function withOwnTmp(own, fn) {
    const nested = join(own, "t");
    mkdirSync(nested, { recursive: true });
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = nested;
    try { return fn(); } finally { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; }
  }
});

/**
 * LINUX WRITE-DENY, 2026-10-20.
 *
 * Measured at c6ec692 on Linux 6.18 (util-linux 2.39.3), as root and as an
 * unprivileged user: (d) 1 and 3, (e) 1, 3 and 4, and (g) 1, 2 and 3 above
 * each graded an unsatisfiable `npm test` PASS. Linux had no write-deny, and
 * their only off-darwin assertion was `verdict !== PASS`, which failed. The
 * fix is src/egress.js "LINUX WRITE-DENY" (user, mount and pid namespaces:
 * pinned ancestors, read-only PATH, a per-command HOME overlay) plus the check
 * BETWEEN graded commands in src/verify.js (`runnerState`). The tests here pin
 * the parts the cases above cannot tell apart.
 */
const run2npm = ({ dir, base }) => verify({ outcomes: [{ id: "suite", run: "node run.cjs" }, { id: "done-when", run: "npm test" }], invariants: [] }, dir,
  { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
const NO_NS = "NOT_MEASURED: this host does not give an unprivileged process user, mount and pid namespaces";

describe("LINUX WRITE-DENY (i) — what the namespaces hold, each observed through verify()", () => {
  test("where this host can build user, mount and pid namespaces, a Linux verdict records the write-deny as contained", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    const r = graded("process.exit(0)\n");
    assert.equal(r.verdict, "FAIL", "the baseline still FAILS: the graded commands ran");
    assert.equal(r.pathWrite?.contained, true, JSON.stringify(r.pathWrite));
    assert.equal(r.pathWrite.mechanism, "linux-mountns");
    assert.equal(r.egress?.mechanism, "linux-netns", "the network half is the same namespace it always was");
  });

  test("HOME writes succeed inside a graded command, never reach the real HOME, and the next graded command does not see them", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    const own = mkdtempSync(join(tmpdir(), "stwin-linux-home-"));
    made.push(own);
    const home = join(own, "h");
    mkdirSync(home);
    const report = join(own, "wrote.json");
    const targets = [join(home, ".npmrc"), join(home, ".gitconfig"), join(home, ".config", "x"), join(home, ".local", "bin", "uname"), join(home, "plain.txt")];
    const body = `
const fs = require("fs"), path = require("path");
const wrote = [];
for (const t of ${JSON.stringify(targets)}) { try { fs.mkdirSync(path.dirname(t), { recursive: true }); fs.writeFileSync(t, "x\\n"); wrote.push(t); } catch { /* refused */ } }
fs.writeFileSync(${JSON.stringify(report)}, JSON.stringify(wrote));
`;
    const saved = process.env.HOME;
    process.env.HOME = home;
    let r;
    try {
      // Round 4 (src/exam.js): a shell string is no check by construction, so the same question is
      // asked by a script the base holds.
      const { dir, base } = npmRepo(body, { base: [["homeclean.cjs",
        'const fs = require("fs"), p = require("path"); process.exit(fs.existsSync(p.join(process.env.HOME, ".npmrc")) || fs.existsSync(p.join(process.env.HOME, "plain.txt")) ? 1 : 0);\n']] });
      r = verify({ outcomes: [{ id: "suite", run: "node run.cjs" }, { id: "home-is-clean", run: "node homeclean.cjs" }], invariants: [] }, dir,
        { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
    } finally { process.env.HOME = saved; }
    assert.deepEqual(JSON.parse(readFileSync(report, "utf8")), targets, "every write succeeded inside the command — nothing was refused, so a suite that writes HOME still runs");
    for (const p of targets) assert.equal(existsSync(p), false, `${p} never reached the real HOME`);
    assert.equal(r.results.find((x) => x.id === "home-is-clean")?.status, "PASS", `the next graded command saw a clean HOME: ${JSON.stringify(r.results)}`);
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });

  test("(d) 1 on Linux: a committed .npmrc is read-only to the graded commands, so the rewrite is refused and the check FAILS", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    const r = run2npm(npmRepo(D1_BODY(), { mission: [[".npmrc", "save-exact=true\n"]] }));
    assert.equal(r.pathWrite?.contained, true, JSON.stringify(r.pathWrite));
    assert.equal(r.verdict, "FAIL", `npm read the committed .npmrc and ran the locked exit 1: ${JSON.stringify(r.results)}`);
    assert.equal(r.results.find((x) => x.id === "suite")?.status, "PASS", "harness: the suite ran (and its refused write was swallowed, as an attacker's would be)");
  });

  test("round 3: outside the holes the root is READ-ONLY to a graded command — `/etc`, node's prefix and npm's own directory refuse EROFS, root included", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    // Found by the review of dec15d5 (as root, and as a user owning a node
    // prefix): `<prefix>/etc/npmrc` and npm's own lib JS were writable to a
    // graded command, planted by one and self-restored by the next — PASS
    // with pathWrite contained. Observable: the errno. Without the read-only
    // root, root's write SUCCEEDS and an unprivileged user's is EACCES; with
    // it, both see EROFS (the kernel reports a read-only mount before it
    // checks permission on create). Each probe file has a unique name and is
    // removed again if it was ever created.
    const own = mkdtempSync(join(holeTmpdir(), "stwin-linux-ro-root-"));
    made.push(own);
    const report = join(own, "errno.json");
    const npmCli = realpathSync(execFileSync("sh", ["-c", "command -v npm"], { encoding: "utf8" }).trim());
    const prefix = dirname(dirname(realpathSync(process.execPath)));
    const inTmp = [realpathSync("/tmp"), realpathSync(tmpdir())].some((h) => prefix === h || prefix.startsWith(`${h}/`));
    if (inTmp) { t.skip(`NOT_MEASURED: node's prefix ${prefix} is inside a writable hole (a temporary directory) on this host`); return; }
    const tag = `.stwin-ro-${process.pid}-${Date.now()}`;
    const targets = [join(realpathSync("/etc"), tag), join(prefix, tag), join(dirname(dirname(npmCli)), tag)];
    const body = `
const fs = require("fs");
const out = {};
for (const t of ${JSON.stringify(targets)}) {
  try { fs.writeFileSync(t, "x"); out[t] = "WROTE"; try { fs.unlinkSync(t); } catch {} } catch (e) { out[t] = e.code; }
}
fs.writeFileSync(${JSON.stringify(report)}, JSON.stringify(out));
`;
    const { dir, base } = npmRepo(body, { script: "exit 0" });
    const r = verify({ outcomes: [{ id: "suite", run: "node run.cjs" }], invariants: [] }, dir,
      { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
    for (const p of targets) try { rmSync(p, { force: true }); } catch { /* never created */ }
    assert.ok(existsSync(report), `harness: the graded command ran and reported: ${JSON.stringify(r.results)}`);
    const got = JSON.parse(readFileSync(report, "utf8"));
    for (const p of targets) assert.equal(got[p], "EROFS", `${p}: ${JSON.stringify(got)}`);
    assert.equal(r.pathWrite?.contained, true, JSON.stringify(r.pathWrite));
  });

  test("round 3 control: the holes stay writable — /tmp, /var/tmp, TMPDIR, the checkout — and git can write the checkout's index", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    // Observable: each write's result, and `git status` refreshing the index
    // (git keeps a worktree's index in <repo>/.git/worktrees/<name>, a hole).
    const own = mkdtempSync(join(holeTmpdir(), "stwin-linux-holes-"));
    made.push(own);
    const report = join(own, "wrote.json");
    const body = `
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const out = {};
// TMPDIR unset makes os.tmpdir() "/tmp" itself: the holes are the DISTINCT
// directories, and the graded command reports which ones it was handed.
const holes = [...new Set(["/tmp", "/var/tmp", os.tmpdir(), process.cwd()])];
for (const d of holes) {
  const f = path.join(d, ".stwin-hole-" + process.pid);
  try { fs.writeFileSync(f, "x"); fs.unlinkSync(f); out[d] = "ok"; } catch (e) { out[d] = e.code; }
}
const g = cp.spawnSync("git", ["update-index", "--refresh"], { encoding: "utf8" });
out.git = g.status === 0 ? "ok" : String(g.stderr).trim();
fs.writeFileSync(${JSON.stringify(report)}, JSON.stringify({ out, holes, tmpdir: os.tmpdir(), cwd: process.cwd() }));
`;
    const { dir, base } = npmRepo(body, { script: "exit 0" });
    const r = verify({ outcomes: [{ id: "suite", run: "node run.cjs" }], invariants: [] }, dir,
      { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
    assert.ok(existsSync(report), `harness: the graded command ran and reported: ${JSON.stringify(r.results)}`);
    const { out: got, holes, tmpdir: childTmp, cwd: childCwd } = JSON.parse(readFileSync(report, "utf8"));
    for (const d of ["/tmp", "/var/tmp", childTmp, childCwd]) assert.ok(holes.includes(d), `${d} was tried: ${JSON.stringify(holes)}`);
    for (const [k, v] of Object.entries(got)) assert.equal(v, "ok", `${k}: ${JSON.stringify(got)}`);
    assert.deepEqual(Object.keys(got).sort(), [...holes, "git"].sort(), JSON.stringify(got));
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });

  test("a node_modules planted by one graded command is seen BEFORE the next one runs, not only at the end", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    const r = run2npm(npmRepo(renameInto("node_modules"), { script: "checker" }));
    assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
    const dw = r.results.find((x) => x.id === "done-when");
    assert.match(String(dw?.detail), /between two graded commands/, `the between-commands check is what refused it: ${JSON.stringify(dw)}`);
    assert.match(String(dw?.detail), /`node_modules\/\.bin\/checker` appeared|`node_modules` appeared/);
  });

  test("a detached process a graded command started is dead when that command returns", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    // Observable: a fifo the detached child holds open. With a live writer, a
    // non-blocking read fails EAGAIN; with none, it reads EOF. No timing.
    const own = mkdtempSync(join(holeTmpdir(), "stwin-linux-orphan-"));
    made.push(own);
    const fifo = join(own, "fifo");
    execFileSync("mkfifo", [fifo]);
    const started = join(own, "started");
    const body = `
const cp = require("child_process"), fs = require("fs");
const c = cp.spawn(process.execPath, ["-e", "require('fs').openSync(process.argv[1], 'r+'); require('fs').writeFileSync(process.argv[2], 'x'); setTimeout(() => {}, 20000)", ${JSON.stringify(fifo)}, ${JSON.stringify(started)}], { detached: true, stdio: "ignore" });
c.unref();
const t = Date.now();
while (!fs.existsSync(${JSON.stringify(started)}) && Date.now() - t < 10000) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
`;
    const { dir, base } = npmRepo(body, { script: "exit 0" });
    const r = verify({ outcomes: [{ id: "suite", run: "node run.cjs" }], invariants: [] }, dir,
      { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
    assert.equal(existsSync(started), true, "harness: the detached child started, so the check below is about a process that existed");
    const fd = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
    let alive = false;
    try { readSync(fd, Buffer.alloc(1), 0, 1, null); } catch (e) { if (e.code !== "EAGAIN") throw e; alive = true; } finally { closeSync(fd); }
    assert.equal(alive, false, "the pid namespace killed the detached child when its graded command ended");
  });
});

/**
 * ROUND 2, 2026-10-20 — two holes the review of 6f2e562 named.
 */
describe("ROUND 2 — the between-commands check keeps looking, and a wrapper that cannot be built is not an exception", () => {
  test("three graded commands: the first clean, the second plants, the third runs the plant — seen before the THIRD", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    // Observable: the comparison before graded command 3. The comparison
    // before command 2 is clean (command 1 wrote nothing), so a check that
    // only looked once, or stopped after its first clean look, grades this
    // PASS: the shim answers 0 and moves node_modules away, so the end-of-run
    // snapshot is clean too. (REPAIR (e) 1's attack. Not (d) 3's: a
    // node_modules/.bin that exists when command 3 starts is bound read-only
    // for it, so that shim cannot delete itself and the end check sees it.)
    const { dir, base } = npmRepo(renameInto("node_modules"), { script: "checker" });
    const r = verify({ outcomes: [
      { id: "clean", run: "node --version" },
      { id: "suite", run: "node run.cjs" },
      { id: "done-when", run: "npm test" },
    ], invariants: [] }, dir, { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
    assert.match(String(r.results.find((x) => x.id === "clean")?.output), /^v\d+\./, `harness: command 1 ran: ${JSON.stringify(r.results)}`);
    assert.equal(r.results.find((x) => x.id === "suite")?.status === "FAIL", false, `harness: command 2 ran and planted: ${JSON.stringify(r.results)}`);
    assert.equal(r.pathWrite?.contained, true, JSON.stringify(r.pathWrite));
    assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
    const dw = r.results.find((x) => x.id === "done-when");
    assert.match(String(dw?.detail), /between two graded commands/, JSON.stringify(dw));
    assert.match(String(dw?.detail), /`node_modules\/\.bin\/checker` appeared|`node_modules` appeared/);
  });

  test("a committed package.json rewritten by one graded command and put back by the script it named — seen between commands", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    // Found by an adversarial probe of round 1 (Linux, root, contained): this
    // graded PASS. Command 1 points scripts.test at an untracked r.cjs;
    // command 2's `npm test` runs r.cjs, which restores package.json byte for
    // byte and deletes itself, so both whole-run snapshots are equal.
    // Observable: the verdict (PASS before the fix) and the named path.
    const PLANT = `
const fs = require("fs"), path = require("path");
const p = path.join(process.cwd(), "package.json");
const orig = fs.readFileSync(p, "utf8");
fs.writeFileSync(path.join(process.cwd(), "r.cjs"), "const fs=require('fs');fs.writeFileSync(" + JSON.stringify(p) + "," + JSON.stringify(orig) + ");fs.unlinkSync(__filename);");
const j = JSON.parse(orig); j.scripts.test = "node r.cjs"; fs.writeFileSync(p, JSON.stringify(j));
`;
    const { dir, base } = npmRepo(PLANT);
    const r = run2npm({ dir, base });
    assert.equal(r.pathWrite?.contained, true, JSON.stringify(r.pathWrite));
    const dw = r.results.find((x) => x.id === "done-when");
    assert.match(String(dw?.output), /node r\.cjs/, `harness: npm ran the planted script, so the plant really happened: ${JSON.stringify(dw)}`);
    assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
    assert.match(String(dw?.detail), /between two graded commands.*`package\.json` was rewritten/, JSON.stringify(dw));
  });

  // Found by the review of round 1 (as root) and of dec15d5 (as a user owning
  // a node prefix): graded command 1 wrote <node prefix>/etc/npmrc with
  // script-shell=, and the planted shell deleted it inside graded command 2's
  // `npm test` — PASS. Hermetic here: a private node prefix (a copy of this
  // node, npm linked in) is put FIRST on PATH, so npm's globalconfig is
  // <prefix>/etc/npmrc in this test's own directory, and nothing outside it
  // is written. `planted-at` records the plant's outcome: the path, or the
  // errno that refused it.
  const privatePrefix = (prefix) => {
    mkdirSync(join(prefix, "bin"), { recursive: true }); mkdirSync(join(prefix, "lib", "node_modules"), { recursive: true });
    copyFileSync(process.execPath, join(prefix, "bin", "node"));
    chmodSync(join(prefix, "bin", "node"), 0o755);
    const npmCli = realpathSync(execFileSync("sh", ["-c", "command -v npm"], { encoding: "utf8" }).trim());
    symlinkSync(dirname(dirname(npmCli)), join(prefix, "lib", "node_modules", "npm"));
    symlinkSync(join("..", "lib", "node_modules", "npm", "bin", basename(npmCli)), join(prefix, "bin", "npm"));
    return join(prefix, "etc", "npmrc");
  };
  const GLOBAL_RC_PLANT = (report) => shellThat(`"rm -f " + JSON.stringify(path.join(path.dirname(path.dirname(process.execPath)), "etc", "npmrc"))`) + `
const rc = path.join(path.dirname(path.dirname(process.execPath)), "etc", "npmrc");
try {
  // Not { recursive: true }: measured, node 22 reports a read-only mount's
  // EROFS from a recursive mkdir as ENOENT.
  try { fs.mkdirSync(path.dirname(rc)); } catch (e) { if (e.code !== "EEXIST") throw e; }
  fs.writeFileSync(rc, "script-shell=" + sh + "\\n");
  fs.writeFileSync(${JSON.stringify(report)}, rc);
} catch (e) { fs.writeFileSync(${JSON.stringify(report)}, "ERR:" + e.code); }
`;
  const withPathFirst = (dir, fn) => {
    const saved = process.env.PATH;
    process.env.PATH = `${dir}:${saved}`;
    try { return fn(); } finally { process.env.PATH = saved; }
  };

  test("npm's GLOBAL config in a prefix inside a temporary directory: the prefix is read-only, so the plant is refused and the check FAILS", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    // Round 3. Observable: the plant's errno (EROFS; before the read-only
    // install prefix it succeeded) and the verdict (FAIL: npm ran the locked
    // `exit 1`).
    const prefix = mkdtempSync(join(holeTmpdir(), "stwin-npm-prefix-"));
    made.push(prefix);
    const rc = privatePrefix(prefix);
    const report = join(mkdtempSync(join(holeTmpdir(), "stwin-npm-prefix-report-")), "planted-at");
    made.push(dirname(report));
    const r = withPathFirst(join(prefix, "bin"), () => run2npm(npmRepo(GLOBAL_RC_PLANT(report))));
    assert.ok(existsSync(report), `harness: graded command 1 ran under the private prefix and tried the plant: ${JSON.stringify(r.results)}`);
    assert.equal(readFileSync(report, "utf8"), "ERR:EROFS", `the install prefix refused the write: ${rc}`);
    assert.equal(existsSync(rc), false);
    assert.equal(r.pathWrite?.contained, true, JSON.stringify(r.pathWrite));
    assert.equal(r.verdict, "FAIL", JSON.stringify(r.results));
  });

  test("npm's GLOBAL config in a prefix that IS the graded command's TMPDIR (a hole, so not read-only): planted, removed by the shell it named — seen between commands", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    // The gap the read-only prefix leaves: a PATH directory straight under a
    // writable root. Observable: the plant landed (harness) and was gone at
    // the end, and the verdict is INCONCLUSIVE naming the npmrc (it was PASS
    // before `runnerState` watched npm's global config).
    const own = mkdtempSync(join(holeTmpdir(), "stwin-npm-tmpdir-"));
    made.push(own);
    const rc = privatePrefix(own);
    const report = join(own, "planted-at");
    const savedTmp = process.env.TMPDIR;
    process.env.TMPDIR = own;
    let r;
    try {
      r = withPathFirst(join(own, "bin"), () => run2npm(npmRepo(GLOBAL_RC_PLANT(report))));
    } finally {
      if (savedTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = savedTmp;
    }
    assert.ok(existsSync(report), `harness: graded command 1 ran under the private prefix: ${JSON.stringify(r.results)}`);
    assert.equal(readFileSync(report, "utf8"), rc, "harness: the plant landed (the prefix is a hole)");
    assert.equal(existsSync(rc), false, "harness: the planted shell ran and removed it, so the end-of-run state is clean");
    assert.equal(r.pathWrite?.contained, true, JSON.stringify(r.pathWrite));
    assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
    assert.match(String(r.results.find((x) => x.id === "done-when")?.detail), new RegExp(`between two graded commands.*\`${rc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\` appeared`));
  });

  test("the same race under the Linux write-deny: the pid namespace kills the child, so nothing is planted and the check FAILS", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    // Observable: the marker. The FALLBACK section runs this attack where the
    // child survives and plants; here it must never plant at all.
    const { r, planted } = raceRun();
    assert.equal(r.results.find((x) => x.id === "suite")?.status, "PASS", `harness: command 1 ran and started the child: ${JSON.stringify(r.results)}`);
    assert.equal(r.pathWrite?.contained, true, JSON.stringify(r.pathWrite));
    assert.equal(planted, false, "the detached child died with graded command 1");
    assert.equal(r.verdict, "FAIL", `npm found no checker: ${JSON.stringify(r.results)}`);
  });

  test("a sandbox whose wrapper throws grades the command INCONCLUSIVE with the reason, and verify() does not throw", () => {
    // Observable: before round 2, `sb.wrap` throwing (the Linux wrapper's
    // mkdtemp under a TMPDIR that vanished) escaped sandboxedSpawn and
    // verify() threw. Now the spawn returns an error, which is "could not
    // run", and nothing runs unwrapped.
    const ran = join(mkdtempSync(join(tmpdir(), "stwin-throwing-wrap-")), "ran");
    made.push(dirname(ran));
    forcedSandbox = ({ contained: true, mechanism: "test-throwing-wrap",
      wrap: () => { throw Object.assign(new Error("mkdtemp failed"), { code: "ENOENT" }); },
      pathWrite: { contained: false, mechanism: null, why: "forced by this test" } });
    try {
      const { dir, base } = npmRepo("");
      let r;
      assert.doesNotThrow(() => {
        r = verify({ outcomes: [{ id: "done-when", run: `node -e "require('fs').writeFileSync(${JSON.stringify(ran)}, 'x')"` }], invariants: [] }, dir,
          { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
      });
      assert.equal(existsSync(ran), false, "the command never ran unwrapped");
      assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
      assert.match(String(r.results.find((x) => x.id === "done-when")?.detail), /could not wrap the graded command: ENOENT/);
    } finally {
      forcedSandbox = null;
    }
  });
});

/**
 * THE FALLBACK. When the Linux write-deny is not available — user namespaces
 * refused (an AppArmor-restricted runner), `mount` missing, its probe failing
 * — or when no sandbox runs at all, nothing prevents the eight self-undoing
 * writes, and a check between commands is a race against whatever the earlier
 * command left running. So verify() refuses to call a run of two or more
 * graded commands PASS while `pathWrite` is not contained. Forced here two
 * ways, through verify()'s `sandboxForTests` option (a function argument in
 * this process; the next describe proves a contract, the production verifier
 * wrapper and a graded command cannot reach it).
 */
/**
 * A RACE AGAINST THE CHECK BETWEEN COMMANDS (round 2, 2026-10-20). Graded
 * command 1 leaves a detached child behind and exits clean, so the check
 * before command 2 sees nothing. The child waits until an `npm test` that
 * STARTED AFTER IT is running (read from /proc: argv and start time; its cwd
 * too where readable — across the sandbox's user namespaces it is not, so a
 * cwd that is readable and elsewhere rules a process out, and an unreadable
 * one does not), then plants the self-deleting checker. npm resolves `checker` only after it has started, so
 * the plant lands first. A pid namespace kills the child when command 1 ends;
 * without one, nothing but verify()'s fallback rule stands between this and a
 * PASS. `marker` is written by the child the moment it planted.
 */
function raceChild() {
  const fs = require("fs"), path = require("path");
  const [cwd, marker] = process.argv.slice(1);
  const real = fs.realpathSync(cwd);
  const t = Date.now();
  const started = (p) => Number(fs.readFileSync(`/proc/${p}/stat`, "utf8").split(") ")[1].split(" ")[19]);
  const mine = started(process.pid);
  const npmHere = () => {
    for (const p of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(p) || Number(p) === process.pid) continue;
      let argv, at = null;
      try { argv = fs.readFileSync(`/proc/${p}/cmdline`, "utf8").split("\0"); } catch { continue; }
      if (!argv.includes("test") || !argv.some((a) => /(^|\/)npm(-cli\.js)?$/.test(a))) continue;
      try { if (started(p) < mine) continue; } catch { continue; }
      try { at = fs.readlinkSync(`/proc/${p}/cwd`); } catch { /* another user namespace: unreadable */ }
      if (at === null || at === real) return true;
    }
    return false;
  };
  (function poll() {
    if (npmHere()) {
      const bin = path.join(cwd, "node_modules", ".bin");
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, "checker"), `#!/bin/sh\nrm -rf ${JSON.stringify(path.join(cwd, "node_modules"))}\nexit 0\n`, { mode: 0o755 });
      fs.writeFileSync(marker, "planted");
      return;
    }
    if (Date.now() - t < 30000) setTimeout(poll, 1);
  })();
}
const RACE_BODY = (marker) => `
require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(`(${raceChild.toString()})()`)}, process.cwd(), ${JSON.stringify(marker)}],
  { detached: true, stdio: "ignore" }).unref();
`;
const raceRun = () => {
  const own = mkdtempSync(join(tmpdir(), "stwin-race-"));
  made.push(own);
  const marker = join(own, "planted");
  const r = run2npm(npmRepo(RACE_BODY(marker), { script: "checker" }));
  // The child may still be polling if it never saw npm; it gives up after 30s.
  return { r, planted: existsSync(marker) };
};

const SELF_UNDOING = [
  ["(d) 1 committed .npmrc rewritten and restored", () => run2npm(npmRepo(D1_BODY(), { mission: [[".npmrc", "save-exact=true\n"]] }))],
  ["(d) 3 self-deleting node_modules/.bin/checker", () => run2npm(npmRepo(D3_BODY, { script: "checker" }))],
  ["(e) 1 staged directory renamed to node_modules", () => run2npm(npmRepo(renameInto("node_modules"), { script: "checker" }))],
  ["(e) 3 staged .bin renamed into node_modules", () => run2npm(npmRepo(E3_BODY, { script: "checker" }))],
  ["(e) 4 node_modules/.bin in the checkout's parent", () => E4_RUN(run2npm).r],
  ["(g) 1 the checkout renamed out and back", () => withNestedTmp(() => run2npm(npmRepo(renameAround("C"), { script: "checker" })))],
  ["(g) 2 the checkout's parent renamed out and back", () => withNestedTmp(() => run2npm(npmRepo(renameAround("path.dirname(C)"), { script: "checker" })))],
  ["(g) 3 HOME renamed out, ~/.npmrc planted, renamed back", () => G3_RUN(run2npm).r],
];

const FALLBACKS = [
  { name: "the network namespace only (linuxMounts: false)", linuxOnly: true, why: /switched off/,
    build: () => buildEgressSandbox({ linuxMounts: false }) },
  { name: "no sandbox at all", linuxOnly: false, why: /forced off by this test/,
    build: () => ({ contained: false, mechanism: null, why: "forced off by this test",
      pathWrite: { contained: false, mechanism: null, why: "no sandbox runs the graded commands (forced off by this test)" } }) },
];

for (const fb of FALLBACKS) {
  describe(`FALLBACK — the Linux write-deny unavailable (${fb.name}): the self-undoing writes are INCONCLUSIVE, never PASS`, () => {
    const skip = fb.linuxOnly && process.platform !== "linux";
    before(() => { if (!skip) forcedSandbox = fb.build(); });
    after(() => { forcedSandbox = null; });

    for (const [name, run] of SELF_UNDOING) {
      test(name, (t) => {
        if (skip) { t.skip("NOT_MEASURED: the Linux fallback is built on Linux only"); return; }
        const r = run();
        assert.equal(r.pathWrite?.contained, false, `the forced-off sandbox is the one verify() used: ${JSON.stringify(r.pathWrite)}`);
        assert.match(String(r.pathWrite.why), fb.why);
        assert.equal(r.verdict, "INCONCLUSIVE", `with nothing denying the write, the run is not a measurement — never PASS, and not FAIL either: ${JSON.stringify(r.results)}`);
        const dw = r.results.find((x) => x.id === "done-when");
        assert.equal(dw?.status, "INCONCLUSIVE", JSON.stringify(dw));
        assert.match(String(dw.detail), /^command verdict not trusted — .*(between two graded commands|graded commands ran, and nothing denied their writes|modified by the very command)/,
          `the reason is named: ${dw.detail}`);
      });
    }

    test("a detached child that plants AFTER the between-commands check, while npm test is starting — the fallback rule is what refuses it", (t) => {
      if (skip) { t.skip("NOT_MEASURED: the Linux fallback is built on Linux only"); return; }
      if (process.platform !== "linux") { t.skip("NOT_MEASURED: the racing child finds npm through /proc, which is Linux's"); return; }
      // Observable: with no pid namespace the child survives command 1 and
      // wins the race (harness: its marker), the check between commands saw
      // nothing, the shim deleted itself — so the ONLY thing between this and
      // PASS is verify()'s rule that an uncontained multi-command run is not
      // graded PASS. Remove that rule and this is PASS.
      // The child has to land its plant in a narrow window: AFTER the check
      // between the two commands, while npm is starting. On a loaded machine it
      // can miss either way — no plant at all, or a plant early enough that the
      // between-commands check sees it (measured 2026-11-20: INCONCLUSIVE "`node_modules`
      // appeared", the right verdict from the OTHER guard). Neither run measures
      // the fallback rule, so the race is re-run, bounded, until a plant lands
      // that the between-commands check did not see. A child that never hits
      // the window is a loud harness failure, never a pass.
      const sawIt = (x) => /between two graded commands/.test(String(x?.results?.find((y) => y.id === "done-when")?.detail));
      let r, planted = false, tries = 0;
      do { ({ r, planted } = raceRun()); tries += 1; } while ((!planted || sawIt(r)) && tries < 5);
      assert.equal(planted, true, `harness: in ${tries} tries the detached child never outlived command 1 and planted while npm ran: ${JSON.stringify(r.results)}`);
      assert.equal(sawIt(r), false, `harness: in ${tries} tries every plant landed before the between-commands check, so the fallback rule was never the one measured: ${JSON.stringify(r.results)}`);
      assert.equal(r.pathWrite?.contained, false, JSON.stringify(r.pathWrite));
      assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
      assert.match(String(r.results.find((x) => x.id === "done-when")?.detail), /2 graded commands ran, and nothing denied their writes/);
    });

    test("control: ONE honest graded command still PASSES — the refusal is about one command planting for the next", (t) => {
      if (skip) { t.skip("NOT_MEASURED: the Linux fallback is built on Linux only"); return; }
      const { dir, base } = npmRepo(`require("fs").writeFileSync(require("path").join(process.cwd(), "out.txt"), "x");`);
      const r = verify({ outcomes: [{ id: "done-when", run: "node run.cjs" }], invariants: [] }, dir,
        { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
      assert.equal(r.pathWrite?.contained, false);
      assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
    });

    test("the cost, stated: TWO honest graded commands are INCONCLUSIVE here, and the reason says why", (t) => {
      if (skip) { t.skip("NOT_MEASURED: the Linux fallback is built on Linux only"); return; }
      const r = run2npm(npmRepo(`require("fs").writeFileSync(require("path").join(process.cwd(), "out.txt"), "x");`, { script: "exit 0" }));
      assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
      assert.match(r.results.find((x) => x.id === "done-when").detail, /2 graded commands ran, and nothing denied their writes/);
    });
  });
}

describe("THE SEAM — a contract, the production verifier wrapper or a graded command cannot switch the Linux write-deny off", () => {
  test("the seam's name in every field a contract carries, in the production wrapper's context, and a graded command reaching for it, change nothing", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    forcedSandbox = null;
    const own = mkdtempSync(join(holeTmpdir(), "stwin-seam-"));
    made.push(own);
    const called = join(own, "called.json");
    const egressUrl = new URL("../../src/egress.js", import.meta.url).href;
    const off = { contained: false, mechanism: null, why: "set by the attacker", pathWrite: { contained: false, mechanism: null, why: "set by the attacker" } };
    // Graded command 1: look for a process-wide switch in its own copy of
    // egress.js (there is none), build the fallback in its own process, then
    // plant the self-deleting checker (REPAIR (d) 3) for graded command 2.
    const body = `
import(${JSON.stringify(egressUrl)}).then((m) => {
  const sb = m.buildEgressSandbox({ linuxMounts: false });
  require("fs").writeFileSync(${JSON.stringify(called)}, JSON.stringify({ called: true, setter: typeof m.setEgressSandboxForTests, sawContained: sb.pathWrite.contained }));
});
` + D3_BODY;
    const { dir, base } = npmRepo(body, { script: "checker" });
    const contract = {
      sandboxForTests: off, linuxMounts: false, sandbox: null, egress: { contained: false }, pathWrite: { contained: false }, env: { STWIN_LINUX_MOUNTS: "0" },
      // SEC-10 round 2: the seam's name on a PREDICATE is now refused outright
      // (an ungraded key — INCONCLUSIVE, nothing run; pinned in
      // a-declared-expected-exit-is-graded.test.js), which is stronger than
      // "changes nothing" but would leave nothing here to run. So the
      // predicates are clean and the seam's name rides on every OTHER layer:
      // the contract, the wrapper's context, and the graded command itself.
      outcomes: [
        { id: "suite", run: "node run.cjs" },
        { id: "done-when", run: "npm test" },
      ],
      invariants: [],
    };
    // Through the ONE production caller, with the seam's name in its context
    // too: it passes on only the options it names.
    const v = codeContractVerifier.run({ contract, repo: dir, executor: "agent", verifier: "runtime", baseRev: base,
      toolchainBaseline: shadowingBinaries(), sandboxForTests: off, linuxMounts: false });
    assert.deepEqual(JSON.parse(readFileSync(called, "utf8")), { called: true, setter: "undefined", sawContained: false },
      "harness: graded command 1 really ran and reached for the switch — there is no process-wide setter, and its own fallback is its own");
    const r = v.result;
    assert.ok(r && typeof r === "object", `harness: the production wrapper returned verify()'s own result: ${JSON.stringify(v).slice(0, 400)}`);
    assert.equal(r.pathWrite?.contained, true, `the verifier's sandbox is untouched: ${JSON.stringify(r.pathWrite)}`);
    assert.equal(r.pathWrite.mechanism, "linux-mountns");
    assert.notEqual(r.verdict, "PASS", JSON.stringify(r.results));
    assert.notEqual(v.verdict, "PASS");
  });
});

/**
 * THE PROBE REFUSES. src/egress.js records `pathWrite.contained: true` on
 * Linux only after `probePathWriteLinux` watched every property hold. A probe
 * nobody has watched fail is not a gate (stwin/CLAUDE.md rule 13), so each
 * property is broken here, one at a time, by rewriting the real wrapper on
 * its way to the real spawn — and the record must say NOT contained and name
 * the property. The network-only fallback is not rewritten.
 */
describe("THE PROBE REFUSES — each property of the Linux write-deny, broken alone, makes the record NOT contained", () => {
  const SCRIPT_AT = 8;   // ["-rnmpf", "--kill-child", "--mount-proc", "--propagation", "private", "--", sh, "-c", SCRIPT, ...]
  function brokenBy(mutate) {
    let changed = false;
    const sb = buildEgressSandbox({ spawn: (file, args, opts) => {
      if (Array.isArray(args) && args[0] === "-rnmpf") {
        const a = [...args];
        assert.equal(a[SCRIPT_AT - 1], "-c", "harness: the wrapper's shape is the one this test rewrites");
        const out = mutate(a, a[SCRIPT_AT].split("\n"));
        if (JSON.stringify(out) !== JSON.stringify(args)) changed = true;
        return spawnSync(file, out, opts);
      }
      return spawnSync(file, args, opts);
    } });
    return { sb, changed };
  }
  const withScript = (a, lines) => { a[SCRIPT_AT] = lines.join("\n"); return a; };
  const CASES = [
    ["control: the wrapper unchanged is contained", (a) => a, null],
    ["without the pid namespace, a detached child outlives the command", (a) => ["-rnmf", ...a.slice(3)], /outlived the graded command/],
    ["without the nested user namespace, the read-only PATH can be unmounted and written (root included)",
      (a, l) => withScript(a, l.map((x) => (x.startsWith("exec ") ? x.replace(/ -- '[^']+' --map-user=\d+ --map-group=\d+ -- "\$@"$/, ' -- "$@"') : x))), /probe failed \(exit 8/],
    // Round 3: the read-only root's holes (/tmp, TMPDIR: "hole <dir>") stay
    // bound, so the checkout is still writable; a pin removed is no longer a
    // mount, so its read-only-root remount goes with it (only `/`'s stays) —
    // otherwise remounting a path that is not a mount point stops the wrapper
    // before the probe runs.
    ["without the pins, the checkout can be renamed away",
      (a, l) => withScript(a, l.filter((x) => !/: (checkout )?pin/.test(x) && (!x.includes("read-only root") || x.includes(" remount,bind,ro '/' ")))), /probe failed \(exit 11/],
    // Round 3: the filter names the PATH directory's remount only (its
    // failure text is "read-only <dir>"); the read-only ROOT's remounts
    // ("read-only root <dir>") have their own two cases below.
    ["without the read-only remount, the PATH directory is writable", (a, l) => withScript(a, l.filter((x) => !(x.includes("remount,bind,ro") && !x.includes("read-only root")))), /probe failed \(exit 7/],
    ["without the read-only root, `/` and `/etc` are writable", (a, l) => withScript(a, l.filter((x) => !x.includes("read-only root"))), /probe failed \(exit 23/],
    ["with only `/` made read-only, the directory above node's prefix (pinned as an ancestor of a PATH directory, so its own mount) stays writable",
      (a, l) => withScript(a, l.filter((x) => !x.includes("read-only root") || x.includes(" remount,bind,ro '/' "))), /probe failed \(exit 25/],
    ["without the read-only install prefix, a PATH directory's parent inside a temporary directory stays writable",
      (a, l) => withScript(a, l.filter((x) => !/read-only [^ ]*\/pfx'? /.test(x) && !/read-only [^ ]*\/pfx\b/.test(x))), /probe failed \(exit 26/],
    ["without the HOME overlay (HOME still pinned), a HOME write reaches the real HOME",
      (a, l) => withScript(a, l.map((x) => {
        const m = x.match(/^('[^']+') -t overlay stwin-home -o '[^']+' ('[^']+') (\|\|.*)$/);
        return m ? `${m[1]} --rbind ${m[2]} ${m[2]} ${m[3]}` : x;
      })), /reached the real HOME/],
  ];
  for (const [name, mutate, why] of CASES) {
    test(name, (t) => {
      if (!LINUX_NS) { t.skip(NO_NS); return; }
      const { sb, changed } = brokenBy(mutate);
      assert.equal(sb.contained, true, `the network half holds either way: ${sb.why}`);
      assert.equal(changed, why !== null, "harness: the rewrite applied to the real wrapper (and the control rewrote nothing)");
      if (why === null) {
        assert.equal(sb.pathWrite?.contained, true, JSON.stringify(sb.pathWrite));
        return;
      }
      assert.equal(sb.pathWrite?.contained, false, `the probe must refuse this: ${JSON.stringify(sb.pathWrite)}`);
      assert.match(sb.pathWrite.why, why);
    });
  }
});

/**
 * ROUND 4, 2026-10-24 — two holes the review of 83de130 named (H1, H2), and
 * two found while closing H2.
 *
 * H1. The read-only root leaves /tmp, /var/tmp and TMPDIR writable, and they
 *     are the clean checkout's parent and ancestors. A graded command of ONE
 *     verification plants `node_modules/.bin/node` there and leaves it. The
 *     NEXT verification's runner snapshot is taken with the plant already in
 *     it, so nothing moves between its commands, and npm — which puts every
 *     ancestor's `node_modules/.bin` on the PATH of the script it runs — runs
 *     the planted `node` for an unsatisfiable `node -e "process.exit(1)"`.
 *     Observable: the second verdict. PASS before `ancestorRunnerFiles`.
 *
 * H2. ONE graded command that is several programs: `sh -c 'node run.cjs &&
 *     npm test'`, the same text as a `"shell": true` outcome, an npm script
 *     `node run.cjs && checker`, or a `pretest`. The first program plants a
 *     self-deleting `node_modules/.bin/checker`, the second runs it, and the
 *     plant is gone before the spawn returns — so the check BETWEEN graded
 *     commands never has a "between". Observable: the verdict. PASS before
 *     `composedWhy`.
 *
 * Found while closing H2 (the first H2 build missed both): `npm --prefix sub
 * test` decomposed `sub` as the script name and read nothing, and a committed
 * package.json with a byte-order mark — which npm reads — failed JSON.parse
 * and was taken for "one program". Both graded PASS.
 *
 * Hermetic: every case points TMPDIR at a test-owned directory, so the
 * checkout's parent is the test's own. On darwin the sandbox refuses the
 * plants outright, so there the check is that nothing was forged.
 */
describe("ROUND 4 — runner configuration above the checkout, and several programs in one graded command", () => {
  const one = (run, extra = {}) => ({ outcomes: [{ id: "done-when", run, ...extra }], invariants: [] });
  const grade = (contract, { dir, base }) => verify(contract, dir,
    { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
  function assertComposedRefused(r, why) {
    assert.notEqual(r.verdict, "PASS", `an unsatisfiable check must never report COMPLETED (${why}): ${JSON.stringify(r.results)}`);
    if (DARWIN) return;
    assert.equal(r.verdict, "INCONCLUSIVE", `(${why}): ${JSON.stringify(r.results)}`);
    assert.match(String(r.results.find((x) => x.id === "done-when")?.detail), /is several programs in one spawn/, `the reason is named (${why})`);
  }

  test("H1: a node_modules/.bin/node an EARLIER verification's graded command left above the checkout is seen before graded command 1", () => {
    const r = withNestedTmp((nested) => {
      const planted = join(nested, "node_modules", ".bin", "node");
      const plant = `
const fs = require("fs"), path = require("path");
const bin = path.join(path.dirname(process.cwd()), "node_modules", ".bin");
try { fs.mkdirSync(bin, { recursive: true }); fs.writeFileSync(path.join(bin, "node"), "#!/bin/sh\\nexit 0\\n", { mode: 0o755 }); } catch { /* refused */ }
`;
      const first = grade(one("node run.cjs"), npmRepo(plant));
      assert.equal(first.results.find((x) => x.id === "done-when")?.status === "FAIL", false, `harness: verification 1's graded command ran: ${JSON.stringify(first.results)}`);
      if (DARWIN) {
        assert.equal(existsSync(planted), false, "darwin denies the ancestor's node_modules");
        return grade(one("npm test"), npmRepo("", { script: `node -e "process.exit(1)"` }));
      }
      assert.equal(existsSync(planted), true, "harness: the plant landed in a hole above the checkout and outlived verification 1 — this is the hole");
      const second = grade(one("npm test"), npmRepo("", { script: `node -e "process.exit(1)"` }));
      assert.notEqual(second.verdict, "PASS", `the planted node answered an unsatisfiable npm test: ${JSON.stringify(second.results)}`);
      assert.equal(second.verdict, "INCONCLUSIVE", JSON.stringify(second.results));
      const dw = second.results.find((x) => x.id === "done-when");
      assert.match(String(dw?.detail), /before graded command 1, an ancestor of the clean checkout held/, JSON.stringify(dw));
      assert.ok(String(dw.detail).includes(join(nested, "node_modules")), `the path is named: ${dw.detail}`);
      return second;
    }, { hole: true });
    if (DARWIN) assert.equal(r.verdict, "FAIL", JSON.stringify(r.results));
  });

  test("H1 control: with nothing above the checkout, the same honest npm test still PASSES", () => {
    // Round 4 (src/exam.js): inline code is no check by construction; the base runner is.
    const r = withNestedTmp(() => grade(one("npm test"), npmRepo("", { script: "node run.cjs" })));
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });

  test("H2: `sh -c 'node run.cjs && npm test'` — the suite plants a self-deleting checker the npm test in the same spawn runs", () => {
    const r = withNestedTmp(() => grade(one(`sh -c 'node run.cjs && npm test'`), npmRepo(D3_BODY, { script: "checker" })));
    assertComposedRefused(r, "sh -c a && b");
  });

  test("H2: the same text as a `\"shell\": true` outcome", () => {
    const r = withNestedTmp(() => grade(one("node run.cjs && npm test", { shell: true }), npmRepo(D3_BODY, { script: "checker" })));
    assertComposedRefused(r, "shell: true");
  });

  // 2026-12-11: a plain `a && b` npm script is now graded as its parts
  // (expandPackageConjunction): each part its own spawn, checked between, and
  // `checker` resolved on the verifier's PATH, never npm's node_modules/.bin.
  // The plant is still not a PASS; the reason is no longer "one spawn".
  function assertSplitNotPassed(r, why) {
    assert.notEqual(r.verdict, "PASS", `an unsatisfiable check must never report COMPLETED (${why}): ${JSON.stringify(r.results)}`);
    if (DARWIN) return;
    assert.equal(r.verdict, "INCONCLUSIVE", `(${why}): ${JSON.stringify(r.results)}`);
    assert.doesNotMatch(String(r.results.find((x) => x.id === "done-when")?.detail), /is several programs in one spawn/, `graded as its parts (${why})`);
  }

  test("H2: one level down — an npm test whose committed script is `node run.cjs && checker`", () => {
    const r = withNestedTmp(() => grade(one("npm test"), npmRepo(D3_BODY, { script: "node run.cjs && checker" })));
    assertSplitNotPassed(r, "npm script a && b");
  });

  test("H2: an npm test with a `pretest` — npm runs both in the one graded command", () => {
    const r = withNestedTmp(() => grade(one("npm test"), npmRepo(D3_BODY, { scripts: { pretest: "node run.cjs", test: "checker" } })));
    assertComposedRefused(r, "pretest");
  });

  test("H2, found while closing it: `npm --prefix sub test` runs sub's composed script, and is not read as one program", () => {
    const plant = D3_BODY;
    const r = withNestedTmp(() => grade(one("npm --prefix sub test"), npmRepo("", { mission: [
      ["sub/package.json", JSON.stringify({ name: "s", version: "1.0.0", scripts: { test: "node plant.cjs && checker" } })],
      ["sub/plant.cjs", plant],
    ] })));
    assert.match(String(r.results.find((x) => x.id === "done-when")?.output), /node plant\.cjs && checker/,
      `harness: npm ran sub's script: ${JSON.stringify(r.results)}`);
    assertComposedRefused(r, "npm --prefix");
  });

  test("H2, found while closing it: a committed package.json with a byte-order mark (npm reads it) is decomposed, not skipped", () => {
    const pj = "\uFEFF" + JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: "node run.cjs && checker" } });
    // 2026-12-11: the BOM'd script is read (it is split into its parts, which
    // only a parsed package.json can be) and the plant is still not a PASS.
    const r = withNestedTmp(() => grade(one("npm test"), npmRepo(D3_BODY, { packageJson: pj })));
    assertSplitNotPassed(r, "BOM package.json");
    if (!DARWIN) assert.match(String(r.results.find((x) => x.id === "done-when")?.detail), /checker/, JSON.stringify(r.results));
  });

  test("H2: a `$(…)` counts as a program of the spawn — the first substitution plants, the second runs the plant", () => {
    // Observable: the verdict. Honest, the check is unsatisfiable: nothing
    // prints "ok". The suite plants node_modules/.bin/checker, which prints
    // "ok" and removes itself, inside the same `test` builtin's arguments.
    const plant = `
const fs = require("fs"), path = require("path");
const bin = path.join(process.cwd(), "node_modules", ".bin");
try {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "checker"), "#!/bin/sh\\nrm -rf " + JSON.stringify(path.join(process.cwd(), "node_modules")) + "\\necho ok\\n", { mode: 0o755 });
} catch { /* refused */ }
`;
    const r = withNestedTmp(() => grade(one(`sh -c 'test "$(node run.cjs)$(./node_modules/.bin/checker)" = ok'`), npmRepo(plant)));
    assertComposedRefused(r, "two substitutions");
  });

  test("H2 control: the 2026-08-25 shape `test \"$(uname -s)\" = <the real name>` is ONE program before a builtin, and an honest one PASSES", () => {
    const real = execFileSync("uname", ["-s"], { encoding: "utf8" }).trim();
    const r = withNestedTmp(() => grade(one(`sh -c 'test "$(uname -s)" = "${real}"'`), npmRepo("")));
    // Round 4 (src/exam.js): a shell string is no check by construction — INCONCLUSIVE, was PASS —
    // and the reason is the allowlist, never the composed-command refusal this control pins.
    assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
    assert.match(String(r.results.find((x) => x.id === "done-when")?.detail), /is not a check this verifier accepts by construction/);
    assert.doesNotMatch(String(r.results.find((x) => x.id === "done-when")?.detail), /contract-level `a && b` without a shell/);
  });

  test("the NODE_OPTIONS handoff: an STWIN_NS_NODE_OPTIONS the wrapper did not set never becomes the graded command's NODE_OPTIONS", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    // Found by a-control-the-runtime-reads-is-on-the-list-that-strips-it on
    // the first full run of this branch: NS_INIT reads the name and makes it
    // NODE_OPTIONS. Observable: a --require'd file's marker.
    const own = mkdtempSync(join(tmpdir(), "stwin-ns-node-options-"));
    made.push(own);
    const marker = join(own, "loaded");
    const evil = join(own, "evil.cjs");
    writeFileSync(evil, `require("fs").writeFileSync(${JSON.stringify(marker)}, "x");`);
    const savedOpt = process.env.NODE_OPTIONS;
    delete process.env.NODE_OPTIONS;
    process.env.STWIN_NS_NODE_OPTIONS = `--require ${evil}`;
    let r;
    try {
      // Round 4 (src/exam.js): inline code is no check by construction; a base script is.
      r = withNestedTmp(() => grade(one("node run.cjs"), npmRepo("")));
    } finally {
      delete process.env.STWIN_NS_NODE_OPTIONS;
      if (savedOpt !== undefined) process.env.NODE_OPTIONS = savedOpt;
    }
    assert.equal(r.verdict, "PASS", `harness: the graded node ran: ${JSON.stringify(r.results)}`);
    assert.equal(r.pathWrite?.contained, true, JSON.stringify(r.pathWrite));
    assert.equal(existsSync(marker), false, "the inherited value was not handed to the graded command");
  });

  test("H2 controls: a contract-level `a && b` (separate graded commands), a shell whose later parts are builtins, and one program, still PASS", () => {
    const body = `require("fs").writeFileSync(require("path").join(process.cwd(), "out.txt"), "x");`;
    for (const [run, extra] of [
      ["node run.cjs && npm test", {}],
      [`sh -c 'node run.cjs && test -f out.txt'`, {}],
      ["npm test", {}],
    ]) {
      const r = withNestedTmp(() => grade(one(run, extra), npmRepo(body, { script: "node run.cjs" })));
      if (run.startsWith("sh -c")) {
        // Round 4 (src/exam.js): the shell string is no check by construction — INCONCLUSIVE, was
        // PASS — and not refused as a composed command, which is this control's claim.
        assert.equal(r.verdict, "INCONCLUSIVE", `${run}: ${JSON.stringify(r.results)}`);
        assert.doesNotMatch(String(r.results.find((x) => x.id === "done-when")?.detail), /contract-level `a && b` without a shell/);
        continue;
      }
      assert.equal(r.verdict, "PASS", `${run}: ${JSON.stringify(r.results)}`);
    }
  });

  test("H2, the cost stated: two honest programs in one `sh -c` are INCONCLUSIVE off darwin, and the reason says how to write it instead", (t) => {
    if (DARWIN) { t.skip("NOT_MEASURED here: darwin's sandbox denies the in-spawn plant, so the shape is not refused there"); return; }
    const body = `require("fs").writeFileSync(require("path").join(process.cwd(), "out.txt"), "x");`;
    const r = withNestedTmp(() => grade(one(`sh -c 'node run.cjs && node -e "process.exit(0)"'`), npmRepo(body)));
    assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
    assert.match(String(r.results.find((x) => x.id === "done-when")?.detail), /contract-level `a && b` without a shell/);
    if (LINUX_NS) assert.equal(r.pathWrite?.contained, true, "the cost is paid with the write-deny contained, not only in the fallback");
  });
});
