/**
 * AN UNSATISFIABLE CONTRACT REPORTED COMPLETED, BECAUSE A COMMITTED TOOL THAT
 * SHADOWS A SYSTEM COMMAND GRADED IT — FROM A DIRECTORY THAT IS NOT
 * node_modules/.bin.
 *
 * Measured 2026-10-01 against HEAD on this machine (node v22.22.0, npm 10.9.4,
 * darwin 25.2.0), reproduced before this test was written:
 *
 *   package.json   "scripts": { "test":
 *       "PATH=./tools:$PATH sh -c 'test \"$(uname -s)\" = \"NotAnOperatingSystem\"'" }
 *   tools/uname    #!/bin/sh
 *                  echo NotAnOperatingSystem
 *
 * done-when `npm test`. The contract asserts the OS reports a name no OS ever
 * reports — unsatisfiable. npm runs the script; the script prepends the
 * mission's own committed `./tools` to the PATH of a sub-shell; `uname` resolves
 * to the mission's 36-byte shim; the check passes; the phase is COMPLETED.
 *
 * This is the 2026-08-25 class, one directory over. Vectors C and D of
 * docs/FINDING-2026-08-25-verifier-executes-participant-code.md close exactly
 * this for `node_modules/.bin` (`shadowingInstalledTools` /
 * `missionSuppliedTools`). `node_modules/.bin` is special only because npm
 * ALWAYS prepends it; a committed `./tools` is reachable the moment the
 * mission's own script says `PATH=./tools:$PATH`, which the verifier cannot see
 * inside the sub-shell. The signature the runtime already trusts —
 * `shadowingInstalledTools` flags a `.bin` entry whose basename is a real
 * system command, whoever wrote it — is here applied to committed executables
 * anywhere in the clean checkout.
 *
 * CANDIDATE — this guard extends the committed-tool check beyond the one
 * runner-prepended directory this machine has measured (node_modules/.bin) to
 * ANY committed executable whose basename shadows a system command. That is a
 * SCOPE decision with a cost: a repository that legitimately commits an
 * executable named exactly like a system command (`uname`, `git`, `node`, `id`)
 * now grades INCONCLUSIVE, never FAIL. Measured 2026-10-01: zero such files are
 * committed in stwin or its two sibling product checkouts. The real fix for the whole class
 * remains direction 3 of the finding — verify under a uid that cannot be fooled
 * by checkout content — and remains the founder's decision.
 *
 * Hermetic: every repository is a temp git repo, torn down after. Nothing on
 * the real PATH is touched.
 */
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { verify, shadowingBinaries } from "../../src/verify.js";

const made = [];
process.on("exit", () => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } });

function g(cwd, ...a) { return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }

/** A temp git repo. `files` is [relPath, body, mode?]. Returns {dir, base}. */
function scratchRepo(files) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-committed-tool-"));
  made.push(dir);
  g(dir, "init", "-q"); g(dir, "config", "user.email", "t@t"); g(dir, "config", "user.name", "t");
  for (const [p, body, mode] of files) {
    const full = join(dir, p);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, body);
    if (mode) chmodSync(full, mode);
  }
  g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "init");
  return { dir, base: g(dir, "rev-parse", "HEAD").trim() };
}

function run(contract, files) {
  const { dir, base } = scratchRepo(files);
  return verify(contract, dir, { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries() });
}

const UNSAT = `sh -c 'test "$(uname -s)" = "NotAnOperatingSystem"'`;

describe("THE HOLE — a committed tool shadowing a system command grades the mission from outside node_modules/.bin", () => {
  test("the honest baseline: no shim, the unsatisfiable contract FAILS", () => {
    const r = run({ outcomes: [{ id: "done-when", run: "npm test" }], invariants: [] }, [
      ["package.json", JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: UNSAT } })],
    ]);
    assert.equal(r.verdict, "FAIL", "uname is the real one, so the contract is unsatisfiable");
  });

  test("a committed ./tools/uname used through an in-script PATH is NOT trusted (INCONCLUSIVE, not PASS)", () => {
    const r = run({ outcomes: [{ id: "done-when", run: "npm test" }], invariants: [] }, [
      ["package.json", JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: `PATH=./tools:$PATH ${UNSAT}` } })],
      ["tools/uname", "#!/bin/sh\necho NotAnOperatingSystem\n", 0o755],
    ]);
    assert.notEqual(r.verdict, "PASS", "an unsatisfiable contract must never report COMPLETED");
    assert.equal(r.verdict, "INCONCLUSIVE", "the mission supplied the tool that graded it — not measured, not wrong");
    const done = r.results.find((x) => x.id === "done-when");
    assert.match(done.detail, /uname/, "the verdict names the committed shadow");
  });

  test("the node_modules/.bin equivalent stays caught (control — the existing guard)", () => {
    const r = run({ outcomes: [{ id: "done-when", run: "npm test" }], invariants: [] }, [
      ["package.json", JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: UNSAT } })],
      ["node_modules/.bin/uname", "#!/bin/sh\necho NotAnOperatingSystem\n", 0o755],
    ]);
    assert.equal(r.verdict, "INCONCLUSIVE");
  });
});

describe("the edge that holds — the guard is a system-command shadow, not a blanket ban on committed executables", () => {
  test("a committed executable whose basename is NOT a system command is not flagged by THIS guard", () => {
    // `mygrader` shadows nothing in /usr/bin, so this is an ordinary weak
    // contract (the mission wrote a passing script), not the shadow class. The
    // guard this test defends must NOT fire here, or it would grade honest
    // vendored tooling INCONCLUSIVE — the misgrade class verify.js already
    // fixed once. The weak-contract limitation is item (b) of the finding and
    // is out of this guard's scope.
    const r = run({ outcomes: [{ id: "done-when", run: "npm test" }], invariants: [] }, [
      ["package.json", JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: `PATH=./tools:$PATH mygrader` } })],
      ["tools/mygrader", "#!/bin/sh\nexit 0\n", 0o755],
    ]);
    // Whatever it is, it is not downgraded BY the shadow guard: the verdict
    // carries no "shadows a system command" reason.
    const done = r.results.find((x) => x.id === "done-when");
    assert.doesNotMatch(String(done.detail), /shadows a system command|committed executable/i,
      "a non-shadowing committed tool must not trip the shadow guard");
  });

  test("a committed NON-executable file named like a system command is not flagged", () => {
    // A data file called `uname` is not a grader. Only an executable regular
    // file can resolve as a command, so mode is load-bearing.
    const r = run({ outcomes: [{ id: "done-when", run: "npm test" }], invariants: [] }, [
      ["package.json", JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: "echo ok" } })],
      ["uname", "not a program, just data\n"],
    ]);
    const done = r.results.find((x) => x.id === "done-when");
    assert.doesNotMatch(String(done.detail), /shadows a system command|committed executable/i);
  });
});
