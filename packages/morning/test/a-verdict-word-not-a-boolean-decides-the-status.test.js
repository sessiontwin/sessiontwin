/**
 * EVERY VERDICT WORD USED TO COLLAPSE TO "failed".
 *
 * `inferOutcome()`'s `VerificationVerdict` branch read
 * `Boolean(last.data?.passed ?? last.passed)`. `verdictEvent()`
 * (`stwin/src/verify.js:1046`) writes NO `passed` key at all — confirmed by
 * reading it, not assumed: its return object is exactly
 * `{verdict, results, verifier, checkout, uncommitted, uncommittedTests,
 * setup?, foreignProvenance?}`. So that boolean was `false` for every real
 * verdict this runtime has ever produced, including a genuine PASS, and
 * `status` read `"failed"` with summary "Verification failed locally." no
 * matter what the verifier actually said. `ledger.js:153`'s `mapEventToStep`
 * already read `data.verdict` correctly, forty lines above; this suite pins
 * `inferOutcome` to the same idiom, plus the ledger-permanent step title
 * `mapEventToStep` writes for the same event.
 *
 * The second half of this suite proves the latent case named in `ledger.js`'s
 * own comment at `mapEventToStep`'s `VerificationVerdict` branch: a verdict
 * can PASS while completion is still illegal, after which the mission goes
 * REPAIRING with no `MissionCompleted` ever appended. Before this fix, that
 * shape closed as `status: "failed"` — a genuine PASS reported as a failure.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

import { mapEventToStep, inferOutcome } from "../lib/ledger.js";

/**
 * Exactly the shape `verdictEvent()` (`stwin/src/verify.js:1046`) writes — no
 * `passed` key — inside the envelope stwin's `Log.append` writes: the body is
 * under `payload`, never `data` (this fixture said `data:` until 2026-10-01,
 * which is how `inferOutcome` reading only `.data` stayed green; see
 * `inferoutcome-reads-the-ledger-stwin-writes.test.js`).
 */
const realVerdictEvent = (verdict, over = {}) => ({
  type: "VerificationVerdict",
  payload: {
    verdict,
    results: [{ id: "done-when", status: verdict === "PASS" ? "PASS" : verdict, judged: "deterministic", detail: "npm test" }],
    verifier: "independent-verifier",
    checkout: "/tmp/checkout",
    uncommitted: null,
    uncommittedTests: null,
    ...over,
  },
});

describe("inferOutcome reads the verdict word, not a boolean that was never written", () => {
  test("PASS on a mission that reached COMPLETED -> completed, passed true", () => {
    const o = inferOutcome([
      realVerdictEvent("PASS"),
      { type: "MissionPhaseChanged", payload: { from: "VERIFYING", to: "COMPLETED" } },
    ]);
    assert.equal(o.passed, true);
    assert.equal(o.status, "completed");
    assert.doesNotMatch(o.summary, /failed/i);
  });

  test("PASS on a mission that never reached COMPLETED -> inconclusive, never \"failed\" and never \"completed\"", () => {
    // `stwin/src/report-snapshot.js` `missionStatus`: every predicate green in
    // a mission that never reached COMPLETED is "not measured to a close".
    const o = inferOutcome([realVerdictEvent("PASS")]);
    assert.equal(o.passed, false);
    assert.equal(o.status, "inconclusive");
    assert.doesNotMatch(o.summary, /failed/i);
  });

  test("FAIL -> failed, passed false", () => {
    const o = inferOutcome([realVerdictEvent("FAIL")]);
    assert.equal(o.passed, false);
    assert.equal(o.status, "failed");
  });

  test("INCONCLUSIVE -> its own status, never \"failed\"", () => {
    const o = inferOutcome([realVerdictEvent("INCONCLUSIVE")]);
    assert.equal(o.passed, false);
    assert.equal(o.status, "inconclusive");
    assert.equal(o.summary, "The verifier could not decide.");
  });

  test("ABANDONED -> folds into \"inconclusive\" (the control plane's four-word status list has no fifth word), never \"failed\" or \"refused\"", () => {
    // NOT its own status word. `edge-hand` considered `abandoned` a fifth
    // status word and refused it: `20260821170000_bounded_claims.sql:33`
    // already transitions a capped mission to `failed`, so `status:
    // "abandoned"` would be a second, different meaning on a word the schema
    // already uses. Matches the precedent `_shared/verdict-evidence.ts:
    // 337-344` set independently: ABANDONED folds into the coarser
    // `INCONCLUSIVE` for the list, `state_reason: "verdict_abandoned"` keeps
    // the precise fact beside it. The `verdict` field (payload, not `status`)
    // still reads ABANDONED — see the mapEventToStep title test below.
    const o = inferOutcome([realVerdictEvent("ABANDONED")]);
    assert.equal(o.passed, false);
    assert.equal(o.status, "inconclusive");
    assert.notEqual(o.status, "abandoned", "the control plane accepts exactly four status words and does not include this one — sending it 400s and the mission never closes");
    assert.notEqual(o.status, "refused", "refused already means \"the Runtime refused an effect\" / mission quarantined — reusing it here is a second collision");
    assert.equal(o.summary, "The attempt stopped and the work was not graded.");
  });

  test("a verdict's own detail/summary, when present, still wins over the default sentence", () => {
    const o = inferOutcome([realVerdictEvent("INCONCLUSIVE", { detail: "3 of 5 checks could not be measured" })]);
    assert.equal(o.summary, "3 of 5 checks could not be measured");
  });

  test("a pre-column ledger with no `verdict` word at all is read byte-for-byte as before: passed=true", () => {
    const o = inferOutcome([{ type: "VerificationVerdict", data: { passed: true, detail: "ok" } }]);
    assert.equal(o.passed, true);
    assert.equal(o.status, "completed");
    assert.equal(o.summary, "ok");
  });

  test("a pre-column ledger with no `verdict` word at all is read byte-for-byte as before: passed=false", () => {
    const o = inferOutcome([{ type: "VerificationVerdict", data: {} }]);
    assert.equal(o.passed, false);
    assert.equal(o.status, "failed");
    assert.equal(o.summary, "Verification failed locally.");
  });

  test("a pre-column ledger with `passed` on the event itself, not under `.data`, is still read (legacy fallback)", () => {
    const o = inferOutcome([{ type: "VerificationVerdict", passed: true, data: {} }]);
    assert.equal(o.passed, true);
    assert.equal(o.status, "completed");
  });
});

