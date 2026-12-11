/**
 * AN OBJECTIVE DOES NOT WAIT FORTY MINUTES.
 *
 * The clock only POSTed `advance` once the company had ALREADY been unmanaged
 * for thirty minutes. That is a staleness heartbeat. What a founder needs after
 * typing an objective is a dispatcher, and the ordering made the two disagree:
 *
 *   t+0    pairing starts the watch; its first cycle advances an EMPTY
 *          workspace, stamps last_tick_at, and management flips to "live"
 *   t+2m   the founder finishes the repo step and records the objective
 *   t+10m  attempt -> not_stale        (age 10m <= 30m)
 *   t+20m  attempt -> not_stale
 *   t+30m  attempt -> not_stale        (age == 30m, and the check is <=)
 *   t+40m  FIRST REAL DISPATCH
 *
 * Measured, not modelled. Nothing in the UI names a duration, so the founder
 * concludes the product is broken somewhere around minute five.
 *
 * The trigger is fixed, not the cadence: the server now reports `work_waiting`
 * — its own answer to "an open objective with nothing in flight" — and the
 * driver advances on that as well as on staleness. Asked of the SERVER so this
 * client does not restate the server's dispatch rules and drift from them.
 *
 * What is NOT proven here: that a mission actually appears. This pins the gate.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "lib/watch.js"), "utf8");

/** The gate as the source states it, so this cannot test a private restatement. */
function wouldSkip({ force = false, state, work_waiting }) {
  const workWaiting = work_waiting === true;
  return !force && !workWaiting && state !== "stale";
}

describe("the clock dispatches, it does not only keep time", () => {
  it("HARNESS — the gate is present and still a gate", () => {
    // Rule 5: if the source no longer had this line, every case below would be
    // testing a rule the product does not apply.
    assert.match(SRC, /if \(!force && !workWaiting && beforeMgmt\.state !== "stale"\)/);
    assert.match(SRC, /const workWaiting = beforeMgmt\.work_waiting === true;/);
  });

  it("THE DEFECT: live management with work waiting no longer skips", () => {
    // This is minute 10, 20 and 30 in the trace above.
    assert.equal(wouldSkip({ state: "live", work_waiting: true }), false);
  });

  it("CONTROL: live management with nothing to do still skips", () => {
    // The heartbeat must not become a hot loop on an idle company.
    assert.equal(wouldSkip({ state: "live", work_waiting: false }), true);
  });

  it("staleness still fires on its own, exactly as before", () => {
    assert.equal(wouldSkip({ state: "stale", work_waiting: false }), false);
    assert.equal(wouldSkip({ state: "stale", work_waiting: null }), false);
  });

  it("UNKNOWN is not a reason to hurry, and not a reason to stop", () => {
    // An older deploy sends no work_waiting; a failed read sends null. Neither
    // may be read as "there is work" — the staleness path still decides (§38).
    for (const work_waiting of [null, undefined, "yes", 1]) {
      assert.equal(wouldSkip({ state: "live", work_waiting }), true, String(work_waiting));
      assert.equal(wouldSkip({ state: "stale", work_waiting }), false, String(work_waiting));
    }
  });

  it("`morning tick --force` still bypasses the gate", () => {
    assert.equal(wouldSkip({ force: true, state: "live", work_waiting: false }), false);
  });

  it("the refusal reports what it saw, so a skip is diagnosable", () => {
    assert.match(SRC, /state: "not_stale"[\s\S]{0,220}work_waiting: beforeMgmt\.work_waiting \?\? null/);
  });

  it("the safety properties this gate sits inside are still there", () => {
    // Fixing the trigger must not have loosened any of them.
    assert.match(SRC, /skipped_refusal_confirmed/, "the confirmed-refusal stop is gone");
    assert.match(SRC, /skipped_not_due/, "the 10-minute attempt cadence is gone");
    assert.match(SRC, /skipped_not_leader/, "the one-driver workspace lease is gone");
    assert.match(SRC, /state: "unverified"/, "the stamp-must-move rule is gone");
  });
});
