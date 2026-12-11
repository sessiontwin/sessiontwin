// The binding was recorded and then rendered away.
//
// The runtime now sends `local_head` on close, and the report function records
// the outcome as a first row in `results` — `{id:"ledger-binding",
// passed:false, actual:"UNBOUND — …"}` when the close cited no chain. It exists
// for one reason: a completion nobody's runtime can be shown to have produced
// must not read like one that can.
//
// `missionConfidence` returned `{confidence: 100, confidence_source: "verdict"}`
// for any `passed === true`. So the bound verdict and the unbound one reached
// the founder as the same number with the same source string, and the whole
// binding became decorative at the last hop.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): two verdicts identical except for the
// binding row. Their rendered confidence must differ. Asserting only that the
// unbound one is "not 100" would pass against a function that returns null for
// everything, so the bound control is pinned in the same test.
//
// And the case that must NOT change: a verdict with no binding row at all
// predates the field. Marking every historical verified mission as suspect is
// the opposite error and just as dishonest.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { missionConfidence, missionVerdict, UNVERIFIED } from "../base44/shared/os-brief.js";

const BINDING_ABSENT = { id: "ledger-binding", passed: false, actual: "UNBOUND — this close cited no chain" };
const BINDING_OK = { id: "ledger-binding", passed: true, actual: "bound to 4f2a…" };
const WORK = { id: "local-done", passed: true, detail: "COMPLETE · VERIFIED" };

const mission = { id: "m1", status: "completed" };

describe("an unbound verdict does not render as verified", () => {
  test("bound and unbound do not produce the same confidence", () => {
    const bound = missionConfidence(mission, { passed: true, results: [BINDING_OK, WORK] }, null);
    const unbound = missionConfidence(mission, { passed: true, results: [BINDING_ABSENT, WORK] }, null);

    assert.equal(bound.confidence, 100, JSON.stringify(bound));
    assert.equal(unbound.confidence, null,
      `an unbound completion was rendered as certainty: ${JSON.stringify(unbound)}`);
    assert.notEqual(bound.confidence_source, unbound.confidence_source);
    assert.match(unbound.confidence_source, /unbound/, unbound.confidence_source);
  });

  test("a verified snapshot cannot turn an UNBOUND close into PASS", () => {
    const snapshot = { schema: "stwin.report.v1", verified: true, unattended_hours: 4.2 };
    const unbound = { passed: true, results: [BINDING_ABSENT, WORK] };
    const bound = { passed: true, results: [BINDING_OK, WORK] };

    const u = missionVerdict(mission, { verdict: unbound, snapshot });
    assert.equal(u.label, UNVERIFIED);
    assert.equal(u.verified, null);

    const b = missionVerdict(mission, { verdict: bound, snapshot });
    assert.equal(b.label, "PASS");
    assert.equal(b.verified, true);
  });

  test("a verdict predating the binding is left alone", () => {
    // History, not a finding. Every real verified mission in the ledger today
    // has no binding row, and downgrading them would be a fabrication in the
    // pessimistic direction.
    const old = missionConfidence(mission, { passed: true, results: [WORK] }, null);
    assert.equal(old.confidence, 100);
    assert.equal(old.confidence_source, "verdict");

    for (const results of [undefined, null, [], "not an array", [{}], [{ id: "other", passed: false }]]) {
      const r = missionConfidence(mission, { passed: true, results }, null);
      assert.equal(r.confidence, 100, `results=${JSON.stringify(results)} was treated as unbound`);
    }
  });

  test("a failing verdict is still zero, bound or not", () => {
    // The binding says who produced the report; it does not change what the
    // report said. A failure is a failure either way.
    for (const rows of [[BINDING_ABSENT], [BINDING_OK], []]) {
      const r = missionConfidence(mission, { passed: false, results: rows }, null);
      assert.equal(r.confidence, 0);
      assert.equal(r.confidence_source, "verdict");
    }
  });

  test("precedent still answers when there is no verdict at all — the control", () => {
    // Without this, the whole function could return null and every assertion
    // above would still hold.
    const r = missionConfidence(mission, null, { twin_confidence: { agreed: 3, opposed: 0 } });
    assert.equal(r.confidence, 100);
    assert.equal(r.confidence_source, "precedent:3-of-3");
    assert.equal(missionConfidence(mission, null, null), null);
  });

  test("every number it returns still names its source", () => {
    // The product's standing rule, and the reason the fabrication guard passes:
    // a number with no `_source` is not allowed to reach the founder.
    for (const [verdict, approval] of [
      [{ passed: true, results: [BINDING_OK] }, null],
      [{ passed: true, results: [BINDING_ABSENT] }, null],
      [{ passed: false, results: [] }, null],
      [null, { twin_confidence: { agreed: 2, opposed: 1 } }],
    ]) {
      const r = missionConfidence(mission, verdict, approval);
      assert.ok(r && typeof r.confidence_source === "string" && r.confidence_source.length > 0,
        `a confidence with no source: ${JSON.stringify(r)}`);
    }
  });
});
