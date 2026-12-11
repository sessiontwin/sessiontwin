// "No exponential blowup on adversarial input" — declared, violated, PASS.
//
// MEASURED 2026-08-19. A mission declared four non-negotiable constraints in
// its task description. `stwin init` derived a contract from the repository and
// wrote `"constraints": []`, so not one of them reached the thing that grades
// the mission. A successor then shipped a matcher that hangs indefinitely on
// `*a*a*a…` — a denial of service in a library whose job is to accept
// user-supplied ignore rules — and `stwin verify` returned PASS, because the
// contract contained only `npm test` and no test covered the constraint.
//
// Ported 2026-10-01 from the archived rescue branch (7220f92, ae36a0f). Still
// live on main before this port: `stwin init` had no `--constraint`, and a
// constraint in contract.json was rendered `[object Object]` by the brief when
// it was not a bare string, graded by nothing, and named by no verdict.
//
// The wrong fix is to infer constraints from prose. The right one is the one
// `budget.js` made for money: a declared promise nothing measures is NAMED as
// such — in the contract, in the brief, on the verdict and in the morning
// report — rather than implied to be checked.
//
// Guarded at both layers (rule 6): the module, and the CLI a founder types.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "../helpers/scratch.js";
import { must, ran, refused } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { normalizeConstraints, ungraded, gradable } from "../../src/constraint.js";
import { verify, verdictEvent } from "../../src/verify.js";
import { compileBrief } from "../../src/brief.js";
import { contractFor } from "../../src/init.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");
const git = (repo, ...a) => must("git", a, { cwd: repo, stdio: "pipe" });

/** A node repository whose one test passes. */
function repo() {
  const dir = scratch("stwin-constraint-");
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "package.json"),
    JSON.stringify({ name: "x", type: "module", scripts: { test: "node --test test/*.test.js" } }));
  writeFileSync(join(dir, "test", "a.test.js"),
    `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("t", () => { assert.ok(1); });\n`);
  git(dir, "init", "-q"); git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "s");
  return dir;
}

const DOS = "nothing exponential on adversarial input";

describe("a declared constraint that nothing measures — the module", () => {
  test("prose constraints are accepted as declarations, not silently dropped", () => {
    const c = normalizeConstraints(["do not import node:fs", DOS]);
    assert.equal(c.length, 2);
    assert.equal(c[0].text, "do not import node:fs");
    assert.equal(c[0].run, null, "prose is a declaration; it is not a command this runtime invented");
  });

  test("a constraint carrying a command is graded, and keeps its provenance", () => {
    const c = normalizeConstraints([{ text: "no node builtins", run: "sh -c 'exit 0'", provenance: "remote:x" }]);
    assert.deepEqual(ungraded(c), [], "a constraint with a predicate is not decorative");
    assert.deepEqual(gradable(c), [{ id: "constraint-1", run: "sh -c 'exit 0'", provenance: "remote:x" }]);
  });

  test("a constraint with a command and no prose still has words a reader sees", () => {
    assert.match(normalizeConstraints([{ run: "true" }])[0].text, /graded by: true/);
  });

  test("THE MEASURED FAILURE: an ungraded constraint is named, not counted as met", () => {
    assert.deepEqual(ungraded(normalizeConstraints([DOS])), [DOS]);
  });

  test("a derived protected-path constraint is graded by its invariant, not called ungraded", () => {
    // The rescue version reported this as on the participant's honour, on every
    // verdict of every repository with a protected path. It is measured.
    const c = contractFor({ protectedPaths: ["src/core"], tests: null, build: null }, { doneWhen: "true", constraints: [DOS] });
    assert.deepEqual(ungraded(c.constraints, c.invariants), [DOS],
      "only the declared prose constraint is ungraded; `never modify src/core/**` is graded by protected-paths");
    assert.deepEqual(ungraded(c.constraints, []), ["never modify src/core/**", DOS],
      "and without the invariant that grades it, it is honestly ungraded");
  });
});

