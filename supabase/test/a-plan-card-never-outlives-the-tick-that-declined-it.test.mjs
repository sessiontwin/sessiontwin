/**
 * A PLAN CARD NEVER OUTLIVES THE DECISION A TICK ALREADY MADE.
 *
 * Measured 2026-09-29 (audit F196) on the real handler: a clock tick that
 * lands between `propose_plan`'s compare-and-set and its card insert records
 * the proposal declined and starts the one-mission fallback; `propose_plan`
 * then raised "Plan proposed for: …" anyway and answered ok. Needs You showed
 * a plan the user could approve, and their Approve adopted nothing.
 *
 * Two writers, each writing then reading the other's fact: `propose_plan`
 * inserts the card and then re-reads the objective; `advance` writes
 * "declined" and then looks for an open card. Whichever order the database
 * serialises them in, one of the two sees the other and closes the card —
 * and `propose_plan` answers `objective_started` instead of ok.
 *
 * EXECUTED: `test/harness/supabase-plane/propose-plan-race-probe.mjs`.
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";
const probe = () => planeProbeResults("propose-plan-race");

it("a tick inside propose_plan's card insert: no open card is left, and propose_plan does not answer ok", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  const r = R.race_in_propose;
  assert.equal(r.plan_decision, "declined", "HARNESS: the interleaved tick must have declined the proposal");
  assert.equal(r.missions_started, 1, "HARNESS: and started the one-mission fallback");
  assert.equal(r.open_plan_cards, 0, "a card for a proposal already declined and bypassed is in Needs You");
  assert.equal(r.propose_status, 409);
  assert.equal(r.propose_reason, "objective_started");
});

it("a card landing between the tick's read and its decline: the tick closes it", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  const r = R.race_in_tick;
  assert.equal(r.tick_status, 200);
  assert.equal(r.plan_decision, "declined", "HARNESS: the tick declined the proposal");
  assert.equal(r.plan_cards, 1, "HARNESS: the card really landed mid-tick");
  assert.equal(r.open_plan_cards, 0, "the card offers a plan the tick already declined");
});
