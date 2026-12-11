/**
 * §38 No Fiction — adversarial inputs.
 *
 * `test/honest-display.test.js` already pins the documented contract
 * (missing sources, `_derived` flags, filler strings, missing billing). This
 * file goes looking for the inputs nobody wrote down: nulls, NaN, Infinity,
 * wrong-typed values, a 200-shaped-wrong payload (an object where an array
 * was promised), and a stale-but-real timestamp. The property under test is
 * always the same — `src/lib/honest-display.js` may REFUSE to render (return
 * the Unknown/Not measured/Not staffed vocabulary) but it may never (a) throw,
 * turning a bad read into a crashed screen, or (b) print a value that reads
 * as measured when it is not.
 *
 * ── THE BUG THIS FILE CAUGHT ──────────────────────────────────────────────
 *
 * `hiredEmployees(employees, departmentId)` guarded its input with
 * `employees || []`, which only catches `null`/`undefined`. A 200 whose body
 * is shaped wrong — `team: {}` instead of `team: []`, exactly the "response
 * is 200 with an unexpected shape" case the audit asks every reader to
 * survive — is a truthy non-array, so the guard let it straight through to
 * `.filter`, which does not exist on a plain object. `staffing()` and
 * `caseAssignee()` both call `hiredEmployees` for their own lookup, so one
 * malformed field crashed all three. Fixed with `Array.isArray(employees) ?
 * employees : []` — the same guard `staffing()`'s own `catalogue` parameter
 * already used two lines below. Tests below pin all three call sites.
 *
 * MUTATION PROOF (run by hand, not by this file):
 *   1. In src/lib/honest-display.js, change
 *        `(Array.isArray(employees) ? employees : []).filter(...)`
 *      back to
 *        `(employees || []).filter(...)`
 *   2. `node --test test/honest-display-adversarial-inputs.test.js` →
 *      "a malformed team payload (object, not array) does not crash any of
 *      the three readers" fails with a thrown TypeError, not an assertion.
 *   3. Restore the guard. Green again.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  UNKNOWN,
  NOT_MEASURED,
  NOT_STAFFED,
  UNASSIGNED,
  realText,
  measuredPercent,
  memoryProvenanceLine,
  hiredEmployees,
  staffing,
  caseAssignee,
  usageDisplay,
} from "../src/lib/honest-display.js";

const ROLES = [{ id: "support_manager", name: "Support Manager" }];

describe("hiredEmployees / staffing / caseAssignee — a malformed team payload does not crash", () => {
  const malformedShapes = [
    { label: "an object where an array was promised", value: {} },
    { label: "a string", value: "team" },
    { label: "a number", value: 42 },
    { label: "true", value: true },
  ];

  for (const { label, value } of malformedShapes) {
    it(`hiredEmployees(${label}) returns [] rather than throwing`, () => {
      assert.deepEqual(hiredEmployees(value, "cs"), []);
    });

    it(`staffing(${label}) reports Not Staffed rather than throwing`, () => {
      const s = staffing(ROLES, value, "cs");
      assert.equal(s.anyStaffed, false);
      assert.equal(s.headcount, 0);
      assert.equal(s.openRoles.length, ROLES.length);
    });

    it(`caseAssignee(${label}) reports Unassigned rather than throwing`, () => {
      const who = caseAssignee({ assigned_role: "support_manager" }, value, "cs");
      assert.equal(who.assigned, false);
      assert.equal(who.name, UNASSIGNED);
    });
  }

  it("null/undefined still behave exactly as before (no regression from the fix)", () => {
    assert.deepEqual(hiredEmployees(null, "cs"), []);
    assert.deepEqual(hiredEmployees(undefined, "cs"), []);
  });

  it("a genuinely staffed department still counts correctly through the same guard", () => {
    const employees = [
      { hired: true, agent_id: "a1", name: "Rosa", role: "Support Manager", department_id: "cs" },
    ];
    assert.equal(hiredEmployees(employees, "cs").length, 1);
    assert.equal(staffing(ROLES, employees, "cs").anyStaffed, true);
  });

  it("an array holding garbage entries drops them instead of crashing", () => {
    const employees = [null, undefined, 42, "x", { hired: true }, { hired: true, agent_id: "" }];
    assert.deepEqual(hiredEmployees(employees, "cs"), []);
  });
});

describe("measuredPercent — a value that is not honestly a percentage never renders as one", () => {
  const cases = [
    { label: "Infinity", value: Infinity },
    { label: "-Infinity", value: -Infinity },
    { label: "NaN", value: NaN },
    { label: "a numeric string", value: "98" },
    { label: "a boolean", value: true },
    { label: "an array", value: [98] },
    { label: "an object", value: { valueOf: () => 98 } },
    { label: "null", value: null },
    { label: "undefined", value: undefined },
  ];
  for (const { label, value } of cases) {
    it(`refuses a ${label} confidence even with a valid source`, () => {
      const shown = measuredPercent({ confidence: value, confidence_source: "verdict" });
      assert.equal(shown.measured, false, label);
      assert.equal(shown.text, NOT_MEASURED, label);
      assert.equal(shown.value, null, label);
    });
  }

  const sourceCases = [
    { label: "a number", value: 1 },
    { label: "an array", value: ["verdict"] },
    { label: "an object", value: { name: "verdict" } },
    { label: "an empty string", value: "" },
    { label: "whitespace only", value: "   " },
  ];
  for (const { label, value } of sourceCases) {
    it(`refuses a valid value when its source is ${label}`, () => {
      const shown = measuredPercent({ confidence: 90, confidence_source: value });
      assert.equal(shown.measured, false, label);
    });
  }

  it("does not throw when the card itself is a primitive", () => {
    for (const card of ["confidence", 42, true, [98]]) {
      assert.doesNotThrow(() => measuredPercent(card));
      assert.equal(measuredPercent(card).measured, false);
    }
  });
});

describe("realText — only an actual string survives, whatever else is thrown at it", () => {
  it("skips every non-string candidate without throwing", () => {
    const weird = [
      42,
      NaN,
      Infinity,
      true,
      false,
      {},
      [],
      () => "fn",
      Symbol("x"),
      null,
      undefined,
    ];
    assert.doesNotThrow(() => realText(...weird));
    assert.equal(realText(...weird), null);
    assert.equal(realText(...weird, "the real answer"), "the real answer");
  });
});

describe("memoryProvenanceLine — a stale, malformed, or wrong-typed provenance never invents a fact", () => {
  it("a genuinely stale (epoch) timestamp is shown as itself, not rewritten as now", () => {
    const shown = memoryProvenanceLine({
      provenance: {
        formed_at: "1970-01-01T00:00:00.000Z",
        decided_by: "founder@example.com",
        source_id: "d1",
        source_type: "decision",
      },
    });
    assert.equal(shown.formed, "1970-01-01 00:00 UTC");
    assert.equal(shown.complete, true);
  });

  it("a numeric epoch timestamp (wrong type) is Unknown, not silently parsed", () => {
    const shown = memoryProvenanceLine({ provenance: { formed_at: 0 } });
    assert.equal(shown.formed, UNKNOWN);
  });

  it("an unparseable date string is Unknown, not an Invalid Date rendered raw", () => {
    const shown = memoryProvenanceLine({ provenance: { formed_at: "not-a-date" } });
    assert.equal(shown.formed, UNKNOWN);
    assert.doesNotMatch(shown.text, /Invalid Date/);
  });

  it("provenance itself as the wrong type does not throw", () => {
    for (const provenance of ["a string", 42, true, [], () => {}]) {
      assert.doesNotThrow(() => memoryProvenanceLine({ provenance }));
      const shown = memoryProvenanceLine({ provenance });
      assert.equal(shown.formed, UNKNOWN);
      assert.equal(shown.decidedBy, UNKNOWN);
      assert.equal(shown.source, UNKNOWN);
      assert.equal(shown.complete, false);
    }
  });

  it("the row itself as a non-object does not throw", () => {
    for (const row of ["x", 42, true, [], null, undefined]) {
      assert.doesNotThrow(() => memoryProvenanceLine(row));
    }
  });

  it("a source_id without a source_type (partial record) is Unknown, not half-shown", () => {
    const shown = memoryProvenanceLine({ provenance: { source_id: "d1" } });
    assert.equal(shown.source, UNKNOWN);
  });
});

describe("usageDisplay — a malformed billing payload never becomes a bar or a number", () => {
  it("garbage top-level shapes all resolve to null, not a thrown error", () => {
    for (const billing of ["x", 42, true, [], () => {}]) {
      assert.doesNotThrow(() => usageDisplay(billing));
      assert.equal(usageDisplay(billing), null);
    }
  });

  it("an unrecognised plan name is not shown as free or pro", () => {
    assert.equal(usageDisplay({ plan: "enterprise", usage: { plan: "enterprise", used: 1 } }), null);
  });

  it("NaN/Infinity usage numbers are treated as absent, not as a bar", () => {
    const u = usageDisplay({ plan: "free", usage: { plan: "free", used: NaN, limit: Infinity } });
    assert.equal(u.used, null);
    assert.equal(u.limit, null);
    assert.equal(u.barWidth, null);
    assert.equal(u.summary, `free · ${UNKNOWN}`);
  });

  it("a negative limit does not produce a bar over 100% or a negative one", () => {
    const u = usageDisplay({ plan: "free", usage: { plan: "free", used: 5, limit: -1 } });
    // limit <= 0 must not be treated as a real denominator.
    assert.equal(u.barWidth, null);
  });
});

describe("the five words this module is allowed to say instead of a number, unchanged", () => {
  it("still say exactly what they said before", () => {
    assert.equal(UNKNOWN, "Unknown");
    assert.equal(NOT_MEASURED, "Not measured");
    assert.equal(NOT_STAFFED, "Not staffed");
    assert.equal(UNASSIGNED, "Unassigned");
  });
});
