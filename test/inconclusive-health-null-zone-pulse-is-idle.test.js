/**
 * 2026-08-31: `Number(null) === 0`, which IS finite. Before the null/undefined
 * guard was added, `visionZonePulse(null)` — the score
 * `deriveDepartmentHealth` now returns for a department holding an
 * `inconclusive` mission (see departments.js) — coerced to `h = 0` and read
 * "critical", the worst possible zone colour, for a zone this module's own
 * comment says must be "idle".
 *
 * REACHABILITY, verified rather than assumed, re-verified 2026-09-18:
 * `visionZonePulse` now has NO importer anywhere in this tree. Its only
 * importer used to be `src/components/os/CompanyView.jsx`, the FICTION /
 * ORPHAN living-headquarters mock that OS.runtime never mounted; that file was
 * deleted on 2026-09-18, and `test/d55-kill-unused-surfaces.test.js` asserts it
 * stays deleted and unimported. So no live rendering surface can observe this
 * function's output; it is graded here as a pure function, directly, which is
 * still meaningful (a wire from `deriveDepartmentHealth`'s new `null` score to
 * this function is one `git grep` away from existing, and this guards the day
 * it lands).
 *
 * CONTROL: every health band this function already drew a line for is
 * asserted unchanged, including the reachable 0 boundary — 0 is a real,
 * distinct-from-null measured score and must still read "critical".
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { visionZonePulse } from "../src/lib/vision-hq.js";

describe("vision-hq.js: a null health score (Not measured) pulses idle, not critical", () => {
  it("null and undefined both read idle", () => {
    assert.equal(visionZonePulse(null), "idle");
    assert.equal(visionZonePulse(undefined), "idle");
  });

  it("CONTROL: a real zero score still reads critical — it is not the same fact as null", () => {
    assert.equal(visionZonePulse(0), "critical");
  });

  it("CONTROL: a non-numeric, non-null value still reads idle via the NaN guard", () => {
    assert.equal(visionZonePulse("not-a-number"), "idle");
  });

  it("CONTROL: the documented health bands are unchanged", () => {
    assert.equal(visionZonePulse(95), "healthy");
    assert.equal(visionZonePulse(90), "healthy");
    assert.equal(visionZonePulse(85), "active");
    assert.equal(visionZonePulse(80), "active");
    assert.equal(visionZonePulse(75), "blocked");
    assert.equal(visionZonePulse(70), "blocked");
    assert.equal(visionZonePulse(50), "critical");
  });
});
