/**
 * A RETIRED EMPLOYEE IS HANDED NO WORK (F8).
 *
 * `retire_agent` promises the employee drops out of the team, the headcount,
 * the free-plan cap and routing, and `schedules_due` and chat keep that
 * promise. The four doors that take an explicit `agent_id` did not:
 * start_machine_mission and founder_instruct queued a RUNNING mission on a
 * retired employee — spending one of their reserved runs, a third of a free
 * plan — start_fleet_mission queued a fleet, and create_objective made a
 * retired employee an objective's owner. Two of those doors are also open to
 * CLI and service tokens.
 *
 * Every door now answers 409 `agent_not_active` before anything is reserved or
 * written — the reason start_machine_mission and founder_instruct already give
 * (audit F17, `a-retired-employee-takes-no-work`), now also given by
 * start_fleet_mission and create_objective. The control is the same call with
 * an active employee.
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const DOORS = ["start_machine_mission", "founder_instruct", "start_fleet_mission", "create_objective"];

let probe;
before(() => { probe = planeProbeResults("retired-employee-work"); });

describe("the doors that take an agent_id — the real handler", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real handler never ran. This is not a pass.");
  });

  for (const door of DOORS) {
    it(`${door} refuses a retired employee before reserving or writing anything`, () => {
      if (!probe.denoAvailable) return;
      const r = probe.results[`${door}:retired`];
      assert.ok(r, `the probe did not call ${door}`);
      assert.equal(r.status, 409,
        `${door} handed work to a retired employee: ${JSON.stringify(r)}`);
      assert.equal(r.reason, "agent_not_active");
      assert.match(String(r.error), /^That employee is retired, so /);
      assert.equal(r.missions_on_agent, 0);
      assert.equal(r.objectives_owned, 0);
      assert.equal(r.runs_used, 0, "a refused start spent none of their runs");
    });

    it(`CONTROL: ${door} still accepts an active employee`, () => {
      if (!probe.denoAvailable) return;
      const r = probe.results[`${door}:active`];
      assert.equal(r.status, 200, JSON.stringify(r));
      assert.equal(r.missions_on_agent + r.objectives_owned, 1);
    });
  }
});
