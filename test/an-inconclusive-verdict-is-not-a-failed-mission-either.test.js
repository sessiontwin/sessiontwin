/**
 * "THE VERIFIER COULD NOT DECIDE" AND "THE WORK FAILED" ARE NOT THE SAME
 * SENTENCE EITHER — the sibling defect to the one
 * `an-unbound-verdict-is-not-a-failed-mission.test.js` guards.
 *
 * 2026-08-31 gave `verdicts` a fourth writable word. `decideVerdictRow` now
 * carries it whole (`verdictColumns.verdict`), and the surfaces that already
 * knew about `unbound` were taught to read it too:
 *
 *   - `gradeMission` (os-brief-edge.ts) collapses a stored INCONCLUSIVE or
 *     ABANDONED into UNVERIFIED, the same word it prints for "nobody graded
 *     this" — deliberately, because past the word there is nothing left to
 *     distinguish.
 *   - `missionVerdictState` (verdict-evidence.ts) — the mission page's own
 *     read of the same row — keeps the word and reports it as
 *     `"INCONCLUSIVE"`, not folded into anything.
 *   - `reconstructedPlanProgress` (objective-presentation.js) only ever
 *     advances the plan pointer on the literal string `"PASS"`, so a word
 *     that is not PASS cannot move it, INCONCLUSIVE included.
 *
 * This file is the executed proof that a GENUINELY REPORTED INCONCLUSIVE —
 * bound to a signed chain, not one `decideVerdictRow` was forced into by an
 * unbound head or an uncited PASS/FAIL (those two paths already have their
 * own file) — reads as itself and not as FAIL, on every one of these
 * surfaces, and does not move the plan pointer.
 *
 * TWO SURFACES BELOW FAIL THIS TEST TODAY, AND THAT IS NOT A TEST BUG:
 *
 *   - `formatMissionReport` (src/lib/employee-work-order.js) still reads only
 *     `verdict.passed`, exactly as `gradeMission` did before this wave. A
 *     bound INCONCLUSIVE and a bound FAIL both have `passed: false` and
 *     `unbound: false`, so the chat prints the identical sentence
 *     `Verdict did not pass: "…"` for both — "the work failed" for a
 *     verifier that never said that.
 *
 *   - `overnightItemsFromMissionCards` (src/lib/brief-overnight.js) keys its
 *     whitelist off the exact string `verifiedLine()` returns, and
 *     `verifiedLine` has no branch for a bound, word-carrying INCONCLUSIVE —
 *     only for the unbound-derived UNVERIFIED case. So the line is `null`,
 *     the whitelist has no entry for it, and the card is silently dropped
 *     from the Daily Brief. This file's own docstring already names the
 *     failure mode: "the row stays visible in the Daily Brief rather than
 *     dropping out of it — trading a lie for a silence is not a fix." A
 *     genuine INCONCLUSIVE currently gets exactly that silence.
 *
 * Both are left red on purpose (rule: never delete an assertion or weaken it
 * to go green) and handed to the owners of the files that need the fix:
 * `sessiontwin/src/lib/employee-work-order.js` and
 * `sessiontwin/src/lib/brief-overnight.js` are `client-lib-hand`'s;
 * `verifiedLine` in `sessiontwin/supabase/functions/_shared/os-brief-edge.ts`
 * is `edge-hand`'s, and a fix to the overnight silence likely needs both.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { formatMissionReport } from "../src/lib/employee-work-order.js";
import { overnightItemsFromMissionCards } from "../src/lib/brief-overnight.js";
import { reconstructedPlanProgress } from "../src/lib/objective-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const edge = await load("supabase/functions/_shared/os-brief-edge.ts");
const vw = await load("supabase/functions/_shared/verdict-write.ts");
const ve = await load("supabase/functions/_shared/verdict-evidence.ts");

const MISSION = Object.freeze({ id: "m1", goal: "Round the tax total correctly", status: "completed" });

const SIGNED_HEAD = Object.freeze({
  keyed: true,
  head_hmac: "a".repeat(32),
  hash: "c".repeat(64),
  seq: 9,
  chain_length: 9,
  chain_ok: true,
});

/**
 * A row the wire actually writes, for a verifier that HONESTLY reported
 * `word` over a signed chain — never one `decideVerdictRow` demoted into a
 * different word by an unbound head or an empty citation. A citation is
 * supplied for PASS/FAIL because `verdicts_a_measured_verdict_cites_evidence`
 * (migration 20260901093000) refuses to store either uncited; INCONCLUSIVE
 * needs none, and none is given, to prove the row this function returns is
 * the one the verifier actually reported and not one padded to survive it.
 */
