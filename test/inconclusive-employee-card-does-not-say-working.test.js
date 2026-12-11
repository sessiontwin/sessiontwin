/**
 * 2026-08-31 SWEEP, one layer over `machine-claim.js` / `twin.js`:
 * `stateFromRunState` is the single shared derivation both `employeeState`
 * and `missionState` use (os-presentation.js's own docstring: "BOTH CARD
 * KINDS COME THROUGH HERE"). Before this fix its switch had no case for
 * RUN_STATE.INCONCLUSIVE, so it fell to `default: return null`, the caller's
 * `if (derived) return derived` skipped it, and a closed-but-ungraded
 * mission fell through to the raw-activity heuristics below — reproducing
 * the machine-claim.js "false Working" defect one layer up, in the code
 * that actually drives the founder-facing employee card and the mission
 * list.
 *
 * Four separate places in this file needed the fourth word, and this file
 * grades each on its own so a reversion of any one of them is caught:
 *   1. `stateFromRunState`'s own INCONCLUSIVE case (via `employeeState` /
 *      `missionState` given a stamped `run_state`, with no raw
 *      `status === "inconclusive"` early-return in the way).
 *   2. `employeeState`'s raw-status check (a card whose producer never
 *      stamped `run_state` at all).
 *   3. `characterActivity`'s inconclusive branch (does not default to
 *      "idle" / animate "Standing by").
 *   4. `stateLabel`'s `inconclusive` entry (does not fall to the
 *      flattering `ACTIVITY_LABELS` default "Standing by").
 *
 * CONTROL: every assertion is paired with the three original terminal words
 * (completed / failed / refused), asserted byte-for-byte unchanged.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  employeeState,
  missionState,
  characterActivity,
  stateLabel,
} from "../src/lib/os-presentation.js";

describe("os-presentation.js: inconclusive is its own state, not Working", () => {
  it("stateFromRunState's own case: a stamped run_state of inconclusive maps to 'inconclusive', via employeeState", () => {
    // No raw `status: "inconclusive"` here — this card looks exactly like
    // one from a producer that already stamped run_state but predates the
    // switch's own case, so the ONLY thing that can save it is the switch.
    const card = { run_state: "inconclusive", status: "closed_ungraded" };
    assert.equal(employeeState(card), "inconclusive");
    assert.notEqual(employeeState(card), "working");
    assert.notEqual(employeeState(card), "waiting");

    // CONTROL — the same stamped-run_state path for the words that already
    // worked, unchanged.
    assert.equal(employeeState({ run_state: "working" }), "working");
    assert.equal(employeeState({ run_state: "completed" }), "done");
    assert.equal(employeeState({ run_state: "blocked" }), "blocked");
  });

  it("stateFromRunState's own case, via missionState (a terminal status re-derives run_state directly)", () => {
    const card = { status: "inconclusive" };
    assert.equal(missionState(card), "inconclusive");
    assert.notEqual(missionState(card), "waiting");
    assert.notEqual(missionState(card), "unknown");

    // CONTROL
    assert.equal(missionState({ status: "completed" }), "done");
    assert.equal(missionState({ status: "failed" }), "blocked");
    assert.equal(missionState({ status: "refused" }), "blocked");
  });

  it("employeeState's raw-status check: a card with NO stamped run_state still reads inconclusive, not the activity heuristics", () => {
    // No run_state, no activity, no evidence — the old code fell to
    // `act = card.activity || "idle"` and then `"waiting"`.
    const bareCard = { status: "inconclusive" };
    assert.equal(employeeState(bareCard), "inconclusive");

    // CONTROL — bare cards for the three original words still resolve via
    // the early failed/refused check (or, for completed, fall through to the
    // pre-existing heuristics exactly as before — this fix touches only the
    // inconclusive branch).
    assert.equal(employeeState({ status: "failed" }), "blocked");
    assert.equal(employeeState({ status: "refused" }), "blocked");
  });

  it("characterActivity does not default a closed-ungraded card to idle/Standing by", () => {
    const card = { status: "inconclusive" };
    assert.equal(employeeState(card), "inconclusive");
    assert.equal(characterActivity(card), "waiting");
    assert.notEqual(characterActivity(card), "idle");

    // CONTROL — other employeeState outputs map through characterActivity
    // exactly as before.
    assert.equal(characterActivity({ run_state: "working" }), "typing");
    assert.equal(characterActivity({ needs_founder: true }), "looking-founder");
  });

  it("stateLabel has its own word for inconclusive, not the ACTIVITY_LABELS flattering default", () => {
    assert.equal(stateLabel("inconclusive"), "Inconclusive");
    assert.notEqual(stateLabel("inconclusive"), "Standing by");

    // CONTROL
    assert.equal(stateLabel("working"), "Working");
    assert.equal(stateLabel("done"), "Done");
    assert.equal(stateLabel("blocked"), "Blocked");
  });
});
