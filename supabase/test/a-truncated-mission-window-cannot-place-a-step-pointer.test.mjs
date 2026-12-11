/**
 * PAST FORTY MISSIONS, AN OBJECTIVE RE-RAN A STEP IT HAD ALREADY VERIFIED.
 *
 * The advance tick places a plan's step pointer with `reconstructPlanProgress`,
 * which walks the objective's machine_queue missions IN CREATION ORDER and moves
 * the pointer past a step when that step's mission is `completed` AND a PASS
 * Verdict names it. It therefore has two inputs, and BOTH are read through a
 * bounded window:
 *
 *   · the verdicts read, `limit(VERDICT_READ_WINDOW)` — which has a truncation
 *     guard, and its comment states the rule for the whole tick: "A full window
 *     is a truncated window: rows exist that this tick cannot see, so the
 *     pointer would be placed from a partial view. For a plan objective that is
 *     UNKNOWN, not progress."
 *   · the missions read, `.order("created_at", { ascending: true }).limit(40)` —
 *     the OLDEST forty — which had no such guard.
 *
 * So once the mission that verified step N sat at row 41 or beyond, the pointer
 * was computed from a prefix and REGRESSED. The tick then dispatched a step that
 * already held a PASS Verdict, the duplicate landed at row 42+ — still outside
 * the window — and the next tick did it again. Real model spend on the linked
 * Mac, every tick, on work that was finished; the objective never reaching its
 * last step and never closing; and the founder's board parked on a step that is
 * done.
 *
 * The CLOSE is affected in the more dangerous direction. `observeObjectiveClose`
 * may call an objective achieved only when no mission is still running — and
 * with the oldest forty shown, a RUNNING mission can be one of the hidden ones.
 * The verdicts comment says truncation "can only understate progress, never
 * overstate it"; that is true of ITS window and false of this one, because a
 * mission list is where "is anything still running" is read.
 *
 * THE FIX IS THE RULE THE FILE ALREADY WROTE DOWN, applied to the other input:
 * a full mission window is a truncated window, a truncated window cannot place a
 * pointer, and an objective in that state is skipped with the reason stated
 * rather than advanced or closed from a partial view.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const obs = await import(pathToFileURL(join(SUPA, "functions/_shared/super-agent-observe-edge.ts")).href);

const WORKSPACE = read("functions/workspace/index.ts");

const PLAN = [
  { title: "step one", done_when: "npm_test" },
  { title: "step two", done_when: "npm_test" },
  { title: "step three", done_when: "npm_test" },
];

/**
 * The shape the defect needs, and it is not contrived: 41 machine_queue missions
 * on one objective, the mission that verified step 2 being the newest.
 */
function longHistory() {
  const missions = [];
  const verdicts = [];
  // Step 1's mission, verified, first by creation order.
  missions.push({ id: "m-step1", status: "completed", created_at: "2026-08-01T00:00:00.000Z" });
  verdicts.push({ id: "v1", mission_id: "m-step1", passed: true });
  // Thirty-nine dead ends — retries, failures, abandoned claims.
  for (let i = 0; i < 39; i += 1) {
    missions.push({
      id: `m-dead-${i}`,
      status: "failed",
      created_at: `2026-08-02T00:${String(i).padStart(2, "0")}:00.000Z`,
    });
  }
  // Step 2's mission, verified, and the 41st row by creation order.
  missions.push({ id: "m-step2", status: "completed", created_at: "2026-08-20T00:00:00.000Z" });
  verdicts.push({ id: "v2", mission_id: "m-step2", passed: true });
  return { missions, verdicts };
}

const WINDOW = 40;

describe("PREMISE — the pointer is walked over missions, in creation order", () => {
  it("a completed mission with a PASS Verdict moves it on", () => {
    const { missions, verdicts } = longHistory();
    assert.equal(obs.reconstructPlanProgress(PLAN, missions, verdicts).next_step, 2);
  });

  it("the verdicts read already refuses to place a pointer from a full window", () => {
    assert.match(WORKSPACE, /const VERDICT_READ_WINDOW = 40;/);
    assert.match(WORKSPACE, /verdictRowsForClose\.length >= VERDICT_READ_WINDOW/);
    assert.match(WORKSPACE, /verdictRowsForClose = null;/);
  });
});

