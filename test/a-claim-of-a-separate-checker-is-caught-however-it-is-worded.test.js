/**
 * RULE 9 AND RULE 13 FOR `test/claims-a-separate-checker.js`: the shared
 * reader of "someone other than the worker checked this" refuses each
 * restatement that walked past a word-matching guard on 2c4e7ac, each old
 * sentence, and each re-formatted copy — and leaves alone the honest
 * sentences that replaced them, so a guard built on it can go green.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

import { asRead, separateCheckerClaim } from "./claims-a-separate-checker.js";

describe("the claim of a separate checker is caught however it is worded", () => {
  it("the three rewordings that survived the word guards (M20, M23, M29)", () => {
    for (const s of [
      "Independently checked work",
      "A checker separate from the worker found the work did not pass.",
      "\"Ship the rounding fix\" was achieved and checked by a separate verifier",
    ]) assert.ok(separateCheckerClaim(s), `not caught: ${s}`);
  });

  it("the sentences each surface used to say", () => {
    for (const s of [
      "An independent verifier checked the work and it did not pass.",
      "An independent verifier could not decide.",
      "\"Ship the rounding fix\" was achieved and independently verified",
      "1 independent verdict confirmed the work, not the worker's own report.",
      "Objective achieved: 1 step(s), each closed on an independent verdict.",
      "All 2 step(s) closed on independent verification.",
      "Closed on an independent verdict: v-1.",
    ]) assert.ok(separateCheckerClaim(s), `not caught: ${s}`);
  });

  it("other ways of saying it", () => {
    for (const s of [
      "Checked by a third party",
      "Checked by a third-party grader",
      "Externally reviewed work",
      "An impartial reviewer passed it.",
      "Someone else checked the work and it passed.",
      "Another checker found the work did not pass.",
      "Graded by a distinct credential",
      "Checked by someone other than the worker",
      "The work was checked, not by the worker.",
      "Graded outside the worker",
      "A neutral grader looked at it.",
    ]) assert.ok(separateCheckerClaim(s), `not caught: ${s}`);
  });

  it("re-formatted: wrapped, re-spaced, re-cased, emphasised", () => {
    for (const s of [
      "Independently\nchecked   work",
      "A checker **separate** from the worker found the work did not pass.",
      "checked by a _separate_ verifier",
      "SOMEONE   ELSE checked it",
      "checked by a third -\n party",
    ]) assert.ok(separateCheckerClaim(s), `not caught: ${JSON.stringify(s)}`);
    assert.equal(asRead("a **b**\n  c"), "a b c");
  });

  it("CONTROL: the honest sentences that replaced them are left alone", () => {
    for (const s of [
      "Graded work",
      "The verifier checked the work and it did not pass.",
      "The verifier could not decide.",
      "The attempt stopped and the work was not graded.",
      "\"Ship the rounding fix\" was achieved, citing 1 Verdict",
      "Objective achieved: 2 step(s), each closed on a passing Verdict or a verified runtime snapshot.",
      "Achieved — no outcome summary was recorded.",
      "Verdict v1 passed (verifier cli://local, executor cli://claude-code).",
      "Closed on Verdict(s): v-1.",
    ]) assert.equal(separateCheckerClaim(s), null, `false alarm on: ${s}`);
  });

  it("RULE 11: nothing, or not a string, is not a claim and does not throw", () => {
    for (const v of [undefined, null, "", 0, {}]) assert.equal(separateCheckerClaim(v), null);
  });
});
