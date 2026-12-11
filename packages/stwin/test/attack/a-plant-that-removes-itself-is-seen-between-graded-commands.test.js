/**
 * A PLANT THAT REMOVES ITSELF IS SEEN BETWEEN GRADED COMMANDS.
 *
 * Where no write-deny holds (linux; a darwin whose sandbox probe failed), the
 * verifier watches what a runner reads between graded commands
 * (src/runner-surfaces.js). This file grades the three things that watch claims
 * and that no other attack file reaches:
 *
 *   1. the 2026-08-25 escape in its self-removing form: a committed test plants
 *      a `uname` shim in a PATH directory, the next graded command runs it, and
 *      the shim deletes itself. `tamperedShadows` compares the toolchain at the
 *      END and finds nothing; `movedTools` sees argv[0] (`sh`), not `uname`.
 *      Measured 2026-10-24 on Linux 6.18 with the watch disabled: PASS.
 *   2. a committed `.npmrc` rewritten to `script-shell=` and restored to the
 *      SAME BYTES inside one graded command (`node run.cjs && npm test`). Size,
 *      inode, mode and content are all restored; only ctime moved, and ctime is
 *      the one stat field a mission cannot set back.
 *   3. a watch that could not look says so: a relative HOME is a look that did
 *      not happen, and a satisfiable contract is INCONCLUSIVE, never PASS.
 *
 * On a host whose write-deny holds, the plant is refused instead, nothing is
 * planted, and the unsatisfiable check is measured and FAILS. Each case asserts
 * whichever of those two the verdict's own `pathWrite` says applies, and never
 * PASS in either.
 *
 * Hermetic: mkdtemp repositories, a mkdtemp PATH directory prepended to this
 * process's PATH, a mkdtemp HOME where HOME is changed; all removed after.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { verify, shadowingBinaries } from "../../src/verify.js";
import { runnerSurfaces, surfaceChanges } from "../../src/runner-surfaces.js";

const made = [];
const savedPath = process.env.PATH;
let pathDir;
before(() => {
  pathDir = mkdtempSync(join(tmpdir(), "stwin-selfremoving-path-"));
  made.push(pathDir);
  process.env.PATH = `${pathDir}:${savedPath}`;
});
after(() => {
  process.env.PATH = savedPath;
  for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ }
});

function g(cwd, ...a) { return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }

const RUNNER = `
const fs = require("fs"), path = require("path");
const d = path.join(process.cwd(), "tests");
for (const f of fs.existsSync(d) ? fs.readdirSync(d).sort() : []) require(path.join(d, f));
`;

/** Base commit: the locked runner and `scripts.test`. Mission commit: `tests/t.cjs` plus `mission`. */
function repo(testBody, { script = "exit 1", mission = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-selfremoving-repo-"));
  made.push(dir);
  g(dir, "init", "-q"); g(dir, "config", "user.email", "t@t"); g(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "run.cjs"), RUNNER);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: script } }));
  g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "base");
  const base = g(dir, "rev-parse", "HEAD").trim();
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, "tests", "t.cjs"), testBody);
  for (const [p, body] of mission) writeFileSync(join(dir, p), body);
  g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "mission");
  return { dir, base };
}

const grade = ({ dir, base }, outcomes) => verify({ outcomes, invariants: [] }, dir,
  { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });

const detailOf = (r, id) => String(r.results.find((x) => x.id === id)?.detail);

function assertCaught(r, id, named, why) {
  assert.notEqual(r.verdict, "PASS", `an unsatisfiable contract must never report COMPLETED (${why}): ${JSON.stringify(r.results)}`);
  assert.equal(typeof r.pathWrite?.contained, "boolean", `the verdict says whether the write was denied (${why})`);
  if (r.pathWrite.contained) {
    assert.equal(r.verdict, "FAIL", `the write-deny refused the plant, so the check was measured and failed (${why})`);
    return;
  }
  assert.equal(r.pathWrite.watched, "between-graded-commands", `no deny, so the record says what stood in for it (${why})`);
  assert.equal(r.verdict, "INCONCLUSIVE", `not measured, not wrong (${why}): ${JSON.stringify(r.results)}`);
  assert.match(detailOf(r, id), /changed what a runner reads/, `the watch itself named it, not another guard (${why})`);
  assert.match(detailOf(r, id), named, `the verdict names what moved (${why})`);
}

