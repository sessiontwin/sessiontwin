/**
 * Independent Verdict writer — decision isolation (not the worker close).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const vw = await import(
  pathToFileURL(join(ROOT, "functions/_shared/verdict-write.ts")).href
);
const brief = await import(
  pathToFileURL(join(ROOT, "functions/_shared/os-brief-edge.ts")).href
);

/**
 * NOT a signed head — an *attested* one. `head_hmac` here is filler, exactly
 * as it is in production: the cloud holds no key and never recomputes the mac
 * (verify-gate.ts). Naming it `signedHead` is what let this suite read as
 * proof of authentication when it only ever proved shape validation.
 */
function attestedHead(over = {}) {
  return {
    schema: "stwin.ledger.head.v1",
    hash: "3f".repeat(32),
    seq: 4,
    chain_length: 4,
    chain_ok: true,
    keyed: true,
    head_hmac: "ab".repeat(32), // unverifiable filler — see doc above
    ...over,
  };
}

/**
 * `results` defaults to one cited predicate — the shape a real client sends
 * (`{id, status, judged, detail}`, `evidenceFromVerdictStep`) — so a fixture
 * built with this helper is, by default, what an honest measured run actually
 * looks like on the wire, and a PASS/FAIL it produces is not the uncited PASS
 * `verdicts_a_measured_verdict_cites_evidence` (migration 20260901093000)
 * refuses. Pass `results: []` explicitly to build the uncited case on purpose.
 */
function verifyStep({
  passed = true,
  seq = 2,
  verdict,
  verifier = "fn://verify",
  results = [{ id: "predicate:grep_count", status: passed ? "PASS" : "FAIL", judged: "deterministic" }],
} = {}) {
  return {
    seq,
    kind: passed ? "verify" : "refuse",
    payload: {
      stwin_type: "VerificationVerdict",
      passed,
      verdict: verdict || (passed ? "PASS" : "FAIL"),
      ...(verifier === null ? {} : { verifier }),
      results,
    },
  };
}

