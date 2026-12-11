/**
 * A PLAN IS PROPOSED, NEVER DECIDED.
 *
 * `lib/objective-plan.js` is the first place a model is allowed to shape
 * something the founder acts on, so the tests that matter are not "does it
 * decompose" — they are the ones that prove it cannot decide anything, and that
 * every refusal lands on the safe side.
 *
 * The behaviour being replaced, for the record: with no founder-written steps,
 * the shipped planner emits ONE step whose title is `statement.slice(0, 120)`.
 * So the bar here is not "a plan" — it is "a plan that is better than the
 * objective repeated back", and a proposal that fails that bar must be refused
 * rather than shown.
 *
 * No test in this file spends a token: `proposePlan` takes an injectable runner.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

import {
  MAX_PLAN_STEPS,
  MIN_PLAN_STEPS,
  decompositionPrompt,
  isRestatement,
  parsePlanCandidates,
  planEnabled,
  proposePlan,
  validateProposedPlan,
  verifierNames,
} from "../lib/objective-plan.js";

const STATEMENT = "Add rate limiting to the public API";

/** A runner that answers with whatever text a test hands it. */
const answering = (text) => () => ({ ok: true, output: text });

const GOOD = [
  { title: "Limiter", goal: "Add a token-bucket limiter to the shared middleware, reading per-route budgets from config.", done_when: "npm-test" },
  { title: "Headers", goal: "Return X-RateLimit-Remaining and Retry-After on every public route.", done_when: "npm-test" },
];

