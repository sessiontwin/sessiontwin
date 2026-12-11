import { test } from "node:test";
import assert from "node:assert/strict";
import { fold } from "../src/state.js";
import { gateQuestions } from "../src/recover.js";
import { compileBrief } from "../src/brief.js";

test("ConstraintRecorded reaches fold, brief, and handover questions", () => {
  const events = [
    { seq: 1, type: "MissionCreated", ts: new Date(0).toISOString(), payload: {
      id: "mi_C", goal: "g",
      contract: { outcomes: [{ id: "t", run: "true" }], invariants: [], maxRepairs: 3 },
      policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
      constraints: [],
    } },
    { seq: 2, type: "ConstraintRecorded", ts: new Date(1).toISOString(), payload: { path: "vendor/" } },
  ];
  const s = fold(events);
  assert.deepEqual(s.constraints, ["vendor/"]);
  assert.equal(gateQuestions(s).length, 1);
  assert.match(compileBrief(events), /vendor/);
});
