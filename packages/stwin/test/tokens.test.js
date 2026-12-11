// The token meter's one law, tested at the fold: a count is either a complete
// measurement or it is unmeasured. There is no third state, and there is
// especially no zero — `p.tokens || 0` is the `launches >= NaN` shape, a
// check that silently stops existing (CLAUDE.md rule 11).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { fold } from "../src/state.js";
import { fmtTokens, fmt, declareBudget, check, costIsReported, costState } from "../src/budget.js";
import { compileReportSnapshot } from "../src/report-snapshot.js";

const ev = (type, payload) => ({ type, payload, ts: new Date().toISOString() });
const missionWith = (...costs) =>
  fold([ev("MissionCreated", { id: "m", goal: "g", contract: {}, policy: {}, budget: declareBudget() }),
        ...costs.map((c) => ev("BudgetConsumed", c))]);

describe("folding token reports", () => {
  test("a complete measurement accumulates, split preserved", () => {
    const s = missionWith(
      { usd: 1, tokens: { input: 1000, output: 200, cachedInput: null } },
      { usd: 1, tokens: { input: 500, output: 300, cachedInput: 4000 } });
    assert.deepEqual(s.spendTokens, { input: 1500, output: 500, cachedInput: 4000 });
    assert.equal(s.tokenReports, 2);
    assert.equal(s.tokensUnmeasured, 0);
  });

  test("a report with no tokens field is unmeasured — old ledgers stay honest", () => {
    const s = missionWith({ usd: 5 });
    assert.equal(s.tokensUnmeasured, 1);
    assert.equal(s.tokenReports, 0);
    assert.deepEqual(s.spendTokens, { input: 0, output: 0, cachedInput: 0 });
  });

  test("tokens: null is unmeasured, not zero", () => {
    const s = missionWith({ usd: 5, tokens: null });
    assert.equal(s.tokensUnmeasured, 1);
    assert.equal(s.tokenReports, 0);
  });

  // The forgery cases: a ledger is a file anything in `.stwin/` can write.
  // Each malformed shape must fold to "unmeasured", never contaminate the sum.
  for (const [name, tokens] of [
    ["NaN input", { input: NaN, output: 5, cachedInput: null }],
    ["string counts", { input: "1200", output: "300", cachedInput: null }],
    ["negative output", { input: 5, output: -1, cachedInput: null }],
    ["missing output", { input: 1200 }],
    ["Infinity", { input: Infinity, output: 5, cachedInput: null }],
    ["malformed cached", { input: 5, output: 5, cachedInput: "much" }],
  ]) {
    test(`${name} folds to unmeasured and adds nothing`, () => {
      const s = missionWith({ usd: 1, tokens });
      assert.equal(s.tokenReports, 0, `${name}: counted as a measurement`);
      assert.equal(s.tokensUnmeasured, 1, `${name}: not recorded as unmeasured`);
      assert.deepEqual(s.spendTokens, { input: 0, output: 0, cachedInput: 0 },
        `${name}: contaminated the sum`);
    });
  }

  test("a measured report beside a malformed one keeps the sum clean and confesses", () => {
    const s = missionWith(
      { usd: 1, tokens: { input: 1000, output: 500, cachedInput: null } },
      { usd: 1, tokens: { input: NaN, output: 5, cachedInput: null } });
    assert.deepEqual(s.spendTokens, { input: 1000, output: 500, cachedInput: 0 });
    assert.equal(s.tokenReports, 1);
    assert.equal(s.tokensUnmeasured, 1);
  });
});

describe("one formatter for every surface", () => {
  test("fully measured shows the sum against the declared ceiling", () => {
    assert.equal(fmtTokens(missionWith({ usd: 1, tokens: { input: 1200, output: 300, cachedInput: null } })), "1,500/5M");
  });
  test("nothing reported shows a dash, not a zero", () => {
    assert.equal(fmtTokens(missionWith()), "—");
  });
  test("only unmeasured reports show the dash and the count", () => {
    assert.equal(fmtTokens(missionWith({ usd: 1 })), "— (1 unmeasured)");
  });
  test("mixed shows the known sum and confesses the remainder", () => {
    assert.equal(fmtTokens(missionWith(
      { usd: 1, tokens: { input: 1200, output: 300, cachedInput: null } },
      { usd: 1 })), "1,500/5M (+1 unmeasured)");
  });
  test("a hand-made state without token fields does not crash the formatter", () => {
    // budget.test.js builds states by hand; fmt() runs on them in production
    // via old snapshots. Missing fields read as nothing-reported.
    assert.equal(fmtTokens({ spendUsd: 0, costReports: 0 }), "—");
    assert.match(fmt({ spendUsd: 0, costReports: 0, effects: new Map(), budget: declareBudget(), startedAt: null }), /tok —/);
  });
  test("a budget declared before tokens existed shows the sum with no cap", () => {
    const s = missionWith({ usd: 1, tokens: { input: 1200, output: 300, cachedInput: null } });
    s.budget = { usd: 100, wallClockMs: 1, irreversibleEffects: 1, blastRadius: { repos: [], envs: [] } };
    assert.equal(fmtTokens(s), "1,500");
  });
});

