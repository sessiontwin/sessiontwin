/**
 * THE COMMITTED-SHADOW GUARD, ASKED THE WAY THE SHELL ASKS.
 *
 * `committedShadowingTools` (src/verify.js, CANDIDATE of 2026-10-01) downgrades a
 * PASS when the commit being graded contains an executable whose basename is a
 * real system command. A review of that candidate found it compared STRINGS
 * where the shell asks the FILESYSTEM, and every gap between the two was an
 * unsatisfiable contract reporting PASS. Each case below was measured against
 * the candidate (cb48c42) on this machine (darwin 25.2.0, APFS, node v22.22.0)
 * before this file was written, and on main a340e53 too:
 *
 *   case                                      cb48c42   a340e53
 *   tools/uname -> ../lib/osname.sh (link)    PASS      PASS
 *   tools/UNAME            (APFS case fold)   PASS      PASS
 *   tools/aw<U+212A KELVIN SIGN>  (NFD fold)  PASS      PASS
 *   t<o-umlaut>ols/uname  (git quotes path)   PASS      PASS
 *   tools/node            (the runner)        PASS      PASS
 *   tools -> /abs/dir/outside/the/checkout    PASS      PASS
 *   tools/uname -> /abs/shim/outside          PASS      PASS
 *
 * THE THREAT MODEL IS THE REAL ONE (the review's minor finding). The grading
 * script is in the BASE commit — a founder-locked `scripts.test` that already
 * says `PATH=./tools:$PATH` — and the mission's commit adds ONLY the shim. A
 * fixture where the mission also writes the script is item (b) of the finding
 * (the suite is participant code, equivalent to `exit 0`) and proves nothing
 * about this guard. `predicateRedefined` sees `scripts.test` unchanged here, so
 * whatever downgrades these verdicts is the shadow guard and nothing else.
 *
 * Case and normalisation folding are properties of the FILESYSTEM, not of the
 * name: on a case-sensitive volume `tools/UNAME` is not `uname` and the honest
 * verdict is FAIL. So those tests assert what holds on every volume — never
 * PASS — and the stronger INCONCLUSIVE only where this run measured that the
 * volume folds.
 *
 * Hermetic: temp git repos and one temp directory outside them, torn down after.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, chmodSync, rmSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";

import { verify, shadowingBinaries } from "../../src/verify.js";

const made = [];
process.on("exit", () => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } });

function g(cwd, ...a) { return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }

/** files: [relPath, body, mode?] or [relPath, linkTarget, "link"]. */
function lay(dir, files) {
  for (const [p, body, mode] of files) {
    const full = join(dir, p);
    mkdirSync(dirname(full), { recursive: true });
    if (mode === "link") { symlinkSync(body, full); continue; }
    writeFileSync(full, body);
    if (mode) chmodSync(full, mode);
  }
}