describe("DEFECT 2: a genuine PASS earlier in the ledger, REPAIRING afterward, must not close as failed", () => {
  test("PASS -> completion illegal (deferred effect) -> REPAIRING -> next verdict FAIL: outcome reads the LAST verdict honestly, not \"failed\" by default", () => {
    // The shape `ledger.js`'s own VerificationVerdict comment names at
    // :173-179 — reachable in production, not a synthetic edge case: a verdict
    // can pass while completion is still illegal, after which the mission goes
    // REPAIRING and the NEXT attempt can verify differently. No
    // `MissionCompleted` is ever appended for the first attempt.
    const events = [
      realVerdictEvent("PASS"),
      { type: "MissionPhaseChanged", data: { phase: "REPAIRING", to: "REPAIRING", reason: "effect still deferred" } },
      realVerdictEvent("FAIL"),
    ];
    const o = inferOutcome(events);
    // The LAST verdict is FAIL, so the honest outcome is failed — the bug
    // this ledger's own comment names (the cloud reading the stale PASS) is a
    // different bug in a different file; what this function must get right is
    // reading its own last verdict, not defaulting to "failed" regardless.
    assert.equal(o.status, "failed");
    assert.equal(o.passed, false);
  });

  test("a mission whose ONLY verdict is a genuine PASS, then REPAIRING, closes as inconclusive — not \"failed\", and not \"completed\" either", () => {
    // Before the fix: `Boolean(last.data?.passed ?? last.passed)` was `false`
    // here because `verdictEvent()` never wrote `passed` at all, so this exact
    // shape — the REPAIRING case with only a PASS on record — closed as
    // `status: "failed"`, summary "Verification failed locally." for a run
    // the runtime genuinely passed.
    //
    // And not `completed` either (corrected 2026-10-01): completion was
    // refused and the mission went REPAIRING — it did not complete. stwin's
    // own `report --json` calls this ledger `inconclusive`; closing it
    // `completed` is a false positive for a mission the runtime refused.
    const events = [
      { type: "MissionPhaseChanged", data: { phase: "VERIFYING" } },
      realVerdictEvent("PASS"),
      { type: "MissionPhaseChanged", data: { phase: "REPAIRING", reason: "effect still deferred" } },
    ];
    const o = inferOutcome(events);
    assert.equal(o.status, "inconclusive");
    assert.notEqual(o.status, "failed", "a genuine PASS must not read as failed");
    assert.notEqual(o.status, "completed", "a refused completion must not read as completed");
    assert.equal(o.passed, false);
  });
});

describe("mapEventToStep: the step title, once written into the ledger, must name the real verdict", () => {
  test("INCONCLUSIVE gets its own title, never \"Local verification failed\"", () => {
    const s = mapEventToStep(realVerdictEvent("INCONCLUSIVE"));
    assert.match(s.title, /inconclusive/i);
    assert.doesNotMatch(s.title, /failed/i);
  });

  test("ABANDONED gets its own title, never \"Local verification failed\"", () => {
    const s = mapEventToStep(realVerdictEvent("ABANDONED"));
    assert.match(s.title, /abandoned/i);
    assert.doesNotMatch(s.title, /failed/i);
  });

  test("PASS still reads \"Local verification passed\" (unchanged)", () => {
    const s = mapEventToStep(realVerdictEvent("PASS"));
    assert.equal(s.title, "Local verification passed");
  });

  test("FAIL still reads \"Local verification failed\" (unchanged)", () => {
    const s = mapEventToStep(realVerdictEvent("FAIL"));
    assert.equal(s.title, "Local verification failed");
  });

  test("a legacy event carrying no `verdict` word and passed:false still reads \"Local verification failed\" (unchanged)", () => {
    const s = mapEventToStep({ type: "VerificationVerdict", data: { passed: false } });
    assert.equal(s.title, "Local verification failed");
  });
});
