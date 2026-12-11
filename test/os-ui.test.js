import { test } from "node:test";
import assert from "node:assert/strict";
import {
  citeText,
  formatCitations,
  decisionOptions,
  writtenDecisionOptions,
  optionLabel,
  describeDataLimits,
  approvalToastMessage,
  formatTokenSavingsEstimate,
  formatCodeContextCite,
} from "../src/lib/os-ui.js";

test("decisionOptions defaults to approve and deny", () => {
  assert.deepEqual(decisionOptions({}), ["approve", "deny"]);
  assert.deepEqual(decisionOptions({ options: ["defer"] }), ["defer"]);
});

test("writtenDecisionOptions never invents approve/deny", () => {
  assert.deepEqual(writtenDecisionOptions({}), []);
  assert.deepEqual(writtenDecisionOptions({ options: ["defer"] }), ["defer"]);
  assert.deepEqual(writtenDecisionOptions({ options: ["approve", "deny"] }), ["approve", "deny"]);
});

test("formatCitations handles object and array citations", () => {
  assert.match(citeText({ missions_in_window: 3, pending_approvals: 1 }), /3 missions/);
  assert.match(formatCitations([{ type: "mission", id: "mission-abc" }]), /mission mission-/);
});

test("formatTokenSavingsEstimate is honest about estimates", () => {
  assert.equal(formatTokenSavingsEstimate(null), null);
  assert.equal(formatTokenSavingsEstimate({}), null);
  assert.match(formatTokenSavingsEstimate({ graph_token_savings_estimate: 10000 }), /estimate/);
  assert.match(formatTokenSavingsEstimate({ graph_token_savings_estimate: 10000 }), /10/);
});

test("formatCodeContextCite summarizes graph coverage", () => {
  assert.equal(formatCodeContextCite({}), null);
  assert.equal(
    formatCodeContextCite({ code_context: { shown: 4, node_count: 12 } }),
    "graph 4/12 nodes",
  );
});

test("describeDataLimits surfaces truncation", () => {
  assert.equal(describeDataLimits(null), null);
  assert.match(describeDataLimits({
    missions_cap: 80,
    missions_loaded: 80,
    missions_truncated: true,
    steps_per_mission_cap: 120,
    steps_truncated_missions: [],
  }), /cap 80/);
  assert.match(describeDataLimits({
    missions_cap: 80,
    missions_loaded: 5,
    missions_truncated: false,
    steps_per_mission_cap: 120,
    steps_truncated_missions: ["m1"],
  }), /120-step cap/);
  assert.match(describeDataLimits({
    cases_truncated: true, cases_cap: 60, cases_loaded: 60,
  }), /cases capped/);
  assert.match(describeDataLimits({
    agents_truncated: true, agents_cap: 100, agents_loaded: 100,
  }), /Hired agents capped/);
  assert.match(describeDataLimits({ payment_stub_missions: 2 }), /payment gate/);
});

/* 2026-09-28 · the Overview read "Showing latest 0 missions (cap 80) — not
 * the full history": `missions_loaded` is the windowed count and
 * `missions_truncated` the all-time cap bit, so a 24h window with nothing in
 * it claimed a cap had cut what is shown. */
test("describeDataLimits claims the mission cap only when it cut what is shown", () => {
  const empty = describeDataLimits({
    missions_cap: 80,
    missions_loaded: 0,
    missions_truncated: true,
    missions_window_hours: 24,
    missions_window_dropped: 81,
    missions_truncated_by: ["window", "cap"],
  });
  assert.doesNotMatch(String(empty), /Showing latest 0 missions/, "zero shown cannot be a cap that bit");
  assert.doesNotMatch(String(empty), /cap 80/);

  const windowInsideLoaded = describeDataLimits({
    missions_cap: 80,
    missions_loaded: 12,
    missions_truncated: true,
    missions_window_hours: 24,
    missions_window_dropped: 69,
  });
  assert.doesNotMatch(String(windowInsideLoaded), /cap 80/,
    "the window dropped loaded rows, so every row inside it was loaded — the cap cut nothing shown");

  assert.match(describeDataLimits({
    missions_cap: 80,
    missions_loaded: 80,
    missions_truncated: true,
    missions_window_hours: null,
    missions_window_dropped: 0,
  }), /Showing latest 80 missions \(cap 80\)/, "an unwindowed read that hit the cap still says so");
});

test("approvalToastMessage labels answers", () => {
  assert.equal(approvalToastMessage("approve"), "Recorded: Approve");
  assert.equal(optionLabel("deny"), "Deny");
});
