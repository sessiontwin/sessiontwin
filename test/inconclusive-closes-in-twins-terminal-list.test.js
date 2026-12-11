/**
 * 2026-08-31 REGRESSION: `report/index.ts` began closing an undecided
 * mission as `status: "inconclusive"`, a fourth status `src/lib/twin.js`'s
 * `TERMINAL` list did not carry. Measured before this fix: `isOpen({status:
 * "inconclusive"})` returned `true`, so the advance path treated a closed,
 * ungraded mission as still advanceable — the exact failure mode `isOpen`'s
 * own docstring warns about, one word later.
 *
 * Grades `src/lib/twin.js`, the first-class SPA copy — not
 * `base44/shared/twin.js`, whose `TERMINAL` is still the three-word list
 * (`["completed", "refused", "failed"]`) as of this writing.
 *
 * CONTROL: the three original words, plus an open status, behave exactly as
 * before.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { TERMINAL, isOpen } from "../src/lib/twin.js";

describe("twin.js: TERMINAL carries the fourth closed word", () => {
  it("TERMINAL includes inconclusive", () => {
    assert.ok(TERMINAL.includes("inconclusive"), `TERMINAL was ${JSON.stringify(TERMINAL)}`);
  });

  it("isOpen refuses to advance a mission closed inconclusive", () => {
    assert.equal(isOpen({ status: "inconclusive" }), false);

    // CONTROL — unchanged for the three original terminal words and for an
    // actually-open mission.
    assert.equal(isOpen({ status: "completed" }), false);
    assert.equal(isOpen({ status: "failed" }), false);
    assert.equal(isOpen({ status: "refused" }), false);
    assert.equal(isOpen({ status: "running" }), true);
    assert.equal(isOpen({ status: "awaiting_approval" }), true);
    assert.equal(isOpen(null), false);
  });
});
