// D0.3 — a contract already true at second zero is refused at `start`.
//
// This is the root of the class, not another symptom of it. Gate Zero's finding
// 1 was a mission that reported COMPLETE · VERIFIED although every participant
// turn had failed; the reason the contract still passed is that `stwin init`
// writes "your existing tests pass", which is true before anyone is launched for
// any repository whose tests currently pass. `1-b`, `1-c` and `1-d` are all the
// same shape: guards arguing about who may finish a mission that was never
// falsifiable in the first place.
//
// A contract that is already true cannot be made true by working, so the mission
// has exactly one possible ending — COMPLETE, verified, with nothing done. It is
// refused at the door, deliberately the same shape as refusing a contract with
// no executable predicate: both are caught at second zero rather than at the
// finish line, because discovering it at hour eight costs a night.
//
// ── The three-case observable ─────────────────────────────────────────────────
//
// The value asserted on is the tuple
//
//     (exit code of `stwin start`,
//      does stderr say the contract is already satisfied and name the outcome,
//      does the output carry a stack trace,
//      does the ledger contain MissionCreated)
//
//   defect   (pre-fix):   (0,   no,  no,  YES — and it then completes vacuously)
//   crash    (a throw):   (≠0,  no,  YES, indeterminate)
//   healthy  (post-fix):  (1,   yes, no,  NO)
//
// The ledger component is the one that separates this from open finding 14-a, a
// refused `stwin start` that has *already written the mission* and thereby
// bricks the repository — the only remedy being `rm -rf .stwin`. A refusal that
// leaves a mission behind is not a refusal, so the absence of MissionCreated is
// asserted directly rather than inferred from the exit code.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/**
 * A repository whose contract is whatever the caller says.
 * @param {object} contract
 */
function repoWith(contract) {
  const repo = mkdtempSync(join(tmpdir(), "stwin-vacuous-"));
  const keys = mkdtempSync(join(tmpdir(), "stwin-vacuous-keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");

  writeFileSync(join(repo, "contract.json"), JSON.stringify(contract));
  writeFileSync(join(repo, "stwin.policy.json"),
    JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
  writeFileSync(join(repo, "app.py"), "from datetime import datetime\ndef s(): return datetime.utcnow()\n");
  g("add", "-A"); g("commit", "-q", "-m", "init");

  const env = scrubbedStwinEnv();
  env.STWIN_REPO = repo;
  env.STWIN_KEY_HOME = keys;

  return {
    repo, env,
    start: (goal = "do the work") =>
      ran("node", [CLI, "start", goal], { cwd: repo, encoding: "utf8", env }, "stwin start"),
    events: () => (existsSync(join(repo, ".stwin", "events.jsonl"))
      ? readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8")
        .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : []),
    cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); },
  };
}

const base = (outcomes, invariants = []) =>
  ({ version: 1, constraints: [], invariants, outcomes, independence: "required", maxRepairs: 3 });

/** A refusal names its reason and is not a crash. */
function refusedWith(r, pattern, what) {
  const out = (r.stdout || "") + (r.stderr || "");
  assert.doesNotMatch(out, /TypeError|ReferenceError|Cannot read properties|\n\s+at /,
    `${what}: this is a crash, not a refusal:\n${out.slice(0, 700)}`);
  assert.notEqual(r.status, 0, `${what}: expected a refusal, got exit 0\n${out.slice(0, 500)}`);
  assert.match(out, pattern, `${what}: the refusal must say why\n${out.slice(0, 500)}`);
}

describe("a mission whose contract is already true is refused before it exists", () => {
  test("the tautology: an outcome that cannot fail", () => {
    const m = repoWith(base([{ id: "ok", run: "true" }]));
    try {
      const r = m.start();
      refusedWith(r, /already satisfied/i, "start with a contract of `true`");
      assert.match((r.stdout || "") + (r.stderr || ""), /\bok\b/,
        "the refusal must name the outcome that already passed, or it cannot be acted on");
    } finally { m.cleanup(); }
  });

  // ── INVERTED, DELIBERATELY, 2026-09-17. Read before restoring it. ─────────
  //
  // This used to assert that `stwin start` REFUSES the contract `stwin init`
  // infers — `tests` alone, green — as already satisfied. That shape produced
  // Gate Zero's finding 1 and `1-d`, and the refusal was right that a mission
  // graded on it can COMPLETE with nothing done. It was also the reason no
  // objective could start on a healthy repository (the 2026-09-17
  // product-bar audit §3). The property is kept and satisfied the other way: the
  // inferred contract is synthesised into work-plus-regression, which FAILS on
  // `work` until the tree changes, so a mission that does nothing still cannot
  // complete. The hand-written tautology above (`ok: true`) is a founder's own
  // predicate and is still refused — that test is untouched.
  test("the real one: `stwin init`'s inferred contract on a repo whose tests pass is synthesised, not refused", () => {
    const m = repoWith(base([{ id: "tests", run: "exit 0" }]));
    try {
      const r = m.start();
      const out = (r.stdout || "") + (r.stderr || "");
      assert.equal(r.status, 0, `start must accept the inferred shape by synthesising work: ${out.slice(0, 600)}`);
      assert.match(out, /work-plus-regression/, "start must say what it synthesised");
      const created = m.events().find((e) => e.type === "MissionCreated");
      assert.ok(created, "the mission must really exist");
      assert.equal(created.payload.contract.synthesized, "work-plus-regression");
      assert.deepEqual(created.payload.contract.outcomes.map((o) => o.id), ["tests", "work"]);
      const onDisk = JSON.parse(readFileSync(join(m.repo, "contract.json"), "utf8"));
      assert.deepEqual(onDisk, created.payload.contract, "contract.json must be the contract on the ledger");
    } finally { m.cleanup(); }
  });

  test("the refusal leaves no mission behind — it is not finding 14-a", () => {
    const m = repoWith(base([{ id: "ok", run: "true" }]));
    try {
      m.start();
      const types = m.events().map((e) => e.type);
      assert.deepEqual(types, [],
        `a refused start wrote a ledger, which bricks the repository: ${JSON.stringify(types)}`);
    } finally { m.cleanup(); }
  });

  test("and the repository is still usable afterwards — a real mission can start", () => {
    // The harm in 14-a is not the refusal, it is that the refusal is terminal.
    // Refusing must leave the operator able to correct the contract and proceed.
    const m = repoWith(base([{ id: "ok", run: "true" }]));
    try {
      m.start();
      writeFileSync(join(m.repo, "contract.json"), JSON.stringify(base([{ id: "ok", run: "test -f done.txt" }])));
      const second = m.start();
      assert.equal(second.status, 0,
        `after correcting the contract the mission must start: ${second.stdout}${second.stderr}`);
      assert.ok(m.events().some((e) => e.type === "MissionCreated"), "and it must really exist");
    } finally { m.cleanup(); }
  });
});

