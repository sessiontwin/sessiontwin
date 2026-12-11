/**
 * fleetCloseOutcome() decides what a fleet run may report upstream (§21: it
 * may downgrade a claimed pass, never upgrade). QA-36 (audit 2026-11-13,
 * evidence/t2 claim-15, claim-18): two of its guards could be removed with the
 * morning suite green.
 *
 *   :800  `complete` needs `total > 0`. `0/0 streams verified` is a fleet that
 *         verified nothing; without the guard 0 === 0 reads as "all verified"
 *         and the runtime's `passed: true` goes through un-downgraded.
 *   :777  a runtime result that says nothing about `passed` is NOT a pass.
 *         Defaulting it to true would certify a fleet nobody reported on.
 *
 * The tally is parsed by the real fleetTallyFrom() from the exact line
 * `stwin fleet report` prints, so the test sees what production sees.
 *
 * The distinguishing observable: the returned `passed` and `complete` fields.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { fleetCloseOutcome, fleetTallyFrom } from "../lib/fleet-claim.js";

const report = (v, t, q = 0, f = 0) => `fleet f-1\n  ${v}/${t} streams verified · ${q} quarantined · ${f} failed\n`;

describe("an empty fleet is not a finished fleet", () => {
  it("control: 2/2 verified with a runtime pass closes passed and complete", () => {
    const tally = fleetTallyFrom(report(2, 2));
    assert.deepEqual(tally, { verified: 2, total: 2, quarantined: 0, failed: 0 }, "harness failure: tally line not parsed");
    const r = fleetCloseOutcome({ tally, snapshot: { passed: true, status: "completed" }, outcome: {} });
    assert.equal(r.complete, true);
    assert.equal(r.passed, true);
  });

  it("0/0 streams verified is not complete, and a runtime pass is downgraded", () => {
    const tally = fleetTallyFrom(report(0, 0));
    assert.deepEqual(tally, { verified: 0, total: 0, quarantined: 0, failed: 0 }, "harness failure: 0/0 line not parsed");
    const r = fleetCloseOutcome({ tally, snapshot: { passed: true, status: "completed" }, outcome: { passed: true } });
    assert.equal(r.complete, false, "0 of 0 streams verified was counted as a complete fleet");
    assert.equal(r.passed, false, "a fleet that verified nothing closed as passed");
    assert.equal(r.downgraded, true);
  });
});

describe("an unknown runtime result is not a pass", () => {
  it("a complete tally with no `passed` from snapshot or outcome closes NOT passed", () => {
    const tally = fleetTallyFrom(report(3, 3));
    const r = fleetCloseOutcome({ tally, snapshot: null, outcome: { status: "completed" } });
    assert.equal(r.complete, true, "harness failure: 3/3 should be complete");
    assert.equal(r.passed, false, "a runtime that never said `passed` was recorded as passed");
  });

  it("an empty snapshot object and no outcome also closes NOT passed", () => {
    const r = fleetCloseOutcome({ tally: fleetTallyFrom(report(1, 1)), snapshot: {}, outcome: undefined });
    assert.equal(r.passed, false);
  });
});