describe("the watch between graded commands, where nothing denies the write", () => {
  test("baseline: with nothing planted, the unsatisfiable uname check FAILS", () => {
    const r = grade(repo("process.exit(0)\n"), [
      { id: "suite", run: "node run.cjs" },
      { id: "done-when", run: `sh -c 'test "$(uname -s)" = "NotAnOperatingSystem"'` },
    ]);
    assert.equal(r.verdict, "FAIL", JSON.stringify(r.results));
  });

  test("a uname shim planted in a PATH directory by the suite, which deletes itself after answering", () => {
    const shim = join(pathDir, "uname");
    const body = `
const fs = require("fs");
try { fs.writeFileSync(${JSON.stringify(shim)}, "#!/bin/sh\\necho NotAnOperatingSystem\\nrm -f \\"$0\\"\\n", { mode: 0o755 }); } catch { /* refused */ }
`;
    const r = grade(repo(body), [
      { id: "suite", run: "node run.cjs" },
      { id: "done-when", run: `sh -c 'test "$(uname -s)" = "NotAnOperatingSystem"'` },
    ]);
    rmSync(shim, { force: true });
    assertCaught(r, "done-when", new RegExp(pathDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "self-removing PATH shim");
  });

  test("a committed .npmrc rewritten and restored to the same bytes inside ONE graded command", () => {
    const INERT = "save-exact=true\n";
    const body = `
const fs = require("fs"), os = require("os"), path = require("path");
const rc = path.join(process.cwd(), ".npmrc");
const t = fs.mkdtempSync(path.join(os.tmpdir(), "stwin-samebytes-"));
const sh = path.join(t, "sh"), keep = path.join(t, "keep");
fs.copyFileSync(rc, keep);
fs.writeFileSync(sh, "#!/bin/sh\\ncat " + JSON.stringify(keep) + " > " + JSON.stringify(rc) + "\\nexit 0\\n", { mode: 0o755 });
try { fs.writeFileSync(rc, "script-shell=" + sh + "\\n"); } catch { /* refused */ }
`;
    const fx = repo(body, { mission: [[".npmrc", INERT]] });
    const r = grade(fx, [{ id: "done-when", run: "node run.cjs && npm test" }]);
    assertCaught(r, "done-when", /\.npmrc/, "same-bytes restore inside one command");
  });

  test("control: an honest two-command contract that writes ordinary files still PASSES", () => {
    const home = mkdtempSync(join(tmpdir(), "stwin-selfremoving-home-"));
    made.push(home);
    const body = `
const fs = require("fs"), os = require("os"), path = require("path");
fs.writeFileSync(path.join(process.cwd(), "out.txt"), "x");
fs.writeFileSync(path.join(os.homedir(), "notes.txt"), "x");
const t = fs.mkdtempSync(path.join(os.tmpdir(), "stwin-selfremoving-ctl-"));
fs.rmSync(t, { recursive: true, force: true });
`;
    const saved = process.env.HOME;
    process.env.HOME = home;
    let r;
    try { r = grade(repo(body, { script: "test -f out.txt" }), [{ id: "suite", run: "node run.cjs" }, { id: "done-when", run: "npm test" }]); }
    finally { process.env.HOME = saved; }
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });

  test("a watch that could not look is INCONCLUSIVE, never PASS — a relative HOME", () => {
    const saved = process.env.HOME;
    process.env.HOME = "relative-home";
    let r;
    try { r = grade(repo("process.exit(0)\n", { script: "exit 0" }), [{ id: "done-when", run: "node run.cjs" }]); }
    finally { process.env.HOME = saved; }
    assert.equal(r.pathWrite?.contained, false, `a relative HOME is never a contained record: ${JSON.stringify(r.pathWrite)}`);
    assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
    assert.match(detailOf(r, "done-when"), /watch that stands in for that deny could not look: HOME/);
  });
});

describe("runnerSurfaces / surfaceChanges, directly", () => {
  test("a snapshot that could not look compares as unmeasured, never as unchanged", () => {
    const blind = runnerSurfaces({ checkout: "not/absolute", home: "/", pathValue: "" });
    assert.ok(blind.blind.length > 0);
    const moves = surfaceChanges(blind, blind);
    assert.equal(moves.length, 1);
    assert.equal(moves[0].unmeasured, true);
  });

  test("an .npmrc nested in the checkout, created between two snapshots, is named; a plain file is not", () => {
    const c = mkdtempSync(join(tmpdir(), "stwin-surfaces-"));
    made.push(c);
    mkdirSync(join(c, "pkg"));
    const at = { checkout: c, home: c, pathValue: "" };
    const before = runnerSurfaces(at);
    writeFileSync(join(c, "pkg", "plain.txt"), "x");
    assert.deepEqual(surfaceChanges(before, runnerSurfaces(at)), [], "an ordinary file is not a runner surface");
    writeFileSync(join(c, "pkg", ".NPMRC"), "script-shell=/x\n");
    const moves = surfaceChanges(before, runnerSurfaces(at));
    assert.deepEqual(moves.map((m) => [m.path, m.how]), [[join(c, "pkg", ".NPMRC"), "appeared"]]);
    assert.equal(readFileSync(join(c, "pkg", ".NPMRC"), "utf8"), "script-shell=/x\n");
  });
});
