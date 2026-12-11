/**
 * THE FOUR ACCEPTANCE TESTS FOR THE 2026-08-31 VERDICT VOCABULARY CHANGE.
 *
 * Before this wave, `_shared/verdict-write.ts` knew two words. A local
 * verifier that honestly reported INCONCLUSIVE was silently SKIPPED by
 * `independentVerdictsFromSteps`, and the control plane answered 409
 * "no independent VerificationVerdict in storage" for a mission whose
 * verifier had run, reported, and stored its answer — an honest "I could not
 * measure this" reported as "no verifier ran at all". That is fixed now, and
 * these four are the acceptance tests for it, named individually so a
 * regression in any one says exactly which promise broke:
 *
 *   1. an honest INCONCLUSIVE step produces a STORED row, not the
 *      no_independent_evidence refusal.
 *   2. an unbound head demotes a reported PASS to INCONCLUSIVE, never FAIL;
 *      a reported FAIL under the same unbound head STAYS FAIL — softening a
 *      measured negative for a chain the worker declined to sign would hand
 *      every worker an escape hatch it can reach by not signing.
 *   3. a word outside the closed four (PASS/FAIL/INCONCLUSIVE/ABANDONED) is
 *      still not evidence, exactly as it was when only two words existed.
 *      UNVERIFIED in particular must still be un-writable: it is derived from
 *      the ABSENCE of a row, never from a stored word.
 *   4. a STORED INCONCLUSIVE (or ABANDONED) row does not render as FAIL
 *      through either downstream reader — `_shared/verdict-evidence.ts`
 *      (the mission detail page) or `_shared/os-brief-edge.ts` (the Brief's
 *      mission cards) — which is the same over-claim as PASS, pointed the
 *      other way, one layer further from the writer.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const vw = await import(pathToFileURL(join(ROOT, "functions/_shared/verdict-write.ts")).href);
const ve = await import(pathToFileURL(join(ROOT, "functions/_shared/verdict-evidence.ts")).href);
const brief = await import(pathToFileURL(join(ROOT, "functions/_shared/os-brief-edge.ts")).href);

function attestedHead(over = {}) {
  return {
    schema: "stwin.ledger.head.v1",
    hash: "3f".repeat(32),
    seq: 4,
    chain_length: 4,
    chain_ok: true,
    keyed: true,
    head_hmac: "ab".repeat(32), // unverifiable filler — the cloud holds no key
    ...over,
  };
}

function verifyStep({ verdict, passed, verifier = "fn://verify", results } = {}) {
  return {
    seq: 2,
    kind: "verify",
    payload: {
      stwin_type: "VerificationVerdict",
      verdict,
      ...(passed === undefined ? {} : { passed }),
      ...(verifier === null ? {} : { verifier }),
      ...(results === undefined ? {} : { results }),
    },
  };
}

describe("1. an honest INCONCLUSIVE step is stored, not refused as no evidence", () => {
  it("decideVerdictRow: ok:true, verdict INCONCLUSIVE — not the 409 no_independent_evidence shape", () => {
    const out = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: attestedHead(),
      steps: [verifyStep({ verdict: "INCONCLUSIVE" })],
    });
    assert.equal(out.ok, true, "an honest INCONCLUSIVE must not be refused as no_independent_evidence");
    assert.equal(out.verdictColumns.verdict, "INCONCLUSIVE");
    assert.equal(out.row.passed, false);
  });

  it("independentVerdictsFromSteps counts it — the exact regression the module header names", () => {
    const only = vw.independentVerdictsFromSteps([verifyStep({ verdict: "INCONCLUSIVE" })]);
    assert.equal(only.length, 1, "a local verifier's honest INCONCLUSIVE must not be skipped");
    assert.equal(only[0].verdict, "INCONCLUSIVE");
    assert.equal(only[0].passed, false);
  });

  it("INCONCLUSIVE may cite nothing — not being able to measure is exactly the case with no evidence", () => {
    const out = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: attestedHead(),
      steps: [verifyStep({ verdict: "INCONCLUSIVE", results: [] })],
    });
    assert.equal(out.ok, true);
    assert.equal(out.verdictColumns.verdict, "INCONCLUSIVE");
  });
});

describe("2. unbound head: reported PASS demotes to INCONCLUSIVE, reported FAIL stays FAIL", () => {
  const unboundHead = { schema: "stwin.ledger.head.v1", keyed: false };
  const cited = [{ id: "predicate:grep_count", status: "PASS", judged: "deterministic" }];

  it("reported PASS + unbound head -> INCONCLUSIVE (not FAIL, not PASS)", () => {
    const out = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: unboundHead,
      steps: [verifyStep({ verdict: "PASS", passed: true, results: cited })],
    });
    assert.equal(out.ok, true);
    assert.equal(out.verdictColumns.verdict, "INCONCLUSIVE");
    assert.equal(out.row.passed, false);
    assert.equal(out.row.unbound, true);
  });

  it("reported FAIL + unbound head -> stays FAIL — declining to sign is not an escape hatch", () => {
    const out = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: unboundHead,
      steps: [verifyStep({
        verdict: "FAIL",
        passed: false,
        results: [{ id: "predicate:grep_count", status: "FAIL", judged: "deterministic" }],
      })],
    });
    assert.equal(out.ok, true);
    assert.equal(out.verdictColumns.verdict, "FAIL", "an unbound FAIL must not be softened to INCONCLUSIVE");
    assert.equal(out.row.passed, false);
    assert.equal(out.row.unbound, true);
  });
});

describe("3. a word outside the closed four is still not evidence", () => {
  // Deliberately NOT "pass"/"Fail" — the reader uppercases before comparing,
  // so those two normalize to real words. "unverified" is chosen on purpose:
  // UNVERIFIED must never be spellable by a stored word (it is derived from
  // absence), so this doubles as that guarantee at the write boundary.
  for (const bogus of ["Blocked", "skipped", "maybe", "Cancelled", "unverified"]) {
    it(`"${bogus}" is skipped exactly like UNKNOWN`, () => {
      const only = vw.independentVerdictsFromSteps([verifyStep({ verdict: bogus })]);
      assert.equal(only.length, 0, `"${bogus}" must not count as evidence`);

      const out = vw.decideVerdictRow({
        workspaceId: "ws-1",
        missionId: "m1",
        attempt: 1,
        head: attestedHead(),
        steps: [verifyStep({ verdict: bogus })],
      });
      assert.equal(out.ok, false);
      assert.equal(out.reason, "no_independent_evidence");
    });
  }
});

describe("4. a stored INCONCLUSIVE row does not render as FAIL, on either reader", () => {
  // The exact row shape `decideVerdictRow` writes both for an uncited PASS and
  // for a genuinely reported INCONCLUSIVE: `verdict: "INCONCLUSIVE"`,
  // `passed: false` (passed is always `verdict === "PASS"` by construction).
  const inconclusiveRow = {
    workspace_id: "ws-1", mission_id: "m1", attempt: 1,
    verdict: "INCONCLUSIVE", passed: false, unbound: false, ledger_unbound: false,
    binding: "3f".repeat(32), head_authenticated: false,
  };

  it("_shared/verdict-evidence.ts: missionVerdictState reads INCONCLUSIVE, never FAIL", () => {
    const state = ve.missionVerdictState({ status: "completed" }, inconclusiveRow);
    assert.equal(state.state, "INCONCLUSIVE");
    assert.notEqual(state.state, "FAIL");
    assert.equal(state.state_reason, "verdict_inconclusive");
    assert.equal(state.verdict_present, true);
  });

  it("_shared/os-brief-edge.ts: gradeMission labels it UNVERIFIED, never FAIL", () => {
    const grade = brief.gradeMission({ id: "m1", status: "completed" }, inconclusiveRow);
    assert.notEqual(grade.verdict_label, "FAIL");
    assert.equal(grade.verdict_label, brief.UNVERIFIED);
    assert.equal(grade.verified, false);
  });

  it("the same holds for a stored ABANDONED row on both readers", () => {
    const abandonedRow = { ...inconclusiveRow, verdict: "ABANDONED" };

    const state = ve.missionVerdictState({ status: "completed" }, abandonedRow);
    assert.equal(state.state, "INCONCLUSIVE");
    assert.notEqual(state.state, "FAIL");
    assert.equal(state.state_reason, "verdict_abandoned");

    const grade = brief.gradeMission({ id: "m1", status: "completed" }, abandonedRow);
    assert.notEqual(grade.verdict_label, "FAIL");
    assert.equal(grade.verdict_label, brief.UNVERIFIED);
  });

  it("rows written before the `verdict` column existed are untouched (no word -> old derivation)", () => {
    const legacyFail = {
      workspace_id: "ws-1", mission_id: "m1", attempt: 1,
      passed: false, unbound: false, ledger_unbound: false,
      binding: "3f".repeat(32), head_authenticated: false,
      // no `verdict` key at all — every row on the live plane before this wave
    };
    assert.equal(ve.missionVerdictState({ status: "completed" }, legacyFail).state, "FAIL");
    assert.equal(brief.gradeMission({ id: "m1", status: "completed" }, legacyFail).verdict_label, "FAIL");
  });
});
