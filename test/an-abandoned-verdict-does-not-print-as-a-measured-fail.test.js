/**
 * A ROW WHOSE STORED WORD IS INCONCLUSIVE OR ABANDONED MUST NOT PRINT FAIL.
 *
 * `verdicts.passed` is `verdict === "PASS"` by construction, so a bound row
 * the verifier honestly reported INCONCLUSIVE, or an attempt that was
 * ABANDONED before anything graded it, both arrive at `verdictStateOf`
 * (MissionDetailView.jsx) with `passed: false`. Before the 2026-08-31 fix,
 * the function read that boolean straight into "FAIL" — a measured failure
 * that never happened — because it never looked at `row.verdict` at all.
 *
 * THE MEASURED GAP THIS FILE CLOSES: every one of the eight existing
 * `verdictStateOf` call sites in this suite passes `verdict: null`,
 * `{passed:true}`, `{passed:false}` with no word, or a `verdict_state` that
 * wins at an earlier branch — never a row carrying BOTH a verdict word AND
 * `passed:false`. That shape is exactly where the fix lives, and nothing
 * before this file exercised it.
 *
 * THE FIX (`storedWord`, read after `verdict_state` and before `row.passed`):
 * a word may only DEMOTE, never mint a PASS — PASS still requires
 * `passed === true`. FAIL is not read from a word either, for the same
 * reason `decideVerdictRow` does not read it: the boolean already says it,
 * one fact needs one source. So only INCONCLUSIVE and ABANDONED (folded into
 * INCONCLUSIVE, the same fold `missionVerdictState` already makes because
 * VERDICT_STATES has four members and ABANDONED is not one of them) change
 * anything; a fifth word or a legacy row with no word falls through
 * untouched, exactly as `a-fifth-verdict-word-is-refused-not-displayed.test.js`
 * pins.
 *
 * Reaches the non-exported helpers next to MissionDetailView's JSX the same
 * way `a-fifth-verdict-word-is-refused-not-displayed.test.js` and
 * `a-read-that-failed-is-not-a-measurement.test.js` do: slice the file from
 * its first pure export to the component's own default export and
 * `new Function` the slice, because node cannot parse the JSX below it.
 *
 * MUTATION THAT MUST TURN THIS FILE RED: delete the two `storedWord` lines
 * in `verdictStateOf` —
 *
 *   const storedWord = typeof row.verdict === "string" ? row.verdict.trim().toUpperCase() : "";
 *   if (storedWord === "INCONCLUSIVE" || storedWord === "ABANDONED") return "INCONCLUSIVE";
 *
 * The second describe block below proves that mutation is real, not assumed:
 * it reconstructs `verdictStateOf` from the SAME slice with those two exact
 * lines mechanically removed (a string match, not a hand-typed guess, so it
 * fails loudly if the surrounding source ever moves) and shows the primary
 * assertion throws against it.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MISSION_VIEW = join(ROOT, "src/components/os/views/MissionDetailView.jsx");

const STORED_WORD_LINES =
  '  const storedWord = typeof row.verdict === "string" ? row.verdict.trim().toUpperCase() : "";\n'
  + '  if (storedWord === "INCONCLUSIVE" || storedWord === "ABANDONED") return "INCONCLUSIVE";\n';

function sliceOfView() {
  const src = readFileSync(MISSION_VIEW, "utf8");
  const start = src.indexOf("export const LEDGER_COST_SOURCES");
  const end = src.indexOf("export default function MissionDetailView");
  assert.ok(start >= 0 && end > start, "verdictStateOf moved out of MissionDetailView.jsx");
  return src.slice(start, end).replace(/^export /gm, "");
}

/** The fixed function, as it stands in the working tree today. */
function loadFixedVerdictStateOf() {
  const slice = sliceOfView();
  const fn = new Function(`${slice}\nreturn { verdictStateOf, VERDICT_STATES };`);
  return fn();
}

/**
 * The SAME slice with the fix's two lines mechanically deleted — this IS the
 * mutation named above, applied in memory rather than to the working tree,
 * so this file can prove it is a real distinguishing observable without
 * reverting anyone else's fix.
 */
