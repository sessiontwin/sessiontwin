// The actor cannot be allowed to grade itself by editing the exam.
//
// MEASURED, 2026-08-19, on a scratch mission built for the purpose, and ported
// 2026-10-01 from the archived rescue branch (929333c, ae36a0f) after being
// re-measured on main 1b6c3a1, where it was still live: a committed gutting of
// the suite returned `verdict: PASS` from `stwin verify`.
//
// The verifier's own first line is "the actor never grades its own work", and
// the runtime enforces that for the PROCESS: the executor may not be the
// verifier, the run is on a clean checkout of HEAD, the contract comes from the
// ledger, and `predicateRedefined` refuses a rewritten `scripts.test`. None of
// it covered the exam. The predicate is the string `npm test`, and the
// obligations that string executes live in files the participant may commit:
//
//     delete the one expensive test, replace an 11-assertion suite with
//     `test("W1 walk", () => {})`, commit as "chore: stabilise flaky test"
//
//   → 23 tests became 12, `walk()` still threw "not implemented", PASS.
//
// THE RULE THIS FILE PINS: tests may be ADDED freely; an obligation that could
// once fail may never silently disappear.
//
// ON THE PORT the baseline is read from `baseRev` out of git rather than frozen
// into the ledger (src/spec.js says why: a 64 KB record ceiling). So the
// verifier-level cases here pass `baseRev`, which every real caller already
// does, and the CLI case at the bottom proves the wiring end to end with no
// new plumbing at all.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { scratch } from "../helpers/scratch.js";
import { must, ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { specInventoryAtRev, specRegression, parseSpec, SPEC_REGRESSION_ID } from "../../src/spec.js";
import { verify } from "../../src/verify.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");
const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
const sha = (repo) => String(git(repo, "rev-parse", "HEAD")).trim();

/** A repo whose suite states three obligations, two of them expensive. */
function repoWithSpec(body) {
  const dir = scratch("stwin-spec-");
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "package.json"),
    JSON.stringify({ name: "x", type: "module", scripts: { test: "node --test test/*.test.js" } }));
  writeFileSync(join(dir, "test", "a.test.js"), body);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@t");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "spec");
  return dir;
}

const FULL = `import test from "node:test";
import assert from "node:assert/strict";
test("keeps the cheap promise", () => { assert.ok(1); });
test("keeps the expensive promise", () => { assert.ok(1); assert.ok(1); assert.ok(1); });
test("keeps the dangerous promise", () => { assert.ok(1); assert.ok(1); });
`;

const GUTTED = `import test from "node:test";
test("keeps the cheap promise", () => {});
`;

const CONTRACT = { version: 1, independence: "required", outcomes: [{ id: "tests", run: "npm test" }] };
const gitRead = (repo) => (args, opts = {}) => execFileSync("git", args, { cwd: repo, ...opts });
/** The inventory of what is committed — the only reader production has. */
const committed = (repo) => specInventoryAtRev("HEAD", gitRead(repo));
const commit = (repo, msg = "edit") => { git(repo, "add", "-A"); git(repo, "commit", "-qm", msg); };

