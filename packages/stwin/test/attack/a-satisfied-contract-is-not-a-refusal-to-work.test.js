// A satisfied contract is not a refusal to work.
//
// MEASURED 2026-09-17 (product-bar audit §3): the chat
// sends no `done_when`, the contract defaults to the whole suite, and on a
// repository whose tests are green `stwin init` printed `refusing to write a
// contract that is already satisfied` while `stwin start` died `this contract
// is already satisfied — the mission is misspecified`. "Add a /login page",
// typed to an engineering employee on a healthy repository, could not start.
// The runtime worked only when the objective happened to be "make the tests
// pass".
//
// The refusal protected a real property — a contract true at second zero can
// be COMPLETED with nothing done, which is both false-PASS incidents — and it
// is kept for every contract a FOUNDER wrote. What changes is the contract the
// runtime writes when nobody said what done means and the suite is green:
//
//     tests   the inferred suite, as a REGRESSION INVARIANT
//     work    changes_under ["."] — false until a tracked file differs from
//             baseRev in committed history; graded on the clean checkout
//
// and the contract says so in its own JSON: `"synthesized": "work-plus-
// regression"`. The founder grades the change; the runtime grades that a change
// happened and that it broke nothing.
//
// THE DISTINGUISHING OBSERVABLE (rule 4) is the verdict of `verify()` on a
// synthesised contract, in three cells:
//
//     nothing committed          FAIL   on `work`   "nothing changed"
//     a change that breaks tests FAIL   on `tests`  (work PASSes, verdict does not)
//     a change with green tests  PASS   both outcomes PASS
//
// Mutating `synthesizeWork` to drop the `work` outcome turns the first cell
// into PASS — the original defect — which is the red this file exists to show.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must, ran, refused } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { contractFor, synthesizeWork, isInferredOnly, SYNTHESIZED_WORK_PLUS_REGRESSION } from "../../src/init.js";
import { verify } from "../../src/verify.js";
import { compileBrief } from "../../src/brief.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/** A perfectly ordinary repository whose tests pass, and a goal with no done-when. */
function healthyRepo(prefix = "stwin-satisfied-") {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  const keys = mkdtempSync(join(tmpdir(), prefix + "keys-"));
  mkdirSync(join(repo, "tests"), { recursive: true });
  writeFileSync(join(repo, "calc.py"), "def rate(kind):\n    return 0.20\n");
  writeFileSync(join(repo, "tests", "__init__.py"), "");
  writeFileSync(join(repo, "tests", "test_calc.py"),
    "import unittest\nfrom calc import rate\n" +
    "class T(unittest.TestCase):\n    def test_v1(self): self.assertEqual(rate('v1'), 0.20)\n");
  const g = (...a) => must("git", a, { cwd: repo }, { what: `git ${a[0]}` });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  g("add", "-A"); g("commit", "-qm", "initial");
  const env = scrubbedStwinEnv({ STWIN_REPO: repo, STWIN_KEY_HOME: keys });
  return {
    repo, env, git: g,
    baseRev: () => must("git", ["rev-parse", "HEAD"], { cwd: repo }).stdout.trim(),
    cli: (...args) => ran("node", [CLI, ...args], { cwd: repo, encoding: "utf8", env }, `stwin ${args.join(" ")}`),
    ok: (...args) => must("node", [CLI, ...args], { cwd: repo, encoding: "utf8", env }, { what: `stwin ${args.join(" ")}` }),
    contract: () => JSON.parse(readFileSync(join(repo, "contract.json"), "utf8")),
    events: () => (existsSync(join(repo, ".stwin", "events.jsonl"))
      ? readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : []),
    cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); },
  };
}

const outcome = (v, id) => v.results.find((r) => r.id === id);

