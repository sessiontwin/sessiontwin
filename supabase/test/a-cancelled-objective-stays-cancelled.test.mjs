/**
 * A CANCELLED OBJECTIVE STAYS CANCELLED, AND "NOTHING WAS LEFT RUNNING" STAYS TRUE.
 *
 * QA 2026-09-29, finding F158. `advance` reads the open objectives once and
 * then walks up to 40 of them, awaiting the database dozens of times per
 * objective. `cancel_objective` is a CAS on the objective's status, then a
 * count of its running missions. Nothing serialises the two requests, so the
 * founder's Cancel can land while the tick is between its read of an
 * objective and that objective's enqueue. Measured on sessiontwin 3160656
 * through the real workspace/index.ts (probe below):
 *
 *   · cancel answers 200 "Cancelled. … nothing was left running.";
 *   · the tick then reserves a run and inserts a running mission for the
 *     cancelled objective (the insert never re-read the objective);
 *   · the tick's `status: "executing"` write had no status guard, so it
 *     overwrote "cancelled" — the row read `executing` with outcome_summary
 *     "Cancelled by …", and every later tick kept working it;
 *   · with the objective already `executing`, the status stayed cancelled but
 *     the orphan mission still ran and the run was still spent.
 *
 * The rule the fix enforces: once the mission row exists, the tick asks the
 * objective again, guarded on the OPEN statuses — the flip is a CAS, and an
 * objective already executing is re-read. Losing that check withdraws the
 * mission the tick just inserted (closed `refused`, ABANDONED outcome, run
 * handed back). Because cancel writes the objective and then reads missions,
 * while the tick writes the mission and then reads the objective, at least
 * one side sees the other: either cancel counts the mission, or the tick
 * sees the cancellation and withdraws it.
 *
 * Every race has a control with no cancel, which proves the tick really
 * enqueues for that objective. Without it, "no running mission" would pass
 * on a tick that never reached the enqueue.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const probe = planeProbeResults("objective-cancel-vs-tick");
const R = probe.results;

describe("the race window is reached — controls with no cancel", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(
      probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real workspace/index.ts was never run. "
      + "This is not a pass — install deno or run this where the edge runtime lives.",
    );
  });

  it("an open objective gets one running mission and becomes executing", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.control_open.tick_status, 200);
    assert.equal(R.control_open.advanced, 1);
    assert.equal(R.control_open.running_missions, 1);
    assert.equal(R.control_open.objective_status, "executing");
    assert.equal(R.control_open.runs_used, 1);
  });

  it("an executing objective with no mission gets one running mission", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.control_executing.advanced, 1);
    assert.equal(R.control_executing.running_missions, 1);
    assert.equal(R.control_executing.runs_used, 1);
  });
});

const RACES = [
  ["cancel lands after the tick read the objective, before it reserved a run", "race_open_before_reserve"],
  ["cancel lands after the tick inserted the mission", "race_open_after_insert"],
  ["the objective was already executing and cancel lands before the reserve", "race_executing_before_reserve"],
];

for (const [label, key] of RACES) {
  describe(label, () => {
    it("the cancel itself answered ok", () => {
      if (!probe.denoAvailable) return;
      const r = R[key];
      assert.equal(r.cancel_status, 200, JSON.stringify(r));
      assert.equal(r.cancel_ok, true);
    });

    it("the objective is still cancelled after the tick — not flipped back to executing", () => {
      if (!probe.denoAvailable) return;
      const r = R[key];
      assert.equal(r.objective_status, "cancelled", JSON.stringify(r));
      assert.match(r.objective_outcome_summary || "", /^Cancelled by /);
    });

    it("no mission is left running for the cancelled objective, and the tick does not claim it advanced", () => {
      if (!probe.denoAvailable) return;
      const r = R[key];
      assert.equal(r.running_missions, 0, JSON.stringify(r.missions));
      assert.equal(r.tick_advanced, 0);
    });

    it("no run is spent on it", () => {
      if (!probe.denoAvailable) return;
      assert.equal(R[key].runs_used, 0);
    });

    it("a mission the tick inserted is withdrawn on the record, not left as a gap", () => {
      if (!probe.denoAvailable) return;
      const r = R[key];
      for (const m of r.missions) {
        assert.equal(m.status, "refused", JSON.stringify(m));
        assert.equal(m.lease_holder, null);
        assert.match(m.summary || "", /withdrawn/i);
        assert.ok(
          r.outcomes.some((o) => o.mission_id === m.id && o.verdict === "ABANDONED"),
          `mission ${m.id} has no ABANDONED outcome: ${JSON.stringify(r.outcomes)}`,
        );
      }
      if (r.missions.length) {
        assert.ok(
          r.tick_skipped.some((s) => /withdrawn/i.test(String(s.why))),
          `the tick does not say it withdrew the mission: ${JSON.stringify(r.tick_skipped)}`,
        );
      }
    });

    it("the next tick leaves the cancelled objective alone", () => {
      if (!probe.denoAvailable) return;
      const r = R[key];
      assert.equal(r.tick2_status, 200);
      assert.equal(r.tick2_mentions_objective, false);
      assert.equal(r.missions_after_tick2, r.missions.length, "the next tick inserted another mission");
    });
  });
}

it("a cancel that said 'nothing was left running' was telling the truth once the tick finished", () => {
  if (!probe.denoAvailable) return;
  for (const key of ["race_open_before_reserve", "race_executing_before_reserve"]) {
    const r = R[key];
    if (/nothing was left running/.test(String(r.cancel_note))) {
      assert.equal(r.running_missions, 0, `${key}: ${JSON.stringify(r.missions)}`);
    }
  }
});
