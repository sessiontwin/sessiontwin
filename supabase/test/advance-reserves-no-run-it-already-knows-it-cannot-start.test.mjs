/**
 * `advance` RESERVES NO RUN IT ALREADY KNOWS IT CANNOT START (register W2, the
 * hoist half).
 *
 * `policies_truncated` and `policies_read_failed` are facts about the whole
 * tick — both come from the one `readActiveRules` read made before the
 * objective loop. The loop reserved a run for each objective and only then
 * tested them, handing the run back by a hand-written `release_mission_run`.
 * The checks now sit before the reserve, so a tick that cannot see their whole
 * rule set spends no reserve and no release at all, and still names the block
 * for every objective exactly as before. The readable control arm still
 * reserves once and starts its mission, so this is not "reserve nothing".
 *
 * EXECUTED: `test/harness/supabase-plane/advance-reserve-after-rules-probe.mjs`.
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";
const probe = () => planeProbeResults("advance-reserve-after-rules");

it("control: a readable rule set reserves one run and starts the mission", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.readable.status, 200);
  assert.equal(R.readable.reserve_calls, 1, JSON.stringify(R.readable));
  assert.equal(R.readable.release_calls, 0);
  assert.equal(R.readable.missions_created, 1);
  assert.equal(R.readable.runs_used, 1);
});

it("a rule set wider than the cap reserves nothing and says why", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.deepEqual(R.truncated.blocked_reasons, ["policies_truncated"], JSON.stringify(R.truncated));
  assert.equal(R.truncated.reserve_calls, 0, "a run was reserved for work the tick already knew it could not start");
  assert.equal(R.truncated.release_calls, 0);
  assert.equal(R.truncated.runs_used, 0);
  assert.equal(R.truncated.missions_created, 0);
});

it("an unreadable rule set reserves nothing and says why", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.deepEqual(R.unreadable.blocked_reasons, ["policies_read_failed"], JSON.stringify(R.unreadable));
  assert.equal(R.unreadable.reserve_calls, 0, "a run was reserved for work the tick already knew it could not start");
  assert.equal(R.unreadable.release_calls, 0);
  assert.equal(R.unreadable.runs_used, 0);
  assert.equal(R.unreadable.missions_created, 0);
});
