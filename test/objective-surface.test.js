/**
 * The founder's front door.
 *
 * The backend has owned `create_objective` for a while and the UI had nothing:
 * a founder could not state an outcome at all. These tests hold the surface
 * that closed that gap to the laws it has to obey —
 *
 *   §7   the user provides objectives, not tasks
 *   §15  cognitive load is a product requirement
 *   §17  ONE canonical source for "things that require the founder"
 *   §36  the software disappears into the operating model
 *   §38  Unknown means UNKNOWN; unverified means UNVERIFIED
 *
 * — and, as much as anything, to being REACHABLE. A view nobody can navigate to
 * is the same product gap in a new file.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { createObjective, cancelObjective } from "../src/lib/os-api.js";
import {
  NOT_STARTED,
  assigneeLabel,
  needsYouObjectiveIds,
  objectiveProgress,
  objectiveStaff,
  objectiveState,
  objectiveStatusLabel,
  objectiveWaitingOn,
  objectivesNeedingYou,
  sortObjectives,
  stepIsVerified,
  stepStatusLabel,
  superAgentLabel,
} from "../src/lib/objective-presentation.js";
import { NOT_STAFFED, UNKNOWN } from "../src/lib/honest-display.js";
import { buildJudgmentQueue } from "../base44/shared/os-brief.js";
import { publicObjective } from "../base44/shared/public-sanitize.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const OBJECTIVES_VIEW = join(SRC, "components/os/views/ObjectivesView.jsx");
const OBJECTIVE_DETAIL_VIEW = join(SRC, "components/os/views/ObjectiveDetailView.jsx");
const SHELL = join(SRC, "pages/OS.runtime.jsx");

const read = (p) => readFileSync(p, "utf8");

/** A client that records what the founder's action actually sent. */
function recordingClient(reply = { ok: true }) {
  const calls = [];
  return {
    calls,
    client: {
      functions: {
        invoke: async (name, data) => {
          calls.push({ name, data });
          return { data: reply };
        },
      },
    },
  };
}

