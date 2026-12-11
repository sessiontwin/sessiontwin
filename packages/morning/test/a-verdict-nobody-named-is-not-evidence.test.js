/**
 * A VERDICT NOBODY NAMED IS NOT EVIDENCE.
 *
 * The cloud counts a verify step as independent evidence only when its
 * verifier is one of two names (`fn://verify`, `independent-verifier` —
 * sessiontwin _shared/verdict-write.ts ACCEPTED_INDEPENDENT_VERIFIERS) and its
 * verdict is a word from the closed set. Measured 2026-09-23 in this client:
 * a VerificationVerdict with no verifier was GIVEN `fn://verify`, and a bare
 * `passed: true` was GIVEN "PASS" — the client minting, on the worker's own
 * machine, the two things the cloud relies on to tell evidence from a claim.
 * The comment above that line already said such a verdict is "not evidence";
 * the code said the opposite.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mapEventToStep } from "../lib/ledger.js";

const vv = (data) => ({ type: "VerificationVerdict", payload: data, data });

describe("the client mints neither half of the evidence", () => {
  test("no verifier named → none is sent", () => {
    assert.equal(mapEventToStep(vv({ passed: true, verdict: "PASS" })).payload.verifier, null);
  });
  test("a named verifier travels unchanged", () => {
    assert.equal(mapEventToStep(vv({ passed: true, verdict: "PASS", verifier: "independent-verifier" })).payload.verifier,
      "independent-verifier");
  });
  test("a bare passed:true is no verdict word", () => {
    assert.equal(mapEventToStep(vv({ passed: true, verifier: "independent-verifier" })).payload.verdict, null);
  });
  test("the ledger's own word is kept", () => {
    assert.equal(mapEventToStep(vv({ verdict: "INCONCLUSIVE", verifier: "independent-verifier" })).payload.verdict, "INCONCLUSIVE");
  });
});
