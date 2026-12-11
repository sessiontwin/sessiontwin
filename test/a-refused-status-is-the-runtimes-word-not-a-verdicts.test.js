/**
 * "REFUSED" IS THE RUNTIME'S OWN WORD FOR AN EFFECT IT DECLINED TO APPLY —
 * IT IS NOT A DESCRIPTION OF A VERDICT NOBODY COULD MEASURE.
 *
 * `formatMissionReport` (src/lib/employee-work-order.js) used to write
 * `status: "refused"` on both the INCONCLUSIVE and the ABANDONED branches,
 * sitting directly under a sentence that says "the verifier could not
 * decide" / "the attempt stopped and the work was not graded." `refused` is
 * `_shared/employee-chat.ts`'s own word for `kind: "refuse"` — an effect the
 * Runtime declined to apply — and it is not one of the four closed verdict
 * words (PASS, FAIL, INCONCLUSIVE, ABANDONED) either way. A second,
 * contradicting claim about the same event, sitting one line below the
 * correct one.
 *
 * THE FIX omits the `status` key entirely on both branches. The caller
 * (`EmployeeChatView.jsx`'s `statusCite`) already treats an absent status
 * exactly as it treats `"recorded"` — no suffix — so leaving the key out is
 * not a behaviour change beyond removing the false word.
 *
 * THE TRAP THIS FILE NAMES EXPLICITLY: today, with `status: "refused"`
 * re-added to both branches, 100/100 existing assertions over
 * `formatMissionReport` still pass — nothing in this suite asserted the KEY
 * ITSELF was absent, only that the text was right. A guard that checks the
 * sentence and never checks the status byte next to it is a guard that
 * cannot see this defect class at all.
 *
 * MUTATION THAT MUST TURN THIS FILE RED: re-add `status: "refused"` to the
 * INCONCLUSIVE and ABANDONED branches of `formatMissionReport`.
 *
 * `formatMissionReport` is a plain exported function (no JSX below it), so
 * this file imports it directly — no slice-and-`new Function` needed.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatMissionReport } from "../src/lib/employee-work-order.js";

const MISSION = Object.freeze({ status: "completed", goal: "ship the billing fix" });

const hasStatus = (out) => Object.prototype.hasOwnProperty.call(out, "status");

describe("formatMissionReport: INCONCLUSIVE and ABANDONED carry no status key at all", () => {
  it("INCONCLUSIVE — no status key", () => {
    const out = formatMissionReport({
      mission: MISSION,
      verdict: { verdict: "INCONCLUSIVE", passed: false },
    });
    assert.equal(
      hasStatus(out),
      false,
      `formatMissionReport wrote status=${JSON.stringify(out.status)} for an INCONCLUSIVE verdict — `
      + `"refused" is the Runtime's own word for a declined effect, not a description of a verdict nobody could decide`,
    );
  });

  it("ABANDONED — no status key", () => {
    const out = formatMissionReport({
      mission: MISSION,
      verdict: { verdict: "ABANDONED", passed: false },
    });
    assert.equal(
      hasStatus(out),
      false,
      `formatMissionReport wrote status=${JSON.stringify(out.status)} for an ABANDONED attempt`,
    );
  });

  it("CONTROL — a genuine measured FAIL keeps status: \"refused\", byte for byte, unchanged by this fix", () => {
    const out = formatMissionReport({
      mission: MISSION,
      verdict: { passed: false, summary: "suite red on clean checkout" },
    });
    assert.equal(out.status, "refused");
  });

  it("CONTROL — a legacy row with no verdict word at all also keeps status: \"refused\"", () => {
    const out = formatMissionReport({
      mission: MISSION,
      verdict: { passed: false },
    });
    assert.equal(out.status, "refused");
  });

  it("CONTROL — an unbound verdict (a different, pre-existing arm) is untouched: still status refused", () => {
    const out = formatMissionReport({
      mission: MISSION,
      verdict: { passed: true, unbound: true, binding: "unbound" },
    });
    assert.equal(out.status, "refused");
  });
});

describe("PROOF: the key-absence assertion is a real distinguishing observable, not a decoration", () => {
  /**
   * Byte-for-byte the two branches as they read before 2026-08-31 — the
   * literal `status: "refused"` line re-added, everything else identical to
   * `src/lib/employee-work-order.js` as it stands today. This is the exact
   * mutation named above, applied in memory so this file can prove it would
   * catch the mutation without reverting anyone else's fix in the working
   * tree.
   */
  function preFixInconclusive(goal) {
    return {
      done: true,
      text: `Verdict: inconclusive for “${goal}”. The verifier could not decide. See Brief / Needs You.`,
      status: "refused",
    };
  }
  function preFixAbandoned(goal) {
    return {
      done: true,
      text: `Verdict: abandoned for “${goal}”. The attempt stopped and the work was not graded. See Brief / Needs You.`,
      status: "refused",
    };
  }

  it("the pre-fix INCONCLUSIVE shape carries the status key the fixed test forbids", () => {
    const out = preFixInconclusive("ship it");
    assert.equal(hasStatus(out), true, "HARNESS: the reconstructed pre-fix shape no longer reproduces the historical defect");
  });

  it("so the primary key-absence assertion fails when run against the pre-fix shape", () => {
    const out = preFixInconclusive("ship it");
    assert.throws(
      () => assert.equal(hasStatus(out), false),
      assert.AssertionError,
      "the pre-fix shape passed the fixed test's assertion — the test cannot distinguish fixed from broken",
    );
  });

  it("and the same is true for the pre-fix ABANDONED shape", () => {
    const out = preFixAbandoned("ship it");
    assert.equal(hasStatus(out), true, "HARNESS: the reconstructed pre-fix shape no longer reproduces the historical defect");
    assert.throws(
      () => assert.equal(hasStatus(out), false),
      assert.AssertionError,
    );
  });
});
