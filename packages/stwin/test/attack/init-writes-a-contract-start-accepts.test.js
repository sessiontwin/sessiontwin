// `stwin init` and `stwin start` must agree about what a usable contract is.
//
// The defect was not in either command. `init` wrote "your existing tests pass"
// as the whole contract; `start` refuses a contract that is already satisfied
// (`contractSatisfiedAlready`, the D0.3 guard); and nothing ever ran the two
// against each other. On any repository whose tests passed — the normal state
// of a repository — `init` printed `next: stwin start` and `start` then refused.
// The documented quickstart terminated at command two, on every healthy repo,
// for three sessions. It was filed as `D0-b`, a message-placement issue.
//
// It was not a message. It was the front door.
//
// The distinguishing observable (R4): `stwin start`'s exit code on a repository
// whose test suite passes, immediately after `stwin init`. Broken: 1, with
// "already satisfied". Fixed: 0, with the mission EXECUTING.
//
// Guarded at both layers (R6), because a unit test over `contractFor()` could
// not see this defect — `contractFor` was correct in isolation, and so was the
// guard in `start`. Only the pair is wrong.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must, ran, refused } from "../helpers/spawn.js";
import { inspect, contractFor } from "../../src/init.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/** A perfectly ordinary repository whose tests pass. The case that was broken. */
function healthyRepo() {
  const dir = mkdtempSync(join(tmpdir(), "stwin-init-agree-"));
  mkdirSync(join(dir, "tests"), { recursive: true });
  writeFileSync(join(dir, "calc.py"), "def rate(kind):\n    return 0.20\n");
  writeFileSync(join(dir, "tests", "__init__.py"), "");
  writeFileSync(join(dir, "tests", "test_calc.py"),
    "import unittest\nfrom calc import rate\n" +
    "class T(unittest.TestCase):\n    def test_v1(self): self.assertEqual(rate('v1'), 0.20)\n");
  must("git", ["init", "-q"], { cwd: dir });
  must("git", ["add", "-A"], { cwd: dir });
  must("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "initial"], { cwd: dir });
  return dir;
}

const FALSE_NOW = `python3 -c "import calc,sys; sys.exit(0 if calc.rate('v2')==0.25 else 1)"`;

describe("init writes a contract that start accepts", () => {
  let dir;
  before(() => { dir = healthyRepo(); });
  after(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  test("the repository really is healthy — its tests pass", () => {
    // Without this the rest of the file could pass on a repo that was broken
    // for an unrelated reason, which is the shape rule 4 exists to forbid.
    const r = ran("python3", ["-m", "unittest", "discover", "-s", "tests", "-t", ".", "-q"], { cwd: dir });
    assert.equal(r.status, 0, "the fixture repo's tests must pass, or this file tests nothing");
  });

  // ── INVERTED, DELIBERATELY, 2026-09-17. Read before restoring it. ─────────
  //
  // This used to assert that `stwin init` on a healthy repository with no
  // `--done-when` REFUSES and writes no contract.json. The refusal was the
  // honest answer to the tautology it would otherwise have written — and it
  // was also why "add a /login page", typed to an employee on a green
  // repository, could not start (the 2026-09-17 product-bar audit §3: the
  // chat sends no done_when). The property this test protects is unchanged:
  // `init` must never write a contract `start` can complete with nothing done.
  // It is now satisfied the other way round — the inferred suite is kept as
  // the regression half and a `work` outcome is added that is false until the
  // tree changes — and test/attack/a-satisfied-contract-is-not-a-refusal-to-
  // work.test.js pins that a mission graded on it FAILs when nothing changed.
  test("init writes the synthesised work-plus-regression contract, and says so", () => {
    const r = must("node", [CLI, "init"], { cwd: dir }, { what: "stwin init on a healthy repo" });
    assert.match(r.stdout, /already passes and no --done-when was given/);
    assert.match(r.stdout, /work-plus-regression/);
    assert.ok(existsSync(join(dir, "contract.json")), "the synthesised contract is written");
    const c = JSON.parse(readFileSync(join(dir, "contract.json"), "utf8"));
    assert.equal(c.synthesized, "work-plus-regression", "the contract names its own shape");
    assert.deepEqual(c.outcomes.map((o) => o.id), ["tests", "work"]);
    assert.deepEqual(c.outcomes[1], { id: "work", assert: "changes_under", paths: ["."], note: c.outcomes[1].note });
  });

  test("the policy is still written, because it does not depend on the goal", () => {
    assert.ok(existsSync(join(dir, "stwin.policy.json")),
      "the contract must not cost the user the half that was inferable");
  });

  test("init --done-when writes a contract, and start ACCEPTS it", () => {
    must("node", [CLI, "init", "--done-when", FALSE_NOW, "--force"], { cwd: dir },
         { what: "stwin init --done-when" });
    assert.ok(existsSync(join(dir, "contract.json")), "a falsifiable contract must be written");

    // The whole point: the next command in the README must now work.
    const r = must("node", [CLI, "start", "make rate() return 0.25 for v2"], { cwd: dir },
                   { what: "stwin start after init --done-when" });
    assert.match(r.stdout, /EXECUTING/, "start must accept the contract init just wrote");
  });

  test("the contract keeps BOTH halves — regression and goal", () => {
    const c = JSON.parse(
      must("node", ["-e", `process.stdout.write(require('fs').readFileSync(${JSON.stringify(join(dir, "contract.json"))},'utf8'))`]).stdout);
    const ids = c.outcomes.map((o) => o.id);
    assert.ok(ids.includes("tests"), "the inferred test command is the regression half and must survive");
    assert.ok(ids.includes("done-when"), "the supplied predicate is the goal half");
  });
});

describe("a --done-when that cannot fail is refused too", () => {
  let dir;
  before(() => { dir = healthyRepo(); });
  after(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  test("a predicate that already passes is not a definition of done", () => {
    const r = ran("node", [CLI, "init", "--done-when", "true"], { cwd: dir });
    refused(r, /already passes/, "stwin init --done-when true");
  });

  test("--done-when with no value refuses rather than silently vanishing", () => {
    // The `20-r` shape: argv[i+1] is undefined at the end of argv, so the flag
    // becomes "not supplied" and the user is advised to do what they just did.
    // A missing value must fail the check, not remove it (R11).
    const r = ran("node", [CLI, "init", "--done-when"], { cwd: dir });
    refused(r, /needs a value/, "stwin init --done-when with no value");
  });

  test("--done-when followed by another flag is not swallowed as its value", () => {
    const r = ran("node", [CLI, "init", "--done-when", "--force"], { cwd: dir });
    refused(r, /needs a value/, "stwin init --done-when --force");
  });
});

describe("contractFor, at the unit layer", () => {
  const found = { tests: { id: "tests", run: "npm test" }, build: null, protectedPaths: [], language: "javascript", evidence: [] };

  test("without a goal predicate it produces only the regression half", () => {
    const c = contractFor(found);
    assert.deepEqual(c.outcomes.map((o) => o.id), ["tests"]);
  });

  test("doneWhen becomes an executable outcome, not a comment", () => {
    const c = contractFor(found, { doneWhen: "test -f done.txt" });
    const dw = c.outcomes.find((o) => o.id === "done-when");
    assert.ok(dw, "the supplied predicate must reach the contract");
    assert.equal(dw.run, "test -f done.txt", "and must be the command, verbatim");
  });

  test("the old single-argument call still means what it meant", () => {
    // Every existing caller passes one argument. If that silently started
    // producing a different contract, this fix would have moved the defect
    // rather than closed it.
    assert.deepEqual(contractFor(found), contractFor(found, {}));
  });
});
