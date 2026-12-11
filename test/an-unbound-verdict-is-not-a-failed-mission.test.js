/**
 * "COULD NOT BIND THE EVIDENCE" AND "THE WORK FAILED" ARE NOT THE SAME SENTENCE.
 *
 * `decideVerdictRow` is careful about this and says so in its own docstring: it
 * writes `passed`, `unbound`, `ledger_unbound`, `binding` and
 * `head_authenticated` as separate fields precisely so no surface can present a
 * recorded claim as a proven one. Its rule is
 *
 *     passed = independentPassed && !unbound
 *
 * so a mission whose LOCAL VERIFIER PASSED, closed without a signed ledger
 * head, is stored as `{ passed: false, unbound: true }`. That row is correct.
 * Nothing is verified — the cloud holds no key for that machine's head, so
 * neither its pass nor its fail can be bound to a chain.
 *
 * `gradeMission` then read only the first of those fields. `passed === false`
 * was the very first branch, above the `unbound` it had already computed, so
 * the Brief and every mission card printed
 *
 *     FAIL
 *
 * — the same word they print for work that ran its checks and failed them. The
 * founder is told their mission failed. It did not; the chain behind it did.
 *
 * Measured, on the four rows this wire can produce:
 *
 *     verifier PASSED · signed head    → Brief PASS         chat "Verdict on Claude"
 *     verifier PASSED · no head cited  → Brief FAIL         chat "could not bind the ledger"
 *     verifier PASSED · unsigned head  → Brief FAIL         chat "could not bind the ledger"
 *     verifier FAILED · signed head    → Brief FAIL         chat "Verdict did not pass"
 *
 * The employee chat, reading the SAME row through `formatMissionReport`, has
 * always got this right — it asks about `unbound` before it asks about
 * `passed`. Two surfaces, one row, and only one of them was wrong.
 *
 * WHY UNVERIFIED IS THE HONEST WORD FOR BOTH UNBOUND CASES: past the binding
 * failure the row cannot tell us which one happened. `decideVerdictRow`
 * collapses "verifier said FAIL" and "verifier said PASS but nothing binds it"
 * into the same `passed: false`. FAIL would be a claim about work we cannot
 * show anything about — the same over-claim as PASS, pointed the other way.
 *
 * NOT WEAKENED, and checked: the plan pointer advances only on `=== "PASS"`
 * (objective-presentation.js), so nothing that was blocked becomes unblocked.
 * `verified` stays false. And the row stays visible in the Daily Brief rather
 * than dropping out of it — trading a lie for a silence is not a fix.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { formatMissionReport } from "../src/lib/employee-work-order.js";
import { overnightItemsFromMissionCards } from "../src/lib/brief-overnight.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const edge = await load("supabase/functions/_shared/os-brief-edge.ts");
const vw = await load("supabase/functions/_shared/verdict-write.ts");

const MISSION = Object.freeze({ id: "m1", goal: "Close the runCommand budget", status: "completed" });

/**
 * The wire's honest shape, `{id, status, judged, detail}` per predicate
 * (`stwin/src/verify.js:1290`, `verdictEvent()` at `:966`), not the fixture's
 * old choice of sending none. A verdict step with no `results` is an uncited
 * PASS/FAIL under `verdicts_a_measured_verdict_cites_evidence`
 * (migration 20260901093000) and `decideVerdictRow` correctly records that as
 * INCONCLUSIVE — so a fixture with no citation could never observe a real
 * PASS or FAIL at all, only the INCONCLUSIVE every uncited verdict collapses
 * to. One entry, ruling the same way the step's own word rules, is enough to
 * make the row a measurement instead of a claim about nothing.
 */
const verdictStep = (verdict) => ({
  id: "s1",
  seq: 9,
  kind: "verify",
  title: "Verified",
  payload: {
    stwin_type: "VerificationVerdict",
    verifier: "independent-verifier",
    verdict,
    results: [
      { id: "runCommand-budget", status: verdict, judged: "deterministic", detail: `${verdict} on the runCommand budget` },
    ],
  },
});

const SIGNED_HEAD = Object.freeze({
  keyed: true,
  head_hmac: "a".repeat(32),
  hash: "b".repeat(64),
  seq: 9,
  chain_length: 9,
  chain_ok: true,
});

/**
 * The row the wire actually writes, not one written by hand for the test.
 *
 * `decideVerdictRow` returns `row` (the pre-2026-08-31 columns: `passed`,
 * `unbound`, `ledger_unbound`, `binding`, `head_authenticated`) and
 * `verdictColumns` (`verdict`, `evidence`, `confidence`, `reason`) as two
 * separate objects — the type's own comment says a reader reconstructing a
 * verdict row must merge both, because `row` alone is "exactly the
 * conflation the word was added to end." A reader that took `.row` alone
 * would still see `passed`/`unbound` but never the word itself, so
 * `verdictWord()` in `os-brief-edge.ts` would read `undefined` forever
 * regardless of what the verifier actually reported.
 */
function rowFor(verdict, head) {
  const d = vw.decideVerdictRow({
    workspaceId: "w1",
    missionId: MISSION.id,
    attempt: 1,
    head,
    steps: [verdictStep(verdict)],
  });
  assert.equal(d.ok, true, `HARNESS: the verdict writer refused this input (${d.reason})`);
  return { ...d.row, ...d.verdictColumns };
}