describe("THE DEFECT — the oldest forty is a different objective", () => {
  it("the pointer REGRESSES when the verifying mission falls outside the window", () => {
    const { missions, verdicts } = longHistory();
    const whole = obs.reconstructPlanProgress(PLAN, missions, verdicts);
    const windowed = obs.reconstructPlanProgress(PLAN, missions.slice(0, WINDOW), verdicts);
    assert.equal(whole.next_step, 2);
    assert.equal(windowed.next_step, 1, "the tick would re-dispatch step 2, which already passed");
    assert.notEqual(windowed.next_step, whole.next_step);
  });

  it("and the step it would dispatch is one that already holds a PASS Verdict", () => {
    const { missions, verdicts } = longHistory();
    const windowed = obs.reconstructPlanProgress(PLAN, missions.slice(0, WINDOW), verdicts);
    const stepAboutToRun = PLAN[windowed.next_step];
    assert.equal(stepAboutToRun.title, "step two");
    const verified = verdicts.some((v) => v.mission_id === "m-step2" && v.passed === true);
    assert.equal(verified, true, "the step the tick is about to re-run is already verified");
  });

  it("a hidden RUNNING mission is why the close cannot be graded either", () => {
    // The verdicts window can only understate progress. A mission window cannot:
    // "is anything still running" is read from exactly this list.
    const { missions, verdicts } = longHistory();
    const withRunning = [
      ...missions,
      { id: "m-live", status: "running", created_at: "2026-08-21T00:00:00.000Z" },
    ];
    const seen = withRunning.slice(0, WINDOW);
    assert.equal(withRunning.some((m) => m.status === "running"), true);
    assert.equal(seen.some((m) => m.status === "running"), false, "the running mission is invisible");
    void verdicts;
  });
});

describe("a full mission window is a truncated window", () => {
  it("the window is named, like the verdicts one", () => {
    assert.match(
      WORKSPACE,
      /const OBJECTIVE_MISSION_WINDOW = 40;/,
      "the mission window is still an inline literal, so nothing can reason about it",
    );
    assert.match(
      WORKSPACE,
      /\.limit\(OBJECTIVE_MISSION_WINDOW\)\);/,
      "the read does not use the named window",
    );
  });

  it("a full one is detected", () => {
    assert.match(WORKSPACE, /linkedTruncated/);
    assert.match(
      WORKSPACE,
      /\(linked \|\| \[\]\)\.length >= OBJECTIVE_MISSION_WINDOW/,
      "nothing notices that the mission list came back full",
    );
  });

  it("and it stops the tick placing a pointer, with the reason stated", () => {
    const at = WORKSPACE.indexOf("if (objectivePlan && (!verdictRowsForClose");
    assert.ok(
      at > 0,
      "the refuse-to-guess fork does not consider a truncated mission window",
    );
    const fork = WORKSPACE.slice(at, at + 700);
    assert.match(fork, /linkedTruncated/);
    assert.match(fork, /skipped\.push/, "an objective is dropped with no reason recorded");
    assert.match(fork, /mission(s)? (read|window)/i);
  });

  it("and it stops the CLOSE too — a hidden running mission must not read as achieved", () => {
    assert.match(
      WORKSPACE,
      /if \(verdictRowsForClose && !linkedTruncated\)/,
      "the objective can still be closed from a partial mission list",
    );
  });

  /* This pinned `.limit(objectivePlan ? OBJECTIVE_MISSION_WINDOW : 5)` as
   * "untouched — it was never a pointer". It was the defect audit F53 measured
   * (2026-09-29): the no-plan branch counts failures and reads "is anything
   * running" from this list, and the oldest five hid the sixth mission — see
   * an-unplanned-objective-sees-its-newest-mission.test.mjs, which executes it. */
  it("the no-plan read uses the same window, and a full one is truncated there too", () => {
    assert.doesNotMatch(WORKSPACE, /OBJECTIVE_MISSION_WINDOW : 5\)/, "the unplanned read is back to the oldest five");
    assert.match(
      WORKSPACE,
      /const linkedTruncated = \(linked \|\| \[\]\)\.length >= OBJECTIVE_MISSION_WINDOW;/,
      "the truncation guard exempts a branch again",
    );
    assert.match(WORKSPACE, /if \(!objectivePlan && linkedTruncated\) \{/);
  });
});
