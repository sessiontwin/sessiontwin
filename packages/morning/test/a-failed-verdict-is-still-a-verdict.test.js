/**
 * A FAILED LOCAL VERIFICATION NEVER REACHED THE CLOUD AS A VERDICT.
 *
 * stwin's supervisor appends a `VerificationVerdict` for EVERY completion
 * attempt — pass or fail. `mapEventToStep` mapped it like this:
 *
 *     kind: passed ? "verify" : "refuse"
 *
 * Two axes were conflated. "Did the verifier rule for or against?" lives in the
 * payload (`passed`, `verdict`). "What kind of step is this?" is what the cloud
 * uses to decide whether the thing is a VERDICT at all — and it is a verdict
 * either way.
 *
 * The cloud is right to be strict here, and its rule is deliberate:
 *
 *   report/index.ts  — `if (kind !== "verify" && stwin_type === "VerificationVerdict")
 *                       rawPayload.stwin_type = "WorkerClaimedVerdict"`
 *                      ("Worker cannot mint independent evidence by stuffing
 *                       VerificationVerdict into a note.")
 *   verdict-write.ts — `if (String(step.kind || "") !== "verify") continue;`
 *
 * So the independent verifier's honest FAIL arrived under the label the cloud
 * reserves for a worker LYING about its own work, and was then dropped from the
 * evidence set entirely — which makes verdict-write's own
 * `explicitFail = p.passed === false || verdict === "FAIL"` branch unreachable
 * for every real payload this client sends.
 *
 * TWO CONSEQUENCES, AND THE SECOND IS THE ONE THAT MATTERS.
 *
 *   1. A mission whose only verdict is FAIL is refused by `verify` with 409
 *      "no independent VerificationVerdict in storage" — a false statement. It
 *      IS in storage, as kind=refuse.
 *   2. On a ledger with PASS at an earlier seq and FAIL at the last — reachable,
 *      because supervise.js's own comment says "A verdict can pass while
 *      completion is still illegal", after which the mission goes REPAIRING and
 *      the next attempt can verify FAIL — the cloud's "last independent verdict"
 *      is the STALE PASS, and it writes a bound PASS Verdict for a mission the
 *      governed runtime finished on FAIL.
 *
 * The Verdict row is the entire product claim. One direction is a beautiful lie
 * and the other is a wrong Blocked.
 *
 * The fix is here, not in the cloud: the cloud's gate is a real anti-forgery
 * rule and stays exactly as it is. A verdict is a verdict; its outcome is in its
 * payload, where the cloud already reads it.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

import { mapEventToStep, eventsToSteps } from "../lib/ledger.js";

const verdict = (over = {}) => ({
  type: "VerificationVerdict",
  data: { verifier: "independent-verifier", ...over },
});

describe("a verdict is a verdict, whichever way it ruled", () => {
  test("a PASS is kind=verify — unchanged", () => {
    const s = mapEventToStep(verdict({ passed: true, verdict: "PASS" }));
    assert.equal(s.kind, "verify");
    assert.equal(s.payload.passed, true);
    assert.equal(s.payload.verdict, "PASS");
  });

  test("THE DEFECT: a FAIL is kind=verify too, not 'refuse'", () => {
    const s = mapEventToStep(verdict({ passed: false, verdict: "FAIL" }));
    assert.equal(
      s.kind,
      "verify",
      "a failed verification arrives as kind=refuse, so the cloud relabels it "
        + "WorkerClaimedVerdict and drops it from the evidence set",
    );
  });

  test("and it still says, in the payload, that it failed", () => {
    const s = mapEventToStep(verdict({ passed: false, verdict: "FAIL" }));
    assert.equal(s.payload.passed, false);
    assert.equal(s.payload.verdict, "FAIL");
    assert.match(s.title, /failed/i, "the founder-facing title must still say it failed");
  });

  test("a verdict with neither flag set is treated as a failure, not a pass", () => {
    const s = mapEventToStep(verdict({}));
    assert.equal(s.kind, "verify");
    assert.equal(s.payload.passed, false);
    assert.equal(s.payload.verdict, "FAIL");
  });

  test("the verifier identity still travels — without it the cloud counts nothing", () => {
    assert.equal(mapEventToStep(verdict({ passed: false })).payload.verifier, "independent-verifier");
  });

  test("the last verdict on a PASS-then-FAIL ledger is the FAIL", () => {
    // The shape that produced a bound PASS for a mission that ended on FAIL:
    // a verdict can pass while completion is still illegal, the mission goes
    // REPAIRING, and the next attempt verifies FAIL.
    const steps = eventsToSteps([
      verdict({ passed: true, verdict: "PASS" }),
      { type: "MissionCompleted", data: { summary: "attempt 1" } },
      verdict({ passed: false, verdict: "FAIL" }),
    ]);
    const evidence = steps.filter((s) => s.kind === "verify" && s.payload?.stwin_type === "VerificationVerdict");
    assert.equal(evidence.length, 2, "both verdicts must reach the cloud as evidence");
    assert.equal(
      evidence[evidence.length - 1].payload.passed,
      false,
      "the cloud takes the LAST independent verdict — it must be the FAIL",
    );
  });
});

describe("nothing else changed kind", () => {
  const cases = [
    ["ParticipantDied", { reason: "killed" }, "refuse"],
    ["MissionCompleted", { summary: "done" }, "verify"],
    ["EffectAuthorized", { reason: "policy" }, "approval"],
    ["ParticipantSwapped", { to: "b" }, "note"],
  ];
  for (const [type, data, kind] of cases) {
    test(`${type} is still kind=${kind}`, () => {
      assert.equal(mapEventToStep({ type, data }).kind, kind);
    });
  }

  test("`refuse` still means an effect was refused, not a verdict that ruled against", () => {
    // employee-chat.ts maps kind=refuse to status "refused". A failed
    // verification is not a refused effect, which is the whole confusion.
    assert.equal(mapEventToStep({ type: "ParticipantDied", data: {} }).kind, "refuse");
    assert.notEqual(mapEventToStep(verdict({ passed: false })).kind, "refuse");
  });
});
