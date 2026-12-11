/**
 * A MISSION-LEVEL ABANDON OUTRANKS A STALE PASS VERDICT.
 *
 * MEASURED 2026-09-18, live, eight governed missions run with a real model
 * against the stwin runtime: four did the work correctly, verified PASS, and
 * were recorded ABANDONED anyway — one `shell.run` effect resolved UNKNOWN,
 * an UNKNOWN effect can never satisfy `all-effects-resolved`, and the mission
 * could never legally reach COMPLETED. The runtime's own final ledger state
 * for each was a plain `MissionPhaseChanged{to: "ABANDONED"}` — ABANDONED has
 * no dedicated event type of its own — with the LAST `VerificationVerdict`
 * still reading PASS from the attempt before.
 *
 * `lib/ledger.js`'s `inferOutcome`, read alone, never looked at
 * `MissionPhaseChanged` at all: only `MissionCompleted`, `MissionQuarantined`,
 * and then the last verdict word. For exactly this shape it fell through to
 * that stale PASS and reported `passed: true, status: "completed"` — a false
 * positive close.
 *
 * This is normally masked: every caller of `inferOutcome` in this package
 * (`lib/run.js`, `lib/fleet.js`, `lib/fleet-claim.js`) prefers
 * `stwinReportSnapshot()` — which already folds mission phase correctly, via
 * the identical ordering `stwin/src/report-snapshot.js` documents — and only
 * falls back to `inferOutcome` when the snapshot itself could not be read.
 * That fallback is exactly the moment a founder can least afford a second
 * lie stacked on the first (the snapshot read that already failed).
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { inferOutcome } from "../lib/ledger.js";

function verdict(word, extra = {}) {
  return { type: "VerificationVerdict", data: { verdict: word, ...extra } };
}
function phase(to, extra = {}) {
  return { type: "MissionPhaseChanged", data: { to, ...extra } };
}

describe("an ABANDONED mission phase outranks a stale PASS verdict", () => {
  it("a real PASS followed by a phase-level ABANDON is reported failed, not completed", () => {
    const events = [
      { type: "MissionCreated", data: { goal: "fix the bug" } },
      phase("EXECUTING"),
      phase("VERIFYING"),
      verdict("PASS", { detail: "1/1 predicates passed" }),
      phase("ABANDONED", { reason: "budget exhausted" }),
    ];
    const o = inferOutcome(events);
    assert.equal(o.passed, false, "an abandoned mission must never report passed: true");
    assert.equal(o.status, "failed", "matches stwin/src/report-snapshot.js's own ABANDONED -> failed mapping");
    assert.match(o.summary, /ABANDONED/);
    assert.match(o.summary, /budget exhausted/);
    // The finer fact must survive: the work DID verify, even though the
    // mission did not complete. Losing this sentence is losing the whole
    // measurement this file exists to report.
    assert.match(o.summary, /last verification verdict was PASS/);
  });

  it("a FAIL followed by ABANDON does not claim a verified pass that never happened", () => {
    const events = [
      verdict("FAIL", { detail: "the fix broke another test" }),
      phase("ABANDONED", { reason: "no repair headroom" }),
    ];
    const o = inferOutcome(events);
    assert.equal(o.passed, false);
    assert.equal(o.status, "failed");
    assert.doesNotMatch(o.summary, /last verification verdict was PASS/);
  });

  it("ABANDONED with no verdict at all is still named, never a guess", () => {
    const events = [
      { type: "MissionCreated", data: { goal: "x" } },
      phase("ABANDONED", { reason: "it cannot start, so retrying cannot help" }),
    ];
    const o = inferOutcome(events);
    assert.equal(o.passed, false);
    assert.equal(o.status, "failed");
    assert.match(o.summary, /it cannot start/);
    assert.doesNotMatch(o.summary, /last verification verdict was PASS/);
  });

  it("MissionCompleted still wins outright, even over a later stray ABANDONED-shaped phase entry", () => {
    const events = [
      verdict("PASS"),
      { type: "MissionCompleted", data: {} },
      // Not a realistic ledger (ABANDONED is terminal in the real runtime),
      // but proves the ORDER of checks: MissionCompleted is checked first and
      // returns unconditionally, before this file's events array is even
      // scanned for MissionPhaseChanged.
      phase("ABANDONED", { reason: "should never be reached" }),
    ];
    const o = inferOutcome(events);
    assert.equal(o.passed, true);
    assert.equal(o.status, "completed");
  });

  it("CONTROL: a PASS verdict with ordinary phase progression to COMPLETED and no abandon is unaffected", () => {
    // Ends at COMPLETED: a PASS on a mission still VERIFYING is `inconclusive`
    // (report-snapshot.js `missionStatus`), not `completed` — see
    // inferoutcome-reads-the-ledger-stwin-writes.test.js.
    const events = [
      phase("DRAFT"),
      phase("PLANNED"),
      phase("EXECUTING"),
      phase("VERIFYING"),
      verdict("PASS", { detail: "Verified locally." }),
      phase("COMPLETED"),
    ];
    const o = inferOutcome(events);
    assert.equal(o.passed, true);
    assert.equal(o.status, "completed");
  });

  it("CONTROL: a verdict-WORD of ABANDONED (the pre-existing, distinct case) is untouched", () => {
    // `VerificationVerdict{verdict: "ABANDONED"}` with no MissionPhaseChanged
    // to ABANDONED at all — the mechanism this file's new check does not
    // touch, and its own reasoned "inconclusive" mapping must survive.
    const events = [
      phase("EXECUTING"),
      verdict("ABANDONED", { detail: "the verifier itself could not run" }),
    ];
    const o = inferOutcome(events);
    assert.equal(o.passed, false);
    assert.equal(o.status, "inconclusive", "the pre-existing verdict-word ABANDONED mapping must not change");
  });

  it("CONTROL: MissionQuarantined still outranks everything below it, exactly as before", () => {
    const events = [
      verdict("PASS"),
      { type: "MissionQuarantined", data: { question: "Did this land?" } },
    ];
    const o = inferOutcome(events);
    assert.equal(o.status, "refused");
    assert.equal(o.refused, true);
  });
});
