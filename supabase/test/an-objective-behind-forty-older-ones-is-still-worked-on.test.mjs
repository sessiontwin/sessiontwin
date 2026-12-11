/**
 * AN OBJECTIVE BEHIND FORTY OLDER ONES IS STILL WORKED ON — AND COUNTED.
 *
 * Measured 2026-09-29 (audit F200): `advance` read the 40 OLDEST open
 * objectives and nothing else. With 40 older ones holding healthy work in
 * flight, the objective the user had just stated was in no list on any tick, got
 * no mission, and `management.live_objectives` reported 40 while the table
 * held 41. With 39 older ones the same objective got a mission on tick one.
 *
 * What is true now: the window rotates, so every open objective is examined
 * within a few ticks; `live_objectives` is the count of every open
 * objective, not the length of the window; and a tick that examined fewer
 * than all of them says how many it did not examine.
 *
 * EXECUTED: `test/harness/supabase-plane/objective-window-probe.mjs` drives
 * the real handler. `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";
const probe = () => planeProbeResults("objective-window");

it("HARNESS: with 39 older objectives the new one gets a mission on the first tick", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.control_39_older.fresh_missions, 1);
  assert.equal(R.control_39_older.ticks[0].live_objectives, 40);
  assert.equal(R.control_39_older.ticks[0].objective_window, null, "an untruncated tick carries no window block");
});

it("behind 40 older objectives, the new one is examined and gets its mission within three ticks", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  const r = R.behind_40_older;
  assert.equal(r.open_objectives_in_db, 41);
  assert.ok(r.ticks.some((t) => t.fresh_named), `the newest objective was in no list on any tick: ${JSON.stringify(r.ticks)}`);
  assert.equal(r.fresh_missions, 1);
});

it("live_objectives counts every open objective, and a truncated tick names what it did not examine", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  for (const t of R.behind_40_older.ticks) {
    assert.equal(t.status, 200);
    assert.equal(t.live_objectives, 41, "the table holds 41 open objectives");
    assert.deepEqual(t.objective_window, { open: 41, examined: 40, not_examined: 1 });
  }
});
