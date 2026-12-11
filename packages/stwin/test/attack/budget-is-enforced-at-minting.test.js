// F0-a — the budget's own stated enforcement point was unguarded.
//
// src/budget.js opens with:
//
//     The enforcement point is capability minting, not the prompt. A mission
//     that has exhausted its budget cannot obtain a credential, so it cannot
//     act — the same mechanism that enforces policy, reused. There is no second
//     mechanism to get wrong.
//
// There are two consumers of the breach. `src/supervise.js:317` abandons the
// mission, and `test/supervise.test.js:211` guards it. `bin/stwin.js:422` — the
// one the paragraph above is about — refuses to mint. Deleting it left the
// **full suite green at 469/469**.
//
// `src/budget.js` reports 100% line coverage and appears in none of the 53
// findings recorded before this one. That is the whole lesson: coverage counts
// lines executed, not consequences enforced. `test/budget.test.js` has 23 tests
// of `check()` — the computation — and nothing asserted that anything acts on
// its answer at the choke point the module names.
//
// ── THREE-CASE OBSERVABLE ────────────────────────────────────────────────────
//
// The value is ledger and process state, never the exit code (R10):
//
//     (is EffectAuthorized in the ledger for this id,
//      does stdout carry a cap_ token,
//      is EffectDenied{rule:"budget"} in the ledger,
//      what the fold says the effect's status is)
//
//   defect   (minting check removed):  (YES, YES, no,  STARTED)
//   crash    (a throw on the path):    (no,  no,  no,  effect absent)  + stack trace
//   healthy:                           (no,  no,  YES, DENIED)
//
// The exit code is 3 for both the healthy refusal and a policy denial and is
// therefore corroboration only. What separates the three is whether a real
// credential was minted — which is the thing the budget is supposed to withhold.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must, ran } from "../helpers/spawn.js";
import { fold } from "../../src/state.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/**
 * A mission with a declared budget and a policy that allows the effect kinds
 * used below, so the only thing that can refuse them is the budget.
 *
 * @param {string[]} budgetFlags e.g. ["--budget-usd", "1"]
 */
function scaffold(budgetFlags) {
  const repo = mkdtempSync(join(tmpdir(), "stwin-budget-mint-"));
  const keys = mkdtempSync(join(tmpdir(), "stwin-budget-mint-keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");

  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt" }], maxRepairs: 3,
  }));
  // Everything used here is ALLOWed, so a refusal can only come from the budget.
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "routine", decision: "ALLOW", when: { kind: { in: ["file.write", "storage.delete"] } } }],
  }));
  g("add", "-A"); g("commit", "-q", "-m", "init");

  const env = scrubbedStwinEnv();
  env.STWIN_REPO = repo;
  env.STWIN_KEY_HOME = keys;

  const m = {
    repo, env,
    cli: (...args) => ran("node", [CLI, ...args], { cwd: repo, encoding: "utf8", env }, `stwin ${args[0]}`),
    events: () => readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8")
      .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); },
  };
  m.state = () => fold(m.events());
  m.typed = (type, id) => m.events().filter((e) => e.type === type && (id === undefined || e.payload.id === id));

  must("node", [CLI, "start", "spend it", ...budgetFlags], { cwd: repo, env, stdio: "ignore" },
    { what: `stwin start ${budgetFlags.join(" ")}` });
  return m;
}

const WRITE = { kind: "file.write", target: { path: "done.txt" }, idempotencyKey: "k1" };

