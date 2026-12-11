/**
 * A MISSION THE STALL SWEEP STOPS LEAVES ITS OUTCOME ROW.
 *
 * Measured 2026-09-29 (audit F56) on the real handler: with "stop it"
 * approved on two missions silent for three hours, the loop's reap (inside an
 * open objective) wrote ABANDONED to `mission_outcomes`; the workspace-level
 * sweep's reap (a fleet parent, objective_id null) set `failed` and wrote no
 * row. `a-finished-mission-leaves-exactly-one-outcome-row.test.mjs` claimed
 * every terminal transition writes one, but sliced only from the FIRST reap
 * branch — it now checks every `missions` → `failed` write in the file.
 *
 * EXECUTED: `test/harness/supabase-plane/sweep-reap-outcome-probe.mjs`.
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";
const probe = () => planeProbeResults("sweep-reap-outcome");

it("HARNESS: the loop's reap stops its mission and writes one ABANDONED row", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.http, 200);
  assert.equal(R.loop.status, "failed");
  assert.deepEqual(R.loop.outcome_verdicts, ["ABANDONED"]);
});

it("the sweep's reap of a mission with no objective writes exactly one ABANDONED row, with its employee and kind", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.sweep.status, "failed", "HARNESS: the sweep must have stopped it");
  assert.equal(R.sweep.reaped_by_sweep, true, "HARNESS: and it was the sweep that did");
  assert.deepEqual(R.sweep.outcome_verdicts, ["ABANDONED"], "a terminal mission with no outcome row");
  assert.equal(R.sweep.outcome_employee, R.agent_id);
  assert.equal(R.sweep.outcome_kind, "fleet_queue");
});
