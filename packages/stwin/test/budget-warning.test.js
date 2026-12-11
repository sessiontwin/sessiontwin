// A budget says so before it refuses.
//
// `check()` refuses at 100% and was silent until then: the first the owner heard
// of a cap was the refusal. A dimension at or past WARN_AT of its cap is now
// recorded once as `BudgetWarning`, at the minting choke point and before each
// launch, and shown on the status line. Nothing is refused by a warning.
//
// §38 governs what may carry a percentage: only a measured figure. An estimate
// of $190 against $200 is not 95% of anything, and a token cap nobody reported
// against has no share to report.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must } from "./helpers/spawn.js";
import { scrubbedStwinEnv } from "./helpers/env.js";
import { warnings, unrecordedWarnings, check, fmt, declareBudget, WARN_AT } from "../src/budget.js";

const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");

function base(over = {}) {
  return {
    budget: declareBudget({ usd: 200, wallClock: "8h", tokens: 1000 }),
    effects: new Map(), spendUsd: 0, costReports: 0, costMeasured: 0, startedAt: new Date().toISOString(),
    ...over,
  };
}

describe("which dimensions warn", () => {
  test(`measured money at ${WARN_AT * 100}% and above warns; below does not; at the cap it is exhausted instead`, () => {
    assert.deepEqual(warnings(base({ spendUsd: 165, costMeasured: 1 })).map((w) => [w.dimension, w.pct]), [["usd", 82]]);
    assert.deepEqual(warnings(base({ spendUsd: 150, costMeasured: 1 })), []);
    const at = check(base({ spendUsd: 200, costMeasured: 1 }));
    assert.equal(at.affordable, false);
    assert.deepEqual(at.warnings, [], "an exhausted dimension is a refusal, not a warning");
  });

  test("money no provider measured carries no percentage", () => {
    // A figure in `spendUsd` whose state is not "measured" is a record that
    // disagrees with itself; the state governs, so there is no share to report.
    assert.deepEqual(warnings(base({ spendUsd: 190, costMeasured: 0, costReports: 0, costEstimated: 1 })), []);
    assert.deepEqual(warnings(base({ spendUsdEstimated: 190, costEstimated: 1 })), []);
  });

  test("tokens warn only once a launch has reported them", () => {
    assert.deepEqual(warnings(base({ spendTokens: { input: 900, output: 0 } })), []);
    assert.deepEqual(warnings(base({ spendTokens: { input: 850, output: 50 }, tokenReports: 1 })).map((w) => w.dimension), ["tokens"]);
  });

  test("wall clock warns from the runtime's own measurement", () => {
    const seven = new Date(Date.now() - 7 * 3600e3).toISOString();
    assert.deepEqual(warnings(base({ startedAt: seven })).map((w) => [w.dimension, w.pct]), [["wallClockMs", 87]]);
  });

  test("a dimension already recorded is not recorded again", () => {
    const s = base({ spendUsd: 170, costMeasured: 1, budgetWarnings: [{ dimension: "usd", pct: 85 }] });
    assert.deepEqual(unrecordedWarnings(s, check(s)), []);
  });

  test("a share with unmeasured launches beside it is a floor, and says so", () => {
    const partial = warnings(base({ spendUsd: 170, costMeasured: 1, costUnavailable: 1 }));
    assert.deepEqual(partial.map((w) => [w.dimension, w.pct, w.atLeast]), [["usd", 85, true]]);
    assert.equal(warnings(base({ spendUsd: 170, costMeasured: 1 }))[0].atLeast, undefined);
    const tok = warnings(base({ spendTokens: { input: 900, output: 0 }, tokenReports: 1, tokensUnmeasured: 2 }));
    assert.deepEqual(tok.map((w) => [w.dimension, w.atLeast]), [["tokens", true]]);
    assert.match(fmt(base({ spendUsd: 170, costMeasured: 1, costUnavailable: 1 })), /⚠ near cap: usd ≥85%/);
    assert.match(fmt(base({ spendUsd: 170, costMeasured: 1 })), /⚠ near cap: usd 85%/);
  });

  test("the status line names the dimension near its cap", () => {
    assert.match(fmt(base({ spendUsd: 170, costMeasured: 1 })), /⚠ near cap: usd 85%/);
    assert.doesNotMatch(fmt(base({ spendUsd: 10, costMeasured: 1 })), /near cap/);
  });
});

describe("the minting choke point records the warning once", () => {
  function mission(budget = ["--budget-usd", "10"]) {
    const repo = mkdtempSync(join(tmpdir(), "stwin-budget-warn-"));
    const keys = mkdtempSync(join(tmpdir(), "stwin-budget-warn-keys-"));
    const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
    g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t"); g("config", "commit.gpgsign", "false");
    writeFileSync(join(repo, "contract.json"), JSON.stringify({
      version: 1, constraints: [], invariants: [], independence: "required", maxRepairs: 3,
      outcomes: [{ id: "ok", run: "test -f done.txt", expect: { exit: 0 } }],
    }));
    writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
      defaults: { unclassified: "REQUIRE_APPROVAL" },
      rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
    }));
    g("add", "-A"); g("commit", "-q", "-m", "init");
    const env = scrubbedStwinEnv({ STWIN_REPO: repo, STWIN_KEY_HOME: keys });
    const run = (args, expect = 0) => must("node", [CLI, ...args], { cwd: repo, env }, { expect, what: `stwin ${args[0]}` });
    const events = () => {
      const f = join(repo, ".stwin", "events.jsonl");
      return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    };
    const cleanup = () => { rmSync(repo, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); };
    run(["start", "make done.txt exist", ...budget]);
    return { run, events, cleanup };
  }
  const write = (key) => ["effect", "propose", JSON.stringify({ kind: "file.write", target: { path: `${key}.txt` }, idempotencyKey: key })];

  test("the first effect past the threshold records one BudgetWarning; the next records none", () => {
    const m = mission();
    try {
      m.run(["cost", "--usd", "9"]);
      const first = m.run(write("a"));
      assert.match(plain(first.stderr), /budget: usd at 90% of its cap — this cap refuses nothing below 100%/);
      assert.ok(/cap_/.test(first.stdout), "a warning must not withhold the credential");
      m.run(write("b"));
      const warned = m.events().filter((e) => e.type === "BudgetWarning");
      assert.equal(warned.length, 1, `expected exactly one BudgetWarning, got ${warned.length}`);
      assert.deepEqual([warned[0].payload.dimension, warned[0].payload.pct], ["usd", 90]);
    } finally { m.cleanup(); }
  });

  test("a token share with an unmeasured report beside it is printed as a floor", () => {
    const m = mission(["--budget-usd", "10", "--budget-tokens", "1000"]);
    try {
      m.run(["cost", "--usd", "0", "--tokens-in", "900", "--tokens-out", "0"]);
      m.run(["cost", "--usd", "0"]);
      const first = m.run(write("a"));
      assert.match(plain(first.stderr), /budget: tokens at least 90% of its cap/);
    } finally { m.cleanup(); }
  });

  test("below the threshold nothing is recorded", () => {
    const m = mission();
    try {
      m.run(["cost", "--usd", "2"]);
      m.run(write("a"));
      assert.equal(m.events().filter((e) => e.type === "BudgetWarning").length, 0);
    } finally { m.cleanup(); }
  });
});
