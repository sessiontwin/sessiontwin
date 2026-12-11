/**
 * 2026-08-31 SWEEP (same regression class as machine-claim.js / twin.js):
 * `report/index.ts` began closing an undecided mission as `status:
 * "inconclusive"`, a fourth terminal status `SETTLED_MISSION_STATUSES` did
 * not carry. Measured before this fix: `shouldPollMission` read an
 * inconclusive mission as still UNSETTLED, so `MissionDetailView` /
 * `EmployeeDetailView` would poll a finished mission forever — the module's
 * own docstring calls this "a battery leak and a lie about what the app is
 * doing."
 *
 * CONTROL: the other five settled words, an open status, an unrecognised
 * status (must still poll — UNKNOWN is "might still be moving"), and no
 * mission at all all behave exactly as before.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SETTLED_MISSION_STATUSES,
  shouldPollMission,
} from "../src/lib/mission-liveness.js";

describe("mission-liveness.js: inconclusive stops the poll", () => {
  it("SETTLED_MISSION_STATUSES carries inconclusive", () => {
    assert.ok(
      SETTLED_MISSION_STATUSES.includes("inconclusive"),
      `SETTLED_MISSION_STATUSES was ${JSON.stringify(SETTLED_MISSION_STATUSES)}`,
    );
  });

  it("shouldPollMission returns false for a mission closed inconclusive", () => {
    assert.equal(shouldPollMission({ status: "inconclusive" }), false);
    assert.equal(shouldPollMission({ status: "INCONCLUSIVE" }), false);
    assert.equal(shouldPollMission({ status: "  Inconclusive  " }), false);

    // CONTROL — the other settled statuses still stop the poll.
    assert.equal(shouldPollMission({ status: "completed" }), false);
    assert.equal(shouldPollMission({ status: "failed" }), false);
    assert.equal(shouldPollMission({ status: "refused" }), false);
    assert.equal(shouldPollMission({ status: "cancelled" }), false);
    assert.equal(shouldPollMission({ status: "abandoned" }), false);

    // CONTROL — an open mission keeps polling.
    assert.equal(shouldPollMission({ status: "running" }), true);
    assert.equal(shouldPollMission({ status: "awaiting_approval" }), true);

    // CONTROL — an unrecognised status is UNKNOWN, and unknown may still be
    // moving; a missing status is likewise not a finished mission.
    assert.equal(shouldPollMission({ status: "some_future_word" }), true);
    assert.equal(shouldPollMission({}), true);
    assert.equal(shouldPollMission(null), false);
  });
});
