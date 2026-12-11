/**
 * 2026-08-31 REGRESSION: the ternary in `answerFromMissionDetail`'s
 * INCONCLUSIVE branch supplied a full stop only on the empty-`why` branch,
 * so a present `why` ran straight into the next sentence with no
 * terminator: "checks did not run The verifier could not decide." — broken
 * English, not a fiction, but on the exact founder-facing chat surface
 * `THE-COMPANY.md` §38 is about. The period belongs on both branches.
 *
 * Grades `answerFromMissionDetail` (src/lib/employee-chat-facts.js:91) under
 * `kind: "why_failed"`.
 *
 * CONTROL: the FAIL (verdict.passed === false) branch and the
 * status-failed/refused branch, which sit beside this one and are
 * untouched, are asserted unchanged.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { answerFromMissionDetail } from "../src/lib/employee-chat-facts.js";

function detailFor(verdict) {
  return {
    mission: { id: "11111111-2222-3333-4444-555555555555", goal: "renew eu waiver" },
    verdict,
    steps: [],
  };
}

describe("employee-chat-facts.js: an INCONCLUSIVE answer never runs two sentences together", () => {
  it("a present summary gets a period before 'The verifier could not decide.'", () => {
    const detail = detailFor({ verdict: "INCONCLUSIVE", summary: "checks did not run" });
    const res = answerFromMissionDetail("why_failed", detail);
    assert.equal(
      res.text,
      "“renew eu waiver”'s Verdict is INCONCLUSIVE: checks did not run. The verifier could not decide.",
    );
    // The exact broken sentence measured before the fix must not recur.
    assert.doesNotMatch(res.text, /checks did not run The verifier/);
  });

  it("an empty summary still reads as one sentence, then the next", () => {
    const detail = detailFor({ verdict: "INCONCLUSIVE", summary: "" });
    const res = answerFromMissionDetail("why_failed", detail);
    assert.equal(
      res.text,
      "“renew eu waiver”'s Verdict is INCONCLUSIVE. The verifier could not decide.",
    );
  });

  it("CONTROL: a genuine FAIL (verdict.passed === false) is unchanged", () => {
    const detail = detailFor({ verdict: "FAIL", passed: false, summary: "assertion mismatch" });
    const res = answerFromMissionDetail("why_failed", detail);
    // Note: this sibling branch was NOT part of today's fix and still has no
    // period after `why` — asserted here exactly as it reads today, so this
    // control cannot mask a future accidental change to it either.
    assert.equal(
      res.text,
      "“renew eu waiver” did not pass its Verdict: assertion mismatch That is the independent grade, not the worker's report.",
    );
  });

  it("CONTROL: status failed/refused with no verdict row is unchanged", () => {
    const detail = detailFor(null);
    detail.mission.status = "failed";
    detail.mission.last_error = "timeout";
    const res = answerFromMissionDetail("why_failed", detail);
    // Note: this sibling branch was NOT part of today's fix either.
    assert.equal(
      res.text,
      "“renew eu waiver” stopped as failed: timeout No Verdict row graded it.",
    );
  });
});