describe("§7 a founder can state an objective in their own words", () => {
  it("reaches create_objective with the real text, unedited", async () => {
    const { client, calls } = recordingClient({ ok: true, state: "planning" });
    const stated = "Handle the customer backlog this week";

    await createObjective(client, "ws-1", {
      statement: stated,
      target: "Every open case answered and closed",
      horizon: "this week",
      department_id: "cs",
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, "workspace");
    assert.equal(calls[0].data.action, "create_objective");
    assert.equal(calls[0].data.workspace_id, "ws-1");
    // Their sentence, not a prompt built from it.
    assert.equal(calls[0].data.statement, stated);
    assert.equal(calls[0].data.target, "Every open case answered and closed");
    assert.equal(calls[0].data.horizon, "this week");
    assert.equal(calls[0].data.department_id, "cs");
  });

  it("omits fields the user left blank rather than storing empty strings", async () => {
    const { client, calls } = recordingClient();
    await createObjective(client, "ws-1", {
      statement: "Get the migration finished and verified",
      target: "",
      horizon: "",
      department_id: "",
    });
    const sent = calls[0].data;
    assert.equal(sent.statement, "Get the migration finished and verified");
    // A stored "" would be a target nobody wrote — the Super Agent must be free
    // to block with `no_target` and ASK, which is the honest path.
    assert.ok(!("target" in sent), "an unstated target must not be sent");
    assert.ok(!("horizon" in sent));
    assert.ok(!("department_id" in sent));
  });

  it("the user can stop an outcome the user owns", async () => {
    const { client, calls } = recordingClient();
    await cancelObjective(client, "ws-1", "obj-9");
    assert.equal(calls[0].data.action, "cancel_objective");
    assert.equal(calls[0].data.objective_id, "obj-9");
    assert.equal(calls[0].data.workspace_id, "ws-1");
  });

  it("the front door is reachable — the shell renders and routes it", () => {
    const shell = read(SHELL);
    assert.match(shell, /ObjectivesView/, "the shell must render the objectives surface");
    assert.match(shell, /ObjectiveDetailView/);
    assert.match(shell, /createObjective/, "the shell must be able to state an objective");
    assert.match(shell, /section === "objectives"/);
    assert.match(shell, /id: "objectives"/, "objectives must appear in the primary nav");
    assert.match(read(OBJECTIVES_VIEW), /onCreateObjective/);
  });
});

describe("§38 an objective that has not run does not look like progress", () => {
  it("an objective with no missions yet says Not started, not a percentage", () => {
    const objective = publicObjective(
      { id: "o1", statement: "Handle the customer backlog", status: "planning" },
      { steps: [{ order: 1, goal: "triage", status: "pending" }], mission_ids: [] },
    );
    const progress = objectiveProgress(objective);
    assert.equal(progress.text, NOT_STARTED);
    assert.equal(progress.started, false);
    assert.doesNotMatch(progress.text, /%/);
    assert.doesNotMatch(progress.text, /\b0\b/);
  });

  it("an objective whose plan was not read says Unknown, never zero of zero", () => {
    const objective = publicObjective({ id: "o2", statement: "Ship it", status: "planning" }, null);
    assert.equal(objective.steps_total, null);
    assert.equal(objective.steps_verified, null);
    assert.equal(objective.mission_ids, null);
    const progress = objectiveProgress(objective);
    assert.equal(progress.text, UNKNOWN);
    assert.equal(progress.known, false);
    // Not 0. An unread plan created an unknown amount of work, and reporting a
    // zero here is what let "not started" stand in for "nobody looked".
    assert.equal(progress.missions, null);
    assert.equal(progress.started, false);
  });

  it("Not started and Unknown are told apart by the missions field, not only the text", () => {
    const unread = objectiveProgress(
      publicObjective({ id: "o2", statement: "x", status: "executing" }, null),
    );
    const ran = objectiveProgress(publicObjective(
      { id: "o2", statement: "x", status: "executing" },
      { steps: [{ order: 1, goal: "a", status: "pending" }], mission_ids: [] },
    ));
    assert.equal(unread.missions, null);
    assert.equal(ran.missions, 0, "a plan that was read may report zero missions");
    assert.notEqual(unread.text, ran.text, "UNKNOWN and NOT STARTED are different facts");
  });

  it("progress derives from verified steps and states its denominator", () => {
    const objective = publicObjective(
      { id: "o3", statement: "Finish the migration", status: "executing" },
      {
        steps: [
          { order: 1, goal: "a", status: "verified" },
          { order: 2, goal: "b", status: "delegated" },
          { order: 3, goal: "c", status: "pending" },
        ],
        mission_ids: ["m-1", "m-2"],
      },
    );
    const progress = objectiveProgress(objective);
    assert.equal(progress.verified, 1);
    assert.equal(progress.total, 3);
    assert.equal(progress.text, "1 of 3 verified");
    assert.doesNotMatch(progress.text, /%/);
  });

  it("no shape of objective ever produces a percentage", () => {
    const statuses = ["planning", "executing", "blocked", "achieved", "failed", "cancelled"];
    for (const status of statuses) {
      for (const plan of [null, { steps: [], mission_ids: [] }, {
        steps: [{ order: 1, goal: "a", status: "verified" }],
        mission_ids: ["m-1"],
      }]) {
        const o = publicObjective({ id: `o-${status}`, statement: "x", status }, plan);
        assert.doesNotMatch(objectiveProgress(o).text, /%/, `${status} leaked a percentage`);
      }
    }
  });
});

describe("§38 complete only when a Verdict says so", () => {
  it("a step the worker closed itself is not Verified", () => {
    assert.equal(stepIsVerified({ status: "delegated" }), false);
    assert.equal(stepIsVerified({ status: "failed" }), false);
    assert.equal(stepIsVerified({ status: "escalated" }), false);
    assert.equal(stepIsVerified({ status: "verified" }), true);
  });

  it("no unverified step reads as done", () => {
    for (const status of ["pending", "delegated", "failed", "escalated", "abandoned", "weird"]) {
      const label = stepStatusLabel({ status });
      assert.doesNotMatch(
        label,
        /\b(complete|completed|done|verified|succeeded)\b/i,
        `"${status}" read as done: ${label}`,
      );
    }
    assert.equal(stepStatusLabel({ status: "verified" }), "Verified");
  });

  it("an unstarted objective's status word never claims motion", () => {
    // `executing` with no mission on the plan is a claim, not a fact.
    assert.equal(objectiveState({ status: "executing", mission_ids: [] }), "waiting");
    assert.equal(objectiveState({ status: "executing", mission_ids: ["m-1"] }), "working");
    // Nor does an UNREAD plan animate Working. `mission_ids: null` means nobody
    // confirmed anything ran, and the dot must never claim more than was read.
    assert.equal(objectiveState({ status: "executing", mission_ids: null }), "waiting");
    assert.equal(objectiveState({ status: "executing" }), "waiting");
    assert.equal(objectiveStatusLabel({ status: "planning" }), "Planning");
    assert.equal(objectiveStatusLabel({}), "Planning");
  });
});

describe("§38 an empty desk never reads as activity", () => {
  it("an employee with no active mission renders idle", () => {
    assert.equal(assigneeLabel({ name: "Dana", agent_id: "a-1", hired: true }), "Idle");
    assert.equal(assigneeLabel({ name: "Dana", agent_id: "a-1", hired: true, mission_id: null }), "Idle");
  });

  it("a step with nobody on it is NOT STAFFED", () => {
    assert.equal(assigneeLabel(null), NOT_STAFFED);
    const objective = publicObjective(
      { id: "o4", statement: "x", status: "planning" },
      {
        steps: [
          { order: 1, goal: "triage", status: "pending" },
          { order: 2, goal: "reply", status: "delegated", agent_id: "a-1", mission_id: "m-1" },
        ],
        mission_ids: ["m-1"],
      },
    );
    const staff = objectiveStaff(objective, [
      { agent_id: "a-1", name: "Dana", hired: true, mission_id: "m-1", activity: "idle" },
    ]);
    assert.equal(staff[0].personLabel, NOT_STAFFED);
    assert.equal(staff[0].stateLabel, NOT_STAFFED);
    assert.equal(staff[0].staffed, false);
    assert.equal(staff[1].personLabel, "Dana");
    assert.equal(staff[1].staffed, true);
    assert.notEqual(staff[1].stateLabel, NOT_STAFFED);
  });

  it("objectiveStaff passes a step's provenance through without interpreting it", () => {
    const objective = publicObjective(
      { id: "o6", statement: "x", status: "executing" },
      {
        steps: [
          {
            order: 1, goal: "a", status: "verified",
            done_when: "npm-test", backlog_id: "b-1", depends_on: ["b-0"],
          },
          { order: 2, goal: "b", status: "pending" },
        ],
        mission_ids: ["m-1"],
      },
    );
    const [first, second] = objectiveStaff(objective, []);
    assert.equal(first.doneWhen, "npm-test", "what Verified was measured against");
    assert.equal(first.backlogId, "b-1");
    assert.deepEqual(first.dependsOn, ["b-0"]);
    // The absent case stays absent — no default verifier is invented for a step
    // whose verifier the claiming machine has not chosen yet.
    assert.equal(second.doneWhen, null);
    assert.equal(second.backlogId, null);
    assert.deepEqual(second.dependsOn, []);
  });

  it("a step assigned to somebody this snapshot cannot name says Unknown, not NOT STAFFED", () => {
    // The opposite fabrication: telling the founder nobody is on work that has
    // an agent on it. `team` only carries hire-ready agents, so this is real.
    const objective = publicObjective(
      { id: "o5", statement: "x", status: "executing" },
      {
        steps: [{ order: 1, goal: "a", status: "delegated", agent_id: "a-gone", mission_id: "m-1" }],
        mission_ids: ["m-1"],
      },
    );
    const [step] = objectiveStaff(objective, []);
    assert.equal(step.personLabel, UNKNOWN);
    assert.notEqual(step.personLabel, NOT_STAFFED);
  });

  it("an objective with no manager on record says Unknown", () => {
    assert.equal(superAgentLabel({}), UNKNOWN);
    assert.equal(superAgentLabel({ owner_super_agent: "super-agent://engineering" }), "Engineering Super Agent");
    assert.equal(superAgentLabel({ owner_super_agent: "super-agent://company" }), "Company Super Agent");
  });

  it("waiting-on says the honest thing at every stage", () => {
    assert.match(objectiveWaitingOn({ status: "planning" }), /no definition of success/i);
    assert.match(
      objectiveWaitingOn({ status: "planning", target: "done" }),
      /plan/i,
    );
    assert.match(
      objectiveWaitingOn({ status: "blocked", blocked_reason: "not_staffed" }),
      /NOT STAFFED/,
    );
    assert.match(objectiveWaitingOn({ status: "cancelled" }), /stopped/i);
  });
});

describe("§17 the ONE needs-you queue, and no parallel count", () => {
  it("the needs-you set comes from snapshot.judgment and nothing else", () => {
    const blocked = [
      { id: "o1", status: "blocked", blocked_reason: "not_staffed" },
      { id: "o2", status: "blocked", blocked_reason: "no_target" },
    ];
    // Five blocked rows and an empty queue: the surface must show nobody needs them.
    assert.equal(needsYouObjectiveIds({ items: [] }).size, 0);
    assert.equal(needsYouObjectiveIds({ count: 5, items: [] }).size, 0);
    assert.equal(objectivesNeedingYou({ items: [] }).length, 0);
    // Passing the objectives themselves does nothing — that IS the parallel count.
    assert.equal(needsYouObjectiveIds({ objectives: blocked }).size, 0);
    assert.equal(needsYouObjectiveIds(null).size, 0);
  });

  it("what it does show is exactly what buildJudgmentQueue emitted", () => {
    const objectives = [
      { id: "o1", status: "blocked", blocked_reason: "not_staffed", statement: "Backlog" },
      // Already represented by its Approval → the queue suppresses it, and so must we.
      {
        id: "o2",
        status: "blocked",
        blocked_reason: "worker_decision",
        escalation_approval_id: "ap-1",
        statement: "Migration",
      },
      { id: "o3", status: "executing", statement: "Growth" },
    ];
    const judgment = buildJudgmentQueue({
      missions: [{ id: "m-1", kind: "cloud", status: "running" }],
      approvals: [{
        id: "ap-1",
        answered: false,
        kind: "judgment",
        question: "Proceed?",
        mission_id: "m-1",
      }],
      objectives,
      plans: [],
    });

    const ids = needsYouObjectiveIds(judgment);
    assert.ok(ids.has("o1"), "a not-staffed objective must reach the founder");
    assert.ok(!ids.has("o2"), "an objective already represented by its Approval must not appear twice");
    assert.ok(!ids.has("o3"), "an objective that is merely working is not an item");
    assert.equal(ids.size, judgment.citations.blocked_objectives);
  });

  it("the views never recount blocked objectives for themselves", () => {
    for (const file of [OBJECTIVES_VIEW, OBJECTIVE_DETAIL_VIEW]) {
      const source = read(file);
      assert.doesNotMatch(
        source,
        /"blocked"/,
        `${file} derives its own blocked state instead of reading the ONE queue`,
      );
    }
    assert.match(read(OBJECTIVES_VIEW), /needsYouObjectiveIds/);
    assert.match(read(SHELL), /needsYouObjectiveIds/);
  });

  it("outcomes that need their sort to the top", () => {
    const objectives = [
      { id: "o3", status: "achieved" },
      { id: "o1", status: "blocked" },
      { id: "o2", status: "executing" },
    ];
    const judgment = { items: [{ kind: "objective", objective_id: "o1" }] };
    assert.deepEqual(sortObjectives(objectives, judgment).map((o) => o.id), ["o1", "o2", "o3"]);
  });
});

describe("§36 the machinery does not reach the founder's surface", () => {
  /** Words that mean the founder is being asked to run the agents again. */
  const MACHINERY = [
    /\bterminal/i,
    /session_id|sessionId/,
    /\blease/i,
    /claim_token/,
    /\bstdout\b|\bstderr\b/,
    /\btranscript/i,
    /\bworktree/i,
    /\bprocess\b/i,
    /\bpid\b/i,
    /\bretry\b/i,
    /executor_uri|executor_id/,
  ];

  it("neither objective surface renders a terminal, a session, a lease or a process", () => {
    for (const file of [OBJECTIVES_VIEW, OBJECTIVE_DETAIL_VIEW]) {
      const source = read(file);
      for (const pattern of MACHINERY) {
        assert.doesNotMatch(source, pattern, `${file} exposes ${pattern} to the founder`);
      }
    }
  });

  it("the objective card answers three questions and stops", () => {
    // Outcome first, machinery on request (§15). The card must not iterate the
    // plan — that is what opening the objective is for.
    const source = read(OBJECTIVES_VIEW);
    assert.doesNotMatch(source, /\.plan\.map|plan\?\.map/, "the list renders plan steps inline");
    assert.match(source, /objectiveWaitingOn/, "the card must say what it is waiting on");
    assert.match(source, /objectiveProgress/);
  });
});
