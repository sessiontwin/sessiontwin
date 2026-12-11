/**
 * "WHY DID IT FAIL?" ASKED OF AN EMPLOYEE MUST NOT ANSWER "IT FAILED" FOR A
 * VERDICT THAT NEVER SAID THAT — the fourth instance of the 2026-08-31
 * defect class, in the one surface the other three siblings did not reach.
 *
 * `answerFromMissionDetail`'s `why_failed` branch
 * (src/lib/employee-chat-facts.js) reads `verdict.passed === false` /
 * `=== true` only, and never `verdict.verdict`. A bound row the verifier
 * honestly reported INCONCLUSIVE, or an attempt that was ABANDONED, both
 * carry `passed: false` by construction (`passed` is `verdict === "PASS"`),
 * so both fall into the same branch as a genuine measured FAIL and print:
 *
 *   "…" did not pass its Verdict… That is the independent grade, not the
 *   worker's report.
 *
 * Every word of that sentence is true of a FAIL and false of the other two:
 * the verifier did not grade the work as failed, it could not decide, or the
 * attempt stopped before it graded anything at all. When the founder asks
 * their employee "why did this fail?", the product must not hand them the
 * sentence for a measured failure about a verdict that never measured one.
 *
 * THE PRECEDENT this file holds the fix to, three siblings fixed today on
 * the same defect, in the same product, about the same kind of row:
 *
 *   - `_shared/employee-chat.ts` (`formatStoredVerdictChat`) —
 *     "Verdict: inconclusive. The verifier could not decide." /
 *     "Verdict: abandoned. The attempt stopped and the work was not
 *     graded."
 *   - `src/lib/employee-work-order.js` (`formatMissionReport`) —
 *     "Verdict: inconclusive for "…". The verifier could not decide.
 *     See Brief / Needs You." / "Verdict: abandoned for "…". The attempt
 *     stopped and the work was not graded. See Brief / Needs You."
 *   - `_shared/os-brief-edge.ts` (`verifiedLine`) —
 *     "INCONCLUSIVE · verifier could not decide" /
 *     "ABANDONED · attempt stopped".
 *
 * The same mission must not read one way in the work-order chat narration
 * and another way when the founder asks the employee directly why it
 * failed. Two clauses are common to the two full-sentence surfaces above
 * (`employee-chat.ts` and `employee-work-order.js`, both chat-facing, both
 * fixed today) byte for byte: "The verifier could not decide" for
 * INCONCLUSIVE, and "The attempt stopped and the work was not graded" for
 * ABANDONED. This file pins those exact clauses in `answerFromMissionDetail`
 * too — not just the absence of the wrong sentence — because a fix that
 * merely stops saying "did not pass its Verdict" without saying anything
 * the founder has already learned to recognise from the sibling surfaces
 * would still leave three dialects for one fact.
 *
 * THIS FILE IS RED AGAINST THE CODE AS IT STANDS TODAY, ON PURPOSE. The
 * INCONCLUSIVE and ABANDONED cases below fail; the FAIL and no-word cases
 * pass unchanged, pinning the byte-for-byte sentence that was always
 * correct so the fix cannot disturb it while fixing the other two.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { answerFromMissionDetail } from "../src/lib/employee-chat-facts.js";

const MISSION = Object.freeze({ id: "m-12345678", goal: "ship it", status: "completed" });

/** A `mission_detail` payload carrying a bound verdict row, shaped exactly
 * as the wire hands it to `answerFromMissionDetail` — `passed` derived from
 * `verdict === "PASS"`, exactly as `decideVerdictRow` writes it. */
function detailFor(verdict) {
  return { mission: MISSION, verdict };
}

const MEASURED_FAILURE_SENTENCE = /did not pass its Verdict/;
const INDEPENDENT_GRADE_CLAUSE = /independent grade/;

