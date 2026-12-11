/**
 * 2026-08-31: `report/index.ts` began closing an undecided mission as
 * `status: "inconclusive"` — a fourth terminal word `src/lib/machine-claim.js`
 * did not carry when this file was written. Measured before the fix existed:
 * `isTerminalMission` returned false, `missionRunState` fell through to the
 * lease/evidence logic and answered WORKING/STARTING, and
 * `machineMissionUiState` answered `{ state: "starting", label: "Starting" }`
 * for a mission that had already closed, ungraded. `missionIsRunning` is the
 * module's own "single predicate every 'running' surface asks" — so a false
 * positive here is a false "Working" on the founder-facing employee card.
 *
 * This file grades the FIRST-CLASS SPA copy (`src/lib/machine-claim.js`),
 * not the still-three-word `base44/shared/machine-claim.js` copy that
 * `test/machine-claim.test.js` already covers — they are deliberately
 * different files today (base44 cutover step 2, in progress).
 *
 * CONTROL: every assertion here is paired with the three original terminal
 * words (completed / failed / refused) plus one live word (awaiting_approval
 * / running), asserted to behave exactly as before. A guard that also fires
 * on those is not a guard.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isTerminalMission,
  missionRunState,
  missionIsRunning,
  machineMissionUiState,
  RUN_STATE,
  RUN_STATE_LABEL,
} from "../src/lib/machine-claim.js";

describe("machine-claim.js: inconclusive is the fourth terminal word", () => {
  it("isTerminalMission treats inconclusive as terminal", () => {
    assert.equal(isTerminalMission({ status: "inconclusive" }), true);
    // CONTROL — unchanged behaviour for the three original words and for
    // an open mission.
    assert.equal(isTerminalMission({ status: "completed" }), true);
    assert.equal(isTerminalMission({ status: "failed" }), true);
    assert.equal(isTerminalMission({ status: "refused" }), true);
    assert.equal(isTerminalMission({ status: "running" }), false);
    assert.equal(isTerminalMission({ status: "awaiting_approval" }), false);
  });

  it("missionRunState answers INCONCLUSIVE, not working/starting, even with an active lease and evidence", () => {
    const closedWithLiveLookingLease = {
      status: "inconclusive",
      lease_holder: "morning:worker-1",
      leased_at: new Date().toISOString(),
      step_count: 4,
    };
    // Measured before the fix: this exact shape fell through to the lease
    // check below and returned RUN_STATE.WORKING, because a fresh lease plus
    // evidence is precisely the WORKING condition — the failure mode the
    // module's own regression note names.
    assert.equal(missionRunState(closedWithLiveLookingLease), RUN_STATE.INCONCLUSIVE);
    assert.equal(missionRunState(closedWithLiveLookingLease), "inconclusive");
    assert.equal(missionIsRunning(closedWithLiveLookingLease), false);

    // CONTROL — the three original terminal words still resolve to their own
    // states, not to INCONCLUSIVE, and an open mission with the same lease
    // shape still reads as running.
    assert.equal(missionRunState({ status: "completed" }), RUN_STATE.COMPLETED);
    assert.equal(missionRunState({ status: "failed" }), RUN_STATE.BLOCKED);
    assert.equal(missionRunState({ status: "refused" }), RUN_STATE.BLOCKED);
    assert.equal(missionRunState({ status: "awaiting_approval" }), RUN_STATE.AWAITING_FOUNDER);
    const stillOpen = {
      status: "running",
      lease_holder: "morning:worker-1",
      leased_at: new Date().toISOString(),
      step_count: 4,
    };
    assert.equal(missionRunState(stillOpen), RUN_STATE.WORKING);
    assert.equal(missionIsRunning(stillOpen), true);
  });

  it("machineMissionUiState answers its own state for inconclusive, on both CLI and non-CLI missions", () => {
    const nonCli = { status: "inconclusive" };
    assert.deepEqual(machineMissionUiState(nonCli), {
      state: RUN_STATE.INCONCLUSIVE,
      label: RUN_STATE_LABEL[RUN_STATE.INCONCLUSIVE],
    });

    const cliWithLease = {
      status: "inconclusive",
      source: "cli",
      kind: "machine_queue",
      lease_holder: "morning:worker-1",
      leased_at: new Date().toISOString(),
    };
    const ui = machineMissionUiState(cliWithLease, Date.now(), { hasEvidence: true });
    assert.equal(ui.state, "inconclusive");
    assert.equal(ui.label, "Inconclusive");
    assert.notEqual(ui.state, "working");
    assert.notEqual(ui.state, "starting");

    // CONTROL — completed / failed / refused still answer their own words.
    assert.equal(machineMissionUiState({ status: "completed" }).state, "completed");
    assert.equal(machineMissionUiState({ status: "failed" }).state, "blocked");
    assert.equal(machineMissionUiState({ status: "failed" }).label, "Failed");
    assert.equal(machineMissionUiState({ status: "refused" }).state, "blocked");
    assert.equal(machineMissionUiState({ status: "refused" }).label, "Blocked");
  });

  it("RUN_STATE.INCONCLUSIVE is its own word, borrowed from neither Done nor Blocked", () => {
    assert.equal(RUN_STATE.INCONCLUSIVE, "inconclusive");
    assert.notEqual(RUN_STATE.INCONCLUSIVE, RUN_STATE.COMPLETED);
    assert.notEqual(RUN_STATE.INCONCLUSIVE, RUN_STATE.BLOCKED);
    assert.equal(RUN_STATE_LABEL[RUN_STATE.INCONCLUSIVE], "Inconclusive");
    assert.notEqual(RUN_STATE_LABEL[RUN_STATE.INCONCLUSIVE], RUN_STATE_LABEL[RUN_STATE.COMPLETED]);
    assert.notEqual(RUN_STATE_LABEL[RUN_STATE.INCONCLUSIVE], RUN_STATE_LABEL[RUN_STATE.BLOCKED]);
  });
});
