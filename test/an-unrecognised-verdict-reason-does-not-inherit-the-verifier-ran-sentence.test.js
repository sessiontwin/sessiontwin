/**
 * THE RESIDUAL FIX (MissionDetailView.jsx, 2026-08-31, `verdictSentence`) HAD
 * NO GRADER UNTIL THIS FILE.
 *
 * Before this fix, the bottom of `verdictSentence` was:
 *
 *   if (state === "INCONCLUSIVE") {
 *     return "The verifier ran and could not reach a decision. That is not a pass.";
 *   }
 *
 * — a bucket defined BY EXCLUSION: any `state_reason` this build did not
 * recognise (a newer Edge, a partial payload, a reason added after the
 * bundle shipped) inherited the sentence for free, even though no verifier
 * was ever observed to have run. The fix made `verdict_inconclusive` a
 * POSITIVE match and pointed everything else — unrecognised, null,
 * undefined, or empty-string reasons — at the claim-less residual:
 *
 *   if (state === "INCONCLUSIVE" && reason === "verdict_inconclusive") {
 *     return "The verifier ran and could not reach a decision. That is not a pass.";
 *   }
 *   if (state === "INCONCLUSIVE" || state === null || state === undefined) {
 *     return "A verdict row is present but does not say whether it passed. That is unreadable, not a pass.";
 *   }
 *
 * This structural change shipped in the same commit as the `verdict_abandoned`
 * fix `an-abandoned-attempt-had-no-verifier-run-to-report.test.js` already
 * pins, but NOTHING in the repository asserted on the residual's own
 * boundary. Measured: `verdict_inconclusive` (the one string this fix turns
 * the positive match on) appears in exactly one test file in the whole
 * repository before this one — the sibling file named above, which only
 * exercises it as a CONTROL, never as the thing under test. Running all 12
 * suites that read MissionDetailView.jsx against the one-line weakening
 * below produced 161/161 green, because nothing was watching this arm.
 *
 * MUTATION THAT MUST TURN THIS FILE RED — restore the pre-fix shape by
 * dropping the `&& reason === "verdict_inconclusive"` conjunct:
 *
 *   if (state === "INCONCLUSIVE") {
 *     return "The verifier ran and could not reach a decision. That is not a pass.";
 *   }
 *
 * Under that mutant, every "unrecognised reason" test below starts printing
 * "The verifier ran and could not reach a decision." instead of the
 * claim-less residual, and this file's `assert.doesNotMatch(..., /verifier
 * ran/)` assertions catch it. The CONTROL for `verdict_inconclusive` itself
 * is unaffected by this exact mutation (it still matches `state ===
 * "INCONCLUSIVE"`), which is expected — that control exists to prove the
 * fix did not also break the one case it was designed to keep, not to catch
 * this particular weakening.
 *
 * Reaches the non-exported `verdictSentence` the same way the sibling file
 * does: slice MissionDetailView.jsx from its first pure export to the
 * component's own default export and `new Function` the slice.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MISSION_VIEW = join(ROOT, "src/components/os/views/MissionDetailView.jsx");

function loadVerdictSentence() {
  const src = readFileSync(MISSION_VIEW, "utf8");
  const start = src.indexOf("export const LEDGER_COST_SOURCES");
  const end = src.indexOf("export default function MissionDetailView");
  assert.ok(start >= 0 && end > start, "verdictSentence moved out of MissionDetailView.jsx");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function(`${slice}\nreturn { verdictSentence };`);
  return fn();
}

const { verdictSentence } = loadVerdictSentence();

const VERIFIER_RAN_SENTENCE = "The verifier ran and could not reach a decision. That is not a pass.";
const RESIDUAL_SENTENCE = "A verdict row is present but does not say whether it passed. That is unreadable, not a pass.";

describe("the residual arm does not inherit the verifier-ran sentence for a reason it does not recognise", () => {
  it('an unrecognised reason ("verdict_quorum_lost", the author\'s own example) gets the claim-less residual, never /verifier ran/', () => {
    const text = verdictSentence("INCONCLUSIVE", true, "verdict_quorum_lost", false);
    assert.doesNotMatch(text, /verifier ran/, `printed a run that was never observed: ${JSON.stringify(text)}`);
    assert.equal(text, RESIDUAL_SENTENCE);
  });

  it("a null reason gets the claim-less residual, never /verifier ran/", () => {
    const text = verdictSentence("INCONCLUSIVE", true, null, false);
    assert.doesNotMatch(text, /verifier ran/, `printed a run that was never observed: ${JSON.stringify(text)}`);
    assert.equal(text, RESIDUAL_SENTENCE);
  });

  it("an undefined reason gets the claim-less residual, never /verifier ran/", () => {
    const text = verdictSentence("INCONCLUSIVE", true, undefined, false);
    assert.doesNotMatch(text, /verifier ran/, `printed a run that was never observed: ${JSON.stringify(text)}`);
    assert.equal(text, RESIDUAL_SENTENCE);
  });

  it("an empty-string reason gets the claim-less residual, never /verifier ran/", () => {
    const text = verdictSentence("INCONCLUSIVE", true, "", false);
    assert.doesNotMatch(text, /verifier ran/, `printed a run that was never observed: ${JSON.stringify(text)}`);
    assert.equal(text, RESIDUAL_SENTENCE);
  });

  it("CONTROL — verdict_inconclusive itself still prints the verifier-ran sentence, byte-for-byte, and must survive this fix", () => {
    const text = verdictSentence("INCONCLUSIVE", true, "verdict_inconclusive", false);
    assert.equal(text, VERIFIER_RAN_SENTENCE);
  });

  it("CONTROL — the three named-reason arms above the residual are unchanged by this fix", () => {
    assert.equal(
      verdictSentence("INCONCLUSIVE", true, "verdict_read_failed", false),
      verdictSentence("INCONCLUSIVE", true, "anything", true),
      "verdict_read_failed and readFailed=true must produce the same VERDICT_UNREADABLE_SENTENCE regardless of reason",
    );
    assert.match(
      verdictSentence("INCONCLUSIVE", true, "ledger_not_bound", false),
      /ledger chain/,
    );
    assert.equal(
      verdictSentence("INCONCLUSIVE", true, "verdict_says_nothing", false),
      RESIDUAL_SENTENCE,
      "verdict_says_nothing is worded identically to the residual on purpose, but it must still be reached by its own named arm",
    );
    assert.equal(
      verdictSentence("INCONCLUSIVE", true, "verdict_abandoned", false),
      "The attempt stopped and the work was not graded. That is not a pass.",
    );
  });

  it("CONTROL — PASS and FAIL states return null regardless of an odd reason string, undecided sentence is never printed over a decided row", () => {
    assert.equal(verdictSentence("PASS", true, "verdict_quorum_lost", false), null);
    assert.equal(verdictSentence("FAIL", true, "verdict_quorum_lost", false), null);
    assert.equal(verdictSentence("PASS", true, "verdict_inconclusive", false), null);
    assert.equal(verdictSentence("FAIL", true, undefined, false), null);
  });
});
