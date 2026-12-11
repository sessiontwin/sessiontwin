/**
 * THE VOCABULARY IS CLOSED AT FOUR WORDS, AND NOTHING OUTSIDE IT MAY REACH A
 * SCREEN.
 *
 * `verdict-write.ts`'s own 2026-08-31 header says it in one line: "The
 * runtime's verdict vocabulary is closed at PASS, FAIL, INCONCLUSIVE,
 * ABANDONED". Three independent gates enforce that closure, at three
 * different distances from the founder, and this file is the executed proof
 * of each:
 *
 *   1. AT THE DOOR — `independentVerdictsFromSteps` (verdict-write.ts) skips
 *      a VerificationVerdict step whose `verdict` is not one of the four. A
 *      fifth word never becomes evidence, so `decideVerdictRow` never writes
 *      a row for it at all — refused outright, before there is anything to
 *      render.
 *
 *   2. AT THE DATABASE — migration 20260901093000's
 *      `verdicts_a_measured_verdict_cites_evidence` is a `case verdict … else
 *      false` over the same four words: a fifth word cannot be inserted,
 *      full stop. Out of this test's reach (no live database here — that
 *      constraint is `sessiontwin/supabase/test/`'s to exercise, and this
 *      file does not claim to have run it); named so the boundary is honest,
 *      not assumed.
 *
 *   3. AT THE SCREEN — if a row somehow carried a fifth word anyway (a
 *      pre-migration deployment, a hand-edited row, a future writer that
 *      forgets the gate above), the READERS must still refuse to print it.
 *      `missionVerdictState` (verdict-evidence.ts) and `verdictStateOf`
 *      (MissionDetailView.jsx) both compare the stored word against their own
 *      closed set and fall through to a real state rather than echo whatever
 *      string was in the column.
 *
 * AND THE POSITIVE HALF, without which "refused" would be trivially true of a
 * reader that refuses everything: each of the four real words is proven to
 * round-trip, unconflated, through the write path and every reader this
 * plane has for it.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const vw = await load("supabase/functions/_shared/verdict-write.ts");
const ve = await load("supabase/functions/_shared/verdict-evidence.ts");

const MISSION = Object.freeze({ id: "m1", goal: "Round the tax total correctly", status: "completed" });

const SIGNED_HEAD = Object.freeze({
  keyed: true,
  head_hmac: "a".repeat(32),
  hash: "d".repeat(64),
  seq: 3,
  chain_length: 3,
  chain_ok: true,
});

const verdictStep = (word, cites = []) => ({
  id: "s1",
  seq: 3,
  kind: "verify",
  title: "Verified",
  payload: { stwin_type: "VerificationVerdict", verifier: "independent-verifier", verdict: word, results: cites },
});

const CITED = (word) => [{ id: "runCommand-budget", status: word, judged: "deterministic", detail: `${word} on the budget` }];

/**
 * Same idiom `test/a-read-that-failed-is-not-a-measurement.test.js` uses to
 * reach the non-exported helpers next to MissionDetailView's JSX: slice the
 * file from its first pure export to the component's own default export and
 * `new Function` the slice. `verdictStateOf` is already a named export, but
 * it lives in the same JSX-bearing file as `verdictTone`, so this reaches
 * both without asking node to parse JSX it cannot parse.
 */
function loadMissionViewVerdictReaders() {
  const path = join(ROOT, "src/components/os/views/MissionDetailView.jsx");
  const src = readFileSync(path, "utf8");
  const start = src.indexOf("export const LEDGER_COST_SOURCES");
  const end = src.indexOf("export default function MissionDetailView");
  assert.ok(start >= 0 && end > start, "verdictStateOf/verdictTone moved out of MissionDetailView.jsx");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function(`${slice}\nreturn { verdictStateOf, verdictTone, VERDICT_STATES };`);
  return fn();
}
const view = loadMissionViewVerdictReaders();

describe("VERDICT_WORDS and VERDICT_STATES are the closed four, and only the four", () => {
  it("verdict-write.ts's writable vocabulary", () => {
    assert.deepEqual(vw.VERDICT_WORDS, ["PASS", "FAIL", "INCONCLUSIVE", "ABANDONED"]);
  });

  it("verdict-evidence.ts's displayable vocabulary — UNVERIFIED replaces ABANDONED, on purpose", () => {
    // UNVERIFIED is derived from a MISSING row, never a written word, so it is
    // not among the writable four; ABANDONED is not among the displayable four
    // because missionVerdictState reports it as INCONCLUSIVE (see below) —
    // "the attempt stopped, the work was not graded" is the same honest
    // sentence, not a fifth display state to keep in step with everywhere else.
    assert.deepEqual(ve.VERDICT_STATES, ["PASS", "FAIL", "INCONCLUSIVE", "UNVERIFIED"]);
    assert.ok(!ve.VERDICT_STATES.includes("ABANDONED"));
  });

  it("MissionDetailView.jsx's own copy agrees with the Edge's", () => {
    assert.deepEqual(view.VERDICT_STATES, ve.VERDICT_STATES);
  });
});

