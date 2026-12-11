/**
 * RETIRED EMPLOYEES DO NOT CROWD A LIVE ONE OUT OF `advance`.
 *
 * Measured 2026-09-29 (audit F6): `advance` routed from one unfiltered,
 * unordered `.limit(80)` over every `agents` row. With 80 retired rows ahead
 * of one live employee, an objective the user had set that employee as OWNER of
 * came back blocked "staffed employee — … or set owner_agent_id" and started
 * nothing; with 0 retired rows it got one mission. The user had already done both
 * things the block told them to do. The OS brief was fixed for this class
 * (`.neq("status", "archived")`, cap + 1); the tick that delegates was not.
 *
 * What is true now: routing reads LIVE employees, oldest first, and an owner
 * outside that window is read by id — so an owner is never "not staffed"
 * because of how many rows sit ahead of them.
 *
 * EXECUTED: `test/harness/supabase-plane/advance-live-roster-probe.mjs`
 * drives the real handler. `denoAvailable: false` is NOT_MEASURED.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";
const probe = () => planeProbeResults("advance-live-roster");

it("HARNESS: with no retired rows their owned objective gets one mission, on their employee", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.owned_0_retired.missions_for_objective, 1);
  assert.equal(R.owned_0_retired.mission_agent_is_ada, true);
});

it("80 retired rows ahead of the owner do not make their objective unstaffed", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  const r = R.owned_80_retired;
  assert.deepEqual(r.blocked, [], "blocked 'staffed employee' although the user owns it");
  assert.equal(r.missions_for_objective, 1);
  assert.equal(r.mission_agent_is_ada, true);
});

it("80 retired rows do not hide the only live employee from an unowned objective", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.sole_live_80_retired.missions_for_objective, 1);
  assert.equal(R.sole_live_80_retired.mission_agent_is_ada, true);
});

it("an owner outside the live window is read by id, not reported as missing", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.owned_behind_200_live.missions_for_objective, 1);
  assert.equal(R.owned_behind_200_live.mission_agent_is_ada, true);
  assert.equal(R.owned_behind_200_live.live_agents_truncated, true, "the tick says routing read fewer than every live employee");
});

it("owner_agent_read_failed: an owner that could not be read starts nothing and is not called unstaffed", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  const r = R.owned_behind_200_live_owner_unreadable;
  assert.equal(r.missions_for_objective, 0, "work must not be routed around an owner nobody could read");
  assert.deepEqual(r.blocked_reasons, ["owner_agent_read_failed"]);
  assert.ok(!r.blocked.includes("staffed employee"), "an unread owner is UNKNOWN, not a missing hire");
});
