/**
 * THE MORNING SENTENCE'S GUARD, THREE HOLES (audit F77, 2026-09-28).
 *
 *   · Success-shaped words were not guarded at all: against facts carrying
 *     only a FAIL, "The mission succeeded and the work is done." came back
 *     ok:true. "succeeded" / "done" / "worked" / "fixed" / "completed"
 *     describe a PASS, and are now licensed ONLY by a verdict whose own
 *     verdict word is PASS (or "verified" / "proven") — never by a mission
 *     title, an outcome line or a blocked line that happens to contain one
 *     ("FAIL Fixed login bug" licensed "succeeded" in the first attempt).
 *   · The digit whitelist ignored number words: "Two missions succeeded." with
 *     empty facts was ok:true. A spelled-out number is held to the same
 *     whitelist as a digit.
 *   · The prompt tells the model "nothing was verified" is a good morning
 *     sentence when true, and the guard refused exactly that sentence
 *     (`asserts "verified"`). It is now accepted when the facts carry no
 *     verdict at all — and only then.
 *
 * And the honest sentences stay sayable: a NEGATED success word ("did not
 * complete", "Nothing was done", "Nothing is fixed yet") is not a claim of
 * success, and refusing it (the first attempt did) refused the truth.
 *
 * `proposeNarrative` has no caller in lib/ or bin/ yet, so all of this was
 * latent; it would have shipped the day it was wired.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { narrativeFacts, validateNarrative } from "../lib/brief-narrative.js";

test("'succeeded' and 'done' are refused against facts that carry only a FAIL", () => {
  const failed = narrativeFacts({ verdicts: ["FAIL"] });
  const got = validateNarrative("Nothing needs you. The mission succeeded and the work is done.", failed);
  assert.equal(got.ok, false, "a success claim over a FAIL verdict was accepted");
  for (const line of ["It worked.", "The bug is fixed.", "The objective completed."]) {
    assert.equal(validateNarrative(line, failed).ok, false, `must refuse over a FAIL: "${line}"`);
  }
});

test("a mission title, outcome or blocked line cannot license a success word over a FAIL", () => {
  const cases = [
    [{ verdicts: ["FAIL Fixed login bug"] }, "The mission succeeded."],
    [{ verdicts: ["FAIL Fixed login bug"] }, "The login bug is fixed."],
    [{ verdicts: ["FAIL Complete the onboarding"] }, "The onboarding is complete."],
    [{ verdicts: ["FAIL Verify the login flow"] }, "It worked."],
    [{ verdicts: ["FAIL auth"], blocked: ["deploy marked done by hand"] }, "The work is done."],
    [{ verdicts: ["FAIL auth"], outcome: "mission completed" }, "The mission completed."],
  ];
  for (const [facts, line] of cases) {
    const got = validateNarrative(line, narrativeFacts(facts));
    assert.equal(got.ok, false, `licensed by a title, not a PASS: ${JSON.stringify(facts)} → "${line}"`);
  }
});

test("a negated success word is an honest sentence and is accepted over a FAIL", () => {
  const failed = narrativeFacts({ verdicts: ["FAIL auth mission"] });
  for (const line of [
    "The auth mission failed and did not complete.",
    "Nothing was done overnight.",
    "Nothing is fixed yet.",
    "The login bug has not been fixed.",
    "It never worked.",
  ]) {
    const got = validateNarrative(line, failed);
    assert.equal(got.ok, true, `honest negation refused: "${line}" — ${got.reason}`);
  }
});

test("negation is read narrowly — a nearby 'no' or 'nothing' does not unlock a success claim", () => {
  const failed = narrativeFacts({ verdicts: ["FAIL auth mission"] });
  for (const line of [
    "No doubt the mission succeeded.",
    "Nothing needs you and the mission succeeded.",
    "Nothing was done wrong; the mission succeeded.",
    "It is not surprising that it worked.",
    "Not only did it complete, it worked.",
  ]) {
    assert.equal(validateNarrative(line, failed).ok, false, `a success claim slipped past as negation: "${line}"`);
  }
});

test("a success word is still describable when the facts carry a PASS", () => {
  const passed = narrativeFacts({ verdicts: ["PASS auth mission"], objectivesClosed: 1 });
  const got = validateNarrative("The auth mission succeeded and is done.", passed);
  assert.equal(got.ok, true, got.reason);
  const verified = narrativeFacts({ verdicts: ["verified checkout flow"] });
  assert.equal(validateNarrative("The checkout flow worked.", verified).ok, true);
});

test("a spelled-out number is held to the same whitelist as a digit", () => {
  const empty = narrativeFacts({});
  const got = validateNarrative("Two missions ran overnight.", empty);
  assert.equal(got.ok, false, "'Two' with no 2 in the evidence was accepted");
  assert.match(got.reason, /the number two is not in the evidence/i);

  const many = narrativeFacts({ objectivesClosed: 25, decisionsWaiting: 1 });
  assert.equal(validateNarrative("Twenty-five objectives closed and one decision waits for you.", many).ok, true);
  assert.equal(validateNarrative("A hundred checks ran.", many).ok, false, "a round quantity nobody counted");
});

test("the prompt's own honest sentence is accepted when no verdict exists", () => {
  const none = narrativeFacts({ outcome: "nothing finished" });
  const got = validateNarrative("Nothing needs you. Nothing was verified overnight.", none);
  assert.equal(got.ok, true, got.reason);
  // …and only the negated phrase: the affirmative is still refused.
  assert.equal(validateNarrative("The work was verified overnight.", none).ok, false);
});
