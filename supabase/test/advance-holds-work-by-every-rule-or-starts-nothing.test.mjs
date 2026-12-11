/**
 * `advance` HOLDS WORK BY EVERY ACTIVE RULE THE USER WROTE — OR STARTS NOTHING.
 *
 * Measured 2026-09-29 (audit F242): `advance` read their active policies
 * unordered with `.limit(60)`, and `create_policy` has no cap. Behind 60 other
 * active rules, `ask_before_repo acme/billing` was not read, so the tick
 * reserved a run and started work on acme/billing with no card. Alone, the
 * same rule held the work and raised one card. A guard must see the whole
 * rule set: now the read is ordered, wide, and cap + 1, and a rule set wider
 * than the read starts nothing and says `policies_truncated`.
 *
 * And (audit F151): a policies SELECT that FAILED was read as "no rules", so
 * the tick started the work every active rule would have held — 200, no card,
 * `blocked: null`. Every other read in the tick refuses on error; this one,
 * the founder's own constraint, failed open. Now it starts nothing and says
 * `policies_read_failed`.
 *
 * EXECUTED: `test/harness/supabase-plane/advance-policy-read-probe.mjs`
 * drives the real handler. `denoAvailable: false` is NOT_MEASURED.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";
const probe = () => planeProbeResults("advance-policy-read");

it("HARNESS: with no rule the work starts; with the rule alone it is held and one card is raised", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.no_rule.missions_created, 1);
  assert.equal(R.rule_alone.missions_created, 0);
  assert.equal(R.rule_alone.policy_cards, 1);
});

it("the rule still holds the work behind 60 other active rules", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.rule_behind_60.missions_created, 0, "work started past a rule the tick did not read");
  assert.equal(R.rule_behind_60.policy_cards, 1);
  assert.equal(R.rule_behind_60.runs_used, 0, "a held start spends no run");
});

it("policies_truncated: more active rules than the read holds starts nothing, and says why", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  const r = R.rule_behind_500;
  assert.equal(r.status, 200);
  assert.equal(r.missions_created, 0, "a rule set the tick could not see whole may not be read as 'no rule'");
  assert.equal(r.runs_used, 0, "the reserved run is handed back");
  assert.deepEqual(r.blocked_reasons, ["policies_truncated"]);
});

it("policies_read_failed: a rule set that could not be read starts nothing, and says why", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  const r = R.rule_unreadable;
  assert.equal(r.status, 200, "the clock goes on; the objective is blocked, not the tick");
  assert.equal(r.missions_created, 0, "a failed read of their rules is not 'no rules'");
  assert.equal(r.runs_used, 0, "the reserved run is handed back");
  assert.deepEqual(r.blocked_reasons, ["policies_read_failed"]);
});