describe("decideVerdictRow", () => {
  it("writes PASS only from a bound head plus VerificationVerdict", () => {
    const out = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: attestedHead(),
      steps: [verifyStep({ passed: true })],
      bodyPassed: false,
    });
    assert.equal(out.ok, true);
    assert.equal(out.row.passed, true);
    assert.equal(out.row.unbound, false);
    assert.equal(out.row.workspace_id, "ws-1");
    assert.equal(out.row.binding, "3f".repeat(32));
  });

  it("ignores body.passed and worker MissionCompleted", () => {
    const completed = {
      seq: 3,
      kind: "verify",
      payload: { stwin_type: "MissionCompleted" },
    };
    const none = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: attestedHead(),
      steps: [completed],
      bodyPassed: true,
    });
    assert.equal(none.ok, false);
    assert.equal(none.reason, "no_independent_evidence");
  });

  it("unbound head cannot PASS even when VerificationVerdict passed", () => {
    const out = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: { schema: "stwin.ledger.head.v1", keyed: false },
      steps: [verifyStep({ passed: true })],
      bodyPassed: true,
    });
    assert.equal(out.ok, true);
    assert.equal(out.row.passed, false);
    assert.equal(out.row.unbound, true);
    assert.equal(out.row.binding, "unbound");
    const grade = brief.gradeMission(
      { id: "m1", status: "completed" },
      out.row,
    );
    assert.notEqual(grade.verdict_label, "PASS");
  });

  it("missing independent evidence is not an insert", () => {
    const out = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: attestedHead(),
      steps: [],
    });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "no_independent_evidence");
  });

  it("missing table detector fail-closes", () => {
    assert.equal(vw.isMissingVerdictsRelation({ code: "PGRST205" }), true);
    assert.equal(vw.isMissingVerdictsRelation({
      message: "Could not find the table 'public.verdicts' in the schema cache",
    }), true);
    assert.equal(vw.isMissingVerdictsRelation({ message: "ok" }), false);
  });

  it("unique mission+attempt conflict is detected", () => {
    assert.equal(vw.isVerdictUniqueConflict({ code: "23505" }), true);
    assert.equal(vw.isVerdictUniqueConflict({
      message: "duplicate key value violates unique constraint \"verdicts_mission_attempt_uidx\"",
    }), true);
    assert.equal(vw.isVerdictUniqueConflict({ message: "ok" }), false);
  });

  it("worker note stuffed with VerificationVerdict is not evidence", () => {
    const planted = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: attestedHead(),
      steps: [{
        seq: 2,
        kind: "note",
        payload: { stwin_type: "VerificationVerdict", passed: true, verdict: "PASS" },
      }],
    });
    assert.equal(planted.ok, false);
    assert.equal(planted.reason, "no_independent_evidence");
  });

  it("UNKNOWN or missing verdict is not PASS", () => {
    const unknown = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: attestedHead(),
      // verifier present throughout, so this proves UNKNOWN is refused on its
      // own merits — not merely because the verifier gate fired first.
      steps: [{
        seq: 2,
        kind: "verify",
        payload: { stwin_type: "VerificationVerdict", verdict: "UNKNOWN", verifier: "fn://verify" },
      }],
    });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.reason, "no_independent_evidence");

    const missing = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: attestedHead(),
      steps: [{
        seq: 2,
        kind: "verify",
        payload: { stwin_type: "VerificationVerdict", verifier: "fn://verify" },
      }],
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, "no_independent_evidence");

    const only = vw.independentVerdictsFromSteps([
      {
        seq: 1,
        kind: "verify",
        payload: { stwin_type: "VerificationVerdict", verdict: "UNKNOWN", verifier: "fn://verify" },
      },
      {
        seq: 2,
        kind: "verify",
        payload: {
          stwin_type: "VerificationVerdict",
          passed: true,
          verdict: "PASS",
          verifier: "fn://verify",
        },
      },
    ]);
    assert.equal(only.length, 1);
    assert.equal(only[0].passed, true);
  });

  it("reads stored head from ledger_head steps", () => {
    const head = attestedHead();
    const stored = vw.storedHeadFromSteps([
      { seq: 1, kind: "ledger_head", payload: { local_head: head } },
    ]);
    assert.equal(stored.hash, head.hash);
  });
});

/**
 * 2026-08-16 audit. Every case below MINTED A PASS before the fix, using only
 * data a machine credential can POST to functions/report. No key required.
 */
describe("a machine cannot mint its own PASS", () => {
  it("a verify step naming no verifier is not independent evidence", () => {
    // The gate was `if (verifier && verifier !== VERIFIER) continue` — an
    // absent verifier skipped the check entirely.
    const forged = vw.decideVerdictRow({
      workspaceId: "ws-victim",
      missionId: "m1",
      attempt: 1,
      head: attestedHead(),
      steps: [verifyStep({ passed: true, verifier: null })],
    });
    assert.equal(forged.ok, false);
    assert.equal(forged.reason, "no_independent_evidence");
  });

  it("a verify step naming someone else's verifier is not evidence", () => {
    const forged = vw.decideVerdictRow({
      workspaceId: "ws-victim",
      missionId: "m1",
      attempt: 1,
      head: attestedHead(),
      steps: [verifyStep({ passed: true, verifier: "cli://claude-code" })],
    });
    assert.equal(forged.ok, false);
    assert.equal(forged.reason, "no_independent_evidence");
  });

  it("the full forged payload from the audit is refused", () => {
    // Verbatim shape of the proof-of-concept: caller-chosen kind, caller-chosen
    // head, no verifier. Previously returned passed:true, unbound:false.
    const forgedHead = {
      keyed: true,
      head_hmac: "f".repeat(64),
      hash: "a".repeat(64),
      seq: 1,
      chain_length: 1,
      chain_ok: true,
    };
    const forged = vw.decideVerdictRow({
      workspaceId: "ws-victim",
      missionId: "m1",
      attempt: 1,
      head: forgedHead,
      steps: [{
        seq: 1,
        kind: "verify",
        payload: {
          stwin_type: "VerificationVerdict",
          verdict: "PASS",
          local_head: forgedHead,
        },
      }],
    });
    assert.equal(forged.ok, false, "a hand-built step must never become a Verdict");
    assert.equal(forged.reason, "no_independent_evidence");
  });

  it("a real Verdict still records that its head was never authenticated", () => {
    const out = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: attestedHead(),
      steps: [verifyStep({ passed: true })],
    });
    assert.equal(out.ok, true);
    assert.equal(out.row.passed, true);
    // The cloud holds no head key. Until it does, this stays false and no
    // surface may render a Verdict as cryptographic proof.
    assert.equal(out.row.head_authenticated, false);
  });
});