function verdictRow(word) {
  const cites = word === "PASS" || word === "FAIL"
    ? [{ id: "runCommand-budget", status: word, judged: "deterministic", detail: `${word} on the runCommand budget` }]
    : [];
  const d = vw.decideVerdictRow({
    workspaceId: "w1",
    missionId: MISSION.id,
    attempt: 1,
    head: SIGNED_HEAD,
    steps: [{
      id: "s1",
      seq: 9,
      kind: "verify",
      title: "Verified",
      payload: { stwin_type: "VerificationVerdict", verifier: "independent-verifier", verdict: word, results: cites },
    }],
  });
  assert.equal(d.ok, true, `HARNESS: the verdict writer refused a bound, cited ${word} (${d.reason})`);
  assert.equal(d.verdictColumns.verdict, word, `HARNESS: decideVerdictRow demoted a bound, cited ${word}`);
  return { ...d.row, ...d.verdictColumns };
}

describe("the Brief's own mission-card grade (os-brief-edge.ts)", () => {
  it("a real INCONCLUSIVE reads Unverified, never FAIL", () => {
    const grade = edge.gradeMission(MISSION, verdictRow("INCONCLUSIVE"));
    assert.notEqual(grade.verdict_label, "FAIL", "an INCONCLUSIVE verdict was labelled FAIL");
    assert.notEqual(grade.verdict_label, "PASS");
    assert.equal(grade.verdict_label, edge.UNVERIFIED);
    assert.equal(grade.verified, false);
    assert.equal(grade.verdict_source, "verdict", "a Verdict row IS the source; it is not silence");
  });

  it("CONTROL — a real bound PASS over the identical shape reads PASS", () => {
    /* Restated, not weakened (audit v2 F4, 2026-10-20): `verified: true` now
     * needs a PASS some credential other than the worker's vouches for, so the
     * control carries `attestation: "distinct_credential"`. A PASS without it
     * is worker-attested — supabase/test/a-pass-the-worker-graded-itself-is-not-verified.test.mjs. */
    const grade = edge.gradeMission(MISSION, { ...verdictRow("PASS"), attestation: "distinct_credential" });
    assert.equal(grade.verdict_label, "PASS");
    assert.equal(grade.verified, true);
  });

  it("verifiedLine never prints FAIL or PASS for the INCONCLUSIVE row", () => {
    const line = edge.verifiedLine(edge.gradeMission(MISSION, verdictRow("INCONCLUSIVE")));
    assert.notEqual(line, "FAIL");
    assert.notEqual(line, "PASS");
  });
});