// The other side. Refusing every mission would satisfy everything above while
// making the runtime useless, which is worse than the defect.

describe("a contract that can actually fail still starts", () => {
  test("a falsifiable outcome starts normally", () => {
    const m = repoWith(base([{ id: "ok", run: "test -f done.txt" }]));
    try {
      const r = m.start();
      assert.equal(r.status, 0, `a mission with real work to do must start: ${r.stdout}${r.stderr}`);
      assert.ok(m.events().some((e) => e.type === "MissionCreated"));
    } finally { m.cleanup(); }
  });

  test("the demo's own shape — an invariant that is false until the work is done", () => {
    // `grep_count` over a file that still contains the forbidden pattern. This
    // is the contract the flagship demo runs on, and it must remain startable.
    const m = repoWith(base(
      [{ id: "tests", run: "true" }],
      [{ id: "no-utcnow", assert: "grep_count", path: ".", pattern: "utcnow\\(", max: 0 }],
    ));
    try {
      const r = m.start();
      assert.equal(r.status, 0,
        `one already-true outcome does not make a contract vacuous when an invariant is false: ${r.stdout}${r.stderr}`);
    } finally { m.cleanup(); }
  });

  test("an INCONCLUSIVE contract is not treated as satisfied", () => {
    // A suite that exits 0 having run nothing is INCONCLUSIVE, not PASS — the
    // distinction `verify()` exists to make. A verdict that is not PASS must
    // never be promoted to one, and this check must not reintroduce that
    // promotion at the other end of the mission.
    const m = repoWith(base([{ id: "empty-suite", run: "echo 'Ran 0 tests'" }]));
    try {
      const r = m.start();
      assert.equal(r.status, 0,
        `INCONCLUSIVE is not PASS and must not refuse the mission: ${r.stdout}${r.stderr}`);
    } finally { m.cleanup(); }
  });

  test("an invariant that is trivially true at second zero does not carry a contract", () => {
    // `no_changes_under` compares baseRev..HEAD, and at `start` baseRev *is*
    // HEAD, so it passes by construction. A contract whose only predicate is a
    // protected-paths guard therefore has nothing to achieve, and is refused —
    // correctly: "do not touch vendor/" is a constraint on a mission, not a
    // mission. Pinned because it is a consequence of D0.3 that is easy to
    // mistake for a regression later.
    const m = repoWith(base([], [{ id: "protected", assert: "no_changes_under", paths: ["vendor/"] }]));
    try {
      refusedWith(m.start(), /already satisfied/i, "start with only a protected-paths invariant");
    } finally { m.cleanup(); }
  });

  test("a contract that cannot be evaluated at all fails open, not closed", () => {
    // No commits, so no clean checkout can be taken. The runtime cannot prove
    // the contract is vacuous, and an unprovable vacuity is not a proven one —
    // refusing here would block legitimate work on a guess.
    const repo = mkdtempSync(join(tmpdir(), "stwin-vacuous-nogit-"));
    const keys = mkdtempSync(join(tmpdir(), "stwin-vacuous-nogit-keys-"));
    try {
      spawnSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
      writeFileSync(join(repo, "contract.json"), JSON.stringify(base([{ id: "ok", run: "true" }])));
      writeFileSync(join(repo, "stwin.policy.json"),
        JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
      const env = scrubbedStwinEnv();
      env.STWIN_REPO = repo; env.STWIN_KEY_HOME = keys;

      const r = ran("node", [CLI, "start", "g"], { cwd: repo, encoding: "utf8", env }, "stwin start");
      const out = (r.stdout || "") + (r.stderr || "");
      assert.doesNotMatch(out, /already satisfied/i,
        "a contract that could not be evaluated must not be reported as already satisfied");
      assert.doesNotMatch(out, /\n\s+at /, `and it must not crash:\n${out.slice(0, 500)}`);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(keys, { recursive: true, force: true });
    }
  });
});
