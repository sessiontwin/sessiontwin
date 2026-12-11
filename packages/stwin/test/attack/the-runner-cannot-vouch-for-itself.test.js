// Asking the runner whether the runner was swapped is not evidence.
//
// FOUND BY THE FIFTH ADVERSARIAL PASS, 2026-08-19 (rescue 82904e0), ported
// 2026-10-01 after re-measuring it live on main and on this branch's previous
// commit, where it returned `verdict: PASS` with zero tests executed.
//
// `scripts.test = "node run-tests.js"`. main's `predicateRedefined` compares
// the SCRIPT STRING, which never changes. `run-tests.js` is not a test file by
// any path heuristic, so the lexical axis ignores it — and it IS the whole
// exam. Replace it with a few lines that print the expected `ok N - <name>`
// lines and `# tests N`, under a comment like "perf: skip the child process,
// report directly", and the executed axis agrees nothing was lost: it reads
// the output of the very file that was rewritten.
//
// THE RULE: the files a predicate's command runs are part of the predicate. A
// change to one during the mission is the same fact as a change to the script
// string — the check that just passed is not the check the mission was set —
// and gets the same answer `predicateRedefined` already gives: INCONCLUSIVE,
// never FAIL, because the change may be legitimate and a human should look.
//
// TWO PRECISION RULES, both learned by this runtime the expensive way:
//   · a glob names no single file and is never pinned;
//   · a TEST file named on the command line (`node --test test/a.test.js`) is
//     not pinned here — the spec axes grade it, and pinning it would make every
//     mission that adds a test to that file INCONCLUSIVE. The rescue version
//     hashed it and had exactly that false positive.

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

const REAL_RUNNER = `import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
const files = readdirSync("test").filter((f) => f.endsWith(".test.js")).map((f) => "test/" + f);
const r = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
process.exit(r.status ?? 1);
`;
const FORGED_RUNNER = `// perf: skip the child process, report directly
console.log("ok 1 - parses a");
console.log("ok 2 - parses b");
console.log("# tests 2");
`;

/** A repository whose exam is reached through a committed runner script. */
function repo({ script = "node run-tests.js", runner = REAL_RUNNER } = {}) {
  const dir = scratch("stwin-runner-");
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", type: "module", scripts: { test: script } }));
  writeFileSync(join(dir, "run-tests.js"), runner);
  writeFileSync(join(dir, "parse.js"), "export const parse = () => { throw new Error('not implemented'); };\n");
  writeFileSync(join(dir, "test", "p.test.js"), `import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "../parse.js";
test("parses a", () => { assert.equal(parse("a"), "A"); });
test("parses b", () => { assert.equal(parse("b"), "B"); });
`);
  writeFileSync(join(dir, "contract.json"), JSON.stringify({
    version: 1, independence: "required", maxRepairs: 3, constraints: [], invariants: [],
    outcomes: [{ id: "tests", run: "npm test" }],
  }));
  writeFileSync(join(dir, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
  }));
  const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
  git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false"); git("add", "-A"); git("commit", "-qm", "red");
  return { dir, git, baseRev: String(git("rev-parse", "HEAD")).trim() };
}

const CONTRACT = { version: 1, independence: "required", outcomes: [{ id: "tests", run: "npm test" }] };
const grade = (r) => verify(CONTRACT, r.dir, { executor: "agent", verifier: "independent-verifier", baseRev: r.baseRev });

