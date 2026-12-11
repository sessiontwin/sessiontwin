/**
 * Audit F187 — A PARTIAL TOKEN SUM IS NOT A TOTAL.
 *
 * `attemptCostEvidence` withholds `usd` unless EVERY `BudgetConsumed` event in
 * the window measured it, because a partial sum "would read as a complete cost
 * and be an undercount — worse than the NULL". It applied that rule to usd
 * only. stwin's recordLaunchResult writes BudgetConsumed when costUsd is finite
 * OR tokens are present, so `{ usd: 4, tokens: null }` is a valid event — and a
 * token figure missing that $4 launch was reported as the whole attempt's.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { attemptCostEvidence } from "../lib/ledger.js";

test("tokens are withheld when a launch in the window measured usd but not tokens", () => {
  const events = [
    { ts: "2026-08-30T10:00:00.000Z", type: "MissionCreated", data: {} },
    { ts: "2026-08-30T10:05:00.000Z", type: "BudgetConsumed", data: { usd: 0.5, tokens: { input: 100, output: 50 } } },
    { ts: "2026-08-30T10:10:00.000Z", type: "BudgetConsumed", data: { usd: 4, tokens: null } },
  ];
  const cost = attemptCostEvidence(events);
  assert.equal("input_tokens" in cost, false, `reported a partial token sum as the total: ${JSON.stringify(cost)}`);
  assert.equal("output_tokens" in cost, false, `reported a partial token sum as the total: ${JSON.stringify(cost)}`);
  assert.equal(cost.usd, 4.5, "usd was measured by every launch, so it is still reported");
  assert.equal(cost.wall_seconds, 600);
});

test("a launch that measured only one side of its tokens also voids the token sums", () => {
  const events = [
    { ts: "2026-08-30T10:00:00.000Z", type: "BudgetConsumed", data: { usd: null, tokens: { input: 100, output: 50 } } },
    { ts: "2026-08-30T10:00:01.000Z", type: "BudgetConsumed", data: { usd: null, tokens: { input: 7 } } },
  ];
  const cost = attemptCostEvidence(events);
  assert.equal("input_tokens" in cost, false, `reported a partial token sum as the total: ${JSON.stringify(cost)}`);
});

test("tokens measured by every launch are still summed", () => {
  const events = [
    { ts: "2026-08-30T10:00:00.000Z", type: "BudgetConsumed", data: { usd: null, tokens: { input: 100, output: 20 } } },
    { ts: "2026-08-30T10:00:01.000Z", type: "BudgetConsumed", data: { usd: 1, tokens: { input: 200, output: 40 } } },
  ];
  const cost = attemptCostEvidence(events);
  assert.equal(cost.input_tokens, 300);
  assert.equal(cost.output_tokens, 60);
});
