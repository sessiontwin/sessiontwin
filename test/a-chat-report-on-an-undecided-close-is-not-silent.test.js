/**
 * THE CHAT PROGRESS REPORT WAS SILENT FOREVER ON AN INCONCLUSIVE CLOSE.
 *
 * `morning` maps INCONCLUSIVE and ABANDONED to mission status `inconclusive`
 * and calls close, then verify. Until the verdict row lands — or for good, if
 * the verify call fails — `formatMissionReport` had no arm for that status and
 * returned null. The chat watch then appended nothing, never set `done`, never
 * called `onEffectComplete`, and polled every 5 s for the life of the page.
 *
 * And a mission_detail whose verdicts read FAILED (`verdicts_loaded: false`)
 * on a completed mission was told "waiting on verify" — a claim about the
 * verifier that nothing measured. The grade is Unknown, and it says so.
 * (audit F23)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatMissionReport } from "../src/lib/employee-work-order.js";

test("an inconclusive close with no verdict row yet ends the watch with a sentence", () => {
  const r = formatMissionReport({ mission: { status: "inconclusive", goal: "Add a /login page" }, verdict: null, steps: [] });
  assert.ok(r, "an inconclusive close returned null — the chat says nothing and polls forever");
  assert.equal(r.done, true, `an inconclusive close is terminal: ${JSON.stringify(r)}`);
  assert.match(r.text, /Could not tell — the check did not decide/);
  assert.match(r.text, /Add a \/login page/);
  assert.doesNotMatch(r.text, /Stopped|did not pass/, "an undecided close is not told as a failure");
});

test("a completed mission whose verdicts read failed is Unknown, not 'waiting on verify'", () => {
  const r = formatMissionReport({
    mission: { status: "completed", goal: "Add a /login page" },
    verdict: null,
    verdicts_loaded: false,
    verdicts_error: "the verdicts could not be read",
  });
  assert.doesNotMatch(r.text, /waiting on verify/, r.text);
  assert.match(r.text, /Unknown/, r.text);
  assert.equal(r.done, false, "a failed read may answer next tick — keep watching");
});

test("CONTROL: a completed mission whose verdicts were read and hold nothing yet is still waiting on verify", () => {
  const r = formatMissionReport({
    mission: { status: "completed", goal: "Add a /login page" },
    verdict: null,
    verdicts_loaded: true,
  });
  assert.match(r.text, /waiting on verify/);
  assert.equal(r.done, false);
});
