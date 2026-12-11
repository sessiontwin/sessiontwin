/**
 * Twin Edge — 3 unanimous human reversible answers, never payment, never self-fold.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const twin = await import(
  pathToFileURL(join(ROOT, "functions/_shared/twin-edge.ts")).href
);

function human(question, answer) {
  return { question, answer, answered: true, answered_by: "human", kind: "operational", risk: "medium" };
}

describe("precedent", () => {
  it("folds numbers into one pattern", () => {
    assert.equal(twin.patternOf("Delete 183 files?"), twin.patternOf("Delete 12 files?"));
  });

  it("ignores Twin's own answers", () => {
    const history = [
      { question: "Ship it?", answer: "approve", answered: true, answered_by: "twin" },
      { question: "Ship it?", answer: "approve", answered: true, answered_by: "twin" },
      { question: "Ship it?", answer: "approve", answered: true, answered_by: "twin" },
    ];
    const out = twin.precedent("Ship it?", history);
    assert.equal(out.confident, false);
    assert.equal(out.agreed, 0);
    assert.match(out.reason, /no precedent/);
  });

  it("unanimity of 3 humans is required, not a majority", () => {
    const mixed = [
      human("Retry the deploy?", "approve"),
      human("Retry the deploy?", "approve"),
      human("Retry the deploy?", "deny"),
    ];
    const out = twin.precedent("Retry the deploy?", mixed);
    assert.equal(out.confident, false);
    assert.match(out.reason, /both ways/);

    const three = [
      human("Delete 183 files?", "approve"),
      human("Delete 12 files?", "approve"),
      human("Delete 7 files?", "approve"),
    ];
    const yes = twin.precedent("Delete 99 files?", three);
    assert.equal(yes.confident, true);
    assert.equal(yes.agreed, 3);
    assert.equal(yes.opposed, 0);
  });
});

describe("twinAfterAnswer", () => {
  it("will_answer_next_time only after 3 unanimous reversible", () => {
    const three = [
      human("Retry the step?", "approve"),
      human("Retry the step?", "approve"),
      human("Retry the step?", "approve"),
    ];
    const report = twin.twinAfterAnswer(three[2], three);
    assert.equal(report.will_answer_next_time, true);
    assert.equal(report.confident, true);
  });

  it("payment never auto even with 3 unanimous", () => {
    const pay = (n) => ({
      question: `Approve payment of $${n}?`,
      answer: "approve",
      answered: true,
      answered_by: "human",
      kind: "payment",
      risk: "medium",
    });
    const history = [pay(40), pay(12), pay(99)];
    const report = twin.twinAfterAnswer(history[2], history);
    assert.equal(report.will_answer_next_time, false);
    assert.match(report.reason, /irreversible/);
  });

  it("high-risk judgment never auto", () => {
    const row = {
      question: "Delete production?",
      answer: "deny",
      answered: true,
      answered_by: "human",
      kind: "judgment",
      risk: "high",
    };
    const history = [row, row, row];
    const report = twin.twinAfterAnswer(row, history);
    assert.equal(report.will_answer_next_time, false);
    assert.match(report.reason, /high-risk/);
  });
});
