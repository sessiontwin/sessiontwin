/**
 * THE DONE_WHEN CARD QUOTES THE BAR THE USER WROTE, NOT ADVANCE'S REFUSAL.
 *
 * Audit F59. When a plan step's (or the inherited) done_when is not an
 * accepted verifier, advance pushes a block whose `why` is its OWN sentence —
 * "plan step 2 done_when is not an accepted verifier" — and
 * `judgmentsFromBlocked` quoted that `why` as if it were the bar:
 *
 *   A step of this outcome says it is done when "plan step 2 done_when is not
 *   an accepted verifier" — which is not something this company knows how to
 *   check.
 *
 * The user was never shown the done_when the user had to fix, and the inherited (no plan)
 * case still said "A step" and offered "fix the plan". The block now carries
 * the offending text as its own field and the card quotes that.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const abj = await import(pathToFileURL(join(ROOT, "functions/_shared/advance-blocked-judgment.ts")).href);

describe("the Needs You card names the done_when to fix", () => {
  it("a plan step: the card quotes their done_when and names the step, never advance's sentence", () => {
    const [card] = abj.judgmentsFromBlocked([{
      objective_id: "o1", missing: "plan step done_when",
      why: "plan step 2 done_when is not an accepted verifier",
      do: "Fix objectives.plan so done_when is a vocabulary name, then retry advance",
      done_when: "when it feels right", step: 2,
    }]);
    assert.ok(card, "HARNESS: no card");
    assert.doesNotMatch(card.question, /is not an accepted verifier/, `question: ${card.question}`);
    assert.match(card.question, /"when it feels right"/);
    assert.match(card.question, /[Ss]tep 2/);
    assert.match(card.question, /not something this company knows how to check/);
    assert.ok(card.options.includes("fix the plan"));
  });

  it("the inherited case is worded as what it is — no 'step', no plan to fix", () => {
    const [card] = abj.judgmentsFromBlocked([{
      objective_id: "o2", missing: "inherited done_when",
      why: "previous mission done_when is not an accepted verifier",
      do: "PATCH the prior mission done_when",
      done_when: "ship-it-somehow",
    }]);
    assert.doesNotMatch(card.question, /is not an accepted verifier/, `question: ${card.question}`);
    assert.doesNotMatch(card.question, /\bA step\b/);
    assert.match(card.question, /"ship-it-somehow"/);
    assert.ok(!card.options.includes("fix the plan"), "there is no plan to fix");
  });

  it("with no done_when carried the card quotes nothing rather than the refusal sentence", () => {
    const [card] = abj.judgmentsFromBlocked([{
      objective_id: "o3", missing: "plan step done_when",
      why: "plan step 1 done_when is not an accepted verifier", do: "fix",
    }]);
    assert.doesNotMatch(card.question, /is not an accepted verifier/);
    assert.match(card.question, /not something this company knows how to check/);
  });

  it("advance's block carries the done_when text it refused", () => {
    const src = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
    const at = src.indexOf('missing: planStep ? "plan step done_when" : "inherited done_when"');
    assert.ok(at > 0, "HARNESS: the done_when block moved");
    assert.match(src.slice(at, at + 900), /done_when: /);
  });
});
