/**
 * "THE VERIFIER RAN AND COULD NOT REACH A DECISION" IS FALSE OF AN ATTEMPT
 * THE VERIFIER NEVER SAW.
 *
 * `verdictSentence` (MissionDetailView.jsx) folds an ABANDONED verdict word
 * into `state: "INCONCLUSIVE"` upstream — `_shared/verdict-evidence.ts`
 * folds it because VERDICT_STATES has four members and ABANDONED is not one
 * of them. The fold is correct. Before the 2026-08-31 fix, `verdictSentence`
 * had no arm for the `reason` that carries the distinction
 * (`verdict_abandoned`), so an ABANDONED attempt fell through into the
 * ordinary INCONCLUSIVE arm and printed:
 *
 *   "The verifier ran and could not reach a decision."
 *
 * For an ABANDONED attempt the verifier did not run — nothing graded the
 * work at all. That sentence names a specific agent activity (the verifier
 * ran) that did not occur, and that string shipped in the built bundle while
 * `verdict_abandoned` appeared nowhere in it.
 *
 * THE FIX adds an arm keyed on `reason === "verdict_abandoned"`, ahead of the
 * generic INCONCLUSIVE arm, returning "The attempt stopped and the work was
 * not graded. That is not a pass." — no cause named (founder, runtime, or a
 * crash are all consistent with the row), because the row does not say
 * which.
 *
 * THE CONTROL THAT MUST SURVIVE: a genuine INCONCLUSIVE — the verifier
 * actually ran and could not decide, `reason: "verdict_inconclusive"` — must
 * still print "The verifier ran and could not reach a decision." That
 * sentence is true for that row and this fix must not touch it.
 *
 * Reaches the non-exported helpers next to MissionDetailView's JSX the same
 * way `a-read-that-failed-is-not-a-measurement.test.js` does: slice the file
 * from its first pure export to the component's own default export and
 * `new Function` the slice.
 *
 * MUTATION THAT MUST TURN THIS FILE RED: delete the `verdict_abandoned` arm —
 *
 *   if (reason === "verdict_abandoned") {
 *     return "The attempt stopped and the work was not graded. That is not a pass.";
 *   }
 *
 * The second describe block proves that mutation is real: it reconstructs
 * `verdictSentence` from the same slice with that exact block mechanically
 * removed (a string match, so it fails loudly rather than silently doing
 * nothing if the surrounding source moves) and shows the primary assertions
 * fail against it.
 *
 * AMENDED 2026-08-31, LATER THE SAME DAY. A second fix landed after this file
 * was written: the residual arm at the bottom of `verdictSentence` made
 * `verdict_inconclusive` a POSITIVE match for the verifier-ran sentence, so
 * everything else that reaches `state === "INCONCLUSIVE"` — including the
 * arm-deleted mutant this PROOF block builds — now falls through to the
 * claim-less residual sentence instead of to "The verifier ran and could not
 * reach a decision." That is the residual doing exactly what it was written
 * to do (closing the fallthrough this file's mutation used to fall into), not
 * a reason to weaken this file's expectations to match a broken mutant.
 *
 * So the PROOF block's two mutation-observing assertions changed shape:
 * the mutant no longer reproduces the ORIGINAL historical defect
 * (`/verifier ran/`), because the residual already blocks that path for any
 * unrecognised-or-absent reason, abandoned included. What the mutant still
 * loses, and what remains observable, is the SPECIFIC sentence the
 * `verdict_abandoned` arm exists to print — "The attempt stopped and the work
 * was not graded." — which is exactly the string the primary `assert.match`
 * in the first describe block above requires. The PROOF block below now
 * shows that same specific-sentence assertion failing against the mutant,
 * which is the discriminating observable now that the generic `/verifier
 * ran/` one is not. The primary assertion itself is untouched.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MISSION_VIEW = join(ROOT, "src/components/os/views/MissionDetailView.jsx");

const ABANDONED_ARM =
  '  if (reason === "verdict_abandoned") {\n'
  + '    return "The attempt stopped and the work was not graded. That is not a pass.";\n'
  + '  }\n';

function sliceOfView() {
  const src = readFileSync(MISSION_VIEW, "utf8");
  const start = src.indexOf("export const LEDGER_COST_SOURCES");
  const end = src.indexOf("export default function MissionDetailView");
  assert.ok(start >= 0 && end > start, "verdictSentence moved out of MissionDetailView.jsx");
  return src.slice(start, end).replace(/^export /gm, "");
}

function loadFixedVerdictSentence() {
  const slice = sliceOfView();
  const fn = new Function(`${slice}\nreturn { verdictSentence, VERDICT_UNREADABLE_SENTENCE };`);
  return fn();
}

/** The same slice with the fix's `verdict_abandoned` arm mechanically deleted. */
function loadPreFixVerdictSentence() {
  const slice = sliceOfView();
  const occurrences = slice.split(ABANDONED_ARM).length - 1;
  assert.equal(
    occurrences,
    1,
    "HARNESS: the verdict_abandoned arm did not match the source verbatim — "
    + "the mutation below would silently do nothing and this file would not be proving anything",
  );
  const mutated = slice.split(ABANDONED_ARM).join("");
  const fn = new Function(`${mutated}\nreturn { verdictSentence };`);
  return fn();
}

