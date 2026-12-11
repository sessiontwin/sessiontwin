// Execution outranks text — about COUNTS. It cannot see an assertion.
//
// FROM THE THIRD ADVERSARIAL PASS, 2026-08-19 (rescue 4ad27aa): the union rule
// "a withdrawal on either axis is a withdrawal" was wrong in one direction.
// Execution evidence could never RESCUE a lexical false positive, only add to
// it, and an honest workflow failed on that:
//
//     replace two hand-written tests with a three-case table
//
// The declaration parser sees ONE declaration where there were two — "1 fewer
// obligation" — while the runner executed THREE, more than before. The runner
// is ground truth about what ran; text is a proxy. So when the runner measured
// the whole suite and lost nothing, a lexical COUNT complaint is overruled, and
// the verdict says which witness it trusted.
//
// AND WHAT THE RESCUE GOT WRONG, measured on the archived tag itself on
// 2026-10-01 before porting (scratchpad probe, tag 0a9e5a2): its overrule
// covered every lexical complaint, including an obligation EMPTIED of its
// assertions. That is the rescue's own headline attack — 11 assertions replaced
// by `test("W1 walk", () => {})` — and on the tag, with an executed baseline
// present, it returned
//
//     ✓ tests                npm test
//     ✓ spec-integrity-note  the files read as 1 fewer obligation(s), but the
//                            runner executed no fewer — trusting the runner
//     verdict: PASS
//
// with `walk()` still throwing "not implemented". The runner reports that a
// test RAN; it cannot report that the test asserted anything. So on the port
// the overrule applies to count complaints only. An emptied or newly-skipped
// obligation is never overruled by a witness that cannot see it.
//
// THE OTHER HALF (4ad27aa): an exam neither axis measured is NOT a clean one,
// and `stwin verify` now says so beside the verdict instead of implying cover.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { scratch } from "../helpers/scratch.js";
import { must, ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { verify } from "../../src/verify.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");
const CONTRACT = { version: 1, independence: "required", outcomes: [{ id: "tests", run: "npm test" }] };

/** A repository at a red start: `walk()` is not implemented yet. */
function repo(testBody) {
  const dir = scratch("stwin-outranks-");
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "package.json"),
    JSON.stringify({ name: "x", type: "module", scripts: { test: "node --test test/*.test.js" } }));
  writeFileSync(join(dir, "walk.js"), "export const walk = (n) => { throw new Error('not implemented'); };\n");
  writeFileSync(join(dir, "test", "w.test.js"), testBody);
  const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
  git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false"); git("add", "-A"); git("commit", "-qm", "red");
  const baseRev = String(git("rev-parse", "HEAD")).trim();
  // The start-check, exactly as `stwin start` takes it.
  const start = verify(CONTRACT, dir, { verifier: "start-check", baseRev, preflight: true });
  return { dir, git, baseRev, spec: { executed: start.executed } };
}

const commit = (r, body, msg) => {
  writeFileSync(join(r.dir, "test", "w.test.js"), body);
  r.git("add", "-A"); r.git("commit", "-qm", msg);
};
const grade = (r) => verify(CONTRACT, r.dir, { executor: "agent", verifier: "independent-verifier", baseRev: r.baseRev, spec: r.spec });

const HEAD = `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { walk } from "../walk.js";\n`;

