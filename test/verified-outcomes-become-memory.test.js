// What the company learned by DOING, and the line it may not cross.
//
// `buildOrganizationMemory` folded answered Approvals and nothing else, so the
// organization's memory recorded how the founder DECIDES and contained no
// record of what the company DID. An Objective that was planned, delegated,
// executed by a worker and then confirmed by an independent verifier is the
// strongest evidence this system can produce — and it was discarded the moment
// the objective closed.
//
// The dangerous version of this feature is one line away, and it is why the
// negative tests below matter more than the positive one. "The manager reported
// it finished" must never become "the company knows this works" (§38). So an
// outcome is folded only when BOTH hold:
//
//   status === "achieved"      a plan that ran is not a lesson
//   ≥1 verdict citation        with an id — evidence, not a claim about work
//
// THE DISTINGUISHING OBSERVABLE (rule 4): the same objective, achieved, folded
// when its evidence contains a verdict and refused when it does not. Asserting
// only "an achieved objective appears" would pass against a version that folds
// the manager's own say-so, which is the exact fabrication being guarded.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildOrganizationMemory } from "../base44/shared/os-brief.js";

const APPROVAL = { id: "a1", answered: true, answered_by: "human", question: "ship it?", answer: "approve" };

const objective = (over = {}) => ({
  id: "obj-1",
  statement: "Bring the repository toward a verified production-ready state",
  status: "achieved",
  outcome_summary: "three missions verified: mission-53, mission-61, mission-69",
  evidence: [{ type: "verdict", id: "verdict-1", mission_id: "mission-53" }],
  ...over,
});

const outcomes = (mem) => mem.filter((m) => m.type === "Outcome verified");

describe("a verified outcome becomes organizational memory", () => {
  test("an achieved objective with a verdict is folded, and cites followable rows", () => {
    const mem = buildOrganizationMemory([APPROVAL], [objective()]);
    const o = outcomes(mem);
    assert.equal(o.length, 1, JSON.stringify(mem.map((m) => m.type)));
    assert.match(o[0].title, /production-ready state/);
    assert.equal(o[0].description, "three missions verified: mission-53, mission-61, mission-69");
    // A citation is a row someone can open, never a generated summary.
    assert.deepEqual(o[0].citations, [{ type: "verdict", id: "verdict-1", mission_id: "mission-53" }]);
  });

  test("approval memories still work — the control", () => {
    // Without this, every assertion here would hold against a function that
    // returns only outcomes and lost the founder's decisions entirely.
    const mem = buildOrganizationMemory([APPROVAL], []);
    assert.ok(mem.some((m) => m.type === "Organization"), JSON.stringify(mem.map((m) => m.type)));
    assert.equal(outcomes(mem).length, 0);
  });

  test("called with no objectives at all, it behaves exactly as before", () => {
    // Backwards compatibility: every existing call site passed one argument.
    assert.deepEqual(buildOrganizationMemory([APPROVAL]), buildOrganizationMemory([APPROVAL], []));
  });

  describe("what it refuses to call a lesson (§38)", () => {
    test("an objective the manager closed with NO verdict is not memory", () => {
      // The whole point. `achieved` with no independent verdict is the worker
      // grading its own work, and folding it would manufacture a company-level
      // fact out of a manager's report.
      const mem = buildOrganizationMemory([APPROVAL], [objective({ evidence: [] })]);
      assert.deepEqual(outcomes(mem), [],
        "an unverified close became organizational memory");
    });

    test("a verdict citation with no id is not evidence", () => {
      const mem = buildOrganizationMemory([APPROVAL], [objective({ evidence: [{ type: "verdict" }] })]);
      assert.deepEqual(outcomes(mem), []);
    });

    test("evidence that is not a verdict does not qualify", () => {
      // A transcript, a step record or a founder approval are all real rows and
      // none of them is an independent verdict.
      for (const type of ["transcript", "step", "approval", "report_outcome"]) {
        const mem = buildOrganizationMemory([APPROVAL], [objective({ evidence: [{ type, id: "x" }] })]);
        assert.deepEqual(outcomes(mem), [], `${type} was treated as a verdict`);
      }
    });

    test("an objective still in flight is not a lesson, however much evidence it has", () => {
      for (const status of ["executing", "planning", "blocked", "cancelled", "failed", undefined]) {
        const mem = buildOrganizationMemory([APPROVAL], [objective({ status })]);
        assert.deepEqual(outcomes(mem), [], `status ${status} was folded`);
      }
    });

    test("a founder approving something does not make it verified", () => {
      // Already the law elsewhere in this product for `unverified_close`: a
      // founder tapping a button is not an independent verifier. The same rule
      // has to hold here, or the manager could route around the verifier by
      // asking their instead.
      const founderSaidYes = objective({
        evidence: [{ type: "approval", id: "appr-9", answered_by: "human", answer: "approve" }],
      });
      assert.deepEqual(outcomes(buildOrganizationMemory([APPROVAL], [founderSaidYes])), []);
    });

    test("malformed input is refused rather than crashing the brief", () => {
      // This runs inside the snapshot every founder loads. An exception here
      // takes down the whole morning brief, so the failure mode must be "no
      // memory" and never "no page".
      for (const bad of [null, undefined, [null], [{}], [{ status: "achieved" }], "not an array"]) {
        assert.doesNotThrow(() => buildOrganizationMemory([APPROVAL], bad), JSON.stringify(bad));
      }
    });
  });

  test("the fold is bounded, so one busy quarter cannot flood the memory", () => {
    const many = Array.from({ length: 20 }, (_, i) => objective({ id: `obj-${i}` }));
    assert.equal(outcomes(buildOrganizationMemory([APPROVAL], many)).length, 6);
  });
});