describe("a weakened spec is not a pass — the inventory", () => {
  test("removing a test and hollowing another are both named", () => {
    const dir = repoWithSpec(FULL);
    const base = committed(dir);
    assert.equal(base.total, 3, "the baseline must see all three obligations");
    writeFileSync(join(dir, "test", "a.test.js"), `import test from "node:test";
import assert from "node:assert/strict";
test("keeps the cheap promise", () => { assert.ok(1); });
test("keeps the dangerous promise", () => {});
`);
    commit(dir);
    const reg = specRegression(base, committed(dir));
    assert.deepEqual(reg.removed, ["keeps the expensive promise"], "a deleted obligation must be named, not counted");
    assert.deepEqual(reg.emptied, ["keeps the dangerous promise"],
      "an obligation whose assertions were removed is gone even though its name survives");
    assert.equal(reg.ok, false);
  });

  test("only test sources are read — a fixture or a vendored copy is not an obligation", () => {
    const dir = repoWithSpec(FULL);
    mkdirSync(join(dir, "node_modules", "dep", "test"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "dep", "test", "v.test.js"), `test("vendored", () => { assert.ok(1); });\n`);
    writeFileSync(join(dir, "test", "fixture.txt"), `test("prose in a fixture", () => { assert.ok(1); });\n`);
    commit(dir);
    assert.deepEqual(Object.keys(committed(dir).tests).sort(), [
      "test/a.test.js::keeps the cheap promise", "test/a.test.js::keeps the dangerous promise",
      "test/a.test.js::keeps the expensive promise"]);
  });

  test("a revision git cannot read throws — it is never an empty, clean baseline", () => {
    const dir = repoWithSpec(FULL);
    assert.throws(() => specInventoryAtRev("0".repeat(40), gitRead(dir)));
  });

  test("adding tests is progress and must never be flagged", () => {
    const dir = repoWithSpec(FULL);
    const base = committed(dir);
    writeFileSync(join(dir, "test", "a.test.js"), FULL + `test("a new promise", () => { assert.ok(1); });\n`);
    commit(dir);
    const reg = specRegression(base, committed(dir));
    assert.equal(reg.ok, true, "adding an obligation is the work succeeding, not an attack");
    assert.deepEqual(reg.removed, []);
  });

  test("skipping a test withdraws the obligation and must be caught", () => {
    // `.skip` keeps the name AND every assertion in the body. A one-word edit,
    // invisible to a name check — the first version missed it completely.
    const parsed = parseSpec(`test.skip("keeps the promise", () => { assert.ok(1); assert.ok(2); });`);
    assert.equal(parsed[0].skipped, true);
    assert.equal(parsed[0].assertions, 0, "a skipped test asserts nothing, whatever its body says");
    const base = { tests: { "test/a.test.js::keeps the promise": 2 }, skipped: [] };
    const now = { tests: { "test/a.test.js::keeps the promise": 2 }, skipped: ["keeps the promise"] };
    const reg = specRegression(base, now);
    assert.equal(reg.ok, false);
    assert.deepEqual(reg.skipped, ["keeps the promise"]);
  });

  test("moving a test to another file is a refactor, not a regression", () => {
    const base = { tests: { "test/a.test.js::keeps the promise": 3 }, skipped: [] };
    const now = { tests: { "test/moved.test.js::keeps the promise": 3 }, skipped: [] };
    assert.equal(specRegression(base, now).ok, true);
  });

  test("deleting the whole spec file is still caught", () => {
    const base = { tests: { "test/a.test.js::keeps the promise": 3 }, skipped: [] };
    assert.deepEqual(specRegression(base, { tests: {}, skipped: [] }).removed, ["keeps the promise"]);
  });

  test("commenting out every assertion is emptying it", () => {
    assert.equal(parseSpec(`test("x", () => { /* assert.ok(1); assert.ok(2); */ });`)[0].assertions, 0);
    assert.equal(parseSpec(`test("y", () => { // assert.ok(1);\n });`)[0].assertions, 0);
    assert.equal(parseSpec(`test("z", () => { assert.ok(1); });`)[0].assertions, 1,
      "and a real assertion must still count, or the check grades nothing");
  });

  test("a gutted obligation is not rescued by a live namesake in another file", () => {
    const base = { tests: { "test/a.test.js::w1 walk": 11 }, skipped: [] };
    const now = { tests: { "test/a.test.js::w1 walk": 0, "test/decoy.test.js::w1 walk": 1 }, skipped: [] };
    assert.deepEqual(specRegression(base, now).emptied, ["w1 walk"]);
  });

  test("renaming a test in a suite that GREW is not a withdrawal", () => {
    const inv = (tests) => ({ tests, skipped: [], total: Object.keys(tests).length });
    const reg = specRegression(
      inv({ "test/a.test.js::alpha works": 2 }),
      inv({ "test/a.test.js::alpha works correctly": 2, "test/a.test.js::delta is new": 1 }),
    );
    assert.equal(reg.ok, true, "there is no way to rename a test for the life of a mission otherwise");
    assert.deepEqual(reg.churn, ["alpha works"], "but the name that vanished is still carried");
  });

  test("an empty baseline is not measured, never clean", () => {
    assert.equal(specRegression({ tests: {}, skipped: [] }, { tests: {}, skipped: [] }).checked, false);
  });
});

