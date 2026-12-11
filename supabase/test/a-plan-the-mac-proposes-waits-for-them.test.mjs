/**
 * A PLAN THE MAC PROPOSES WAITS FOR THEM.
 *
 * Executed end to end on the real workspace and answer handlers against a
 * migrated cluster by scripts/local-plane-plan.sh (2026-09-24: 21 checks,
 * and a mutation of each of the two gates below turned it red). This file pins
 * the parts a text edit could quietly undo, and names the two refusals
 * `propose_plan` can return so neither ships unasserted.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKSPACE = readFileSync(join(SUPA, "functions/workspace/index.ts"), "utf8");
const ANSWER = readFileSync(join(SUPA, "functions/answer/index.ts"), "utf8");
const block = (src, start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)));
const PROPOSE = block(WORKSPACE, 'if (action === "propose_plan") {', 'if (action === "create_approval") {');

describe("propose_plan stores a proposal, never the plan", () => {
  it("writes proposed_plan and not plan", () => {
    assert.match(PROPOSE, /\.update\(\{ proposed_plan: check\.plan, plan_proposed_at: at, updated_at: at \}\)/);
    assert.doesNotMatch(PROPOSE, /\bplan: check\.plan\b/);
  });
  it("objective_started — refused once the objective has a mission of its own", () => {
    assert.match(PROPOSE, /reason: "objective_started" \}, 409\)/);
  });
  it("not_waiting — refused unless the objective still waits for a plan (compare-and-set)", () => {
    assert.match(PROPOSE, /reason: "not_waiting" \}, 409\)/);
    for (const col of ['.is("plan", null)', '.is("proposed_plan", null)', '.is("plan_decision", null)']) {
      assert.ok(PROPOSE.includes(col), `the compare-and-set lost ${col}`);
    }
  });
  it("a one-step plan is not a decomposition", () => {
    assert.match(PROPOSE, /check\.plan\.length < 2/);
  });
  it("raises exactly one plan_proposal approval, and takes the proposal back if it cannot", () => {
    assert.match(PROPOSE, /pattern: "plan_proposal"/);
    assert.match(PROPOSE, /update\(\{ proposed_plan: null, plan_proposed_at: null \}\)/);
  });
});

describe("advance waits; answer decides", () => {
  it("advance starts nothing for an objective whose proposal is pending", () => {
    assert.match(WORKSPACE, /if \(!objectivePlan && objective\.proposed_plan && !objective\.plan_decision\) \{/);
  });
  it("only a human answer makes the proposal the plan", () => {
    assert.match(ANSWER, /String\(updated\.pattern \|\| ""\) === "plan_proposal" && updated\.objective_id\s+&& updated\.answered_by === "human"\) \{/);
    assert.match(ANSWER, /\.\.\.\(approved \? \{ plan: target\.proposed_plan \} : \{\}\),/);
  });
});

/* Review 2026-09-24 — the dead ends, executed by scripts/local-plane-plan.sh
 * (29 checks; each gate below mutated turned it red). Named here so none of
 * the three refusals ships unasserted. */
describe("the dead ends the review found", () => {
  it("plan_needs_founder — a machine cannot answer a plan, refused before the write", () => {
    const at = ANSWER.indexOf('reason: "plan_needs_founder"');
    assert.ok(at > 0, "the refusal is gone");
    assert.ok(at < ANSWER.indexOf("const { data: updated, error: updErr } = await sr"), "it must come before the approval is written");
  });
  it("advance holds only while the plan card is open, else records it declined", () => {
    assert.match(WORKSPACE, /\.eq\("pattern", "plan_proposal"\)\.eq\("answered", false\)\.limit\(1\);/);
    assert.match(WORKSPACE, /\.update\(\{ plan_decision: "declined", plan_decided_at: now, updated_at: now \}\)/);
  });
  it("the one-mission fallback re-reads the objective before it inserts", () => {
    assert.match(WORKSPACE, /a plan was proposed for this objective while this tick ran/);
  });
  it("cancel_objective closes the objective's plan card", () => {
    assert.match(WORKSPACE, /\.eq\("pattern", "plan_proposal"\)\.eq\("answered", false\);/);
  });
  it("the card shows every step's goal and always fits", () => {
    assert.match(PROPOSE, /const line = `\$\{i \+ 1\}\. \$\{st\.goal\}/);
    assert.doesNotMatch(PROPOSE, /\.slice\(0, 1000\)/);
  });
});

describe("settle_approval closes only the worker's own questions", () => {
  const SETTLE = WORKSPACE.slice(WORKSPACE.indexOf('if (action === "settle_approval") {'), WORKSPACE.indexOf('if (action === "objectives_to_plan") {'));
  it("not_a_worker_question — an escalation, a plan or a policy card is refused", () => {
    assert.match(SETTLE, /reason: "not_a_worker_question" \}, 403\)/);
    assert.match(SETTLE, /\.is\("objective_id", null\)\s*\.is\("pattern", null\)/);
  });
  it("not_an_option — only one of the card's own options", () => {
    assert.match(SETTLE, /reason: "not_an_option" \}, 400\)/);
  });
});