describe("report stores kind from a closed vocabulary", () => {
  it("an unknown kind cannot be self-assigned", async () => {
    const sk = await import(
      pathToFileURL(join(ROOT, "functions/_shared/step-kind.ts")).href
    );
    assert.equal(sk.coerceStepKind("verify"), "verify");
    assert.equal(sk.coerceStepKind("note"), "note");
    // Anything outside the vocabulary degrades to the least-privileged class.
    assert.equal(sk.coerceStepKind("VERIFY"), "note");
    assert.equal(sk.coerceStepKind("verify "), "verify");
    assert.equal(sk.coerceStepKind("audit"), "note");
    assert.equal(sk.coerceStepKind(""), "note");
    assert.equal(sk.coerceStepKind(undefined), "note");
    assert.equal(sk.coerceStepKind({}), "note");
  });

  it("report writes kind through the vocabulary, never raw", () => {
    const reportSrc = read("functions/report/index.ts");
    assert.match(reportSrc, /coerceStepKind\(item\.kind\)/);
    assert.doesNotMatch(reportSrc, /String\(item\.kind \|\| "note"\)/);
  });
});

describe("verify isolate vs report close", () => {
  it("verify function writes verdicts; report close does not", () => {
    const verifySrc = read("functions/verify/index.ts");
    const reportSrc = read("functions/report/index.ts");
    assert.match(verifySrc, /from\("verdicts"\)/);
    assert.match(verifySrc, /decideVerdictRow/);
    assert.match(verifySrc, /requireMachineCredential/);
    assert.match(verifySrc, /body\.passed/);
    assert.match(verifySrc, /verdicts_table_missing/);
    assert.doesNotMatch(reportSrc, /from\("verdicts"\)/);
    assert.match(reportSrc, /verified: false/);
  });

  it("gradeMission still refuses unbound PASS", () => {
    const grade = brief.gradeMission(
      { id: "m1", status: "completed" },
      { passed: true, unbound: true, binding: "unbound" },
    );
    /* The assertion this test is named for, untouched. */
    assert.notEqual(grade.verdict_label, "PASS");
    assert.equal(grade.verified, false);
    /* Restated: this read `verdict_source: null`, the shape of no verdict at
     * all. An unbound verdict is a verifier that RAN with no chain behind it —
     * naming its source is what keeps it visible in the Brief instead of
     * dropping out of a list filtered on `verdict_source === "verdict"`. See
     * test/an-unbound-verdict-is-not-a-failed-mission.test.js. */
    assert.equal(grade.verdict_source, "verdict");
    assert.equal(grade.unbound, true);
  });
});