describe("GATE 1 — a fifth word never becomes evidence at all", () => {
  it("independentVerdictsFromSteps refuses a step reporting an unknown word", () => {
    const out = vw.independentVerdictsFromSteps([verdictStep("MAYBE", CITED("MAYBE"))]);
    assert.deepEqual(out, [], "a fifth word was counted as independent evidence");
  });

  for (const bogus of ["UNKNOWN", "Blocked", "skipped", "PENDING", "MAYBE-NOT", ""]) {
    it(`refuses ${JSON.stringify(bogus)} exactly as it refuses any other unrecognised word`, () => {
      const out = vw.independentVerdictsFromSteps([verdictStep(bogus)]);
      assert.deepEqual(out, []);
    });
  }

  it("CONTROL — the gate trims and upper-cases before it checks, so case/whitespace alone do not refuse a real word", () => {
    // Not a fifth word: "  pass  " IS "PASS" once trimmed and upper-cased,
    // exactly as decideVerdictRow's own wire parsing does it. Proven here so
    // the refusals above are read as "this word is not one of the four", not
    // as "this word was not spelled exactly right".
    const out = vw.independentVerdictsFromSteps([verdictStep("  pass  ", CITED("PASS"))]);
    assert.equal(out.length, 1, "the gate refused a real word over case/whitespace alone");
    assert.equal(out[0].verdict, "PASS");
  });

  it("CONTROL — the same step with a real word IS counted", () => {
    const out = vw.independentVerdictsFromSteps([verdictStep("PASS", CITED("PASS"))]);
    assert.equal(out.length, 1, "the scanner above would not have caught a real word being dropped");
    assert.equal(out[0].verdict, "PASS");
  });

  it("so decideVerdictRow refuses to write a row for a mission whose only step named a fifth word", () => {
    const d = vw.decideVerdictRow({
      workspaceId: "w1",
      missionId: MISSION.id,
      attempt: 1,
      head: SIGNED_HEAD,
      steps: [verdictStep("MAYBE", CITED("MAYBE"))],
    });
    assert.equal(d.ok, false, "a fifth word minted a Verdict row");
    assert.equal(d.reason, "no_independent_evidence");
  });
});

describe("GATE 3 — a reader handed a row that somehow carries a fifth word does not echo it", () => {
  it("missionVerdictState never returns the raw word — only a member of VERDICT_STATES", () => {
    const state = ve.missionVerdictState(MISSION, { passed: false, verdict: "MAYBE" });
    assert.notEqual(state.state, "MAYBE", "an invented word was displayed verbatim");
    assert.ok(
      ve.VERDICT_STATES.includes(state.state),
      `missionVerdictState returned ${JSON.stringify(state.state)}, which is not one of the closed four`,
    );
  });

  it("verdictStateOf (MissionDetailView.jsx) never returns a verdict_state outside its own closed set", () => {
    const state = view.verdictStateOf({ verdict_state: "MAYBE", verdict: { passed: false } });
    assert.notEqual(state, "MAYBE", "an invented verdict_state string was displayed verbatim");
    // It falls back to the row's own `passed` boolean rather than the bogus
    // word — still refused, never the fifth word, even in the fallback.
    assert.equal(state, "FAIL");
  });

  it("CONTROL — a real word in verdict_state IS trusted verbatim", () => {
    assert.equal(view.verdictStateOf({ verdict_state: "inconclusive", verdict: null }), "INCONCLUSIVE");
  });
});

describe("the four real words round-trip as themselves, unconflated, end to end", () => {
  /** A genuinely reported `word`, bound to a signed chain, cited where the database demands it. */
  function rowFor(word) {
    const cites = word === "PASS" || word === "FAIL" ? CITED(word) : [];
    const d = vw.decideVerdictRow({
      workspaceId: "w1",
      missionId: MISSION.id,
      attempt: 1,
      head: SIGNED_HEAD,
      steps: [verdictStep(word, cites)],
    });
    assert.equal(d.ok, true, `HARNESS: a bound, cited ${word} was refused (${d.reason})`);
    return { ...d.row, ...d.verdictColumns };
  }

  const EXPECT_STATE = { PASS: "PASS", FAIL: "FAIL", INCONCLUSIVE: "INCONCLUSIVE", ABANDONED: "INCONCLUSIVE" };

  for (const word of vw.VERDICT_WORDS) {
    it(`${word}: decideVerdictRow writes it whole and missionVerdictState reads ${EXPECT_STATE[word]} from it`, () => {
      const row = rowFor(word);
      assert.equal(row.verdict, word, "decideVerdictRow did not round-trip its own reported word");
      const state = ve.missionVerdictState(MISSION, row);
      assert.equal(state.state, EXPECT_STATE[word]);
    });
  }

  it("PASS, FAIL and INCONCLUSIVE render as three distinct states — the loop above proves each word's own reading; this pins that they disagree with each other", () => {
    const stateOf = (word) => ve.missionVerdictState(MISSION, rowFor(word)).state;
    const pass = stateOf("PASS");
    const fail = stateOf("FAIL");
    const inconclusive = stateOf("INCONCLUSIVE");
    assert.notEqual(pass, fail);
    assert.notEqual(pass, inconclusive);
    assert.notEqual(fail, inconclusive);
  });
});
