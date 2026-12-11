/**
 * A RETIRED EMPLOYEE TAKES NO WORK.
 *
 * Audit F17 (2026-09-29). The `os` snapshot re-reads archived agents that a
 * mission in the window still names, so a retired employee could be picked in
 * People · Chat, and build work typed to them went to `start_machine_mission`
 * — which read the agent and reserved a run without looking at its status.
 * `founder_instruct` had the same gap. Measured on the fake plane before the
 * fix: every state below answered 200 with one mission inserted and one run
 * reserved.
 *
 * EXECUTED, not read: `test/harness/supabase-plane/retired-employee-takes-no-work-probe.mjs`
 * imports the real `workspace/index.ts` and drives both doors against an
 * agent in each state. The `active` arm must still start, so a door cannot
 * pass by refusing everything.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";
const DOORS = ["start_machine_mission", "founder_instruct"];
const REFUSED = {
  retired: /retired, so nothing was started/,
  failed_hire: /never hired, so nothing was started/,
  provisioning: /still being hired, so nothing was started/,
};

for (const door of DOORS) {
  it(`${door}: an active employee still gets the work`, () => {
    const { denoAvailable, results } = planeProbeResults("retired-employee-takes-no-work");
    assert.ok(denoAvailable, NOT_MEASURED);
    const r = results[door].active;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.inserted, 1);
    assert.equal(r.reserved, 1);
  });

  for (const [state, sentence] of Object.entries(REFUSED)) {
    it(`${door}: a ${state} employee gets no mission and no run is reserved`, () => {
      const { denoAvailable, results } = planeProbeResults("retired-employee-takes-no-work");
      assert.ok(denoAvailable, NOT_MEASURED);
      const r = results[door][state];
      assert.deepEqual(
        { inserted: r.inserted, reserved: r.reserved },
        { inserted: 0, reserved: 0 },
        `${door} queued work for a ${state} employee: ${JSON.stringify(r)}`,
      );
      assert.equal(r.status, 409, JSON.stringify(r));
      assert.equal(r.reason, "agent_not_active");
      assert.match(r.error, sentence);
    });
  }
}