describe("the verifier name the local runtime ACTUALLY writes is accepted (measured live 2026-08-21)", () => {
  /* Mission a9efbaae — the first real end-to-end run — was refused HTTP 409
   * "no independent evidence" because this module demanded the cloud's own
   * name (`fn://verify`) while every real stwin ledger writes
   * `independent-verifier` (stwin/src/supervise.js). The gate admitted only a
   * forgeable name and rejected the honest one. These pin the fix in both
   * directions: the real name counts, unknown names still fail closed. */
  const realStep = (verifier) => ({
    kind: "verify",
    seq: 7,
    payload: {
      stwin_type: "VerificationVerdict",
      verdict: "PASS",
      passed: true,
      verifier,
    },
  });

  it("a VerificationVerdict naming `independent-verifier` — the real ledger shape — IS evidence", () => {
    const got = vw.independentVerdictsFromSteps([realStep("independent-verifier")]);
    assert.equal(got.length, 1, "the honest local verifier name must count");
    assert.equal(got[0].passed, true);
  });

  it("`fn://verify` stays accepted", () => {
    assert.equal(vw.independentVerdictsFromSteps([realStep("fn://verify")]).length, 1);
  });

  it("an unknown verifier name still fails closed", () => {
    assert.equal(vw.independentVerdictsFromSteps([realStep("worker://self")]).length, 0);
    assert.equal(vw.independentVerdictsFromSteps([realStep("")]).length, 0);
  });
});

describe("a refusal must not misdescribe the evidence it did not count", () => {
  /* A client that sends a FAILED verdict under a kind other than `verify` has
   * its `stwin_type` rewritten to "WorkerClaimedVerdict" by report/index.ts —
   * deliberately, so a worker cannot mint evidence out of a note — and the step
   * is then skipped by `independentVerdictsFromSteps`. Until this, the refusal
   * said "no independent VerificationVerdict in storage", which in that case is
   * FALSE: it was in storage, and this function could not count it.
   *
   * The gate is unchanged. A relabelled step is still not evidence; it is only
   * described accurately now. `morning` no longer produces this shape (its
   * ledger maps every VerificationVerdict to kind=verify), but a client already
   * in the wild does. */
  const relabelled = {
    id: "s1",
    seq: 3,
    kind: "refuse",
    title: "Local verification failed",
    payload: { stwin_type: "WorkerClaimedVerdict", verifier: "independent-verifier", verdict: "FAIL" },
  };

  it("names the relabelled steps instead of claiming there were none", () => {
    const d = vw.decideVerdictRow({ workspaceId: "w1", missionId: "m1", attempt: 1, head: null, steps: [relabelled] });
    assert.equal(d.ok, false);
    assert.equal(d.reason, "verdict_relabelled_as_worker_claim");
    assert.equal(d.relabelled_steps, 1);
    assert.match(d.error, /kind other than/);
  });

  it("and still refuses — a relabelled step is not evidence", () => {
    const d = vw.decideVerdictRow({ workspaceId: "w1", missionId: "m1", attempt: 1, head: null, steps: [relabelled] });
    assert.equal(d.ok, false, "a worker claim became a Verdict");
  });

  it("with nothing verdict-shaped at all, the original wording stands", () => {
    const d = vw.decideVerdictRow({
      workspaceId: "w1",
      missionId: "m1",
      attempt: 1,
      head: null,
      steps: [{ id: "s1", seq: 1, kind: "note", title: "hello", payload: {} }],
    });
    assert.equal(d.reason, "no_independent_evidence");
    assert.equal(d.relabelled_steps, undefined);
    assert.match(d.error, /worker completed is not a Verdict/);
  });
});

/**
 * 2026-08-31 (third) audit — the three doors edge-hand's fix closed in
 * `observation()`/`readEvidenceFromVerdictStep`. Each of these three payloads
 * MINTED A PASS THAT EXAMINED NOTHING on the pre-fix module: `evidence` ended
 * up non-empty (`{"id":"x"}`, `{"status":"PASS"}`, `{"status":"SORT OF"}`) and
 * `jsonb_array_length(evidence) >= 1` in migration 20260901093000 waved every
 * one of them through. Run against the REAL `decideVerdictRow` — not a
 * reimplementation of the gate — because the reimplementation is exactly the
 * thing that could quietly drift from what ships.
 *
 * `verifier: "independent-verifier"` throughout, not `"stwin-verify"` (the
 * string the original audit report actually used): `"stwin-verify"` is absent
 * from `ACCEPTED_INDEPENDENT_VERIFIERS` and is refused one gate earlier, by
 * `independentVerdictsFromSteps`, which would test the wrong gate and read
 * green for the wrong reason.
 */