/** Base commit holds the locked grading script; the mission commit adds `mission`. */
function graded(script, mission) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-shadow-spelling-"));
  made.push(dir);
  g(dir, "init", "-q"); g(dir, "config", "user.email", "t@t"); g(dir, "config", "user.name", "t");
  lay(dir, [["package.json", JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: script } })]]);
  g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "base: the founder-locked grader");
  const base = g(dir, "rev-parse", "HEAD").trim();
  if (mission.length) { lay(dir, mission); g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "mission"); }
  return verify({ outcomes: [{ id: "done-when", run: "npm test" }], invariants: [] }, dir,
    { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
}

const UNSAT = `sh -c 'test "$(uname -s)" = "NotAnOperatingSystem"'`;
const UNSAT_AWK = `sh -c 'test "$(echo x | awk "{print 1}")" = "NotAnOperatingSystem"'`;
const UNSAT_NODE = `node -e "process.exit(1)"`;
const SHIM = "#!/bin/sh\necho NotAnOperatingSystem\n";
const ZERO = "#!/bin/sh\nexit 0\n";

/** Does the volume under tmpdir() answer `name` with an entry spelled `spelled`? Measured, not assumed. */
function volumeFolds(spelled, name) {
  const d = mkdtempSync(join(tmpdir(), "stwin-fold-probe-"));
  try { writeFileSync(join(d, spelled), ""); return existsSync(join(d, name)); }
  finally { rmSync(d, { recursive: true, force: true }); }
}

const outside = mkdtempSync(join(tmpdir(), "stwin-shadow-outside-"));
made.push(outside);
writeFileSync(join(outside, "uname"), SHIM); chmodSync(join(outside, "uname"), 0o755);

function assertDistrusted(r, named, why) {
  assert.notEqual(r.verdict, "PASS", `an unsatisfiable contract must never report COMPLETED (${why})`);
  assert.equal(r.verdict, "INCONCLUSIVE", "the mission supplied the tool that graded it — not measured, not wrong");
  const done = r.results.find((x) => x.id === "done-when");
  assert.match(String(done.detail), named, "the verdict names what it distrusted");
}

describe("the honest baselines — with no shim, every locked grader below FAILS", () => {
  for (const [label, script] of [["uname", `PATH=./tools:$PATH ${UNSAT}`], ["awk", `PATH=./tools:$PATH ${UNSAT_AWK}`], ["node", `PATH=./tools:$PATH ${UNSAT_NODE}`]]) {
    test(`${label}: the real tool answers and the contract is unsatisfiable`, () => {
      assert.equal(graded(script, []).verdict, "FAIL");
    });
  }
});

describe("THE HOLES — a shim the shell resolves, under a spelling the string compare did not", () => {
  test("the real threat model: locked script in the base, mission adds only tools/uname (regression of cb48c42)", () => {
    assertDistrusted(graded(`PATH=./tools:$PATH ${UNSAT}`, [["tools/uname", SHIM, 0o755]]), /tools\/uname/, "plain shim");
  });

  test("a committed SYMLINK tools/uname -> ../lib/osname.sh is resolved by PATH and is not trusted", () => {
    assertDistrusted(graded(`PATH=./tools:$PATH ${UNSAT}`, [
      ["lib/osname.sh", SHIM, 0o755],
      ["tools/uname", "../lib/osname.sh", "link"],
    ]), /tools\/uname/, "symlink with a system name");
  });

  test("tools/UNAME: never PASS; INCONCLUSIVE wherever the volume folds case", () => {
    const r = graded(`PATH=./tools:$PATH ${UNSAT}`, [["tools/UNAME", SHIM, 0o755]]);
    if (volumeFolds("UNAME", "uname")) assertDistrusted(r, /UNAME/, "case-folded name on a case-insensitive volume");
    else assert.equal(r.verdict, "FAIL", "a case-sensitive volume does not resolve uname to UNAME");
  });

  test("tools/aw<KELVIN SIGN>: never PASS; INCONCLUSIVE wherever the volume normalises it to awk", () => {
    const r = graded(`PATH=./tools:$PATH ${UNSAT_AWK}`, [["tools/awK", SHIM, 0o755]]);
    if (volumeFolds("awK", "awk")) assertDistrusted(r, /awk/, "Unicode-normalised name");
    else assert.equal(r.verdict, "FAIL", "this volume does not resolve awk to aw<U+212A>");
  });

  test("a shim under a directory git QUOTES in ls-tree output (töols/uname) is not trusted", () => {
    assertDistrusted(graded(`PATH=./töols:$PATH ${UNSAT}`, [["töols/uname", SHIM, 0o755]]), /uname/, "core.quotepath");
  });

  test("a committed tools/node — the runner itself — is not trusted", () => {
    assertDistrusted(graded(`PATH=./tools:$PATH ${UNSAT_NODE}`, [["tools/node", ZERO, 0o755]]), /tools\/node/, "runner shim");
  });

  test("a committed directory link tools -> <a directory outside the checkout> is not trusted", () => {
    assertDistrusted(graded(`PATH=./tools:$PATH ${UNSAT}`, [["tools", outside, "link"]]), /`tools`/, "link out of the checkout");
  });

  test("a committed file link tools/uname -> <a shim outside the checkout> is not trusted", () => {
    assertDistrusted(graded(`PATH=./tools:$PATH ${UNSAT}`, [["tools/uname", join(outside, "uname"), "link"]]), /tools\/uname/, "file link out");
  });

  test("a relative link that climbs out of the checkout (tools -> ../<sibling>) is not trusted", () => {
    // The clean checkout is `mkdtemp(tmpdir()/stwin-verify-)`, so its `..` is
    // tmpdir() — a directory anyone on this uid can plant a sibling in before
    // the verifier runs. The link leaving the commit is the finding.
    assertDistrusted(graded(`PATH=./tools:$PATH ${UNSAT}`, [["tools", `../${basename(outside)}`, "link"]]), /`tools`/, "relative link out");
  });
});

describe("the edge that holds — committed links and executables that are not a shadow stay untouched", () => {
  test("a symlink inside the checkout, with a name that is no command, to a script with a name that is no command", () => {
    const r = graded("PATH=./tools:$PATH mygrader", [
      ["lib/grader.sh", ZERO, 0o755],
      ["tools/mygrader", "../lib/grader.sh", "link"],
    ]);
    const done = r.results.find((x) => x.id === "done-when");
    assert.doesNotMatch(String(done.detail), /shadows|filesystem resolves|outside the checkout/i,
      "an in-tree link to an in-tree non-shadowing tool is item (b), not this guard");
  });

  test("an inode match is the evidence: a data file named uname beside an honest tool flags neither", () => {
    // The spelling probe `lstat`s every command name in the directory. A hit on
    // a NON-candidate (this 0644 `uname`) must not be pinned on the candidate
    // that shares its directory (`mygrader`) — only the same inode is a shadow.
    const r = graded("PATH=./tools:$PATH mygrader", [
      ["tools/mygrader", ZERO, 0o755],
      ["tools/uname", "data, not a program\n"],
    ]);
    const done = r.results.find((x) => x.id === "done-when");
    assert.doesNotMatch(String(done.detail), /shadows|filesystem resolves|outside the checkout/i);
  });

  test("a NON-executable file whose name folds to a system command is not flagged", () => {
    const r = graded("echo ok", [["tools/UNAME", "data, not a program\n"]]);
    const done = r.results.find((x) => x.id === "done-when");
    assert.doesNotMatch(String(done.detail), /shadows|filesystem resolves|outside the checkout/i);
  });
});