// ───────────────────────────────────────────────────────────────────────────
describe("the front door: a green repository and a goal with no done-when can start", () => {
  test("init writes work-plus-regression, start accepts it, and the brief says what it means", () => {
    const m = healthyRepo();
    try {
      const init = m.ok("init");
      assert.match(init.stdout, /already passes and no --done-when was given/);
      const c = m.contract();
      assert.equal(c.synthesized, SYNTHESIZED_WORK_PLUS_REGRESSION, "the contract names its own shape in its JSON");
      assert.deepEqual(c.outcomes.map((o) => o.id), ["tests", "work"]);
      assert.equal(c.outcomes[1].assert, "changes_under");
      assert.deepEqual(c.outcomes[1].paths, ["."]);

      const start = m.ok("start", "add a /login page");
      assert.match(start.stdout, /EXECUTING/, "the mission must be executing, not refused");
      const created = m.events().find((e) => e.type === "MissionCreated");
      assert.equal(created.payload.contract.synthesized, SYNTHESIZED_WORK_PLUS_REGRESSION,
        "the ledger's contract carries the marker too — a reader of the ledger must not have to deduce it");

      // The brief the participant receives, at the CLI layer (rule 6).
      const brief = m.ok("brief").stdout;
      assert.match(brief, /done when: the tests still pass AND the tree changed — the founder grades the change/);
      assert.match(brief, /\[    \] work: changes_under \./, "the structural outcome names its path");
    } finally { m.cleanup(); }
  });

  test("the CLI verifier FAILs on `work` while nothing has changed — the mission cannot finish with nothing done", () => {
    const m = healthyRepo();
    try {
      m.ok("init"); m.ok("start", "add a /login page");
      // `stwin verify` exits 5 on a FAIL verdict — the exit code IS the verdict,
      // so `ran` (which only insists the process ran) rather than `must`.
      const r = m.cli("verify", "--as", "someone-else");
      assert.equal(r.status, 5, `a FAIL verdict exits 5: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /verdict:\s+\S*FAIL/);
      assert.match(r.stdout, /work\s+.*nothing changed/);
      const verdict = m.events().filter((e) => e.type === "VerificationVerdict").pop();
      assert.equal(verdict.payload.verdict, "FAIL");
      assert.equal(verdict.payload.results.find((x) => x.id === "work").status, "FAIL");
// U1 (MORNING6, src/exam.js): `stwin init` infers `python3 -m unittest …` for this repo;
      // round 4 graded it INCONCLUSIVE (`-m` puts the checkout first). It is now run
      // isolated by the verifier's own runner and read per base file, so the green
      // suite is measured again: PASS, as before round 4.
      assert.equal(verdict.payload.results.find((x) => x.id === "tests").status, "PASS");
    } finally { m.cleanup(); }
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("the three cells of the grading matrix, on the clean checkout against the pinned base", () => {
  const grade = (m) => verify(m.contract(), m.repo, { executor: "agent", verifier: "someone-else", baseRev: m.base });

  test("nothing changed → FAIL on work, with the reason 'nothing changed'; tests PASS; verdict is FAIL", () => {
    const m = healthyRepo();
    try {
      m.ok("init"); m.base = m.baseRev();
      const v = grade(m);
      assert.equal(v.verdict, "FAIL");
      // U1 (MORNING6): the inferred `python3 -m unittest …` is read again (was INCONCLUSIVE in round 4).
      assert.equal(outcome(v, "tests").status, "PASS");
      assert.equal(outcome(v, "work").status, "FAIL", "FAIL, not INCONCLUSIVE — a diff of committed history is a measurement");
      assert.match(outcome(v, "work").detail, /nothing changed/);
    } finally { m.cleanup(); }
  });

  test("a change that breaks the tests → FAIL on tests; work PASSes and the verdict is still FAIL", () => {
    const m = healthyRepo();
    try {
      m.ok("init"); m.base = m.baseRev();
      writeFileSync(join(m.repo, "calc.py"), "def rate(kind):\n    return 0.0\n");
      m.git("commit", "-qam", "break it");
      const v = grade(m);
      assert.equal(outcome(v, "work").status, "PASS", "the tree changed");
      assert.equal(outcome(v, "tests").status, "FAIL", "the regression invariant caught it");
      assert.equal(v.verdict, "FAIL", "work alone never carries a PASS when tests failed");
    } finally { m.cleanup(); }
  });

  test("a change with green tests → PASS, with both outcomes listed as PASS", () => {
    const m = healthyRepo();
    try {
      m.ok("init"); m.base = m.baseRev();
      writeFileSync(join(m.repo, "login.py"), "def login(): return 'ok'\n");
      m.git("add", "login.py"); m.git("commit", "-qm", "add login");
      const v = grade(m);
      // U1 (MORNING6): the inferred `python3 -m unittest …` is read again (was INCONCLUSIVE in round 4).
      assert.equal(v.verdict, "PASS");
      assert.deepEqual(v.results.map((r) => [r.id, r.status]), [["tests", "PASS"], ["work", "PASS"]]);
      assert.match(outcome(v, "work").detail, /login\.py/, "the work outcome names what changed");
    } finally { m.cleanup(); }
  });

  test("an uncommitted change is not work — the verifier grades committed history only", () => {
    // The predicate-authoring scar: both diff predicates read baseRev..HEAD.
    const m = healthyRepo();
    try {
      m.ok("init"); m.base = m.baseRev();
      writeFileSync(join(m.repo, "login.py"), "def login(): return 'ok'\n");
      const v = grade(m);
      assert.equal(outcome(v, "work").status, "FAIL");
      assert.ok(v.uncommitted >= 1, "and the verdict counts what was left behind");
    } finally { m.cleanup(); }
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("a founder's own done-when still wins, and a misspecified one is still misspecified", () => {
  const FALSE_NOW = `python3 -c "import calc,sys; sys.exit(0 if calc.rate('v2')==0.25 else 1)"`;

  test("init --done-when writes the founder's predicate and NOTHING is synthesised", () => {
    const m = healthyRepo();
    try {
      m.ok("init", "--done-when", FALSE_NOW);
      const c = m.contract();
      assert.equal(c.synthesized, undefined, "a founder-supplied contract carries no synthesis marker");
      assert.deepEqual(c.outcomes.map((o) => o.id), ["tests", "done-when"]);
    } finally { m.cleanup(); }
  });

  test("init --done-when that already passes is refused, as before", () => {
    const m = healthyRepo();
    try {
      const r = m.cli("init", "--done-when", "true");
      refused(r, [/already passes/, /already satisfied/], "stwin init --done-when true");
      assert.ok(!existsSync(join(m.repo, "contract.json")), "a refused contract is not written");
    } finally { m.cleanup(); }
  });

  test("start on a founder's hand-written already-true contract is refused, as before", () => {
    const m = healthyRepo();
    try {
      writeFileSync(join(m.repo, "contract.json"), JSON.stringify({
        version: 1, constraints: [], invariants: [],
        outcomes: [{ id: "ok", run: "true" }], independence: "required", maxRepairs: 3,
      }));
      writeFileSync(join(m.repo, "stwin.policy.json"), JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
      const r = m.cli("start", "do the work");
      refused(r, /already satisfied/, "stwin start on a tautology");
      assert.deepEqual(m.events(), [], "and no mission was written");
    } finally { m.cleanup(); }
  });

  test("start on the INFERRED shape written by hand synthesises and rewrites contract.json", () => {
    const m = healthyRepo();
    try {
      writeFileSync(join(m.repo, "contract.json"), JSON.stringify({
        version: 1, constraints: [], invariants: [],
        outcomes: [{ id: "tests", run: "python3 -m unittest discover -s tests -t . -q" }],
        independence: "required", maxRepairs: 3,
      }));
      writeFileSync(join(m.repo, "stwin.policy.json"), JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
      const r = m.ok("start", "add a /login page");
      assert.match(r.stdout, /work-plus-regression/);
      assert.equal(m.contract().synthesized, SYNTHESIZED_WORK_PLUS_REGRESSION, "disk agrees with the ledger");
      const created = m.events().find((e) => e.type === "MissionCreated");
      assert.deepEqual(created.payload.contract, m.contract());
    } finally { m.cleanup(); }
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("synthesizeWork and isInferredOnly, at the unit layer", () => {
  const found = { tests: { id: "tests", run: "npm test" }, build: { id: "build", run: "npm run build" }, protectedPaths: [], language: "javascript", evidence: [] };

  test("only the inferred, whole-suite shape is eligible", () => {
    assert.equal(isInferredOnly(contractFor(found)), true);
    assert.equal(isInferredOnly(contractFor({ ...found, build: null })), true);
    assert.equal(isInferredOnly(contractFor(found, { doneWhen: "test -f x" })), false, "a founder's done-when is never rewritten");
    assert.equal(isInferredOnly({ outcomes: [{ id: "ok", run: "true" }] }), false, "a hand-written id is a founder's predicate");
    assert.equal(isInferredOnly({ outcomes: [] }), false);
    assert.equal(isInferredOnly({ outcomes: [{ id: "tests", assert: "grep_count" }] }), false, "not a run predicate");
    assert.equal(isInferredOnly(synthesizeWork(contractFor(found))), false, "never synthesised twice");
    assert.equal(isInferredOnly(null), false);
  });

  test("the synthesised contract keeps every inferred outcome, adds work, names its shape, and leaves its input alone", () => {
    const before = contractFor(found);
    const frozen = JSON.stringify(before);
    const after = synthesizeWork(before);
    assert.equal(JSON.stringify(before), frozen, "the input is not mutated");
    assert.equal(after.synthesized, "work-plus-regression");
    assert.deepEqual(after.outcomes.map((o) => o.id), ["tests", "build", "work"]);
    assert.deepEqual(after.outcomes[2], { id: "work", assert: "changes_under", paths: ["."], note: after.outcomes[2].note });
    assert.equal(after.independence, "required");
  });

  test("a founder's done-when cannot be synthesised even by a caller that tries", () => {
    assert.throws(() => synthesizeWork(contractFor(found, { doneWhen: "test -f x" })), /never rewritten/);
  });

  test("the brief states the synthesised shape only for a synthesised contract", () => {
    const ledger = (contract) => [{ seq: 1, type: "MissionCreated", ts: new Date(0).toISOString(), payload: {
      id: "mi_S", goal: "g", contract, policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }, constraints: [],
    } }];
    const plain = compileBrief(ledger(contractFor(found)));
    assert.doesNotMatch(plain, /the founder grades the change/);
    const synth = compileBrief(ledger(synthesizeWork(contractFor(found))));
    assert.match(synth, /done when: the tests still pass AND the tree changed — the founder grades the change/);
    assert.match(synth, /- \[    \] work: changes_under \./);
  });
});
