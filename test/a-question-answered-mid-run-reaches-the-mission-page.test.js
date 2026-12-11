import assert from "node:assert/strict";
import { test } from "node:test";
import { missionDetailChanged } from "../src/lib/mission-liveness.js";

/*
 * The mission page re-renders only when missionDetailChanged says something
 * moved. Since 2026-10-04 the page also prints "Questions answered …" from
 * the mission's approvals, but the comparison still looked only at status,
 * steps and the verdict — so a question the user answered while the mission sat
 * waiting stayed "still open" on screen until some other field changed.
 */

const step = (seq) => ({ seq, title: `step ${seq}` });
const base = (approvals, extra = {}) => ({
  mission: { id: "m1", status: "running" },
  steps: [step(1), step(2)],
  verdict: null,
  approvals,
  approvals_loaded: true,
  approvals_truncated: false,
  ...extra,
});
const q = (id, answered, by = null) => ({ id, mission_id: "m1", answered, answered_by: by });

test("a question answered between two polls is a change", () => {
  assert.equal(missionDetailChanged(base([q("a", false)]), base([q("a", true, "human")])), true);
});

test("a new question raised between two polls is a change", () => {
  assert.equal(missionDetailChanged(base([q("a", true, "human")]), base([q("a", true, "human"), q("b", false)])), true);
});

test("who answered changing is a change", () => {
  assert.equal(missionDetailChanged(base([q("a", true, null)]), base([q("a", true, "twin")])), true);
});

test("questions that became readable (or stopped being) are a change", () => {
  assert.equal(missionDetailChanged(base(null, { approvals_loaded: false }), base([q("a", false)])), true);
  assert.equal(missionDetailChanged(base([q("a", false)]), base(null, { approvals_loaded: false })), true);
});

test("the same questions in the same state are not a change", () => {
  assert.equal(missionDetailChanged(base([q("a", true, "human"), q("b", false)]), base([q("a", true, "human"), q("b", false)])), false);
});

test("an older payload with no approvals at all still compares as before", () => {
  const old = { mission: { id: "m1", status: "running" }, steps: [step(1)], verdict: null };
  assert.equal(missionDetailChanged(old, { ...old }), false);
});
