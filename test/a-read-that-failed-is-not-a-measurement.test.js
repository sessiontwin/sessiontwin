/**
 * A read that failed is UNKNOWN. A read that succeeded and found nothing is
 * UNVERIFIED. They must never render alike — 85fc131, 8233e07, 9ba742e.
 *
 *   UNVERIFIED       we looked, nobody graded it. A measurement.
 *   UNKNOWN/unreadable  we could not look. Not a measurement.
 *
 * Same law for steps: "this mission recorded no steps" is a measurement;
 * "we could not read the steps" is not, and a vanishing Progress section
 * asserts the first while meaning the second.
 *
 * Distinguishing observable, the whole reason this file exists:
 *   healthy   {verdicts_loaded: 0} / {steps_loaded: 0} read as a SUCCESSFUL
 *             read with zero rows (UNVERIFIED / the honest empty sentence).
 *   broken    the same zero-row payload reads as UNREADABLE, because
 *             `verdicts_loaded` / `steps_loaded` were ROW COUNTS before
 *             2026-08-30 and `!loaded` treats an honest 0 as a failed read —
 *             inverting exactly the distinction this wave added.
 *
 * Mutation: use `!loaded` in place of `=== false`, drop the read-failed check
 * that runs before any row is examined, let the unreadable arm fall through
 * to the ordinary sentence, or let `gradeWord` ignore `verdict_state_source`
 * → this file goes red. Proved by mutation, scratchpad only, before this file
 * was written — see the task report for the control/mutant table.
 *
 * Reaches the non-exported pieces of MissionDetailView.jsx the same way
 * test/mission-cost-truth.test.js does: slice the file from
 * `export const LEDGER_COST_SOURCES` to the default export and `new
 * Function` it. `verdictReadFailed` and `stepsReadFailed` are exported and
 * could be imported directly, but the helpers around them (verdictStateOf,
 * verdictSentence, stepsSentence, the two sentence constants) live in the
 * same JSX-bearing file and share the one working idiom for reaching it.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { missionHonestyWords } from "../src/lib/os-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MISSION_VIEW = join(ROOT, "src/components/os/views/MissionDetailView.jsx");
const EMPLOYEE_VIEW = join(ROOT, "src/components/os/views/EmployeeDetailView.jsx");
const OS_PRESENTATION = join(ROOT, "src/lib/os-presentation.js");

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

function loadViewHonesty() {
  const src = readFileSync(MISSION_VIEW, "utf8");
  const start = src.indexOf("export const LEDGER_COST_SOURCES");
  const end = src.indexOf("export default function MissionDetailView");
  assert.ok(start >= 0 && end > start, "read/verdict/steps honesty helpers missing from MissionDetailView");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function(
    `${slice}\nreturn {
      verdictReadFailed, verdictStateOf, verdictTone, verdictSentence,
      stepsReadFailed, stepsSentence,
      VERDICT_UNREADABLE_SENTENCE, STEPS_UNREADABLE_SENTENCE, COULD_NOT_LOOK,
      unreadableSentence, VERDICT_STATES,
    };`,
  );
  return fn();
}

const missionSrc = readFileSync(MISSION_VIEW, "utf8");
const missionCode = stripComments(missionSrc);
const employeeSrc = readFileSync(EMPLOYEE_VIEW, "utf8");
const employeeCode = stripComments(employeeSrc);
const osSrc = readFileSync(OS_PRESENTATION, "utf8");
const osCode = stripComments(osSrc);
const honesty = loadViewHonesty();

// ---------------------------------------------------------------------
// THE TRAP: verdicts_loaded / steps_loaded are READ-SUCCESS flags, not row
// counts, and `0` is a measured absence — never truthiness-tested.
// ---------------------------------------------------------------------
describe("the trap: a measured zero must never read as an unreadable plane", () => {
  it("source shape — verdictReadFailed uses === false, never truthiness, on verdicts_loaded", () => {
    assert.match(missionCode, /o\.verdicts_loaded\s*===\s*false/,
      "verdictReadFailed must test verdicts_loaded === false");
    assert.doesNotMatch(missionCode, /!\s*[\w.$]*verdicts_loaded\b/,
      "no truthiness test on verdicts_loaded anywhere in the file — 0 is a measured absence, not a failed read");
  });

  it("source shape — stepsReadFailed uses === false, never truthiness, on steps_loaded", () => {
    assert.match(missionCode, /payload\.steps_loaded\s*===\s*false/,
      "stepsReadFailed must test steps_loaded === false");
    assert.doesNotMatch(missionCode, /!\s*[\w.$]*steps_loaded\b/,
      "no truthiness test on steps_loaded anywhere in the file — 0 is a measured absence, not a failed read");
  });

  it("EmployeeDetailView carries no second, truthiness-shaped opinion either", () => {
    assert.doesNotMatch(employeeCode, /!\s*[\w.$]*verdicts_loaded\b/);
    assert.doesNotMatch(employeeCode, /!\s*[\w.$]*steps_loaded\b/);
  });

  it("PINNED: {verdicts_loaded: 0} is a successful read with zero rows", () => {
    assert.equal(honesty.verdictReadFailed({ verdicts_loaded: 0, verdict: null }), false);
    assert.equal(honesty.verdictStateOf({ verdicts_loaded: 0, verdict: null }), "UNVERIFIED");
  });

  it("PINNED: {steps_loaded: 0} is a successful read with zero rows", () => {
    assert.equal(honesty.stepsReadFailed({ steps_loaded: 0, steps: [] }), false);
  });

  it("verdicts_loaded: false (the real failure signal) IS caught, on the payload and on nested cards", () => {
    assert.equal(honesty.verdictReadFailed({ verdicts_loaded: false }), true);
    assert.equal(honesty.verdictReadFailed({ card: { verdicts_loaded: false } }), true);
    assert.equal(honesty.verdictReadFailed({ mission_card: { verdicts_loaded: false } }), true);
  });

  it("steps_loaded: false (the real failure signal) IS caught", () => {
    assert.equal(honesty.stepsReadFailed({ steps_loaded: false }), true);
    assert.equal(honesty.stepsReadFailed({ steps_loaded: false, steps: [] }), true);
  });
});

// ---------------------------------------------------------------------
// RULE 0: a read the plane reports as failed outranks every row and word —
// checked BEFORE the "no row" absence rule, so UNKNOWN never falls through
// into UNVERIFIED (VERDICT_STATES deliberately has no UNKNOWN member).
// ---------------------------------------------------------------------
describe("verdictReadFailed / verdictStateOf: rule 0 outranks the absence rule", () => {
  it("verdict_state: UNKNOWN does not fall through VERDICT_STATES membership into UNVERIFIED", () => {
    assert.equal(honesty.verdictReadFailed({ verdict_state: "UNKNOWN", verdict: null }), true);
    assert.equal(honesty.verdictStateOf({ verdict_state: "UNKNOWN", verdict: null }), null,
      "must be Unknown (null), never UNVERIFIED — VERDICT_STATES has no UNKNOWN member on purpose");
  });

  it("verdict_state_source: unreadable is enough on its own", () => {
    assert.equal(honesty.verdictReadFailed({ verdict_state_source: "unreadable", verdict: null }), true);
    assert.equal(honesty.verdictStateOf({ verdict_state_source: "unreadable", verdict: null }), null);
  });

  it("verdict_state_reason: verdict_read_failed is enough on its own", () => {
    assert.equal(honesty.verdictReadFailed({ verdict_state_reason: "verdict_read_failed" }), true);
  });

  it("verdict === null alone is NOT read as a failure — that is rule 3's absence, not rule 0's ignorance", () => {
    assert.equal(honesty.verdictReadFailed({ verdict: null }), false);
    assert.equal(honesty.verdictStateOf({ verdict: null }), "UNVERIFIED");
  });

  it("a genuinely graded mission is unaffected: PASS renders PASS, pill tone ok", () => {
    assert.equal(honesty.verdictStateOf({ verdict: { passed: true } }), "PASS");
    assert.equal(honesty.verdictTone("PASS"), "ok");
    assert.equal(honesty.verdictStateOf({ verdict: { passed: false } }), "FAIL");
  });
});

// ---------------------------------------------------------------------
// verdictSentence: one failed-read sentence, and it outranks every arm,
// including a reason string and a state that would otherwise print.
// ---------------------------------------------------------------------
describe("verdictSentence: the failed-read sentence outranks every other arm", () => {
  it("readFailed=true wins even if state/reason look like something else", () => {
    assert.equal(honesty.verdictSentence("PASS", true, null, true), honesty.VERDICT_UNREADABLE_SENTENCE);
    assert.equal(honesty.verdictSentence("UNVERIFIED", false, "ledger_not_bound", true), honesty.VERDICT_UNREADABLE_SENTENCE);
  });

  it("reason=verdict_read_failed wins on its own, without the boolean", () => {
    assert.equal(honesty.verdictSentence(null, true, "verdict_read_failed", undefined), honesty.VERDICT_UNREADABLE_SENTENCE);
  });

  it("no row, read OK: the UNVERIFIED sentence — settled and running are worded differently", () => {
    const settled = honesty.verdictSentence("UNVERIFIED", true, null, false);
    const running = honesty.verdictSentence("UNVERIFIED", false, null, false);
    assert.match(settled, /Nothing graded it/);
    assert.match(running, /Nothing has graded this mission/);
    assert.notEqual(settled, honesty.VERDICT_UNREADABLE_SENTENCE);
    assert.notEqual(running, honesty.VERDICT_UNREADABLE_SENTENCE);
  });

  it("PINNED: VERDICT_UNREADABLE_SENTENCE is byte-identical to the literal introduced in 85fc131", () => {
    const expected = "The verdict record could not be read for this mission, so nothing here knows whether it was graded."
      + " This is not “nobody graded it” — that would be a measurement. Nobody could look.";
    assert.equal(honesty.VERDICT_UNREADABLE_SENTENCE, expected);
    // and it must be built from the shared shape, not a private restatement
    assert.equal(
      honesty.VERDICT_UNREADABLE_SENTENCE,
      honesty.unreadableSentence(
        "The verdict record could not be read for this mission, so nothing here knows whether it was graded.",
        "nobody graded it",
      ),
    );
  });

  it("PINNED: 'Nobody could look.' appears in exactly one place in MissionDetailView.jsx", () => {
    const occurrences = missionCode.match(/Nobody could look\./g) || [];
    assert.equal(occurrences.length, 1,
      "two surfaces explaining one fact in two ways is the drift this wave closed — COULD_NOT_LOOK must be the only source");
  });

  it("VERDICT_STATES deliberately has no UNKNOWN member (the membership test rule 0 protects against)", () => {
    assert.deepEqual(honesty.VERDICT_STATES, ["PASS", "FAIL", "INCONCLUSIVE", "UNVERIFIED"]);
    assert.ok(!honesty.VERDICT_STATES.includes("UNKNOWN"));
  });
});

// ---------------------------------------------------------------------
// stepsReadFailed / stepsSentence: the same law, a different table.
// ---------------------------------------------------------------------
describe("stepsReadFailed / stepsSentence: the same law, a different table", () => {
  it("a read that happened and found rows is not a failure", () => {
    assert.equal(honesty.stepsReadFailed({ steps_loaded: true, steps: [{ title: "a" }] }), false);
  });

  it("steps_error alone (no boolean) is enough to call the read failed", () => {
    assert.equal(honesty.stepsReadFailed({ steps_error: "SELECT timed out" }), true);
    assert.equal(honesty.stepsReadFailed({ steps_error: "   " }), false, "whitespace-only is not an error");
    assert.equal(honesty.stepsReadFailed({ steps_error: null }), false);
  });

  it("read OK + zero steps: the honest 'read and empty' sentence, settled vs running worded differently", () => {
    const settled = honesty.stepsSentence(false, true);
    const running = honesty.stepsSentence(false, false);
    assert.match(settled, /closed with no steps on record/);
    assert.match(running, /No steps are on record yet/);
    assert.notEqual(settled, honesty.STEPS_UNREADABLE_SENTENCE);
    assert.notEqual(running, honesty.STEPS_UNREADABLE_SENTENCE);
  });

  it("read FAILED: always the unreadable sentence, regardless of settled", () => {
    assert.equal(honesty.stepsSentence(true, true), honesty.STEPS_UNREADABLE_SENTENCE);
    assert.equal(honesty.stepsSentence(true, false), honesty.STEPS_UNREADABLE_SENTENCE);
  });

  it("STEPS_UNREADABLE_SENTENCE and VERDICT_UNREADABLE_SENTENCE both end in the one shared phrase, not a private restatement", () => {
    assert.ok(honesty.VERDICT_UNREADABLE_SENTENCE.endsWith(honesty.COULD_NOT_LOOK));
    assert.ok(honesty.STEPS_UNREADABLE_SENTENCE.endsWith(honesty.COULD_NOT_LOOK));
    assert.notEqual(honesty.VERDICT_UNREADABLE_SENTENCE, honesty.STEPS_UNREADABLE_SENTENCE,
      "different tables, so the sentences differ in their first half");
  });
});

// ---------------------------------------------------------------------
// MissionDetailView JSX shape: a failed verdict read drops the evidence
// rows — it does not paint six rows Unknown, which would read as a record
// that happened to be empty rather than a record nobody fetched.
// ---------------------------------------------------------------------
describe("MissionDetailView: a failed verdict read drops the evidence rows", () => {
  it("pill className is always derived from vTone, never a hardcoded ok/danger", () => {
    const pillPattern = 'className={vTone ? `pill ${vTone}` : "pill"}';
    assert.ok(missionCode.includes(pillPattern), "pill markup must derive its class from vTone");
  });

  it("no <dt> evidence row renders between the vUnreadable branch and the real evidence <dl>", () => {
    const veIdx = missionCode.indexOf("Verdict evidence");
    const ternaryIdx = missionCode.indexOf("vUnreadable ? (", veIdx);
    const explainIdx = missionCode.indexOf(
      "Duration, spend, skills, pack digest and self-critique are", veIdx,
    );
    const dlIdx = missionCode.indexOf('<dl className="kv">', veIdx);
    const durationDtIdx = missionCode.indexOf("<dt>Duration</dt>", veIdx);

    assert.ok(veIdx > 0, "Verdict evidence section not found");
    assert.ok(ternaryIdx > veIdx, "vUnreadable branch not found in the evidence section");
    assert.ok(explainIdx > ternaryIdx, "the drop-explanation sentence must sit inside the vUnreadable branch");
    assert.ok(dlIdx > explainIdx, "the evidence <dl> must render AFTER the vUnreadable branch, in the else arm");
    assert.ok(durationDtIdx > dlIdx, "Duration row must be inside the real evidence <dl>");

    const droppedSlice = missionCode.slice(ternaryIdx, dlIdx);
    assert.doesNotMatch(droppedSlice, /<dt>/,
      "the vUnreadable branch must not render any evidence <dt> rows as Unknown");
  });

  it("the plane's own error is shown verbatim in the dropped-evidence branch", () => {
    assert.ok(missionCode.includes("The plane reported: <code>{vReadError}</code>"));
    assert.match(missionCode, /const vReadError = vUnreadable \? namedText\(detail\.verdicts_error\) : null;/);
  });
});

// ---------------------------------------------------------------------
// MissionDetailView JSX shape: Progress renders in exactly one of three
// ways (unreadable, measured-empty, real list) and the summary-card
// timeline fallback is fenced strictly behind "no read happened at all".
// ---------------------------------------------------------------------
describe("MissionDetailView: Progress is unreadable, measured-empty, or a real list — never a fourth thing", () => {
  it("the section only appears when there is something TRUE to say", () => {
    assert.ok(missionCode.includes(
      "(steps.length > 0 || stepsUnreadable || stepsMeasuredEmpty) &&",
    ));
  });

  it("stepsUnreadable is checked before stepsMeasuredEmpty, which is checked before the real list", () => {
    const gateIdx = missionCode.indexOf("steps.length > 0 || stepsUnreadable || stepsMeasuredEmpty");
    const progHeadIdx = missionCode.indexOf("Progress</h2>", gateIdx);
    const unreadableIdx = missionCode.indexOf("stepsUnreadable ? (", progHeadIdx);
    const measuredEmptyIdx = missionCode.indexOf("stepsMeasuredEmpty ? (", unreadableIdx);
    const listIdx = missionCode.indexOf("steps.map((s, i)", measuredEmptyIdx);
    const errorLineIdx = missionCode.indexOf("The plane reported: <code>{stepsReadError}</code>");

    assert.ok(gateIdx > 0);
    assert.ok(progHeadIdx > gateIdx);
    assert.ok(unreadableIdx > progHeadIdx, "stepsUnreadable branch must exist under Progress");
    assert.ok(measuredEmptyIdx > unreadableIdx, "stepsMeasuredEmpty must be checked after stepsUnreadable");
    assert.ok(listIdx > measuredEmptyIdx, "the real step list must be the last (else) arm");
    assert.ok(
      errorLineIdx > unreadableIdx && errorLineIdx < measuredEmptyIdx,
      "the plane's steps_error must render only inside the stepsUnreadable branch",
    );
  });

  it("m.timeline is referenced exactly once, and only behind noLedgerRead — never behind stepsMeasuredEmpty or stepsUnreadable", () => {
    assert.match(
      missionCode,
      /const ledgerSteps = !stepsUnreadable && Array\.isArray\(detail\?\.steps\) \? detail\.steps : null;/,
    );
    assert.match(
      missionCode,
      /const stepsMeasuredEmpty = ledgerSteps !== null && ledgerSteps\.length === 0;/,
    );
    assert.match(
      missionCode,
      /const noLedgerRead = !stepsUnreadable && ledgerSteps === null;/,
    );
    assert.ok(missionCode.includes(
      ": (noLedgerRead ? (m.timeline?.map((t) => t.title) || []) : []);",
    ), "m.timeline may only be read inside the noLedgerRead branch of the steps derivation");

    const timelineOccurrences = (missionCode.match(/m\.timeline/g) || []).length;
    assert.equal(timelineOccurrences, 1,
      "m.timeline must be referenced exactly once — a second reference is a second, unfenced door to the summary fallback");
  });

  it("PINNED: {steps_loaded: 0} never reaches noLedgerRead — it is a real read, not an unread plane", () => {
    // stepsReadFailed(false) + Array.isArray([]) === true reproduces the
    // component's own derivation: ledgerSteps = [], noLedgerRead = false.
    assert.equal(honesty.stepsReadFailed({ steps_loaded: 0, steps: [] }), false);
    const ledgerSteps = Array.isArray([]) ? [] : null;
    assert.equal(ledgerSteps !== null, true, "a measured-empty read must produce ledgerSteps = [], not null");
  });
});

// ---------------------------------------------------------------------
// gradeWord / missionHonestyWords (os-presentation.js, 8233e07): a read
// that failed grades no mission card at all — but the run word (state,
// state_label, run_state) is untouched.
// ---------------------------------------------------------------------
describe("gradeWord: a verdict read that failed grades no mission card, and leaves the run word alone", () => {
  const base = { status: "completed", run_state: "completed", verdict_label: "PASS" };

  it("without the unreadable signal, PASS renders (sanity — the guard has something to suppress)", () => {
    const w = missionHonestyWords(base);
    assert.equal(w.verified_label, "PASS");
  });

  it("verdict_state_source: unreadable suppresses the grade word; run word untouched", () => {
    const w = missionHonestyWords({ ...base, verdict_state_source: "unreadable" });
    const control = missionHonestyWords(base);
    assert.equal(w.verified_label, null);
    assert.equal(w.state_label, control.state_label);
    assert.equal(w.run_state, control.run_state);
    assert.equal(w.state, control.state);
  });

  it("verdict_state: UNKNOWN suppresses the grade word; run word untouched", () => {
    const w = missionHonestyWords({ ...base, verdict_state: "UNKNOWN" });
    const control = missionHonestyWords(base);
    assert.equal(w.verified_label, null);
    assert.equal(w.state_label, control.state_label);
    assert.equal(w.run_state, control.run_state);
  });

  it("a merely UNVERIFIED (not unreadable) card still grades — the guard is specific to unreadable, not to absence", () => {
    const w = missionHonestyWords({ status: "completed", run_state: "completed", verdict_label: "UNVERIFIED" });
    assert.equal(w.verified_label, "UNVERIFIED");
  });

  it("source shape: gradeWord checks verdict_state_source / verdict_state and deliberately does not consult verdicts_loaded", () => {
    const start = osCode.indexOf("function gradeWord(card) {");
    assert.ok(start >= 0, "gradeWord not found in os-presentation.js");
    const end = osCode.indexOf("\n}\n", start);
    assert.ok(end > start, "could not isolate gradeWord's body");
    const body = osCode.slice(start, end);
    assert.match(body, /verdict_state_source === "unreadable"/);
    assert.match(body, /verdict_state === "UNKNOWN"/);
    assert.doesNotMatch(body, /verdicts_loaded/,
      "verdicts_loaded is a row count on some producers — 0 must not be read as unreadable here either");
  });
});

// ---------------------------------------------------------------------
// EmployeeDetailView: one derivation, not a second opinion — it imports the
// same helpers rather than re-deriving verdict/steps honesty, and its
// Progress panel takes the same three-way shape.
// ---------------------------------------------------------------------
describe("EmployeeDetailView: imports the one derivation, does not re-implement it", () => {
  it("imports verdict/steps honesty helpers from MissionDetailView.jsx", () => {
    assert.match(employeeSrc, /from "\.\/MissionDetailView\.jsx"/);
    for (const name of [
      "verdictStateOf", "verdictTone", "verdictReadFailed",
      "VERDICT_UNREADABLE_SENTENCE", "stepsReadFailed", "stepsSentence",
    ]) {
      assert.match(employeeSrc, new RegExp(`\\b${name}\\b`), `must import ${name}`);
    }
  });

  it("does not carry a second implementation of any of them", () => {
    assert.doesNotMatch(employeeCode, /function verdictStateOf/);
    assert.doesNotMatch(employeeCode, /function verdictReadFailed/);
    assert.doesNotMatch(employeeCode, /function stepsReadFailed/);
    assert.doesNotMatch(employeeCode, /function stepsSentence/);
  });

  it("Progress panel: stepsUnreadable, then the measured-empty read, then the real list — same order as MissionDetailView", () => {
    const unreadableIdx = employeeCode.indexOf("stepsUnreadable ? (");
    const measuredEmptyIdx = employeeCode.indexOf("ledgerSteps !== null && steps.length === 0 ? (", unreadableIdx);
    const nothingRanIdx = employeeCode.indexOf("Nothing has run yet", unreadableIdx);
    const progressDivIdx = employeeCode.indexOf('<div className="progress">', unreadableIdx);

    assert.ok(unreadableIdx > 0, "stepsUnreadable branch not found");
    assert.ok(measuredEmptyIdx > unreadableIdx, "measured-empty branch must come after stepsUnreadable");
    assert.ok(nothingRanIdx > measuredEmptyIdx,
      "'Nothing has run yet' (a claim with no read at all) must come after the measured-empty branch, never before it");
    assert.ok(progressDivIdx > nothingRanIdx, "the real progress list must be the last arm");
  });

  it("the plane's steps_error renders verbatim in the failed-read branch", () => {
    assert.ok(employeeCode.includes(
      "The plane reported: <code>{String(detail.steps_error)}</code>",
    ));
  });

  it("VERDICT_UNREADABLE_SENTENCE is rendered, and named which Unknown it means — not a second wording", () => {
    assert.match(employeeCode, /\{vUnreadable && \(/);
    assert.ok(employeeCode.includes("{VERDICT_UNREADABLE_SENTENCE}"));
  });

  it("step_count in the evidence blob is null on a failed read, never the card's stale count", () => {
    assert.ok(employeeCode.includes(
      "step_count: ledgerSteps ? ledgerSteps.length : (stepsUnreadable ? null : (agent.step_count ?? null)),",
    ));
  });
});