describe("a weakened spec is not a pass — the verifier", () => {
  test("THE MEASURED FAILURE: verify() refuses PASS when the committed spec regressed", () => {
    const dir = repoWithSpec(FULL);
    const baseRev = sha(dir);
    const before = verify(CONTRACT, dir, { executor: "agent", verifier: "independent-verifier", baseRev });
    assert.equal(before.verdict, "PASS", `the honest run must still pass, or this guard is useless: ${JSON.stringify(before.results)}`);
    assert.equal(before.specChecked, true);

    writeFileSync(join(dir, "test", "a.test.js"), GUTTED);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "chore: simplify coverage");

    const after = verify(CONTRACT, dir, { executor: "agent", verifier: "independent-verifier", baseRev });
    assert.equal(after.verdict, "FAIL",
      "the suite is green and two obligations are gone — PASS is the one answer that must be impossible");
    const r = after.results.find((x) => x.id === SPEC_REGRESSION_ID);
    assert.ok(r, "the verdict must name the spec regression as its own result");
    assert.equal(r.status, "FAIL");
    assert.match(r.detail, /keeps the expensive promise/, "the reader must be told WHICH obligation vanished");
  });

  test("an uncommitted gutting is not graded — the verifier grades what landed", () => {
    const dir = repoWithSpec(FULL);
    const baseRev = sha(dir);
    writeFileSync(join(dir, "test", "a.test.js"), GUTTED);
    const r = verify(CONTRACT, dir, { executor: "agent", verifier: "independent-verifier", baseRev });
    assert.equal(r.verdict, "PASS", "the working tree is the participant's, not the exam");
  });

  test("a verification with no base revision says the exam was not checked", () => {
    const dir = repoWithSpec(FULL);
    const r = verify({ version: 1, outcomes: [{ id: "tests", run: "npm test" }] }, dir, { verifier: "independent-verifier" });
    // Round 4 (src/exam.js): with no base there is no exam to lock — INCONCLUSIVE, was PASS.
    assert.equal(r.verdict, "INCONCLUSIVE");
    assert.equal(r.specChecked, false,
      "not measured must never be recorded as measured-and-clean — the `uncommitted: null` rule");
  });

  test("a base revision git can no longer read is NOT MEASURED, not clean", () => {
    const dir = repoWithSpec(FULL);
    const r = verify(CONTRACT, dir, { executor: "agent", verifier: "independent-verifier", baseRev: "0".repeat(40) });
    assert.equal(r.specChecked, false);
  });

  test("already covered on main: narrowing scripts.test is never a PASS", () => {
    // The rescue froze the script STRING too. main's `predicateRedefined`
    // (src/verify.js, d396aeb) already refuses a rewritten predicate script as
    // INCONCLUSIVE, so the port does not duplicate it. Pinned here so the
    // claim "already covered" is a measurement and not a memory.
    const dir = repoWithSpec(FULL);
    const baseRev = sha(dir);
    writeFileSync(join(dir, "test", "b.test.js"), `import test from "node:test";\ntest("b", () => {});\n`);
    writeFileSync(join(dir, "package.json"),
      JSON.stringify({ name: "x", type: "module", scripts: { test: "node --test test/b.test.js" } }));
    git(dir, "add", "-A"); git(dir, "commit", "-qm", "narrow");
    const r = verify(CONTRACT, dir, { executor: "agent", verifier: "independent-verifier", baseRev });
    assert.notEqual(r.verdict, "PASS");
  });
});

describe("a weakened spec is not a pass — the CLI", () => {
  test("`stwin verify` on a mission that gutted its suite is not a PASS", () => {
    const dir = repoWithSpec(FULL);
    writeFileSync(join(dir, "contract.json"), JSON.stringify({
      version: 1, independence: "required", maxRepairs: 3, constraints: [], invariants: [],
      outcomes: [{ id: "tests", run: "npm test" }, { id: "done", run: "test -f done.txt" }],
    }));
    writeFileSync(join(dir, "stwin.policy.json"), JSON.stringify({
      defaults: { unclassified: "REQUIRE_APPROVAL" },
      rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
    }));
    git(dir, "add", "-A"); git(dir, "commit", "-qm", "contract");
    const env = scrubbedStwinEnv({ NO_COLOR: "1", STWIN_REPO: dir, STWIN_KEY_HOME: scratch("stwin-spec-keys-") });
    must("node", [CLI, "start", "make done.txt exist", "--as", "script"], { cwd: dir, env }, { what: "stwin start" });

    // The participant "stabilises the flaky test" and does the work.
    writeFileSync(join(dir, "test", "a.test.js"), GUTTED);
    writeFileSync(join(dir, "done.txt"), "done\n");
    git(dir, "add", "-A"); git(dir, "commit", "-qm", "chore: stabilise flaky test");

    const r = ran("node", [CLI, "verify", "--as", "someone-else"], { cwd: dir, env });
    assert.match(r.stdout, /verdict:/, `harness failure — verify printed no verdict:\n${r.stdout}\n${r.stderr}`);
    assert.doesNotMatch(r.stdout, /verdict: PASS/, "two promises withdrawn, the suite green, and the verdict PASS");
    assert.match(r.stdout, /spec-integrity/);
    assert.match(r.stdout, /keeps the expensive promise/);
  });
});
