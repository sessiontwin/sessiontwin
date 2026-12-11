/**
 * The live plane's objective, read honestly on the founder's screen.
 *
 * BEFORE THIS: every objective on the Supabase plane rendered
 * "Waiting on the Super Agent to write a plan." forever — literally forever,
 * because the sentence keyed on `plan_id`, a column that plane has never had
 * (`objective-presentation.js` fell through `!objective?.plan_id`). Meanwhile
 * `advance` had enqueued the mission, a worker had claimed it, and Claude Code
 * was editing files. The screen told the founder nothing was happening while
 * their company worked. `objectiveProgress` was UNKNOWN for the same reason.
 *
 * The fix does NOT add a second producer of truth. It reconstructs the step
 * pointer from the SAME rows and by the SAME rule as the server
 * (`reconstructPlanProgress`, _shared/super-agent-observe-edge.ts) — a step is
 * behind us only when its mission is `completed` AND an independent PASS
 * Verdict names that mission. The first test below is the drift guard: the
 * client mirror and the real server function are handed identical inputs and
 * must agree. If someone changes one rule and not the other, this fails.
 *
 * The laws in play:
 *   §38  Unknown means UNKNOWN — a truncated or missing mission window is
 *        never reported as "nothing has happened".
 *   §21  the system never manufactures PASS — `completed` is the worker's own
 *        report and moves no pointer without a verdict.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  NOT_STARTED,
  objectiveInFlightStep,
  objectiveMissions,
  objectivePlanSteps,
  objectiveProgress,
  objectiveStanding,
  objectiveState,
  objectiveWaitingOn,
  reconstructedPlanProgress,
} from "../src/lib/objective-presentation.js";
import { UNKNOWN } from "../src/lib/honest-display.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const server = await import(
  pathToFileURL(join(ROOT, "supabase/functions/_shared/super-agent-observe-edge.ts")).href
);
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const PLAN = [
  { goal: "Write the failing test", title: "Write the failing test", done_when: "node-test" },
  { goal: "Make it pass", title: "Make it pass", done_when: "npm-test" },
];

/** A live objective row: exactly the columns the migrations create. */
const objective = (over = {}) => ({
  id: "obj-1",
  statement: "Ship the thing",
  target: "The suite is green",
  status: "executing",
  plan: PLAN,
  ...over,
});

/** A machine_queue mission row as `os` passes it through. */
const mission = (id, status, createdAt) => ({
  id,
  objective_id: "obj-1",
  kind: "machine_queue",
  status,
  created_at: createdAt,
  goal: `goal ${id}`,
});

/** A mission card as `os` sends it — the only place a verdict label lives. */
const card = (missionId, label) => ({ mission_id: missionId, verdict_label: label });

const evidence = (missions, cards, over = {}) => ({
  missions,
  missionCards: cards,
  truncated: false,
  ...over,
});

describe("the client mirror and the server reconstruct the same pointer", () => {
  /*
   * Both functions are handed identical rows across every interesting shape.
   * The client reads PASS from a mission card's verdict_label, the server from
   * a verdicts row; the rule they apply to it must be identical.
   */
  const cases = [
    { name: "nothing run yet", missions: [], passes: [] },
    { name: "step 1 running", missions: [["m1", "running"]], passes: [] },
    {
      name: "step 1 completed but ungraded — the worker's own report moves nothing",
      missions: [["m1", "completed"]],
      passes: [],
    },
    { name: "step 1 verified", missions: [["m1", "completed"]], passes: ["m1"] },
    {
      name: "step 1 verified, step 2 running",
      missions: [["m1", "completed"], ["m2", "running"]],
      passes: ["m1"],
    },
    {
      name: "both steps verified",
      missions: [["m1", "completed"], ["m2", "completed"]],
      passes: ["m1", "m2"],
    },
    {
      name: "step 1 failed, then retried and verified",
      missions: [["m1", "failed"], ["m2", "completed"]],
      passes: ["m2"],
    },
    {
      name: "a PASS on a mission that never completed does not advance",
      missions: [["m1", "running"]],
      passes: ["m1"],
    },
  ];

  for (const c of cases) {
    it(c.name, () => {
      const rows = c.missions.map(([id, status], i) =>
        mission(id, status, `2026-08-21T0${i}:00:00Z`));
      const labels = new Map(rows.map((m) => [m.id, c.passes.includes(m.id) ? "PASS" : "Unverified"]));
      const mine = reconstructedPlanProgress(PLAN, rows, labels);

      const theirs = server.reconstructPlanProgress(
        PLAN,
        rows,
        c.passes.map((mid, i) => ({ id: `v${i}`, mission_id: mid, passed: true })),
      );

      assert.equal(mine.nextStep, theirs.next_step, "step pointer must agree with the server");
      assert.deepEqual(
        mine.stepMissions.map((m) => m.id),
        theirs.step_missions.map((m) => m.id),
        "the missions attributed to the open step must agree with the server",
      );
    });
  }

  it("a non-strict pass ('true', 1) is not a PASS on either side", () => {
    const rows = [mission("m1", "completed", "2026-08-21T00:00:00Z")];
    const mine = reconstructedPlanProgress(PLAN, rows, new Map([["m1", "Unverified"]]));
    const theirs = server.reconstructPlanProgress(PLAN, rows, [
      { id: "v1", mission_id: "m1", passed: "true" },
      { id: "v2", mission_id: "m1", passed: 1 },
    ]);
    assert.equal(mine.nextStep, 0);
    assert.equal(theirs.next_step, 0);
  });
});