describe("answerFromMissionDetail('why_failed') — INCONCLUSIVE and ABANDONED are not FAIL", () => {
  it("a bound INCONCLUSIVE verdict does not print the measured-failure sentence", () => {
    const out = answerFromMissionDetail(
      "why_failed",
      detailFor({ verdict: "INCONCLUSIVE", passed: false, summary: "could not determine within budget" }),
      { name: "Sarah" },
    );
    assert.doesNotMatch(
      out.text,
      MEASURED_FAILURE_SENTENCE,
      `an INCONCLUSIVE verdict (the verifier could not decide) was reported with the sentence for a `
      + `measured failure: ${JSON.stringify(out.text)}`,
    );
    assert.doesNotMatch(out.text, INDEPENDENT_GRADE_CLAUSE);
  });

  it("a bound INCONCLUSIVE verdict says what the sibling surfaces already say — the verifier could not decide", () => {
    const out = answerFromMissionDetail(
      "why_failed",
      detailFor({ verdict: "INCONCLUSIVE", passed: false, summary: "could not determine within budget" }),
      {},
    );
    assert.match(
      out.text,
      /inconclusive/i,
      "the word INCONCLUSIVE itself never reached the founder's answer",
    );
    assert.match(
      out.text,
      /The verifier could not decide/,
      "employee-chat.ts and employee-work-order.js both fixed today say this exact clause for the same row; "
      + "the chat's own why_failed answer must say it too, not invent a different dialect",
    );
  });

  it("a bound ABANDONED verdict does not print the measured-failure sentence", () => {
    const out = answerFromMissionDetail(
      "why_failed",
      detailFor({ verdict: "ABANDONED", passed: false }),
      { name: "Sarah" },
    );
    assert.doesNotMatch(
      out.text,
      MEASURED_FAILURE_SENTENCE,
      `an ABANDONED attempt (never graded) was reported with the sentence for a measured failure: `
      + `${JSON.stringify(out.text)}`,
    );
    assert.doesNotMatch(out.text, INDEPENDENT_GRADE_CLAUSE);
  });

  it("a bound ABANDONED verdict says what the sibling surfaces already say — the attempt stopped, ungraded", () => {
    const out = answerFromMissionDetail("why_failed", detailFor({ verdict: "ABANDONED", passed: false }), {});
    assert.match(out.text, /abandoned/i, "the word ABANDONED itself never reached the founder's answer");
    assert.match(
      out.text,
      /The attempt stopped and the work was not graded/,
      "employee-chat.ts and employee-work-order.js both fixed today say this exact clause for the same row; "
      + "the chat's own why_failed answer must say it too, not invent a different dialect",
    );
  });

  it("INCONCLUSIVE and ABANDONED are distinguishable from each other, not folded into one unknown", () => {
    const inconclusive = answerFromMissionDetail("why_failed", detailFor({ verdict: "INCONCLUSIVE", passed: false }), {});
    const abandoned = answerFromMissionDetail("why_failed", detailFor({ verdict: "ABANDONED", passed: false }), {});
    assert.notEqual(inconclusive.text, abandoned.text, "INCONCLUSIVE and ABANDONED read as the identical sentence");
    assert.doesNotMatch(inconclusive.text, /abandoned/i);
    assert.doesNotMatch(abandoned.text, /inconclusive/i);
  });

  it("CONTROL — a genuine bound FAIL still prints exactly today's sentence, byte for byte", () => {
    const out = answerFromMissionDetail(
      "why_failed",
      detailFor({ verdict: "FAIL", passed: false, summary: "suite red on clean checkout" }),
      {},
    );
    assert.equal(
      out.text,
      "“ship it” did not pass its Verdict: suite red on clean checkout That is the independent grade, not the worker's report.",
      "the fix for INCONCLUSIVE/ABANDONED disturbed the sentence for a genuine measured FAIL, which was always correct",
    );
  });

  it("CONTROL — a verdict row carrying no word at all (written before the column existed) is unchanged", () => {
    const out = answerFromMissionDetail(
      "why_failed",
      detailFor({ passed: false, summary: "legacy row, no verdict word column" }),
      {},
    );
    assert.equal(
      out.text,
      "“ship it” did not pass its Verdict: legacy row, no verdict word column That is the independent grade, not the worker's report.",
      "a wordless legacy row's sentence changed — the fix must be downward-only, never touching rows the column predates",
    );
  });
});
