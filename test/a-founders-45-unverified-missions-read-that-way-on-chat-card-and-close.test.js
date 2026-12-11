/**
 * ACCEPTANCE-23 row 16, render half. The derivation half is MEASURED on the
 * hosted plane (`node scripts/criteria-15-16-17-hosted.mjs`, re-run
 * 2026-09-03): 280 missions, 56 with a verdict; of 80 completed, 45 are
 * UNVERIFIED. That is the majority of the plane's own closed history — a
 * founder who opens Missions, opens the chat for one of their employees, or
 * opens a single mission's detail page is more likely than not looking at an
 * UNVERIFIED mission. Nothing pinned, before this file, that any of the three
 * surfaces which read a mission's outcome actually says so rather than
 * showing it as plain "done".
 *
 * THE THREE SURFACES, each a pure function a React view renders from
 * (`src/components/os/`) — never a React component itself, per this file's
 * territory:
 *
 *   CARD  — `missionHonestyWords` / `missionHonestyLine`
 *           (src/lib/os-presentation.js), read by MissionsView.jsx,
 *           OverviewView.jsx, EmployeesView.jsx, EmployeeDetailView.jsx. The
 *           mission-card / employee-card line, e.g. "Done · UNVERIFIED".
 *
 *   CHAT  — `formatMissionReport` (src/lib/employee-work-order.js), read by
 *           EmployeeChatView.jsx's poll loop. The line an employee's chat
 *           thread prints about a mission's outcome.
 *
 *   CLOSE — `verdictStateOf` / `verdictSentence` / `verdictTone`
 *           (src/components/os/views/MissionDetailView.jsx). The mission's
 *           own closing/summary sentence on its detail page — "One sentence
 *           saying what the word means for THIS mission" per that function's
 *           own docstring — plus the pill tone the page colours it with.
 *           Reached the same way test/a-fifth-verdict-word-is-refused-not-
 *           displayed.test.js and test/a-read-that-failed-is-not-a-
 *           measurement.test.js already reach it: slice the file from its
 *           first pure export to the component's default export and `new
 *           Function` the slice, because node cannot parse the JSX around it
 *           and these three helpers are never edited here, only read.
 *
 * Four scenarios, on every surface: PASS renders PASS, FAIL renders FAIL, a
 * `completed` mission with NO verdict row never claims success (never a bare
 * "completed"/"Done" with nothing beside it, never a tick, never an empty
 * string), and a stored INCONCLUSIVE verdict renders as UNVERIFIED or
 * INCONCLUSIVE — never as FAIL and never as PASS. All four fixture shapes
 * are the real shapes each function's own call site hands it (verified
 * 2026-09-03 by executing each function directly against them before this
 * file was written), not an invented fourth shape for a mission row.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { missionHonestyWords, missionHonestyLine } from "../src/lib/os-presentation.js";
import { formatMissionReport } from "../src/lib/employee-work-order.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GOAL = "Round the tax total correctly";

/**
 * Same idiom as test/a-fifth-verdict-word-is-refused-not-displayed.test.js
 * and test/a-read-that-failed-is-not-a-measurement.test.js: slice
 * MissionDetailView.jsx from its first pure export to the component's
 * default export and `new Function` the slice, so these three never-edited
 * pure helpers can be called directly without asking node to parse JSX.
 */
function loadCloseSurface() {
  const path = join(ROOT, "src/components/os/views/MissionDetailView.jsx");
  const src = readFileSync(path, "utf8");
  const start = src.indexOf("export const LEDGER_COST_SOURCES");
  const end = src.indexOf("export default function MissionDetailView");
  assert.ok(start >= 0 && end > start, "verdictStateOf/verdictSentence/verdictTone moved out of MissionDetailView.jsx");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function(
    `${slice}\nreturn { verdictReadFailed, verdictStateOf, verdictTone, verdictSentence, VERDICT_STATES };`,
  );
  return fn();
}
const close = loadCloseSurface();

/** state/tone/sentence for a mission_detail-shaped payload, exactly as MissionDetailView derives them. */
function closeLine(detail, settled) {
  const readFailed = close.verdictReadFailed(detail);
  const state = readFailed ? null : close.verdictStateOf(detail);
  return {
    state,
    tone: close.verdictTone(state),
    sentence: close.verdictSentence(state, settled, detail.verdict_state_reason, readFailed),
  };
}

