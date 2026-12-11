/**
 * A refusal the founder cannot act on is not a refusal — it is noise.
 *
 * workspace/index.ts answers founder-actionable refusals with
 * blocked: { missing, why, do }. Every handler that can reach them with a "no"
 * owes them the same three keys: what is missing, why it matters, and what to
 * do next. Without all three, the refusal is unactionable noise rather than
 * guidance.
 *
 * The two send_objective refusals in notify/index.ts — not_achieved and
 * no_verdict_evidence — are the only doors that refuse a push the user may have
 * triggered. This test pins that both carry the three keys.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

const NOTIFY = stripComments(read("functions/notify/index.ts"));

const OBJECTIVE_AT = NOTIFY.indexOf('action === "send_objective"');
const UNKNOWN_AT = NOTIFY.indexOf("unknown action");
const OBJECTIVE_BLOCK = NOTIFY.slice(OBJECTIVE_AT, UNKNOWN_AT);

const NOT_ACHIEVED_AT = OBJECTIVE_BLOCK.indexOf('reason: "not_achieved"');
const NO_VERDICT_AT = OBJECTIVE_BLOCK.indexOf('reason: "no_verdict_evidence"');

describe("a refusal the founder cannot act on is not a refusal", () => {
  it("both refusal sites exist in the send_objective block", () => {
    assert.ok(OBJECTIVE_AT > 0, "the send_objective branch must exist");
    assert.ok(NOT_ACHIEVED_AT > 0, 'the not_achieved refusal must exist in the objective block');
    assert.ok(NO_VERDICT_AT > 0, 'the no_verdict_evidence refusal must exist in the objective block');
  });

  it("the not_achieved refusal carries blocked.missing", () => {
    const slice = OBJECTIVE_BLOCK.slice(NOT_ACHIEVED_AT, NOT_ACHIEVED_AT + 600);
    assert.match(slice, /missing:/, "not_achieved refusal must include a missing key in its blocked object");
  });

  it("the not_achieved refusal carries blocked.why", () => {
    const slice = OBJECTIVE_BLOCK.slice(NOT_ACHIEVED_AT, NOT_ACHIEVED_AT + 600);
    assert.match(slice, /why:/, "not_achieved refusal must include a why key in its blocked object");
  });

  it("the not_achieved refusal carries blocked.do", () => {
    const slice = OBJECTIVE_BLOCK.slice(NOT_ACHIEVED_AT, NOT_ACHIEVED_AT + 600);
    assert.match(slice, /do:/, "not_achieved refusal must include a do key in its blocked object");
  });

  it("the no_verdict_evidence refusal carries blocked.missing", () => {
    const slice = OBJECTIVE_BLOCK.slice(NO_VERDICT_AT, NO_VERDICT_AT + 600);
    assert.match(slice, /missing:/, "no_verdict_evidence refusal must include a missing key in its blocked object");
  });

  it("the no_verdict_evidence refusal carries blocked.why", () => {
    const slice = OBJECTIVE_BLOCK.slice(NO_VERDICT_AT, NO_VERDICT_AT + 600);
    assert.match(slice, /why:/, "no_verdict_evidence refusal must include a why key in its blocked object");
  });

  it("the no_verdict_evidence refusal carries blocked.do", () => {
    const slice = OBJECTIVE_BLOCK.slice(NO_VERDICT_AT, NO_VERDICT_AT + 600);
    assert.match(slice, /do:/, "no_verdict_evidence refusal must include a do key in its blocked object");
  });

  it("the blocked objects appear before the fan-out — refusals dominate delivery", () => {
    const pushAt = OBJECTIVE_BLOCK.indexOf("pushObjectiveToWorkspace");
    assert.ok(pushAt > 0, "the fan-out must still exist");
    assert.ok(NOT_ACHIEVED_AT < pushAt, "the not_achieved refusal must precede the fan-out");
    assert.ok(NO_VERDICT_AT < pushAt, "the no_verdict_evidence refusal must precede the fan-out");
  });
});
