// One malformed line deleted the record of everything that happened.
//
// FOUND while building fixtures for the ledger-binding work, 2026-08-10.
// `src/state.js` folded a verdict with `s.verdicts = p.results`, unguarded.
// `s.verdicts` is read three ways:
//
//   src/brief.js          s.verdicts.find(…)
//   src/state.js          for (const v of s.verdicts) … s.verdicts.length
//   src/report-snapshot.js  s.verdicts.length > 0
//
// So a `VerificationVerdict` whose `results` is absent — a hand-written event,
// a truncated append, a writer from before the field existed — made all three
// throw. And the throw is not where it stops: `morning`'s
// `stwinReportSnapshot()` catches it and returns `null`, so the mission closes
// in the cloud **with no evidence blob at all**.
//
// A runtime whose entire product is "the record survives" had a single line
// that could erase the record, reached by a single malformed event.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): the same ledger, twice, differing
// only in whether the verdict event carries `results`. Both must fold, both
// must produce a readable snapshot, and the two must be TELLABLE APART —
// `verdictResultsMissing` is `true` in one and `false` in the other. Asserting
// only "it does not throw" would pass against a fold that silently invents an
// empty result list, which is the failed-measurement-reads-as-clean shape this
// repository keeps catching itself in.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { fold } from "../../src/state.js";
import { compileBrief } from "../../src/brief.js";

const at = (n) => new Date(Date.parse("2026-08-10T15:00:00.000Z") + n * 1000).toISOString();

/** A mission that reached a verdict, with whatever verdict payload is given. */
function ledger(verdictPayload) {
  return [
    { seq: 1, ts: at(0), type: "MissionCreated", payload: { id: "mi_1", goal: "do the thing" } },
    { seq: 2, ts: at(1), type: "ContractFrozen", payload: { contract: { outcomes: [{ id: "tests", run: "npm test" }] } } },
    { seq: 3, ts: at(2), type: "VerificationVerdict", payload: verdictPayload },
  ];
}

const GOOD = { verdict: "PASS", results: [{ id: "tests", status: "PASS", detail: "npm test" }], verifier: "independent-verifier" };
const NO_RESULTS = { verdict: "PASS", verifier: "independent-verifier" };

describe("one malformed event does not delete the evidence", () => {
  test("a verdict with no results still folds, and says it could not be read", () => {
    const s = fold(ledger(NO_RESULTS));

    assert.ok(Array.isArray(s.verdicts), `verdicts is ${typeof s.verdicts} — every reader throws`);
    assert.equal(s.verdictResultsMissing, true,
      "the fold silently invented an empty result list instead of recording that it could not read one");
    // The rest of the verdict is not lost just because its detail was.
    assert.equal(s.lastVerdict, "PASS");
    assert.equal(s.lastVerifier, "independent-verifier");
  });

  test("a well-formed verdict is not marked as unreadable — the control", () => {
    // Without this the flag could be hard-coded true and every verdict in the
    // product would read as damaged.
    const s = fold(ledger(GOOD));
    assert.equal(s.verdictResultsMissing, false);
    assert.deepEqual(s.verdicts.map((v) => v.id), ["tests"]);
  });

  test("a mission with no verdict at all is not marked unreadable either", () => {
    const s = fold(ledger(GOOD).slice(0, 2));
    assert.equal(s.verdictResultsMissing, false, "nothing has failed to be read yet");
    assert.deepEqual(s.verdicts, []);
  });

  describe("every reader survives it", () => {
    // Verified at the layer each defect lives at (rule 6): the fold's own
    // consumers, and the brief, are separate code paths and each one threw.
    for (const [label, payload] of [
      ["results absent", NO_RESULTS],
      ["results null", { verdict: "PASS", results: null }],
      ["results a string", { verdict: "PASS", results: "PASS" }],
      ["results an object", { verdict: "PASS", results: { id: "tests" } }],
      ["an empty payload", {}],
    ]) {
      test(`${label} — the fold and the brief both survive`, () => {
        const s = fold(ledger(payload));
        assert.ok(Array.isArray(s.verdicts), label);
        assert.doesNotThrow(() => compileBrief(ledger(payload)),
          `the brief threw on ${label} — morning turns that into a close with no evidence`);
      });
    }
  });

  test("the summary lines the fold builds do not throw on it", () => {
    // `state.js` iterates `s.verdicts` and reads `.length` when composing what
    // the operator sees. That is the second of the three readers.
    assert.doesNotThrow(() => {
      const s = fold(ledger(NO_RESULTS));
      // Touch the shapes the internal readers touch.
      for (const v of s.verdicts) void v;
      void s.verdicts.length;
    });
  });
});
