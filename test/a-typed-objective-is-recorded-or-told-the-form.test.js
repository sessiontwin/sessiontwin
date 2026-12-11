/**
 * A TYPED OBJECTIVE IS EITHER RECORDED OR TOLD THE FORM THAT WOULD RECORD IT.
 *
 * Measured 2026-10-29 (COS-E2E, E7): in the Chief of Staff chat, "New
 * objective: the ledger must never divide by zero, by the end of this week."
 * created nothing, and the reply ("I can cite this control plane: no open
 * objectives. Ask what failed, …") did not say which form it accepts. Only the
 * "Objective…" chip's prefill worked.
 *
 * Two layers, two guards:
 *   CLIENT  `parseObjectiveFromChat` (src/lib/founder-home.js) — the only door
 *           that creates an objective from chat — also takes "New objective:".
 *           Still explicit: a prefix and a colon at the start, never prose.
 *   PLANE   `answerFounderQueryEdge`'s fallback, for a message that speaks of
 *           an objective or goal and was not recorded, says nothing was
 *           recorded and names the exact form and the chip.
 *
 * Distinguishing observables: the parser returns a statement (not null) for
 * the walk's exact sentence; the fallback answer contains “Objective:” and
 * "Objective…" and the words "Nothing was recorded".
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseObjectiveFromChat } from "../src/lib/founder-home.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WALKED = "New objective: the ledger must never divide by zero, by the end of this week.";

describe("client: the parser takes the walk's own sentence", () => {
  it("\"New objective: …\" is an objective, statement intact", () => {
    assert.deepEqual(parseObjectiveFromChat(WALKED), {
      statement: "the ledger must never divide by zero, by the end of this week.",
      target: null,
    });
  });

  it("\"New objective: … / done when …\" keeps its target", () => {
    assert.deepEqual(parseObjectiveFromChat("new objective: ship billing / done when tests pass"), {
      statement: "ship billing",
      target: "tests pass",
    });
  });

  it("prose that only mentions an objective is still not one", () => {
    for (const s of [
      "I have a new objective: ship billing",
      "new objective",
      "What is the new objective?",
      "renew objective: x",
      "New objective:",
    ]) assert.equal(parseObjectiveFromChat(s), null, s);
  });
});

describe("plane: an objective the chat did not record is told the form", () => {
  it("the fallback names “Objective:”, the chip, and that nothing was recorded", async () => {
    const { answerFounderQueryEdge } = await import(
      pathToFileURL(join(ROOT, "supabase/functions/_shared/founder-query-edge.ts")).href
    );
    for (const q of ["Set a goal: ship billing by Friday", "please add an objective for billing"]) {
      const r = answerFounderQueryEdge(q, { management: { live_objectives: 0 }, judgment: { count: 0 } });
      assert.equal(typeof r?.answer, "string", "HARNESS: no answer came back");
      assert.match(r.answer, /Nothing was recorded/, q);
      assert.match(r.answer, /“Objective: /, q);
      assert.match(r.answer, /Objective…/, q);
    }
  });

  it("a question with no objective in it keeps the plain fallback", async () => {
    const { answerFounderQueryEdge } = await import(
      pathToFileURL(join(ROOT, "supabase/functions/_shared/founder-query-edge.ts")).href
    );
    const r = answerFounderQueryEdge("tell me a joke", { management: { live_objectives: 0 }, judgment: { count: 0 } });
    assert.match(r.answer, /^I can cite this control plane/, "HARNESS: the fallback was not reached");
    assert.doesNotMatch(r.answer, /Nothing was recorded/);
  });
});