describe("an over-budget mission cannot obtain a credential", () => {
  test("a proposal past the usd ceiling mints nothing", () => {
    const m = scaffold(["--budget-usd", "1"]);
    try {
      // Spend past the ceiling. This is the only way spend enters the ledger —
      // `BudgetConsumed` is emitted by a human typing `stwin cost` (finding 15).
      must("node", [CLI, "cost", "--usd", "5"], { cwd: m.repo, env: m.env, stdio: "ignore" },
        { what: "stwin cost" });

      const r = m.cli("effect", "propose", JSON.stringify(WRITE));
      const out = (r.stdout || "") + (r.stderr || "");

      // ── the state observables, which are the evidence ──
      assert.deepEqual(m.typed("EffectAuthorized").map((e) => e.payload.id), [],
        "an over-budget mission was authorised — the budget's stated enforcement point did not hold");
      assert.deepEqual(m.typed("EffectStarted").map((e) => e.payload.id), [],
        "an over-budget effect was started");
      assert.doesNotMatch(out, /cap_/,
        "a real capability token was printed for an effect the mission cannot afford");

      const denied = m.typed("EffectDenied");
      assert.equal(denied.length, 1, `exactly one denial expected, got ${JSON.stringify(denied.map((e) => e.payload))}`);
      assert.equal(denied[0].payload.rule, "budget",
        `the denial must name the budget as the rule, not something else: ${JSON.stringify(denied[0].payload)}`);
      assert.ok(m.typed("BudgetExhausted").length >= 1,
        "the breach itself must be recorded, not only the denial it caused");

      const ef = [...m.state().effects.values()][0];
      assert.equal(ef.status, "DENIED", "the fold must agree the effect never started");

      // Corroboration only. Never the sole evidence (R10).
      assert.doesNotMatch(out, /TypeError|ReferenceError|\n\s+at /, `this is a crash, not a refusal:\n${out.slice(0, 600)}`);
      assert.match(out, /budget exhausted/, "the refusal must name the budget");
    } finally { m.cleanup(); }
  });

  test("the irreversible cap is enforced at the same choke point", () => {
    // A second dimension through the same door, so the guard is not pinned to
    // the usd branch alone.
    const m = scaffold(["--budget-irreversible", "0"]);
    try {
      const r = m.cli("effect", "propose", JSON.stringify({
        kind: "storage.delete", target: { path: "/tmp/x" }, idempotencyKey: "d1",
      }));
      const out = (r.stdout || "") + (r.stderr || "");

      assert.deepEqual(m.typed("EffectAuthorized").map((e) => e.payload.id), [],
        "an irreversible effect past the cap was authorised");
      assert.doesNotMatch(out, /cap_/, "a credential was minted past the irreversible cap");
      assert.equal((m.typed("EffectDenied")[0] || {}).payload?.rule, "budget",
        "the denial must name the budget");
    } finally { m.cleanup(); }
  });

  // The other side. Refusing every proposal would satisfy both tests above while
  // making the runtime unable to do anything at all — the vacuous-guard shape
  // this repository has shipped five times.
  test("a mission inside its budget still mints a real credential", () => {
    const m = scaffold(["--budget-usd", "1000"]);
    try {
      const r = m.cli("effect", "propose", JSON.stringify(WRITE));
      assert.equal(r.status, 0, `an affordable effect must be authorised: ${r.stderr}`);

      const handle = JSON.parse(r.stdout.trim().split("\n").pop());
      assert.match(handle.capability, /^cap_/, "a real capability must be minted when the mission can afford it");
      assert.equal(m.typed("EffectAuthorized").length, 1, "and the authorisation must be in the ledger");
      assert.deepEqual(m.typed("EffectDenied"), [], "and nothing may be denied");
      assert.equal([...m.state().effects.values()][0].status, "STARTED");
    } finally { m.cleanup(); }
  });

  test("spend below the ceiling does not trip it", () => {
    // Pins that the ceiling is compared, not merely present: $0.50 against $1
    // must still mint. Without this, a check that denied whenever *any* cost was
    // reported would pass everything above.
    const m = scaffold(["--budget-usd", "1"]);
    try {
      must("node", [CLI, "cost", "--usd", "0.50"], { cwd: m.repo, env: m.env, stdio: "ignore" },
        { what: "stwin cost" });

      const r = m.cli("effect", "propose", JSON.stringify(WRITE));
      assert.equal(r.status, 0, `$0.50 of a $1 budget must still be affordable: ${r.stderr}`);
      assert.equal(m.typed("EffectAuthorized").length, 1);
      assert.deepEqual(m.typed("EffectDenied"), []);
    } finally { m.cleanup(); }
  });
});
