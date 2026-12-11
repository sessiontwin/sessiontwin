/**
 * A CLOSED MISSION IS SETTLED IN ONE VOCABULARY, NOT THREE WORDS OF IT.
 *
 * `close_mission` writes four terminal statuses — completed, failed, refused,
 * inconclusive — and `mission-liveness.js` `SETTLED_MISSION_STATUSES` carries
 * all of them (inconclusive was swept in on 2026-08-31). The employee card
 * (`missionSettled`) kept a private three-word list — completed, failed,
 * cancelled — so a closed inconclusive or refused mission with an empty ledger
 * was told "steps appear here as the work writes them". A closed mission
 * writes none. The mission detail view's `settled` had the same list and was
 * moved onto the liveness module by audit F207; it is pinned here too, so the
 * two surfaces cannot drift back apart.
 *
 * THIS EVALUATES THE SHIPPED EXPRESSIONS — the right-hand side of each
 * `settled` const, lifted out of the two views — over every terminal status
 * the liveness module names, then feeds the result to the real
 * `stepsSentence`. (audit F22)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { SETTLED_MISSION_STATUSES } from "../src/lib/mission-liveness.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const CARD = read("src/components/os/views/EmployeeDetailView.jsx");
const MDV = read("src/components/os/views/MissionDetailView.jsx");

function expr(src, name) {
  const m = src.match(new RegExp(`const ${name} = ([\\s\\S]*?);\\n`));
  assert.ok(m, `the ${name} const moved`);
  return m[1];
}

function loadStepsSentence() {
  const at = MDV.indexOf("export function stepsSentence");
  assert.ok(at > -1, "stepsSentence moved");
  const fnSrc = MDV.slice(at, MDV.indexOf("\n}\n", at) + 2).replace("export function", "function");
  // eslint-disable-next-line no-new-func
  return new Function("STEPS_UNREADABLE_SENTENCE", `${fnSrc}; return stepsSentence;`)("unreadable");
}

test("the employee card counts every terminal status as settled", () => {
  // eslint-disable-next-line no-new-func
  const missionSettled = new Function("detail", "agent", "SETTLED_MISSION_STATUSES",
    `return (${expr(CARD, "missionSettled")});`);
  const stepsSentence = loadStepsSentence();
  for (const status of SETTLED_MISSION_STATUSES) {
    const settled = missionSettled({ mission: { status } }, { status: "active" }, SETTLED_MISSION_STATUSES);
    assert.equal(settled, true, `a ${status} (closed) mission is read as still able to move`);
    assert.doesNotMatch(stepsSentence(false, settled), /as the work writes them/,
      `a ${status} (closed) mission with an empty ledger is promised steps`);
  }
  assert.equal(missionSettled({ mission: { status: "running" } }, {}, SETTLED_MISSION_STATUSES), false,
    "a running mission is read as settled");
});

test("the mission detail view counts every terminal status as settled", () => {
  // eslint-disable-next-line no-new-func
  const settledOf = new Function("status", "SETTLED_MISSION_STATUSES", `return (${expr(MDV, "settled")});`);
  for (const status of SETTLED_MISSION_STATUSES) {
    assert.equal(settledOf(status, SETTLED_MISSION_STATUSES), true,
      `a ${status} (closed) mission is read as still able to move`);
  }
  assert.equal(settledOf("running", SETTLED_MISSION_STATUSES), false, "a running mission is read as settled");
});