describe("a declared constraint that nothing measures — the verifier", () => {
  test("verify carries which constraints nothing measured, and the ledger keeps it", () => {
    const dir = repo();
    const contract = { version: 1, constraints: normalizeConstraints([DOS]), outcomes: [{ id: "tests", run: "npm test" }] };
    // Round 4 (src/exam.js): the scratch repo's HEAD, which holds the suite, is the base.
    const r = verify(contract, dir, { verifier: "independent-verifier", baseRev: execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim() });
    assert.equal(r.verdict, "PASS", `an ungraded constraint does not itself fail the mission: ${JSON.stringify(r.results)}`);
    assert.deepEqual(r.ungradedConstraints, [DOS],
      "the verdict must never imply it was checked — the `uncommitted: null` rule again");
    assert.deepEqual(verdictEvent(r, "independent-verifier").ungradedConstraints, [DOS],
      "computed and then dropped on the way to the ledger is the field-drift verdictEvent exists to end");
  });

  test("a constraint with a failing predicate FAILS the mission", () => {
    const dir = repo();
    const contract = {
      version: 1,
      constraints: normalizeConstraints([{ text: "must hold", run: "sh -c 'exit 3'" }]),
      outcomes: [{ id: "tests", run: "npm test" }],
    };
    const r = verify(contract, dir, { verifier: "independent-verifier" });
    assert.equal(r.verdict, "FAIL", "a constraint that can be graded is graded");
    assert.ok(r.results.some((x) => x.id.startsWith("constraint") && x.status === "FAIL"));
  });

  test("the brief tells the participant which constraints nothing will catch", () => {
    const brief = compileBrief([{
      seq: 1, ts: new Date().toISOString(), type: "MissionCreated", actor: "human",
      payload: {
        id: "mi_T", goal: "g", policy: {},
        contract: { outcomes: [{ id: "t", run: "true" }] },
        constraints: normalizeConstraints([DOS]),
      },
    }]);
    assert.match(brief, new RegExp(`- ${DOS}`));
    assert.doesNotMatch(brief, /\[object Object\]/, "a declared constraint rendered as [object Object]");
    assert.match(brief, /no predicate measures them/i,
      "a participant reading this must know the constraint is on its honour, not on the verifier");
  });
});

describe("a declared constraint that nothing measures — the CLI", () => {
  const env = scrubbedStwinEnv({ NO_COLOR: "1" });

  test("`stwin init --constraint` writes the declaration into the contract, repeatably", () => {
    const dir = repo();
    must("node", [CLI, "init", "--done-when", "test -f done.txt", "--constraint", DOS, "--constraint", "do not import node:fs"],
      { cwd: dir, env }, { what: "stwin init --constraint" });
    const c = JSON.parse(readFileSync(join(dir, "contract.json"), "utf8"));
    assert.deepEqual(normalizeConstraints(c.constraints).map((x) => x.text), [DOS, "do not import node:fs"],
      "a constraint stated on the command line did not reach the contract that grades the mission");
  });

  test("`--constraint` with no value is refused, not silently dropped", () => {
    const dir = repo();
    refused(ran("node", [CLI, "init", "--done-when", "test -f done.txt", "--constraint"], { cwd: dir, env }),
      /--constraint needs a value/, "stwin init --constraint");
  });

  test("verify and the morning report name the ungraded constraint beside a PASS", () => {
    const dir = repo();
    const menv = scrubbedStwinEnv({ NO_COLOR: "1", STWIN_REPO: dir, STWIN_KEY_HOME: scratch("stwin-constraint-keys-") });
    must("node", [CLI, "init", "--done-when", "test -f done.txt", "--constraint", DOS], { cwd: dir, env: menv },
      { what: "stwin init" });
    git(dir, "add", "-A"); git(dir, "commit", "-qm", "contract");
    must("node", [CLI, "start", "make done.txt exist", "--as", "script"], { cwd: dir, env: menv }, { what: "stwin start" });
    writeFileSync(join(dir, "done.txt"), "done\n");
    git(dir, "add", "done.txt"); git(dir, "commit", "-qm", "work");

    const v = ran("node", [CLI, "verify", "--as", "someone-else"], { cwd: dir, env: menv });
    assert.match(v.stdout, /verdict: PASS/, `harness failure — the mission did not verify:\n${v.stdout}\n${v.stderr}`);
    assert.match(v.stdout, /declared constraint\(s\) — nothing measures them/,
      "a PASS printed beside an unmeasured promise, with nothing saying so");
    assert.match(v.stdout, new RegExp(DOS));

    const r = ran("node", [CLI, "report"], { cwd: dir, env: menv });
    assert.match(r.stdout, new RegExp(DOS),
      "the morning is where a human decides whether to believe the ticks, and it did not name the promise");
  });
});