describe("the mission page's own read of the row (verdict-evidence.ts)", () => {
  it("missionVerdictState keeps the word — INCONCLUSIVE, not FAIL, not folded into UNVERIFIED", () => {
    const state = ve.missionVerdictState(MISSION, verdictRow("INCONCLUSIVE"));
    assert.equal(state.state, "INCONCLUSIVE");
    assert.notEqual(state.state, "FAIL");
    assert.equal(state.state_source, "verdict");
    assert.equal(state.verdict_present, true);
  });

  it("CONTROL — a real bound FAIL over the identical shape reads FAIL, not INCONCLUSIVE", () => {
    const state = ve.missionVerdictState(MISSION, verdictRow("FAIL"));
    assert.equal(state.state, "FAIL");
  });

  it("and buildOsBriefSnapshot's card carries that same honest state, not just the collapsed label", () => {
    const [card] = edge.buildOsBriefSnapshot({
      missions: [MISSION],
      verdicts: [{ ...verdictRow("INCONCLUSIVE"), id: "v1" }],
    }).mission_cards;
    assert.equal(card.verdict_state, "INCONCLUSIVE", "the card dropped the word the row actually carried");
    assert.notEqual(card.verdict_label, "FAIL");
    assert.notEqual(card.verdict_label, "PASS");
  });
});

describe("the plan pointer does not move on an INCONCLUSIVE, and does not read PASS either", () => {
  const steps = Object.freeze([{ goal: MISSION.goal, title: MISSION.goal }]);
  const missionRow = Object.freeze({ id: MISSION.id, status: "completed", created_at: "2026-09-01T00:00:00.000Z" });

  it("a real INCONCLUSIVE grade leaves the pointer at step 0", () => {
    const grade = edge.gradeMission(MISSION, verdictRow("INCONCLUSIVE"));
    assert.notEqual(grade.verdict_label, "PASS");
    const labels = new Map([[missionRow.id, grade.verdict_label]]);
    const { nextStep, stepMissions } = reconstructedPlanProgress(steps, [missionRow], labels);
    assert.equal(nextStep, 0, "an INCONCLUSIVE verdict advanced the plan pointer");
    assert.deepEqual(stepMissions, [missionRow], "the mission stayed attributed to the open step");
  });

  it("CONTROL — the identical shape with a real bound PASS advances it", () => {
    const grade = edge.gradeMission(MISSION, verdictRow("PASS"));
    assert.equal(grade.verdict_label, "PASS");
    const labels = new Map([[missionRow.id, grade.verdict_label]]);
    const { nextStep, stepMissions } = reconstructedPlanProgress(steps, [missionRow], labels);
    assert.equal(nextStep, 1, "a genuine bound PASS failed to advance the pointer — the control itself is broken");
    assert.deepEqual(stepMissions, []);
  });
});

describe("THE DEFECT — the employee chat still reads only the boolean, not the word", () => {
  it("a bound INCONCLUSIVE and a bound FAIL must not print the identical sentence", () => {
    const inconclusive = formatMissionReport({ mission: MISSION, verdict: verdictRow("INCONCLUSIVE") });
    const failed = formatMissionReport({ mission: MISSION, verdict: verdictRow("FAIL") });
    assert.notEqual(
      inconclusive.text,
      failed.text,
      "formatMissionReport (src/lib/employee-work-order.js) reads only `verdict.passed`, "
      + "never `verdict.verdict` — a verifier that could not decide and one that measured "
      + "a failure print the SAME sentence in the chat: "
      + JSON.stringify({ inconclusive: inconclusive.text, failed: failed.text }),
    );
  });
});

describe("THE DEFECT — the overnight list still drops what it cannot re-derive as FAIL/PASS", () => {
  it("a bound, measured INCONCLUSIVE must reach the Daily Brief, not vanish from it", () => {
    const grade = edge.gradeMission(MISSION, verdictRow("INCONCLUSIVE"));
    const line = edge.verifiedLine(grade);
    const [card] = edge.buildOsBriefSnapshot({
      missions: [MISSION],
      verdicts: [{ ...verdictRow("INCONCLUSIVE"), id: "v1" }],
    }).mission_cards;
    const [item] = overnightItemsFromMissionCards([card]);
    assert.ok(
      item,
      `an INCONCLUSIVE mission dropped out of the overnight list — verifiedLine() returned ${JSON.stringify(line)}, `
      + "which OVERNIGHT_LABELS (src/lib/brief-overnight.js) has no entry for, so the card was silently skipped",
    );
  });
});
