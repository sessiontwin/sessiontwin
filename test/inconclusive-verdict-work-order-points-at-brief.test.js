/**
 * 2026-08-31 REGRESSION: "See Brief / Needs You" pointed at a queue that has
 * no row for this event. `verify/index.ts` and `report/index.ts` mint zero
 * Approval rows for an undecided verdict — `judgmentFromApprovals` returns
 * `{items: [], count: 0}` for exactly this shape — so "Needs You" reads
 * "Nothing needs you" if a founder follows the pointer. Half the sentence
 * was already honest (the Brief does carry the row); the other half sent
 * the founder somewhere empty.
 *
 * Grades `formatMissionReport` (src/lib/employee-work-order.js), lines
 * ~161/167, for the INCONCLUSIVE and ABANDONED verdict-word branches.
 *
 * CONTROL: the `unbound` branch is a genuinely different case — Verify could
 * not bind the ledger at all, so there IS no Verdict row and the founder
 * genuinely may need to intervene — and its "See Brief / Needs You." text is
 * asserted UNCHANGED, so a fix here cannot be a blanket string replace.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatMissionReport } from "../src/lib/employee-work-order.js";

describe("employee-work-order.js: an INCONCLUSIVE/ABANDONED verdict points only at the Brief", () => {
  it("INCONCLUSIVE verdict says 'See Brief.' and never 'Needs You'", () => {
    const detail = {
      mission: { goal: "renew eu waiver" },
      verdict: { verdict: "INCONCLUSIVE" },
    };
    const res = formatMissionReport(detail);
    assert.equal(
      res.text,
      'Verdict: inconclusive for “renew eu waiver”. The verifier could not decide. See Brief.',
    );
    assert.doesNotMatch(res.text, /Needs You/);
  });

  it("ABANDONED verdict says 'See Brief.' and never 'Needs You'", () => {
    const detail = {
      mission: { goal: "renew eu waiver" },
      verdict: { verdict: "ABANDONED" },
    };
    const res = formatMissionReport(detail);
    assert.equal(
      res.text,
      'Verdict: abandoned for “renew eu waiver”. The attempt stopped and the work was not graded. See Brief.',
    );
    assert.doesNotMatch(res.text, /Needs You/);
  });

  it("CONTROL: an unbound ledger read still points at 'See Brief / Needs You.' — unchanged", () => {
    const detail = {
      mission: { goal: "renew eu waiver" },
      verdict: { unbound: true },
    };
    const res = formatMissionReport(detail);
    assert.match(res.text, /See Brief \/ Needs You\./);
    assert.equal(res.status, "refused");
  });

  it("CONTROL: a passing verdict is unchanged", () => {
    const detail = {
      mission: { goal: "renew eu waiver" },
      verdict: { passed: true },
    };
    const res = formatMissionReport(detail);
    assert.equal(res.text, "Verdict on Claude: “renew eu waiver”. Brief has the same row.");
    assert.equal(res.status, "applied");
  });
});