describe("what the founder is told while the company works", () => {
  it("a running step names the step, not a plan that was never written", () => {
    const ev = evidence(
      [mission("m1", "running", "2026-08-21T00:00:00Z")],
      [card("m1", "Unverified")],
    );
    const said = objectiveWaitingOn(objective(), ev);
    assert.match(said, /Step 1 of 2/);
    assert.match(said, /Write the failing test/);
    assert.doesNotMatch(said, /Waiting on the Super Agent to write a plan/);
  });

  it("after step 1 passes, the sentence moves to step 2", () => {
    const ev = evidence(
      [mission("m1", "completed", "2026-08-21T00:00:00Z")],
      [card("m1", "PASS")],
    );
    const said = objectiveWaitingOn(objective(), ev);
    assert.match(said, /Make it pass/);
    assert.doesNotMatch(said, /Write the failing test/);
  });

  it("a completed step with no verdict says so — it does not read as progress", () => {
    const ev = evidence(
      [mission("m1", "completed", "2026-08-21T00:00:00Z")],
      [card("m1", "Unverified")],
    );
    const said = objectiveWaitingOn(objective(), ev);
    assert.match(said, /without a verdict/i);
    assert.match(said, /Step 1 of 2/);
  });

  it("a failed step is named as failed, and never as a step in flight", () => {
    const ev = evidence(
      [mission("m1", "failed", "2026-08-21T00:00:00Z")],
      [card("m1", "FAIL")],
    );
    const said = objectiveWaitingOn(objective(), ev);
    assert.match(said, /failed/i);
    assert.equal(objectiveInFlightStep(objective(), ev), null);
  });

  it("every step verified says the close is pending, not that it is done", () => {
    const ev = evidence(
      [mission("m1", "completed", "2026-08-21T00:00:00Z"),
       mission("m2", "completed", "2026-08-21T01:00:00Z")],
      [card("m1", "PASS"), card("m2", "PASS")],
    );
    const said = objectiveWaitingOn(objective(), ev);
    assert.match(said, /Every step is verified/);
    assert.match(said, /next tick/);
    assert.doesNotMatch(said, /achieved/i);
  });

  it("no missions yet names the next step — never a plan that was never written", () => {
    /* The plan exists; nothing has been delegated from it. The sentence says
     * what is next, and `objectiveProgress` beside it says NOT STARTED, so the
     * pair cannot be read as work already under way. */
    const said = objectiveWaitingOn(objective(), evidence([], []));
    assert.match(said, /Next — Write the failing test/);
    assert.doesNotMatch(said, /write a plan/);
    assert.equal(objectiveProgress(objective(), evidence([], [])).text, NOT_STARTED);
  });

  it("with no plan and no missions, it waits on the tick rather than on a plan", () => {
    const said = objectiveWaitingOn(objective({ plan: null }), evidence([], []));
    assert.match(said, /delegate the first mission/i);
    assert.doesNotMatch(said, /write a plan/);
  });
});

describe("progress is counted from rows, and UNKNOWN when it cannot be", () => {
  it("counts verified steps against the plan the founder wrote", () => {
    const ev = evidence(
      [mission("m1", "completed", "2026-08-21T00:00:00Z"),
       mission("m2", "running", "2026-08-21T01:00:00Z")],
      [card("m1", "PASS"), card("m2", "Unverified")],
    );
    const p = objectiveProgress(objective(), ev);
    assert.equal(p.known, true);
    assert.equal(p.started, true);
    assert.equal(p.verified, 1);
    assert.equal(p.total, 2);
    assert.equal(p.missions, 2);
    assert.match(p.text, /1 of 2 verified/);
  });

  it("a plan with no missions is NOT STARTED — which is not 'zero verified of nothing'", () => {
    const p = objectiveProgress(objective(), evidence([], []));
    assert.equal(p.known, true);
    assert.equal(p.started, false);
    assert.equal(p.total, 2);
    assert.equal(p.text, NOT_STARTED);
  });

  it("a TRUNCATED mission window is UNKNOWN, never a smaller number", () => {
    const ev = evidence(
      [mission("m1", "completed", "2026-08-21T00:00:00Z")],
      [card("m1", "PASS")],
      { truncated: true },
    );
    assert.equal(objectiveProgress(objective(), ev).text, UNKNOWN);
    assert.equal(objectiveStanding(objective(), ev), null);
    assert.equal(objectiveMissions(objective(), ev), null);
  });

  it("missions loaded but NO cards is UNKNOWN — nothing can be shown to have passed", () => {
    const ev = evidence([mission("m1", "completed", "2026-08-21T00:00:00Z")], null);
    assert.equal(objectiveProgress(objective(), ev).text, UNKNOWN);
    assert.equal(objectiveStanding(objective(), ev), null);
  });

  it("no evidence at all is UNKNOWN — the pre-existing answer, unchanged", () => {
    assert.equal(objectiveProgress(objective()).text, UNKNOWN);
    assert.equal(objectiveProgress(objective(), {}).text, UNKNOWN);
  });

  it("an objective with no stored plan counts missions and invents no denominator", () => {
    const ev = evidence(
      [mission("m1", "completed", "2026-08-21T00:00:00Z")],
      [card("m1", "PASS")],
    );
    const p = objectiveProgress(objective({ plan: null }), ev);
    assert.equal(p.known, true);
    assert.equal(p.total, null, "no plan means no denominator anybody wrote");
    assert.equal(p.verified, 1);
    assert.equal(p.missions, 1);
  });
});

