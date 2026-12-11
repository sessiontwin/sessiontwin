/**
 * 2026-08-31 REGRESSION: `report/index.ts` began closing an undecided
 * mission as `status: "inconclusive"`. `deriveDepartmentHealth`'s formula
 * had no term for it — not `failed`, not counted anywhere else in the
 * rollup — so a department holding exactly one closed, ungraded mission and
 * nothing else scored a clean 100 / "Excellent", `derived: true`, with a
 * named source: reporting a department as thriving on work nobody graded.
 *
 * REACHABILITY, verified rather than assumed: `deriveDepartmentHealth` and
 * `buildDepartments` are exported from `src/lib/departments.js` and have
 * ZERO callers anywhere in `src/` today (confirmed by grep — no component,
 * no other `src/lib/*.js` module, imports `buildDepartments` or
 * `deriveDepartmentHealth` from this file). The wired copy every rendering
 * surface and every other test file actually reaches is still
 * `base44/shared/departments.js`, whose `deriveDepartmentHealth` carries no
 * `inconclusive` parameter at all (`test/departments.test.js` covers that
 * copy). So this file grades a pure function directly — it cannot claim any
 * rendering surface reacts, because none is wired to this copy yet.
 *
 * CONTROL: the documented formula for hasActivity / failed / stopped /
 * needsYou / criticalCases / humanRequired is asserted unchanged (mirrors
 * `test/departments.test.js`'s assertions against the base44 copy, run here
 * against the first-class copy).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { deriveDepartmentHealth, buildDepartments } from "../src/lib/departments.js";

describe("departments.js (src/lib, first-class copy): inconclusive is Not measured, not Excellent", () => {
  it("one inconclusive mission and nothing else reports Not measured, never a score", () => {
    const health = deriveDepartmentHealth({ hasActivity: true, inconclusive: 1 });
    assert.deepEqual(health, {
      score: null,
      label: "Not measured",
      derived: true,
      source: "formula:missions+judgment+cases",
      reason: "1 mission closed inconclusive — not graded",
    });
  });

  it("pluralizes the reason for more than one", () => {
    const health = deriveDepartmentHealth({ hasActivity: true, inconclusive: 2 });
    assert.equal(health.reason, "2 missions closed inconclusive — not graded");
  });

  it("SHAPE: health can be truthy with score: null — previously impossible", () => {
    const health = deriveDepartmentHealth({ hasActivity: true, inconclusive: 1 });
    assert.ok(health, "health must not be null/falsy — that means 'no activity', a different fact");
    assert.equal(health.score, null);
    assert.equal(typeof health.label, "string");
  });

  it("inconclusive wins over a numeric formula even alongside failures — the omission is not a partial credit", () => {
    const health = deriveDepartmentHealth({ hasActivity: true, inconclusive: 1, failed: 5, stopped: 3 });
    assert.equal(health.score, null);
    assert.equal(health.label, "Not measured");
  });

  it("buildDepartments end to end: a department with one inconclusive mission and no other activity is Not measured", () => {
    const missions = [
      { id: "m1", status: "inconclusive", executor: "claude-code", created_date: "2026-08-31T00:00:00Z" },
    ];
    const judgment = { items: [], count: 0 };
    const result = buildDepartments({ missions, judgment });
    const engineering = result.departments.find((d) => d.id === "engineering");
    assert.ok(engineering, "engineering department must be present in the registry");
    assert.equal(engineering.counts.inconclusive, 1);
    assert.equal(engineering.health.score, null);
    assert.equal(engineering.health.label, "Not measured");
    assert.match(engineering.headline, /closed inconclusive — not graded/);
    // The exact wrong headline measured before the fix, for a department
    // whose only mission had already stopped moving.
    assert.notEqual(engineering.headline, "1 mission in flight");
  });

  it("CONTROL: hasActivity/no signals is still a clean 100 Excellent", () => {
    assert.equal(deriveDepartmentHealth({ hasActivity: false }), null);
    assert.equal(deriveDepartmentHealth({ failed: 5, hasActivity: false }), null);
    assert.deepEqual(deriveDepartmentHealth({ hasActivity: true }), {
      score: 100,
      label: "Excellent",
      derived: true,
      source: "formula:missions+judgment+cases",
    });
  });

  it("CONTROL: the documented penalty formula is unchanged for failed/stopped/needsYou/cases", () => {
    assert.equal(deriveDepartmentHealth({ failed: 1, hasActivity: true }).score, 75);
    assert.equal(deriveDepartmentHealth({ failed: 1, hasActivity: true }).label, "Steady");
    assert.equal(deriveDepartmentHealth({ stopped: 1, hasActivity: true }).score, 90);
    assert.equal(deriveDepartmentHealth({ needsYou: 1, hasActivity: true }).score, 92);
    assert.equal(deriveDepartmentHealth({ criticalCases: 1, hasActivity: true }).score, 90);
    assert.equal(deriveDepartmentHealth({ humanRequired: 1, hasActivity: true }).score, 96);
    assert.equal(deriveDepartmentHealth({ failed: 10, hasActivity: true }).score, 35);
    assert.equal(
      deriveDepartmentHealth({ failed: 99, stopped: 99, needsYou: 99, hasActivity: true }).score,
      35,
    );
  });

  it("CONTROL: buildDepartments still reports '1 mission in flight' for a genuinely open mission", () => {
    const missions = [{ id: "m2", status: "running", executor: "claude-code" }];
    const result = buildDepartments({ missions, judgment: { items: [], count: 0 } });
    const engineering = result.departments.find((d) => d.id === "engineering");
    assert.equal(engineering.headline, "1 mission in flight");
    assert.equal(engineering.health.score, 100);
  });
});