describe("a plan is proposed, never decided", () => {
  describe("off unless asked", () => {
    it("is off by default", () => {
      assert.equal(planEnabled({}), false);
      assert.equal(proposePlan({ statement: STATEMENT, env: {} }).ok, false);
    });

    it("does not call the model when it is off", () => {
      let called = false;
      proposePlan({ statement: STATEMENT, env: {}, run: () => { called = true; return { ok: true, output: "[]" }; } });
      assert.equal(called, false, "a disabled edge must not spend their tokens");
    });

    it("turns on with MORNING_PLAN=1", () => {
      assert.equal(planEnabled({ MORNING_PLAN: "1" }), true);
    });
  });

  describe("the deterministic floor", () => {
    const env = { MORNING_PLAN: "1" };

    it("accepts a real decomposition", () => {
      const got = proposePlan({ statement: STATEMENT, env, run: answering(JSON.stringify(GOOD)) });
      assert.equal(got.ok, true, got.reason);
      assert.equal(got.plan.length, 2);
      assert.equal(got.source, "model");
    });

    it("REFUSES a single step — that is what happens without a planner", () => {
      const one = [{ goal: "Add a token-bucket limiter to the shared middleware." }];
      const got = proposePlan({ statement: STATEMENT, env, run: answering(JSON.stringify(one)) });
      assert.equal(got.ok, false);
      assert.match(got.reason, /not a decomposition/);
    });

    it("REFUSES a step that merely restates the objective", () => {
      const echo = [
        { goal: "Add rate limiting to the public API" },
        { goal: "Ship it." },
      ];
      const got = proposePlan({ statement: STATEMENT, env, run: answering(JSON.stringify(echo)) });
      assert.equal(got.ok, false);
      assert.match(got.reason, /restates the objective/);
    });

    it("catches the exact defect it replaces — a 120-char truncation", () => {
      const long = "Add rate limiting to the public API so that no single tenant can exhaust the shared pool during a burst of traffic";
      assert.equal(isRestatement(long.slice(0, 120), long), true);
    });

    it("does not mistake a genuine step for a restatement", () => {
      assert.equal(isRestatement(GOOD[0].goal, STATEMENT), false);
      assert.equal(isRestatement(GOOD[1].goal, STATEMENT), false);
    });

    it("REFUSES a done_when that is not a verifier name", () => {
      const shell = [{ ...GOOD[0], done_when: "rm -rf /" }, GOOD[1]];
      const got = proposePlan({ statement: STATEMENT, env, run: answering(JSON.stringify(shell)) });
      assert.equal(got.ok, false);
      assert.match(got.reason, /is not a verifier name/);
    });

    it("allows an omitted done_when", () => {
      const omitted = [{ goal: GOOD[0].goal }, { goal: GOOD[1].goal }];
      const got = proposePlan({ statement: STATEMENT, env, run: answering(JSON.stringify(omitted)) });
      assert.equal(got.ok, true, got.reason);
      assert.deepEqual(got.plan.map((s) => s.done_when), [null, null]);
    });

    it("REFUSES more steps than the wire will take", () => {
      const many = Array.from({ length: MAX_PLAN_STEPS + 1 }, (_, i) => ({ goal: `Distinct piece of work number ${i}.` }));
      const got = proposePlan({ statement: STATEMENT, env, run: answering(JSON.stringify(many)) });
      assert.equal(got.ok, false);
      assert.match(got.reason, new RegExp(`at most ${MAX_PLAN_STEPS}`));
    });

    it("REFUSES WHOLE — one bad step does not become a shorter plan", () => {
      const mixed = [GOOD[0], { goal: "" }, GOOD[1]];
      const got = validateProposedPlan(mixed, { statement: STATEMENT });
      assert.equal(got.ok, false, "a plan with a bad step must be refused, not trimmed");
      assert.equal(got.plan, undefined, "no partial plan may escape");
    });
  });

  describe("the model cannot break the caller", () => {
    const env = { MORNING_PLAN: "1" };

    it("survives prose, fences and garbage", () => {
      for (const reply of ["", "I cannot help with that.", "```json\n[]\n```", "{not json", "null", "[1,2,3]"]) {
        const got = proposePlan({ statement: STATEMENT, env, run: answering(reply) });
        assert.equal(got.ok, false, `${JSON.stringify(reply)} must refuse, not throw`);
        assert.equal(typeof got.reason, "string");
      }
    });

    it("reads a fenced answer with prose around it", () => {
      const wrapped = `Sure — here is the plan:\n\`\`\`json\n${JSON.stringify(GOOD)}\n\`\`\`\nHope that helps.`;
      assert.equal(parsePlanCandidates(wrapped).length, 2);
    });

    it("an unreachable model is a refusal, not a failure", () => {
      const got = proposePlan({ statement: STATEMENT, env, run: () => ({ ok: false, error: "claude is not on PATH — planning skipped" }) });
      assert.equal(got.ok, false);
      assert.match(got.reason, /not on PATH/);
    });

    it("an empty statement never reaches the model", () => {
      let called = false;
      const got = proposePlan({ statement: "   ", env, run: () => { called = true; return { ok: true, output: "[]" }; } });
      assert.equal(got.ok, false);
      assert.equal(called, false);
    });
  });

  describe("it agrees with the plane it sends to", () => {
    it("caps steps at the live plane's MAX_PLAN_STEPS", () => {
      // supabase/functions/_shared/super-agent-observe-edge.ts. If these drift,
      // a plan accepted here is refused at the wire and the founder is shown an
      // error about their own objective.
      assert.equal(MAX_PLAN_STEPS, 12);
    });

    it("offers the model only verifier names this machine knows", () => {
      const names = verifierNames();
      assert.ok(names.length > 0);
      const prompt = decompositionPrompt({ statement: STATEMENT, names });
      for (const n of names) assert.ok(prompt.includes(n), `${n} must be offered`);
      assert.match(prompt, /never a shell command/);
    });

    it("tells the model that declining is a legal answer", () => {
      assert.match(decompositionPrompt({ statement: STATEMENT }), /empty array/);
      assert.match(decompositionPrompt({ statement: STATEMENT }), new RegExp(`${MIN_PLAN_STEPS} and ${MAX_PLAN_STEPS}`));
    });
  });

  describe("it decides nothing", () => {
    it("returns a proposal and writes nothing", () => {
      const got = proposePlan({ statement: STATEMENT, env: { MORNING_PLAN: "1" }, run: answering(JSON.stringify(GOOD)) });
      assert.deepEqual(Object.keys(got).sort(), ["ok", "plan", "source"]);
      assert.equal(got.source, "model", "the founder must be able to see where this came from");
    });
  });
});