describe("a malformed usd cannot corrupt the fold", () => {
  // 0 + "5" is "05" in JavaScript. Before the guard, one hash-valid
  // BudgetConsumed appended with a string usd turned spendUsd into a string
  // and every later fmt()/brief crashed on .toFixed — the display commands
  // died on the exact ledger they exist to show.
  for (const [name, usd] of [["a string", "5"], ["NaN", NaN], ["negative", -3], ["Infinity", Infinity]]) {
    test(`${name} usd adds nothing, stays a number, and fmt still renders`, () => {
      const s = missionWith({ usd }, { usd: 2, tokens: null });
      assert.equal(typeof s.spendUsd, "number", "spendUsd must never become a string");
      assert.equal(s.spendUsd, 2, "the malformed report must not contaminate the sum");
      assert.equal(s.costReports, 2, "the report still happened — the ledger records arrivals");
      assert.doesNotThrow(() => fmt({ ...s, effects: new Map(), startedAt: null }),
        "the display must survive the ledger it displays");
    });
  }
});

// Added with the money-state work. It lives HERE, beside the token law it
// mirrors, because the two halves of one `BudgetConsumed` payload are read by
// the same fold and drifted apart precisely because nobody looked at them
// together: tokens grew `tokenReports` / `tokensUnmeasured`, money kept a single
// arrival counter, and the money surfaces read the arrival counter.
// The full guard, at the layer the defect lives at and at the display layer, is
// `test/attack/a-cost-nobody-measured-is-not-zero.test.js`.
describe("money obeys the same law as tokens, in the same payload", () => {
  test("a tokens-only report measures tokens and does NOT measure money", () => {
    // The exact shape src/supervise.js writes when a launch reported usage and
    // the provider named no price.
    const s = missionWith({ usd: null, tokens: { input: 1200, output: 300, cachedInput: null } });
    assert.equal(s.tokenReports, 1, "the tokens in this report are a measurement");
    assert.equal(s.costMeasured, 0, "`usd: null` was folded as a cost measurement");
    assert.equal(s.costUnavailable, 1);
    assert.equal(s.costReports, 1, "the arrival is still recorded — that law is unchanged");
    assert.equal(costIsReported(s), false);
    assert.equal(costState(s), "unavailable");
    assert.match(fmt(s), /\$—/, "the budget line showed a number for money nobody measured");
    assert.doesNotMatch(fmt(s), /\$0\//);
    // …and the tokens in the same line are shown, because they WERE measured.
    assert.match(fmt(s), /tok 1,500\/5M/);
  });

  test("a malformed usd is an arrival and not a measurement", () => {
    // The complement of "a malformed usd cannot corrupt the fold" above: that
    // block pins the arrival, this one pins that an arrival is not enough to
    // put a number on a money surface.
    for (const usd of ["5", NaN, -3, Infinity]) {
      const s = missionWith({ usd });
      assert.equal(s.costReports, 1, `${String(usd)}: the arrival must still be recorded`);
      assert.equal(s.costMeasured, 0, `${String(usd)}: a malformed usd was counted as a measurement`);
      assert.equal(costIsReported(s), false, `${String(usd)}: a malformed usd put a number on the dashboard`);
    }
  });
});

describe("the snapshot inherits the same honesty", () => {
  const events = (...costs) =>
    [ev("MissionCreated", { id: "m", goal: "g", contract: {}, policy: {}, budget: declareBudget() }),
     ...costs.map((c) => ev("BudgetConsumed", c))];

  test("measured tokens reach spend_tokens; unmeasured rides beside, named", () => {
    const r = compileReportSnapshot(events(
      { usd: 1, tokens: { input: 1200, output: 300, cachedInput: null } },
      { usd: 1 }));
    assert.equal(r.spend_tokens, 1500);
    assert.equal(r.tokens_unmeasured, 1);
  });

  test("a mission with only unmeasured reports snapshots null, never 0", () => {
    const r = compileReportSnapshot(events({ usd: 5 }));
    assert.equal(r.spend_tokens, null,
      "spend_tokens: 0 for an unmeasured mission is the dashboard lie spend_usd already refuses");
    assert.equal(r.tokens_unmeasured, 1);
  });
});

describe("the ceiling refuses at the same gate as money", () => {
  const spent = (tokens) => {
    const s = missionWith({ usd: 1, tokens });
    s.startedAt = new Date().toISOString(); // consumed() derives wall-clock from it
    return s;
  };

  test("under the ceiling is affordable", () => {
    const s = spent({ input: 100, output: 50, cachedInput: null });
    assert.equal(check(s).affordable, true);
  });

  test("at the ceiling is exhausted, and the refusal names tokens with both numbers", () => {
    const s = spent({ input: 4_000_000, output: 1_000_000, cachedInput: null });
    const r = check(s);
    assert.equal(r.affordable, false);
    assert.match(r.exhausted.join(" · "), /tokens 5,000,000\/5,000,000/);
  });

  test("a budget with no token dimension is not retroactively capped", () => {
    const s = spent({ input: 9_000_000, output: 0, cachedInput: null });
    s.budget = { usd: 100, wallClockMs: 999_999_999, irreversibleEffects: 5, blastRadius: { repos: [], envs: [] } };
    assert.equal(check(s).affordable, true,
      "an old ledger's budget predates the dimension — history is not a hole");
  });

  test("unmeasured reports do not count against the ceiling, they confess instead", () => {
    const s = missionWith({ usd: 1 }, { usd: 1 }, { usd: 1 });
    s.startedAt = new Date().toISOString();
    assert.equal(check(s).affordable, true,
      "enforcement runs on measurements; the display carries the confession");
    assert.match(fmtTokens(s), /unmeasured/);
  });
});