describe("a PASS that cites nothing it examined cannot be minted (2026-08-31 third audit)", () => {
  const base = {
    workspaceId: "ws-victim",
    missionId: "m1",
    attempt: 1,
    head: attestedHead(),
  };

  it("a bare `command` entry, appended below the old drop rule, is not a citation", () => {
    // Verbatim payload from the audit report (with the verifier corrected —
    // see the module comment above the fix, verdict-write.ts:200-220).
    const step = {
      seq: 1,
      kind: "verify",
      payload: {
        stwin_type: "VerificationVerdict",
        verifier: "independent-verifier",
        verdict: "PASS",
        passed: true,
        command: "x",
      },
    };
    const out = vw.decideVerdictRow({ ...base, steps: [step] });
    assert.equal(out.ok, true);
    assert.equal(out.verdictColumns.verdict, "INCONCLUSIVE",
      "a command name with no ruling on it must not survive as a citation");
    assert.equal(out.verdictColumns.evidence.length, 0);
    assert.equal(out.row.passed, false,
      "a PASS that examined nothing was written — the exact defeat this test guards");
  });

  it("`results:[{ok:true}]` names no check and is not a citation", () => {
    const step = {
      seq: 1,
      kind: "verify",
      payload: {
        stwin_type: "VerificationVerdict",
        verifier: "independent-verifier",
        verdict: "PASS",
        passed: true,
        results: [{ ok: true }],
      },
    };
    const out = vw.decideVerdictRow({ ...base, steps: [step] });
    assert.equal(out.ok, true);
    assert.equal(out.verdictColumns.verdict, "INCONCLUSIVE");
    assert.equal(out.verdictColumns.evidence.length, 0);
    assert.equal(out.row.passed, false);
  });

  it("`results:[{status:\"sort of\"}]` is not one of the closed four and is not a citation", () => {
    const step = {
      seq: 1,
      kind: "verify",
      payload: {
        stwin_type: "VerificationVerdict",
        verifier: "independent-verifier",
        verdict: "PASS",
        passed: true,
        results: [{ status: "sort of" }],
      },
    };
    const out = vw.decideVerdictRow({ ...base, steps: [step] });
    assert.equal(out.ok, true);
    assert.equal(out.verdictColumns.verdict, "INCONCLUSIVE",
      "\"SORT OF\" was uppercased and capped at 40 chars and stored as a citation before the fix");
    assert.equal(out.verdictColumns.evidence.length, 0);
    assert.equal(out.row.passed, false);
  });

  it("the honest wire shape — a named check ruled with a real word — still records PASS", () => {
    // A guard that refuses everything is not a guard: pin the direction that
    // matters most.
    const step = {
      seq: 1,
      kind: "verify",
      payload: {
        stwin_type: "VerificationVerdict",
        verifier: "independent-verifier",
        verdict: "PASS",
        passed: true,
        results: [{
          id: "predicate:grep_count",
          status: "PASS",
          judged: "deterministic",
          detail: "0 matches",
        }],
      },
    };
    const out = vw.decideVerdictRow({ ...base, steps: [step] });
    assert.equal(out.ok, true);
    assert.equal(out.verdictColumns.verdict, "PASS");
    assert.equal(out.row.passed, true);
    assert.equal(out.verdictColumns.evidence.length, 1);
    assert.equal(out.verdictColumns.evidence[0].id, "predicate:grep_count");
    assert.equal(out.verdictColumns.evidence[0].status, "PASS");
  });
});
