/**
 * A `grep_count` GRADES WHAT WAS COMMITTED, NOT WHAT THE VERIFIER INSTALLED.
 *
 * `verify()` installs what the repository declares (`setupCheckout`) before any
 * `run` predicate, INTO the clean checkout. `grep_count` then walked that same
 * checkout, so every file npm unpacked under `node_modules/` was counted as if
 * the mission had written it. Measured on main 6b2c3d5: a repository whose own
 * committed bytes are clean, one committed tarball dependency that happens to
 * contain the forbidden word, an invariant `max: 0` over `.`, and any `run`
 * outcome (which is what triggers the install) — the invariant came back FAIL,
 * naming `node_modules/dep/index.js`. Correct work, a false FAIL, caused by
 * third-party code the stranger never wrote and the verifier put there itself.
 *
 * The fix asks git which paths the install created and does not count them.
 * What must NOT move with it, each pinned below:
 *   - a COMMITTED `src/node_modules/hidden.py` holding the pattern still FAILs —
 *     a directory name the agent chooses does not decide what is graded
 *     (test/attack/failure-as-success.test.js is the original scar);
 *   - the same contract with no `run` outcome (no install) is unchanged;
 *   - the committed tree with the pattern in it still FAILs with the install
 *     present, so the PASS below is a classification and not a mute.
 *
 * HOME is a temp directory for the length of this file, so the npm cache the
 * install writes never lands in the operator's home.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

import { verify } from "../src/verify.js";

const made = [];
const scratch = (prefix) => { const d = mkdtempSync(join(tmpdir(), prefix)); made.push(d); return d; };

const MARK = "FORBIDDEN_c2b1_MARKER";
let savedHome;
before(() => {
  savedHome = process.env.HOME;
  process.env.HOME = scratch("stwin-grepcount-home-");
});
after(() => {
  if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

/** A committed repository with one local tarball dependency whose code holds MARK. */
function repoWithTarballDep(extra = {}) {
  const dir = scratch("stwin-grepcount-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    execFileSync("git", a, { cwd: dir, stdio: "ignore" });

  // The tarball is staged OUTSIDE the repository, in npm pack's own layout.
  const stage = scratch("stwin-grepcount-dep-");
  mkdirSync(join(stage, "package"));
  writeFileSync(join(stage, "package", "package.json"),
    JSON.stringify({ name: "dep", version: "1.0.0", main: "index.js" }, null, 2) + "\n");
  // Split so this test file itself carries no literal match for a grep over it.
  writeFileSync(join(stage, "package", "index.js"), `module.exports = "${MARK.slice(0, 9)}" + "${MARK.slice(9)}";\nconst x = "${MARK}";\n`);
  mkdirSync(join(dir, "vendor"));
  execFileSync("tar", ["-czf", join(dir, "vendor", "dep.tgz"), "-C", stage, "package"], { stdio: "ignore" });

  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "root", version: "1.0.0", private: true,
    dependencies: { dep: "file:vendor/dep.tgz" },
  }, null, 2) + "\n");
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify({
    name: "root", version: "1.0.0", lockfileVersion: 3, requires: true,
    packages: {
      "": { name: "root", version: "1.0.0", dependencies: { dep: "file:vendor/dep.tgz" } },
      "node_modules/dep": { version: "1.0.0", resolved: "file:vendor/dep.tgz" },
    },
  }, null, 2) + "\n");
  writeFileSync(join(dir, "src.js"), "console.log('clean');\n");
  for (const [name, body] of Object.entries(extra)) {
    mkdirSync(join(dir, dirname(name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-q", "-m", "seed"], { cwd: dir, stdio: "ignore" });
  return dir;
}

const INVARIANT = { id: "no-mark", assert: "grep_count", path: ".", pattern: MARK, max: 0 };
const contract = (withRun) => ({
  invariants: [INVARIANT],
  outcomes: withRun ? [{ id: "done-when", run: "node -e 0" }] : [],
});
const graded = (repo, withRun = true) => verify(contract(withRun), repo, { executor: "participant", verifier: "independent" });
const inv = (r) => r.results.find((x) => x.id === "no-mark");

describe("grep_count reads committed code, not the install the verifier made", () => {
  test("precondition: the install really ran, so the dependency's bytes were in the checkout", () => {
    const r = graded(repoWithTarballDep());
    assert.ok(r.setup, `no install step was recorded — the premise of this file was never built: ${JSON.stringify(r.setup)}`);
    assert.equal(r.setup.ok, true, `the install did not succeed, so nothing was measured: ${JSON.stringify(r.setup)}`);
    assert.match(r.setup.run, /npm ci/);
  });

  test("THE DEFECT: a clean commit with a dependency that contains the pattern is PASS", () => {
    const r = graded(repoWithTarballDep());
    const res = inv(r);
    assert.equal(res.status, "PASS",
      `the forbidden pattern exists only in what the verifier installed, never in a committed byte — got ${res.status}: ${res.detail}`);
    assert.doesNotMatch(String(res.detail), /node_modules/);
  });

  test("a COMMITTED node_modules file with the pattern still FAILs, install present", () => {
    const r = graded(repoWithTarballDep({ "src/node_modules/hidden.py": `x = "${MARK}"\n` }));
    const res = inv(r);
    assert.equal(res.status, "FAIL", `a committed file was not graded: ${res.status}: ${res.detail}`);
    assert.match(res.detail, /src\/node_modules\/hidden\.py:1/);
    assert.doesNotMatch(res.detail, /node_modules\/dep\//, "the installed dependency must not be counted alongside it");
    assert.match(res.detail, /^1 matches/, `exactly the one committed hit, got: ${res.detail}`);
  });

  test("a committed file with the pattern at the top level still FAILs, install present", () => {
    const r = graded(repoWithTarballDep({ "lib/bad.js": `// ${MARK}\n` }));
    const res = inv(r);
    assert.equal(res.status, "FAIL");
    assert.match(res.detail, /lib\/bad\.js:1/);
  });

  test("a root HEAD does not declare — the install directory itself — is not graded clean", () => {
    // Filtering to committed paths must not turn into its own rule-11 hole: a
    // `path: "node_modules"` has zero COMMITTED files, zero hits, and zero hits
    // under `max: 0` is what compliance looks like. Without the install it was
    // INCONCLUSIVE (ENOENT); with the install it must not become PASS.
    const r = verify({
      invariants: [{ ...INVARIANT, path: "node_modules" }],
      outcomes: [{ id: "done-when", run: "node -e 0" }],
    }, repoWithTarballDep(), { executor: "participant", verifier: "independent" });
    assert.equal(r.setup?.ok, true, "precondition: the install ran, so node_modules exists in the checkout");
    const res = inv(r);
    assert.equal(res.status, "INCONCLUSIVE", `got ${res.status}: ${res.detail}`);
    assert.match(res.detail, /not a directory HEAD declares/);
  });

  test("with no run predicate there is no install, and the clean commit is PASS as before", () => {
    const r = graded(repoWithTarballDep(), false);
    assert.equal(r.setup ?? null, null, "no run predicate, so no install");
    assert.equal(inv(r).status, "PASS");
  });
});
