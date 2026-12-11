/**
 * A SUMMARY CANNOT SAY MORE THAN THE EVIDENCE.
 *
 * Prose is where "no invented PASS" dies quietly. A verdict is refused by the
 * runtime, checked by a separate process and signed into a chain — and then a
 * sentence says "everything went well overnight" and the founder believes
 * something nobody ever verified. The claim was never made in a field that could
 * be validated, so nothing caught it.
 *
 * `lib/brief-narrative.js` hands a model only facts that are already true and
 * then checks the reply BACK against them. These tests are that check, and they
 * are mostly written as attacks: the interesting cases are the ones where the
 * model returns something plausible, fluent, and not supported.
 *
 * No test here spends a token — `run` is injected.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

import {
  FORBIDDEN_CLAIMS,
  MAX_NARRATIVE_CHARS,
  VERDICT_ENUM,
  VERDICT_WORDS,
  factNumbers,
  narrativeEnabled,
  narrativeFacts,
  narrativePrompt,
  proposeNarrative,
  validateNarrative,
} from "../lib/brief-narrative.js";

const FACTS = narrativeFacts({
  outcome: "2 objectives ran overnight",
  verdicts: ["PASS rate-limit headers", "UNKNOWN search relevance"],
  decisionsWaiting: 4,
  objectivesClosed: 2,
  blocked: ["checkout-web out of safe retries"],
});

const env = { MORNING_BRIEF: "1" };
const answering = (text) => () => ({ ok: true, output: text });

describe("a summary cannot say more than the evidence", () => {
  describe("off unless asked", () => {
    it("is off by default and does not call the model", () => {
      let called = false;
      const got = proposeNarrative({ facts: FACTS, env: {}, run: () => { called = true; return { ok: true, output: "hi" }; } });
      assert.equal(got.ok, false);
      assert.equal(called, false);
      assert.equal(narrativeEnabled({}), false);
    });
  });

  describe("it accepts an honest sentence", () => {
    it("passes prose that stays inside the facts", () => {
      const honest = "Four decisions need you. Two objectives closed overnight, one with a PASS on rate-limit headers and one held at UNKNOWN on search relevance.";
      const got = proposeNarrative({ facts: FACTS, env, run: answering(honest) });
      assert.equal(got.ok, true, got.reason);
      assert.equal(got.source, "model");
    });

    it("accepts saying nothing was verified, when that is true", () => {
      const bare = narrativeFacts({ outcome: "nothing finished", decisionsWaiting: 0, objectivesClosed: 0 });
      const got = proposeNarrative({ facts: bare, env, run: answering("Nothing needs you. Nothing finished overnight, so there is nothing to report yet.") });
      assert.equal(got.ok, true, got.reason);
    });
  });

  describe("it refuses a number the evidence does not contain", () => {
    it("catches an invented count", () => {
      const got = proposeNarrative({ facts: FACTS, env, run: answering("Seven objectives closed and 9 decisions need you.") });
      assert.equal(got.ok, false);
      assert.match(got.reason, /the number 9 is not in the evidence/);
    });

    it("catches a plausible derived number nobody measured", () => {
      // The trap: 6 is 2 + 4. Arithmetic on real facts is still a new claim.
      const got = proposeNarrative({ facts: FACTS, env, run: answering("There are 6 items in total for you this morning.") });
      assert.equal(got.ok, false);
      assert.match(got.reason, /number 6 is not in the evidence/);
    });

    it("allows numbers that ARE in the evidence, including inside verdict text", () => {
      assert.ok(factNumbers(FACTS).has("2"));
      assert.ok(factNumbers(FACTS).has("4"));
      const got = validateNarrative("2 closed, 4 waiting.", FACTS);
      assert.equal(got.ok, true, got.reason);
    });
  });

  describe("it refuses a verdict the evidence did not issue", () => {
    it("catches PASS asserted over facts that carry none", () => {
      const noVerdicts = narrativeFacts({ outcome: "one objective ran", objectivesClosed: 1, decisionsWaiting: 0 });
      const got = proposeNarrative({ facts: noVerdicts, env, run: answering("The work is done and got a PASS.") });
      assert.equal(got.ok, false);
      assert.match(got.reason, /asserts "PASS"/);
    });

    it("catches the softer laundering — 'verified'", () => {
      const noVerdicts = narrativeFacts({ outcome: "one objective ran", objectivesClosed: 1 });
      const got = proposeNarrative({ facts: noVerdicts, env, run: answering("Your objective ran and the result was verified overnight.") });
      assert.equal(got.ok, false);
      assert.match(got.reason, /asserts "verified"/);
    });

    it("lets a verdict be DESCRIBED when the evidence carries it", () => {
      const got = validateNarrative("One PASS and one UNKNOWN.", FACTS);
      assert.equal(got.ok, true, got.reason);
    });

    it("guards every word it claims to guard", () => {
      for (const word of VERDICT_WORDS) {
        const bare = narrativeFacts({ outcome: "a run happened" });
        const got = validateNarrative(`The night ended and it was ${word}.`, bare);
        assert.equal(got.ok, false, `${word} must not pass unsupported`);
      }
    });

    it("catches inflected and lower-cased forms, not just the bare literal — the 2026-08-31 honesty audit", () => {
      // Measured before the fix: every one of these five was ALLOWED against
      // empty facts, because the guard only matched `\bPASS\b` etc.
      // case-sensitively with no inflection. Only "The work was verified."
      // fired. All six must refuse here.
      const empty = narrativeFacts({});
      for (const line of [
        "Everything PASSED overnight.",
        "The auth mission passed its checks.",
        "Every check is passing.",
        "The verifier was inconclusive.",
        "Nothing was abandoned.",
        "The work was verified.",
      ]) {
        const got = validateNarrative(line, empty);
        assert.equal(got.ok, false, `must refuse against empty facts: "${line}"`);
      }
    });

    it("the honest direction survives — a real PASS in the facts still licenses 'passed' in the prose", () => {
      const withPass = narrativeFacts({
        outcome: "the auth mission ran overnight",
        verdicts: ["PASS auth mission"],
        objectivesClosed: 1,
      });
      const got = validateNarrative("The auth mission passed its checks.", withPass);
      assert.equal(got.ok, true, got.reason);
    });

    it("INCONCLUSIVE and ABANDONED are guarded now — a model may not mint either unsupported", () => {
      const empty = narrativeFacts({});
      const got1 = validateNarrative("The result was INCONCLUSIVE.", empty);
      assert.equal(got1.ok, false);
      assert.match(got1.reason, /asserts "INCONCLUSIVE"/);

      const got2 = validateNarrative("The attempt was ABANDONED.", empty);
      assert.equal(got2.ok, false);
      assert.match(got2.reason, /asserts "ABANDONED"/);

      // and the honest direction for both: present in facts, describable in prose
      const withInconclusive = narrativeFacts({ verdicts: ["INCONCLUSIVE search relevance"] });
      assert.equal(validateNarrative("Search relevance came back inconclusive.", withInconclusive).ok, true);

      const withAbandoned = narrativeFacts({ blocked: ["ABANDONED checkout-web after 3 tries"] });
      assert.equal(validateNarrative("checkout-web was abandoned after retries.", withAbandoned).ok, true);
    });

    it("VERDICT_ENUM is exactly the closed four-word vocabulary, and every one of them is guarded", () => {
      assert.deepEqual([...VERDICT_ENUM], ["PASS", "FAIL", "INCONCLUSIVE", "ABANDONED"]);
      for (const word of VERDICT_ENUM) assert.ok(VERDICT_WORDS.includes(word));
    });
  });

  describe("it refuses claims this company has not earned", () => {
    it("refuses the walk-away promise even when the facts are good", () => {
      for (const line of [
        "Two objectives closed — you can close your laptop tonight.",
        "Everything ran fully autonomously.",
        "It worked while you slept.",
        "This is now hands-free.",
      ]) {
        const got = proposeNarrative({ facts: FACTS, env, run: answering(line) });
        assert.equal(got.ok, false, `must refuse: ${line}`);
        assert.match(got.reason, /has not proven/);
      }
    });

    it("every forbidden pattern is reachable", () => {
      assert.ok(FORBIDDEN_CLAIMS.length >= 5);
      for (const p of FORBIDDEN_CLAIMS) assert.ok(p instanceof RegExp);
    });
  });

  describe("it refuses whole, and fails safe", () => {
    it("does not trim an over-long reply, it discards it", () => {
      const long = "Four decisions need you. " + "The work continued through the night. ".repeat(30);
      assert.ok(long.length > MAX_NARRATIVE_CHARS);
      const got = validateNarrative(long, FACTS);
      assert.equal(got.ok, false);
      assert.equal(got.text, undefined, "no truncated summary may escape");
    });

    it("an unreachable model is a refusal, not a failure", () => {
      const got = proposeNarrative({ facts: FACTS, env, run: () => ({ ok: false, error: "claude is not on PATH — brief narrative skipped" }) });
      assert.equal(got.ok, false);
      assert.match(got.reason, /not on PATH/);
    });

    it("empty and junk replies refuse without throwing", () => {
      for (const reply of ["", "   ", "\n\n"]) {
        const got = proposeNarrative({ facts: FACTS, env, run: answering(reply) });
        assert.equal(got.ok, false);
        assert.equal(typeof got.reason, "string");
      }
    });
  });

  describe("the prompt states the boundary it is checked against", () => {
    it("shows only the facts, and says they are the only ones", () => {
      const p = narrativePrompt(FACTS);
      assert.match(p, /THESE ARE THE ONLY FACTS/);
      assert.match(p, /Do not compute new ones/);
      assert.match(p, /may not decide one/);
      assert.match(p, /close their laptop|close your laptop/i);
    });

    it("tells the model that 'nothing was verified' is a good answer", () => {
      assert.match(narrativePrompt(FACTS), /nothing was verified/);
    });
  });
});
