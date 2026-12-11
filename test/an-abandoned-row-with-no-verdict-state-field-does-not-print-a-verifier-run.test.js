/**
 * A SECOND ENTRANCE THE MORNING FIX COULD NOT SEE.
 *
 * `verdictStateOf` (MissionDetailView.jsx) has a fast path for a plane that
 * ships `verdict_state`, and a ROW-ONLY PATH for one that does not: with no
 * `verdict_state` field, a stored word of `INCONCLUSIVE` *or* `ABANDONED` in
 * `detail.verdict.verdict` folds to `"INCONCLUSIVE"` from the row alone —
 * supplying no `verdict_state_reason` at all, because there is nothing in the
 * row-only shape to carry one.
 *
 * That means an ABANDONED attempt read on a plane that has not shipped
 * `verdict_state` arrives at `verdictSentence` as `state: "INCONCLUSIVE",
 * reason: undefined` — exactly the shape
 * `an-abandoned-attempt-had-no-verifier-run-to-report.test.js` pins for the
 * NAMED-reason case, except here there is no name to match. The
 * `verdict_abandoned` arm added 2026-08-31 morning cannot see this attempt,
 * because the row-only path never gives it a reason to key on. Before the
 * SAME-DAY residual fix (the positive `verdict_inconclusive` match), this
 * shape fell through to the generic `state === "INCONCLUSIVE"` arm and kept
 * printing "The verifier ran and could not reach a decision." for months —
 * which is exactly the defect class this file exists to close off for good.
 *
 * NOTHING ON THE LIVE PLANE MOVES TODAY: `verdict-evidence.ts:341` always
 * ships a `state_reason` string beside an INCONCLUSIVE `verdict_state`, so
 * the fast path is what today's Edge actually sends. This file pins the
 * row-only path anyway, because it is the shape that hid the original defect
 * for months and nothing stops a future payload — an older cached response,
 * a partial migration, a client built against a stale schema — from taking
 * it again.
 *
 * Exercises `verdictStateOf` AND `verdictSentence` together, end to end, so
 * the pin is against the real composition the component performs
 * (`verdictSentence(verdictStateOf(detail), settled, detail.verdict_state_reason, readFailed)`),
 * not just against a hand-picked pair of arguments.
 *
 * Reaches both non-exported-adjacent helpers the same way the sibling files
 * do: slice MissionDetailView.jsx from its first pure export to the
 * component's own default export and `new Function` the slice.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MISSION_VIEW = join(ROOT, "src/components/os/views/MissionDetailView.jsx");

function loadHelpers() {
  const src = readFileSync(MISSION_VIEW, "utf8");
  const start = src.indexOf("export const LEDGER_COST_SOURCES");
  const end = src.indexOf("export default function MissionDetailView");
  assert.ok(start >= 0 && end > start, "verdictStateOf/verdictSentence moved out of MissionDetailView.jsx");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function(`${slice}\nreturn { verdictStateOf, verdictSentence };`);
  return fn();
}

const { verdictStateOf, verdictSentence } = loadHelpers();

/** A mission_detail payload with NO `verdict_state` field anywhere — the row-only path. */
function rowOnlyPayload(storedWord) {
  return {
    id: "m1",
    verdicts_loaded: true,
    // no verdict_state, no verdict_state_source, no verdict_state_reason
    verdict: { verdict: storedWord, passed: false },
  };
}

describe("verdictStateOf's row-only path folds ABANDONED into INCONCLUSIVE with no reason to carry the distinction", () => {
  it("a stored ABANDONED word, with no verdict_state field, resolves to INCONCLUSIVE", () => {
    const state = verdictStateOf(rowOnlyPayload("ABANDONED"));
    assert.equal(state, "INCONCLUSIVE");
  });

  it("CONTROL — a stored INCONCLUSIVE word takes the identical path to the identical state", () => {
    const state = verdictStateOf(rowOnlyPayload("INCONCLUSIVE"));
    assert.equal(state, "INCONCLUSIVE");
  });

  it("the payload itself carries no verdict_state_reason for this shape — there is nothing to key an arm on", () => {
    const payload = rowOnlyPayload("ABANDONED");
    assert.equal(payload.verdict_state_reason, undefined);
  });
});

describe("composed end to end: an ABANDONED row-only attempt must not print the verifier-ran sentence", () => {
  it("verdictStateOf + verdictSentence together do not claim a verifier ran for a row-only ABANDONED attempt", () => {
    const payload = rowOnlyPayload("ABANDONED");
    const state = verdictStateOf(payload);
    const reason = payload.verdict_state_reason; // undefined — the row-only path supplies none
    const settled = true;
    const readFailed = false;
    const text = verdictSentence(state, settled, reason, readFailed);
    assert.doesNotMatch(
      text,
      /verifier ran/,
      `an ABANDONED attempt with no verdict_state field printed a run nobody observed: ${JSON.stringify(text)}`,
    );
    assert.equal(
      text,
      "A verdict row is present but does not say whether it passed. That is unreadable, not a pass.",
    );
  });

  it("CONTROL — the identical row-only composition for a genuine INCONCLUSIVE also lands on the residual, "
    + "which is honest: the row-only path cannot distinguish a real INCONCLUSIVE from an ABANDONED one either, "
    + "and the claim-less sentence is true of both", () => {
    const payload = rowOnlyPayload("INCONCLUSIVE");
    const state = verdictStateOf(payload);
    const text = verdictSentence(state, true, payload.verdict_state_reason, false);
    assert.doesNotMatch(text, /verifier ran/);
    assert.equal(
      text,
      "A verdict row is present but does not say whether it passed. That is unreadable, not a pass.",
    );
  });

  it("CONTROL — the fast path (verdict_state shipped) for the same ABANDONED row still gets the named, honest sentence", () => {
    const payload = {
      id: "m1",
      verdicts_loaded: true,
      verdict_state: "INCONCLUSIVE",
      verdict_state_reason: "verdict_abandoned",
      verdict: { verdict: "ABANDONED", passed: false },
    };
    const state = verdictStateOf(payload);
    const text = verdictSentence(state, true, payload.verdict_state_reason, false);
    assert.equal(text, "The attempt stopped and the work was not graded. That is not a pass.");
  });
});