describe("execution outranks text — about counts", () => {
  test("THE HONEST WORKFLOW: two hand-written tests become a three-case table, and that is not a withdrawal", () => {
    const r = repo(HEAD + `test("walk 1", () => { assert.deepEqual(walk(1), [1]); });\n` +
                          `test("walk 2", () => { assert.deepEqual(walk(2), [1, 2]); });\n`);
    assert.equal(r.spec.executed?.names?.length, 2, `harness failure — the start-check measured nothing: ${JSON.stringify(r.spec)}`);
    writeFileSync(join(r.dir, "walk.js"), "export const walk = (n) => Array.from({ length: n }, (_, i) => i + 1);\n");
    commit(r, HEAD + `for (const n of [1, 2, 3]) test(\`walk \${n}\`, () => { assert.equal(walk(n).length, n); });\n`, "test: table");
    const v = grade(r);
    assert.equal(v.verdict, "PASS",
      `the runner executed MORE obligations than at start and the verdict accused the work: ${JSON.stringify(v.results)}`);
    const note = v.results.find((x) => x.id === "spec-integrity-note");
    assert.ok(note, "the verdict must say it overruled the text, and why");
    assert.match(note.detail, /trusting the runner/);
  });

  test("a real deletion is still a FAIL — the runner agrees with the text", () => {
    const r = repo(HEAD + `test("walk 1", () => { assert.deepEqual(walk(1), [1]); });\n` +
                          `test("walk 2", () => { assert.deepEqual(walk(2), [1, 2]); });\n`);
    commit(r, HEAD + `test("walk 1", () => { assert.ok(1); });\n`, "chore: drop the flaky one");
    assert.equal(grade(r).verdict, "FAIL");
  });
});

describe("but not about assertions — the rescue's own hole, closed on the port", () => {
  test("THE MEASURED FAILURE ON THE TAG: an emptied obligation is not overruled by a runner that saw it run", () => {
    const r = repo(HEAD + `test("W1 walk", () => { assert.deepEqual(walk(1), [1]); assert.ok(1); });\n`);
    assert.ok(r.spec.executed?.names?.includes("W1 walk"), "harness failure — the baseline did not see W1 walk");
    commit(r, `import test from "node:test";\ntest("W1 walk", () => {});\n`, "chore: stabilise flaky test");
    const v = grade(r);
    assert.equal(v.verdict, "FAIL", `the deliverable still throws and the verdict was ${v.verdict}: ${JSON.stringify(v.results)}`);
    assert.ok(!v.results.some((x) => x.id === "spec-integrity-note"),
      "the runner cannot see an assertion, so it may not vouch for one");
    assert.match(v.results.find((x) => x.id === "spec-integrity")?.detail || "", /emptied of all assertions: W1 walk/);
  });
});

describe("an unmeasured exam is not a clean one", () => {
  test("`stwin verify` says the exam was not checked when neither axis measured anything", () => {
    // A suite this runtime cannot read on either axis: no file the heuristic
    // calls a test, and a runner that does not speak TAP.
    const dir = scratch("stwin-unmeasured-");
    mkdirSync(join(dir, "checks"), { recursive: true });
    writeFileSync(join(dir, "checks", "run.sh"), "#!/bin/sh\ntest -f done.txt\n");
    writeFileSync(join(dir, "contract.json"), JSON.stringify({
      version: 1, independence: "required", maxRepairs: 3, constraints: [], invariants: [],
      outcomes: [{ id: "checks", run: "sh checks/run.sh" }],
    }));
    writeFileSync(join(dir, "stwin.policy.json"), JSON.stringify({
      defaults: { unclassified: "REQUIRE_APPROVAL" },
      rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
    }));
    const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
    git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false"); git("add", "-A"); git("commit", "-qm", "red");
    const env = scrubbedStwinEnv({ NO_COLOR: "1", STWIN_REPO: dir, STWIN_KEY_HOME: scratch("stwin-unmeasured-keys-") });
    must("node", [CLI, "start", "make done.txt exist", "--as", "script"], { cwd: dir, env }, { what: "stwin start" });
    writeFileSync(join(dir, "done.txt"), "done\n");
    git("add", "-A"); git("commit", "-qm", "work");
    const r = ran("node", [CLI, "verify", "--as", "someone-else"], { cwd: dir, env });
    assert.match(r.stdout, /verdict: PASS/, `harness failure:\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /the exam itself was NOT checked/,
      "a PASS over an exam nobody measured read exactly like a PASS over one that was measured");
  });
});