describe("PREMISE — the writer stores the two facts separately", () => {
  it("a local PASS with no chain behind it is passed:false AND unbound:true", () => {
    const row = rowFor("PASS", null);
    assert.equal(row.passed, false);
    assert.equal(row.unbound, true);
    assert.equal(row.binding, "unbound");
    assert.equal(row.head_authenticated, false);
  });

  it("a local FAIL with a signed chain is passed:false and NOT unbound", () => {
    const row = rowFor("FAIL", SIGNED_HEAD);
    assert.equal(row.passed, false);
    assert.equal(row.unbound, false);
  });

  it("the employee chat has always read the pair in the right order", () => {
    const unbound = formatMissionReport({ mission: MISSION, verdict: rowFor("PASS", null) });
    assert.match(unbound.text, /could not bind the ledger/i);
    assert.doesNotMatch(unbound.text, /did not pass/i);
  });
});

describe("an unbound verdict is not reported as a failed mission", () => {
  for (const [name, head] of [["no head cited", null], ["unsigned head", { ...SIGNED_HEAD, keyed: false, head_hmac: "" }]]) {
    it(`THE DEFECT (${name}): the Brief does not print FAIL`, () => {
      const grade = edge.gradeMission(MISSION, rowFor("PASS", head));
      assert.notEqual(
        grade.verdict_label,
        "FAIL",
        "the Brief told them the work failed; the ledger chain did",
      );
      assert.equal(grade.verdict_label, edge.UNVERIFIED);
      assert.equal(grade.verified, false, "unverified, and known to be — not Unknown");
      assert.equal(grade.verdict_source, "verdict", "a Verdict row IS the source; it is not silence");
      assert.equal(grade.unbound, true);
    });
  }

  it("the line says which of the two it was", () => {
    const line = edge.verifiedLine(edge.gradeMission(MISSION, rowFor("PASS", null)));
    assert.ok(line, "an unbound verdict printed no line at all — a lie traded for a silence");
    assert.match(line, /UNVERIFIED/);
    assert.notEqual(line, "FAIL");
    assert.notEqual(line, "PASS");
  });

  it("and it still reaches the Daily Brief rather than vanishing from it", () => {
    const [card] = edge.buildOsBriefSnapshot({
      missions: [MISSION],
      verdicts: [{ ...rowFor("PASS", null), id: "v1" }],
    }).mission_cards;
    const [item] = overnightItemsFromMissionCards([card]);
    assert.ok(item, "the unbound mission dropped out of the overnight list");
    assert.notEqual(item.label, "PASS", "an unbound mission was labelled PASS in the Brief");
    assert.notEqual(item.label, "FAIL");
    assert.equal(item.verified, false);
    assert.equal(item.tier, "important", "it needs them, so it is not filed under handled");
  });
});

describe("the words that were already right stay right", () => {
  it("a real FAIL still reads FAIL", () => {
    const grade = edge.gradeMission(MISSION, rowFor("FAIL", SIGNED_HEAD));
    assert.equal(grade.verdict_label, "FAIL");
    assert.equal(grade.verified, false);
    assert.equal(edge.verifiedLine(grade), "FAIL");
  });

  it("a bound PASS still reads PASS", () => {
    /* Restated, not weakened (audit v2 F4, 2026-10-20): `verified: true` now
     * needs a PASS some credential other than the worker's vouches for, so the
     * control carries `attestation: "distinct_credential"`. A PASS without it
     * is worker-attested — supabase/test/a-pass-the-worker-graded-itself-is-not-verified.test.mjs. */
    const grade = edge.gradeMission(MISSION, { ...rowFor("PASS", SIGNED_HEAD), attestation: "distinct_credential" });
    assert.equal(grade.verdict_label, "PASS");
    assert.equal(grade.verified, true);
    assert.equal(edge.verifiedLine(grade), "PASS");
  });

  it("a PASS on a mission whose loop failed still reads PASS · failed", () => {
    const grade = edge.gradeMission({ ...MISSION, status: "failed" }, rowFor("PASS", SIGNED_HEAD));
    assert.equal(grade.verified, false);
    assert.equal(edge.verifiedLine(grade), "PASS · failed");
  });

  it("no verdict at all is still UNVERIFIED with no source and no line", () => {
    const grade = edge.gradeMission(MISSION, null);
    assert.equal(grade.verdict_label, edge.UNVERIFIED);
    assert.equal(grade.verdict_source, null);
    assert.equal(grade.verified, null, "nobody looked — that is Unknown, not false");
    assert.equal(edge.verifiedLine(grade), null);
  });

  it("the plan pointer is unmoved: only PASS advances it, and none of these are PASS", () => {
    for (const head of [null, SIGNED_HEAD]) {
      for (const v of ["PASS", "FAIL"]) {
        const label = edge.gradeMission(MISSION, rowFor(v, head)).verdict_label;
        if (v === "PASS" && head) assert.equal(label, "PASS");
        else assert.notEqual(label, "PASS", `${v}/${head ? "signed" : "no head"} became PASS`);
      }
    }
  });
});