describe("CARD — missionHonestyWords/missionHonestyLine (src/lib/os-presentation.js)", () => {
  it("a PASS verdict renders PASS, and the card is marked verified", () => {
    const card = { status: "completed", run_state: "completed", verdict_label: "PASS", verdict_source: "verdict", verified: true };
    const w = missionHonestyWords(card);
    assert.equal(w.verified_label, "PASS");
    assert.equal(w.verified, true);
    assert.equal(missionHonestyLine(card), "Done · PASS");
  });

  it("a FAIL verdict renders FAIL, and the card is not marked verified", () => {
    const card = { status: "completed", run_state: "completed", verdict_label: "FAIL", verdict_source: "verdict", verified: false };
    const w = missionHonestyWords(card);
    assert.equal(w.verified_label, "FAIL");
    assert.equal(w.verified, false);
    assert.equal(missionHonestyLine(card), "Done · FAIL");
  });

  it("a completed mission with no verdict row renders UNVERIFIED, never a bare Done, never verified, never empty", () => {
    // The shape `gradeMission` (os-brief-edge.ts) stamps for a mission with no
    // verdict row at all: verdict_label "UNVERIFIED", verdict_source null,
    // verified null — never true, never false.
    const card = { status: "completed", run_state: "completed", verdict_label: "UNVERIFIED", verdict_source: null, verified: null };
    const w = missionHonestyWords(card);
    assert.equal(w.verified_label, "UNVERIFIED");
    assert.notEqual(w.verified, true, "a green tick — a mission nobody graded must never be marked verified");
    const line = missionHonestyLine(card);
    assert.ok(line, "the line must not be empty");
    assert.notEqual(line, "Done", "a bare run-state word with nothing beside it reads as an unqualified success");
    assert.match(line, /UNVERIFIED/);
  });

  it("a stored INCONCLUSIVE verdict renders UNVERIFIED, never FAIL and never PASS", () => {
    // gradeMission folds INCONCLUSIVE into verdict_label UNVERIFIED (the
    // closed three-word vocabulary this label carries has no fourth word),
    // and machine-claim.js gives INCONCLUSIVE its own run_state — not
    // COMPLETED, not BLOCKED.
    const card = {
      status: "inconclusive",
      run_state: "inconclusive",
      verdict_label: "UNVERIFIED",
      verdict_source: "verdict",
      verdict_word: "INCONCLUSIVE",
      verified: false,
    };
    const w = missionHonestyWords(card);
    assert.notEqual(w.verified_label, "PASS");
    assert.notEqual(w.verified_label, "FAIL");
    assert.equal(w.verified_label, "UNVERIFIED");
    const line = missionHonestyLine(card);
    assert.doesNotMatch(line, /\bPASS\b/);
    assert.doesNotMatch(line, /\bFAIL\b/);
  });
});

describe("CHAT — formatMissionReport (src/lib/employee-work-order.js), read by EmployeeChatView.jsx", () => {
  it("a PASS verdict renders as passed — done, applied, and distinct from FAIL/INCONCLUSIVE/no-verdict", () => {
    const r = formatMissionReport({ mission: { status: "completed", goal: GOAL }, verdict: { passed: true, verdict: "PASS" } });
    assert.equal(r.done, true);
    assert.equal(r.status, "applied");
    assert.doesNotMatch(r.text, /did not pass|not passed|inconclusive|waiting on verify/i);
  });

  it("a FAIL verdict renders as not passed", () => {
    const r = formatMissionReport({ mission: { status: "completed", goal: GOAL }, verdict: { passed: false, verdict: "FAIL" } });
    assert.equal(r.done, true);
    assert.match(r.text, /did not pass/i);
  });

  it("a completed mission with no verdict row is never marked done, never claims a pass, never an empty string", () => {
    const r = formatMissionReport({ mission: { status: "completed", goal: GOAL }, verdict: null });
    assert.ok(r.text, "the chat line must not be empty");
    assert.equal(r.done, false, "a green tick — a mission nobody graded must not be reported done");
    assert.doesNotMatch(r.text, /\bpassed\b/i, "no verdict exists, so nothing may claim it passed");
    assert.doesNotMatch(r.text, /^completed\b/i, "the raw status word is not a grade");
  });

  it("a stored INCONCLUSIVE verdict renders as inconclusive, never FAIL and never PASS", () => {
    const r = formatMissionReport({ mission: { status: "completed", goal: GOAL }, verdict: { passed: false, verdict: "INCONCLUSIVE" } });
    assert.ok(r.text);
    assert.match(r.text, /inconclusive/i);
    assert.doesNotMatch(r.text, /did not pass|not passed/i, "INCONCLUSIVE must not inherit FAIL's sentence");
    assert.doesNotMatch(r.text, /\bpassed\b/i, "INCONCLUSIVE must not inherit PASS's sentence");
  });
});

describe("CLOSE — verdictStateOf/verdictSentence/verdictTone (src/components/os/views/MissionDetailView.jsx)", () => {
  it("a PASS verdict renders PASS with the passing tone", () => {
    const c = closeLine({ verdict_state: "PASS", verdict: { passed: true } }, true);
    assert.equal(c.state, "PASS");
    assert.equal(c.tone, "ok");
  });

  it("a FAIL verdict renders FAIL with the failing tone", () => {
    const c = closeLine({ verdict_state: "FAIL", verdict: { passed: false } }, true);
    assert.equal(c.state, "FAIL");
    assert.equal(c.tone, "danger");
  });

  it("a completed mission with no verdict row renders UNVERIFIED, never the passing tone, never an empty sentence", () => {
    const c = closeLine({ verdict: null, verdicts_loaded: true }, true);
    assert.equal(c.state, "UNVERIFIED");
    assert.notEqual(c.tone, "ok", "a green tick — a mission with no verdict row must never wear PASS's tone");
    assert.ok(c.sentence, "the closing sentence must not be empty");
    assert.match(c.sentence, /no verdict/i);
    assert.doesNotMatch(c.sentence, /\bpassed\b/i);
  });

  it("a stored INCONCLUSIVE verdict renders UNVERIFIED or INCONCLUSIVE, never FAIL and never PASS", () => {
    const c = closeLine({ verdict_state: "INCONCLUSIVE", verdict_state_reason: "verdict_inconclusive", verdict: { verdict: "INCONCLUSIVE" } }, true);
    assert.ok(["UNVERIFIED", "INCONCLUSIVE"].includes(c.state), `expected UNVERIFIED or INCONCLUSIVE, got ${c.state}`);
    assert.notEqual(c.tone, "ok");
    assert.notEqual(c.tone, "danger");
    assert.ok(c.sentence, "the closing sentence must not be empty");
    assert.doesNotMatch(c.sentence, /it worked|it passed/i);
  });
});