const fixed = loadFixedVerdictSentence();

describe("verdictSentence: an ABANDONED attempt did not have a verifier run", () => {
  it("does NOT print the verifier-ran sentence — the exact shape named in the task", () => {
    const text = fixed.verdictSentence("INCONCLUSIVE", true, "verdict_abandoned", false);
    assert.doesNotMatch(text, /verifier ran/, `printed a run that never happened: ${JSON.stringify(text)}`);
  });

  it("prints the honest, cause-free sentence instead", () => {
    const text = fixed.verdictSentence("INCONCLUSIVE", true, "verdict_abandoned", false);
    assert.match(text, /The attempt stopped and the work was not graded\./);
  });

  it("CONTROL — a genuine INCONCLUSIVE (the verifier actually ran) still prints the verifier-ran sentence", () => {
    const text = fixed.verdictSentence("INCONCLUSIVE", true, "verdict_inconclusive", false);
    assert.equal(text, "The verifier ran and could not reach a decision. That is not a pass.");
  });

  it("CONTROL — settled or running does not change which sentence ABANDONED gets", () => {
    const settled = fixed.verdictSentence("INCONCLUSIVE", true, "verdict_abandoned", false);
    const running = fixed.verdictSentence("INCONCLUSIVE", false, "verdict_abandoned", false);
    assert.equal(settled, running);
  });

  it("CONTROL — a read-failed row still outranks the abandoned arm, exactly as it outranks every other arm", () => {
    const text = fixed.verdictSentence("INCONCLUSIVE", true, "verdict_abandoned", true);
    assert.equal(text, fixed.VERDICT_UNREADABLE_SENTENCE);
  });
});

describe("PROOF: the assertions above are a real distinguishing observable, not a decoration", () => {
  const preFix = loadPreFixVerdictSentence();

  it("HARNESS sanity — the pre-fix reconstruction still behaves like today's code on the case it did not change", () => {
    const text = preFix.verdictSentence("INCONCLUSIVE", true, "verdict_inconclusive", false);
    assert.equal(text, "The verifier ran and could not reach a decision. That is not a pass.");
  });

  it("the pre-fix (arm-deleted) shape now degrades to the residual claim-less sentence, not to the verifier-ran "
    + "sentence — amended 2026-08-31 once the same-day residual fix started catching this fallthrough too", () => {
    const text = preFix.verdictSentence("INCONCLUSIVE", true, "verdict_abandoned", false);
    assert.equal(
      text,
      "A verdict row is present but does not say whether it passed. That is unreadable, not a pass.",
      `HARNESS: expected the arm-deleted shape to fall through to the residual sentence; got ${JSON.stringify(text)} — `
      + "either the residual moved or this reconstruction no longer matches it",
    );
  });

  it("the mutation is still observable: the specific-sentence assertion the primary test makes — "
    + "assert.match(text, /The attempt stopped and the work was not graded\\./) — fails against the pre-fix shape, "
    + "even though the older doesNotMatch(/verifier ran/) check no longer does", () => {
    const text = preFix.verdictSentence("INCONCLUSIVE", true, "verdict_abandoned", false);
    assert.throws(
      () => assert.match(text, /The attempt stopped and the work was not graded\./),
      assert.AssertionError,
      "the pre-fix (arm-deleted) function passed the fixed test's specific-sentence assertion — "
      + "the mutation is no longer observable and this file would not be proving anything",
    );
  });
});