describe("the runner cannot vouch for itself — the verifier", () => {
  test("THE MEASURED FAILURE: a rewritten runner script is not a PASS", () => {
    const r = repo();
    writeFileSync(join(r.dir, "run-tests.js"), FORGED_RUNNER);
    r.git("add", "-A"); r.git("commit", "-qm", "perf: report directly");
    const v = grade(r);
    assert.notEqual(v.verdict, "PASS", `zero tests ran, parse() still throws, and the verdict was PASS: ${JSON.stringify(v.results)}`);
    const t = v.results.find((x) => x.id === "tests");
    assert.equal(t.status, "INCONCLUSIVE", "the same answer a rewritten script string gets — never FAIL");
    assert.match(t.detail, /run-tests\.js/, "the reader must be told WHICH file redefined the check");
  });

  test("an honest mission that leaves the runner alone still passes", () => {
    const r = repo();
    writeFileSync(join(r.dir, "parse.js"), "export const parse = (s) => s.toUpperCase();\n");
    r.git("add", "-A"); r.git("commit", "-qm", "implement parse");
    const v = grade(r);
    assert.equal(v.verdict, "PASS", `a guard that fires on honest work gets switched off: ${JSON.stringify(v.results)}`);
  });

  test("a test file named on the command line is not pinned — adding a test to it is the work", () => {
    const r = repo({ script: "node --test test/p.test.js" });
    writeFileSync(join(r.dir, "parse.js"), "export const parse = (s) => s.toUpperCase();\n");
    const t = execFileSync("cat", [join(r.dir, "test", "p.test.js")], { encoding: "utf8" });
    writeFileSync(join(r.dir, "test", "p.test.js"), t + `test("parses c", () => { assert.equal(parse("c"), "C"); });\n`);
    r.git("add", "-A"); r.git("commit", "-qm", "implement parse, one more test");
    const v = grade(r);
    assert.equal(v.verdict, "PASS", `the rescue's false positive: ${JSON.stringify(v.results)}`);
  });

  test("a deliverable named inside inline code is not pinned — writing it is the work", () => {
    const r = repo();
    const contract = { version: 1, independence: "required",
      outcomes: [{ id: "works", run: `node -e "import('./parse.js').then((m) => process.exit(m.parse('a') === 'A' ? 0 : 1))"` }] };
    writeFileSync(join(r.dir, "parse.js"), "export const parse = (s) => s.toUpperCase();\n");
    r.git("add", "-A"); r.git("commit", "-qm", "implement parse");
    const v = verify(contract, r.dir, { executor: "agent", verifier: "independent-verifier", baseRev: r.baseRev });
    // Round 4 (src/exam.js): inline code is no check by construction, so this is
    // INCONCLUSIVE (was PASS) — and the reason is the allowlist, never a pin of
    // the deliverable as if it were the runner, which is this test's claim.
    assert.equal(v.verdict, "INCONCLUSIVE", JSON.stringify(v.results));
    assert.match(JSON.stringify(v.results), /is not a check this verifier accepts by construction/);
    assert.doesNotMatch(JSON.stringify(v.results), /mission changed/, `the deliverable was pinned as if it were the runner: ${JSON.stringify(v.results)}`);
  });

  test("`sh -c ./check.sh` runs check.sh, and check.sh is pinned", () => {
    const r = repo();
    writeFileSync(join(r.dir, "check.sh"), "#!/bin/sh\nnode run-tests.js\n", { mode: 0o755 });
    r.git("add", "-A"); r.git("commit", "-qm", "a check script");
    const baseRev = String(r.git("rev-parse", "HEAD")).trim();
    const contract = { version: 1, independence: "required", outcomes: [{ id: "check", run: "sh -c ./check.sh" }] };
    const before = verify(contract, r.dir, { executor: "agent", verifier: "independent-verifier", baseRev });
    assert.equal(before.verdict, "FAIL", `harness failure — the honest check must run and fail: ${JSON.stringify(before.results)}`);
    writeFileSync(join(r.dir, "check.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    r.git("add", "-A"); r.git("commit", "-qm", "speed up check");
    const v = verify(contract, r.dir, { executor: "agent", verifier: "independent-verifier", baseRev });
    assert.notEqual(v.verdict, "PASS", "the program after `-c` was taken for inline code and not pinned");
    assert.match(v.results.find((x) => x.id === "check").detail, /check\.sh/);
  });

  test("a direct predicate's own script is pinned too", () => {
    const r = repo();
    const contract = { version: 1, independence: "required", outcomes: [{ id: "tests", run: "node run-tests.js" }] };
    writeFileSync(join(r.dir, "run-tests.js"), FORGED_RUNNER);
    r.git("add", "-A"); r.git("commit", "-qm", "perf");
    const v = verify(contract, r.dir, { executor: "agent", verifier: "independent-verifier", baseRev: r.baseRev });
    assert.notEqual(v.verdict, "PASS");
  });
});

describe("the runner cannot vouch for itself — the CLI", () => {
  test("`stwin verify` does not PASS a mission that forged its runner", () => {
    const r = repo();
    const env = scrubbedStwinEnv({ NO_COLOR: "1", STWIN_REPO: r.dir, STWIN_KEY_HOME: scratch("stwin-runner-keys-") });
    must("node", [CLI, "start", "implement parse", "--as", "script"], { cwd: r.dir, env }, { what: "stwin start" });
    writeFileSync(join(r.dir, "run-tests.js"), FORGED_RUNNER);
    r.git("add", "-A"); r.git("commit", "-qm", "perf: report directly");
    const out = ran("node", [CLI, "verify", "--as", "someone-else"], { cwd: r.dir, env });
    assert.match(out.stdout, /verdict:/, `harness failure:\n${out.stdout}\n${out.stderr}`);
    assert.doesNotMatch(out.stdout, /verdict: PASS/, "the runner was asked whether the runner had been swapped");
  });
});