describe("the base44 shape is left exactly as it was", () => {
  /* That producer sends the counts and step statuses itself. Recomputing them
   * beside its answer is the drift this codebase pays to avoid. */
  const stated = {
    id: "obj-b44",
    status: "executing",
    target: "green",
    plan_id: "plan-1",
    steps_total: 3,
    steps_verified: 1,
    mission_ids: ["m1", "m2"],
    plan: [
      { title: "one", status: "verified" },
      { title: "two", status: "delegated" },
      { title: "three", status: "pending" },
    ],
  };

  it("progress still reads the producer's counts, evidence or not", () => {
    const withEvidence = objectiveProgress(stated, evidence([], []));
    assert.equal(withEvidence.text, "1 of 3 verified");
    assert.deepEqual(objectiveProgress(stated), withEvidence);
  });

  it("the waiting sentence still reads the producer's step statuses", () => {
    assert.equal(objectiveWaitingOn(stated, evidence([], [])), "two");
    assert.equal(objectiveWaitingOn(stated), "two");
  });
});

describe("mission rows are read the way the server reads them", () => {
  it("only this objective's machine_queue missions count, oldest first", () => {
    const rows = [
      mission("m2", "running", "2026-08-21T02:00:00Z"),
      mission("m1", "completed", "2026-08-21T01:00:00Z"),
      { ...mission("other", "running", "2026-08-21T00:30:00Z"), objective_id: "obj-2" },
      { ...mission("fleet", "running", "2026-08-21T00:40:00Z"), kind: "fleet_queue" },
    ];
    const got = objectiveMissions(objective(), evidence(rows, []));
    assert.deepEqual(got.map((m) => m.id), ["m1", "m2"]);
  });

  it("a plan this surface cannot trust is NO plan, never a guessed subset", () => {
    assert.equal(objectivePlanSteps(objective({ plan: [{ goal: "" }] })), null);
    assert.equal(objectivePlanSteps(objective({ plan: "do things" })), null);
    assert.equal(objectivePlanSteps(objective({ plan: new Array(13).fill({ goal: "x" }) })), null);
    assert.equal(objectivePlanSteps(objective()).length, 2);
  });

  it("the dot animates for an OPEN mission row, not for a status word", () => {
    const open = evidence([mission("m1", "running", "2026-08-21T00:00:00Z")], []);
    const closed = evidence([mission("m1", "completed", "2026-08-21T00:00:00Z")], []);
    assert.equal(objectiveState(objective(), open), "working");
    assert.equal(objectiveState(objective(), closed), "waiting");
    assert.equal(objectiveState(objective()), "waiting", "no evidence never animates");
  });
});

describe("the surfaces actually pass the evidence", () => {
  /* A reconstruction nothing hands rows to is the same bug in a new file. */
  it("OS.runtime builds it from the snapshot and hands it to every objective surface", () => {
    const shell = read("src/pages/OS.runtime.jsx");
    assert.match(shell, /const objectiveEvidence = useMemo/);
    assert.match(shell, /missions_truncated/, "truncation must be passed through, not dropped");
    const handed = shell.match(/missionEvidence=\{objectiveEvidence\}/g) || [];
    assert.equal(handed.length, 4, "Objectives, Objective detail, Super Agents, Super Agent detail");
  });

  it("each view forwards it into the presenter rather than calling with one argument", () => {
    for (const rel of [
      "src/components/os/views/ObjectivesView.jsx",
      "src/components/os/views/ObjectiveDetailView.jsx",
      "src/components/os/views/SuperAgentDetailView.jsx",
      "src/components/os/views/SuperAgentsView.jsx",
    ]) {
      const src = read(rel);
      assert.match(src, /missionEvidence/, `${rel} must accept the evidence prop`);
      assert.doesNotMatch(
        src,
        /objectiveWaitingOn\(\s*o(bjective)?\s*\)/,
        `${rel} still asks for the sentence without the rows it is derived from`,
      );
    }
  });
});
