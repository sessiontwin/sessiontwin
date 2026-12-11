/**
 * A PASS THE VERIFIER MEASURED ARRIVED AT THE CLOUD CITING NOTHING.
 *
 * `verdictEvent()` puts the per-predicate evidence on `results`
 * (`stwin/src/verify.js:947`, `:969` — `results: result.results`), one entry
 * per predicate in the shape `runPredicate` returns
 * (`stwin/src/verify.js:1290` on down): `{id, status, judged, detail, output?}`.
 *
 * `mapEventToStep`'s `VerificationVerdict` branch composed the cloud payload
 * as exactly `{passed, verdict, verifier}` and dropped `results` on the floor.
 * The cloud's `_shared/verdict-write.ts` derives `evidence` from a stored
 * step's `results` (`evidenceFromVerdictStep`, reading
 * `p.results[].{id,status,judged,detail,exit_code}`) — with `results` never
 * sent, every genuine PASS this client ever reported cited nothing, and
 * `decideVerdictRow` records that as INCONCLUSIVE, correctly, because a PASS
 * that cites nothing is not evidence. Once migration `20260901093000` lands,
 * `verdicts_a_measured_verdict_cites_evidence` refuses to even store a PASS
 * with an empty `evidence` array — so a real, honest, passing mission could
 * not be recorded as PASS at all.
 *
 * This suite proves three things about the fix in `../lib/ledger.js`:
 *   1. `results` that the runtime actually produced reach the cloud payload
 *      intact (id/status/judged/detail all present and correct).
 *   2. A verdict with NO `results` does not gain a manufactured one — no
 *      `results` key appears at all, not even `[]`.
 *   3. The privacy and size bounds hold: `output` (raw command stdout, the one
 *      field in this shape that can carry file content) never crosses; an
 *      oversized `detail` is capped; and an oversized results array is capped
 *      rather than becoming an unbounded upload.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

import { mapEventToStep, evidenceResults } from "../lib/ledger.js";

const verdict = (over = {}) => ({
  type: "VerificationVerdict",
  data: { verifier: "independent-verifier", ...over },
});

describe("results travel from a VerificationVerdict event to the cloud payload", () => {
  test("a PASS with real per-predicate results carries them through, intact", () => {
    const results = [
      { id: "done-when", status: "PASS", judged: "deterministic", detail: "npm test" },
      { id: "no_changes_under", status: "PASS", judged: "deterministic", detail: "unchanged: vendor/" },
    ];
    const s = mapEventToStep(verdict({ passed: true, verdict: "PASS", results }));
    assert.deepEqual(s.payload.results, [
      { id: "done-when", status: "PASS", judged: "deterministic", detail: "npm test" },
      { id: "no_changes_under", status: "PASS", judged: "deterministic", detail: "unchanged: vendor/" },
    ]);
  });

  test("an INCONCLUSIVE with one honest entry still carries it", () => {
    const results = [
      { id: "independence", status: "INCONCLUSIVE", judged: "deterministic", detail: "verifier is the executor" },
    ];
    const s = mapEventToStep(verdict({ passed: false, verdict: "INCONCLUSIVE", results }));
    assert.equal(s.payload.results.length, 1);
    assert.equal(s.payload.results[0].id, "independence");
    assert.equal(s.payload.results[0].status, "INCONCLUSIVE");
  });
});

describe("no results in means no manufactured results out", () => {
  test("a verdict with no `results` field gets no `results` key at all", () => {
    const s = mapEventToStep(verdict({ passed: true, verdict: "PASS" }));
    assert.equal("results" in s.payload, false, "a verdict that carried no evidence must not gain a fabricated one");
  });

  test("a verdict with an empty `results` array also gets no `results` key", () => {
    const s = mapEventToStep(verdict({ passed: true, verdict: "PASS", results: [] }));
    assert.equal("results" in s.payload, false);
  });

  test("evidenceResults() itself refuses to manufacture anything from nothing", () => {
    assert.equal(evidenceResults(undefined), undefined);
    assert.equal(evidenceResults(null), undefined);
    assert.equal(evidenceResults([]), undefined);
    assert.equal(evidenceResults("not an array"), undefined);
  });

  test("an entry naming neither id nor status cites nothing and is dropped", () => {
    const s = mapEventToStep(verdict({
      passed: true,
      verdict: "PASS",
      results: [{ detail: "ran something", output: "some output" }],
    }));
    assert.equal("results" in s.payload, false, "an unnamed, unruled entry is not a citation");
  });
});

describe("privacy: derived data goes up, raw command output does not", () => {
  test("`output` — the raw stdout/stderr tail — never crosses, even when the runtime sent it", () => {
    const results = [
      {
        id: "done-when",
        status: "FAIL",
        judged: "deterministic",
        detail: "npm test — 2 failing",
        output: "AssertionError: expected 'const SECRET = \"abc123\"' to equal ...",
      },
    ];
    const s = mapEventToStep(verdict({ passed: false, verdict: "FAIL", results }));
    assert.equal(s.payload.results.length, 1);
    assert.equal("output" in s.payload.results[0], false, "raw command output must not reach the cloud payload");
    assert.equal(s.payload.results[0].detail, "npm test — 2 failing");
  });

  test("no field this runtime did not produce is invented (no exit_code fabricated)", () => {
    const results = [{ id: "done-when", status: "PASS", judged: "deterministic", detail: "npm test" }];
    const s = mapEventToStep(verdict({ passed: true, verdict: "PASS", results }));
    assert.equal("exit_code" in s.payload.results[0], false);
  });
});

describe("bounds: an unbounded contract must not become an unbounded upload", () => {
  test("an oversized `detail` is capped, not sent whole", () => {
    const huge = "x".repeat(10_000);
    const s = mapEventToStep(verdict({
      passed: true,
      verdict: "PASS",
      results: [{ id: "done-when", status: "PASS", judged: "deterministic", detail: huge }],
    }));
    assert.ok(s.payload.results[0].detail.length < huge.length, "an oversized detail must be truncated before upload");
  });

  test("a results array far larger than any real contract is capped, not passed through whole", () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({
      id: `check-${i}`,
      status: "PASS",
      judged: "deterministic",
      detail: "ok",
    }));
    const s = mapEventToStep(verdict({ passed: true, verdict: "PASS", results: many }));
    assert.ok(s.payload.results.length < many.length, "the array itself must be bounded, independent of per-field caps");
  });
});