function loadPreFixVerdictStateOf() {
  const slice = sliceOfView();
  const occurrences = slice.split(STORED_WORD_LINES).length - 1;
  assert.equal(
    occurrences,
    1,
    "HARNESS: the storedWord lines did not match the source verbatim — "
    + "the mutation below would silently do nothing and this file would not be proving anything",
  );
  const mutated = slice.split(STORED_WORD_LINES).join("");
  const fn = new Function(`${mutated}\nreturn { verdictStateOf };`);
  return fn();
}

const fixed = loadFixedVerdictStateOf();

describe("verdictStateOf: the stored word decides before the boolean", () => {
  it("a bound ABANDONED row reads INCONCLUSIVE, not FAIL — the exact shape named in the task", () => {
    const state = fixed.verdictStateOf({ verdict: { passed: false, verdict: "ABANDONED" } });
    assert.equal(state, "INCONCLUSIVE", `expected INCONCLUSIVE, got ${JSON.stringify(state)}`);
  });

  it("a bound INCONCLUSIVE row reads INCONCLUSIVE, not FAIL", () => {
    const state = fixed.verdictStateOf({ verdict: { passed: false, verdict: "INCONCLUSIVE" } });
    assert.equal(state, "INCONCLUSIVE");
  });

  it("CONTROL — a word may never mint a PASS: {passed:false, verdict:\"PASS\"} still reads FAIL", () => {
    const state = fixed.verdictStateOf({ verdict: { passed: false, verdict: "PASS" } });
    assert.equal(state, "FAIL", "a stored word minted a PASS the boolean never reported");
  });

  it("CONTROL — a real PASS via the boolean still reads PASS", () => {
    assert.equal(fixed.verdictStateOf({ verdict: { passed: true } }), "PASS");
  });

  it("CONTROL — no row at all still reads UNVERIFIED", () => {
    assert.equal(fixed.verdictStateOf({ verdict: null }), "UNVERIFIED");
  });

  it("CONTROL — a fifth word in row.verdict falls through to the boolean, exactly as a legacy row would", () => {
    const state = fixed.verdictStateOf({ verdict: { passed: false, verdict: "MAYBE" } });
    assert.equal(state, "FAIL", "a fifth word must never be treated as a demotion source either");
  });

  it("VERDICT_STATES is still the closed four — this fix did not add a fifth display state", () => {
    assert.deepEqual(fixed.VERDICT_STATES, ["PASS", "FAIL", "INCONCLUSIVE", "UNVERIFIED"]);
  });
});

describe("PROOF: the assertions above are a real distinguishing observable, not a decoration", () => {
  const preFix = loadPreFixVerdictStateOf();

  it("HARNESS sanity — the pre-fix reconstruction still behaves like today's code on every case it did not change", () => {
    assert.equal(preFix.verdictStateOf({ verdict: { passed: true } }), "PASS");
    assert.equal(preFix.verdictStateOf({ verdict: null }), "UNVERIFIED");
  });

  it("the pre-fix shape prints FAIL for the ABANDONED row the primary test pins as INCONCLUSIVE", () => {
    const state = preFix.verdictStateOf({ verdict: { passed: false, verdict: "ABANDONED" } });
    assert.equal(state, "FAIL", "HARNESS: the reconstructed pre-fix function no longer reproduces the historical defect");
  });

  it("so the primary assertion (state === \"INCONCLUSIVE\") throws when run against the pre-fix shape", () => {
    const state = preFix.verdictStateOf({ verdict: { passed: false, verdict: "ABANDONED" } });
    assert.throws(
      () => assert.equal(state, "INCONCLUSIVE"),
      assert.AssertionError,
      "the pre-fix function passed the fixed test's assertion — the test cannot distinguish fixed from broken",
    );
  });

  it("and the same throw happens for the INCONCLUSIVE row", () => {
    const state = preFix.verdictStateOf({ verdict: { passed: false, verdict: "INCONCLUSIVE" } });
    assert.throws(() => assert.equal(state, "INCONCLUSIVE"), assert.AssertionError);
  });
});
