/**
 * THE BRAIN'S HANDS — two doors, and the tests are mostly about what is NOT
 * behind them.
 *
 * A layer that decides well and acts badly is worse than one that never
 * decided: it has the authority of having reasoned. So every test here is about
 * a boundary rather than about a feature.
 *
 *   IT CANNOT REMOVE WORK. Its output is an ORDER. It cannot add an objective
 *   (there is no branch that does) and it cannot take one away (the manager
 *   sorts by it, never filters). Under the per-tick cap that ordering decides
 *   which objectives get this five minutes; over it, it decides nothing.
 *
 *   IT CANNOT BLOCK. The third door — writing `status: "blocked"` onto an
 *   objective it declined to spend on — existed and was removed. Its own tick
 *   test now asserts the Objective row is never written at all.
 *
 *   IT CANNOT STOP THE COMPANY BY FAILING. `order: null` means NO OPINION, and
 *   the manager then behaves exactly as it did before this layer existed. That
 *   is asserted against a store that throws, because "it degrades safely" is a
 *   claim about the failure path and only the failure path proves it.
 *
 *   IT CANNOT MEASURE THE CRON. One Deliberation per CHANGE of decision, not
 *   one per tick — the same mistake `planDelta` is careful not to make. Asserted
 *   by ticking twice over an unchanged company and counting rows.
 *
 * The fake store below is deliberately thin: it records writes and answers
 * reads. Anything it cannot answer returns empty, which is also what an
 * undeployed entity does in production — so the degradation path is exercised
 * by every test that does not opt into the entity.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  tickCompanyBrain,
  thinkAboutWorkspace,
  recordDeliberation,
  recordBelief,
  OPEN_MISSION_STATUSES,
} from "../base44/shared/company-brain-tick.js";
import { tickSuperAgents } from "../base44/shared/super-agent-tick.js";
import { BRAIN_DECISIONS, planOrBlock } from "../base44/shared/company-brain.js";

const WS = {
  id: "ws-1",
  owner_email: "founder@example.com",
  member_emails: ["founder@example.com"],
  cli_token_hash: "hash",
  acl_epoch: 0,
};

const ENGINEER = {
  id: "agent-1",
  display_name: "Claude",
  department_id: "engineering",
  executor_uri: "cli://claude-code",
  environment_id: "env-1",
  status: "active",
  hire_phase: "ready",
  workspace_id: "ws-1",
  acl_epoch: 0,
};

const runnable = (over = {}) => ({
  id: "obj-run",
  workspace_id: "ws-1",
  department_id: "engineering",
  statement: "Ship the tax rounding fix",
  target: "npm test passes on main",
  status: "executing",
  plan_id: "plan-run",
  ...over,
});

/** The four words. No target, so nothing can judge it. */
const direction = (over = {}) => ({
  id: "obj-grow",
  workspace_id: "ws-1",
  statement: "Grow the company",
  target: null,
  status: "planning",
  plan_id: "plan-grow",
  ...over,
});

/**
 * A store that records what was written.
 *
 * `rows` is the world. Missing collections answer empty rather than throwing,
 * which is exactly how an undeployed Base44 entity behaves — so a test that
 * omits `Belief` is testing the real degradation path, not a convenience.
 */
function fakeStore(rows = {}) {
  const writes = { Deliberation: [], Belief: [], ObjectiveUpdate: [], MissionCreate: [] };
  const list = (name) => rows[name] || [];
  const match = (row, where) => Object.entries(where || {}).every(([k, v]) => {
    if (v && typeof v === "object" && "$ne" in v) return row[k] !== v.$ne;
    return row[k] === v;
  });
  const collection = (name, extra = {}) => ({
    get: async (id) => list(name).find((r) => r.id === id) || null,
    filter: async (where) => list(name).filter((r) => match(r, where)),
    create: async (r) => {
      const row = { id: r.id || `${name}-${list(name).length + 1}`, ...r };
      list(name).push(row);
      return row;
    },
    update: async (id, patch) => {
      const row = list(name).find((r) => r.id === id);
      if (row) Object.assign(row, patch);
      return row;
    },
    ...extra,
  });

  const sr = {
    entities: {
      Workspace: collection("Workspace"),
      Objective: collection("Objective", {
        update: async (id, patch) => {
          writes.ObjectiveUpdate.push({ id, patch });
          const row = list("Objective").find((r) => r.id === id);
          if (row) Object.assign(row, patch);
          return row;
        },
      }),
      Plan: collection("Plan", {
        update: async (id, patch) => {
          const row = list("Plan").find((r) => r.id === id);
          if (row) Object.assign(row, patch);
          return row;
        },
      }),
      Mission: collection("Mission", {
        create: async (r) => {
          const row = { id: r.id || `m-${(rows.Mission || []).length + 1}`, ...r };
          writes.MissionCreate = writes.MissionCreate || [];
          writes.MissionCreate.push(row);
          (rows.Mission ||= []).push(row);
          return row;
        },
      }),
      Step: collection("Step"),
      Verdict: collection("Verdict"),
      Approval: collection("Approval", { create: async (r) => ({ id: "app-new", ...r }) }),
      Agent: collection("Agent"),
      Environment: collection("Environment"),
      CustomerCase: collection("CustomerCase"),
      CaseMessage: collection("CaseMessage"),
      Stream: collection("Stream"),
      Contract: collection("Contract"),
      Checkpoint: collection("Checkpoint"),
      Repository: collection("Repository"),
      Policy: collection("Policy"),
    },
    writes,
  };

  if (rows.__withBelief !== false) {
    sr.entities.Belief = collection("Belief", {
      create: async (r) => {
        const row = { id: `bel-${writes.Belief.length + 1}`, ...r };
        writes.Belief.push(row);
        (rows.Belief ||= []).push(row);
        return row;
      },
    });
  }
  if (rows.__withDeliberation !== false) {
    sr.entities.Deliberation = collection("Deliberation", {
      create: async (r) => {
        const row = { id: `del-${writes.Deliberation.length + 1}`, created_date: new Date().toISOString(), ...r };
        writes.Deliberation.push(row);
        (rows.Deliberation ||= []).push(row);
        return row;
      },
    });
  }
  return sr;
}

const world = (objectives, over = {}) => ({
  Workspace: [WS],
  Objective: objectives,
  Agent: [ENGINEER],
  Environment: [{ id: "env-1", workspace_id: "ws-1", status: "online", last_seen_at: new Date().toISOString() }],
  Plan: objectives.map((o) => ({
    id: o.plan_id,
    workspace_id: "ws-1",
    objective_id: o.id,
    owner_email: WS.owner_email,
    steps: [],
    mission_ids: [],
  })),
  ...over,
});

/* ── the ordering ──────────────────────────────────────────────────────────── */

describe("the Brain decides what the company spends the tick on FIRST", () => {
  it("orders the runnable objective ahead of the direction, and drops neither", () => {
    const rows = world([direction(), runnable()]);
    const sr = fakeStore(rows);
    return tickCompanyBrain(sr, { now: Date.parse("2026-08-10T20:00:00Z") }).then((out) => {
      assert.equal(out.available, true);
      // Input order puts the direction first; the ordering moves it behind the
      // work, and both are still there.
      assert.deepEqual(out.order, ["obj-run", "obj-grow"]);
      const ws = out.workspaces[0];
      assert.equal(ws.deferred.length, 1);
      assert.equal(ws.deferred[0].objective_id, "obj-grow");
      assert.equal(ws.deferred[0].decision, BRAIN_DECISIONS.FOUNDER_JUDGMENT);
    });
  });

  it("the manager works through that order, and still manages everything", async () => {
    const rows = world([direction(), runnable()]);
    const sr = fakeStore(rows);
    const managed = await tickSuperAgents(sr, { objectivePriority: ["obj-run", "obj-grow"] });
    assert.deepEqual(managed.managed.map((m) => m.objective), ["obj-run", "obj-grow"]);
  });

  it("an ordering can only SORT — an id it does not know keeps its place", async () => {
    const rows = world([runnable(), direction()]);
    const sr = fakeStore(rows);
    const managed = await tickSuperAgents(sr, {
      objectivePriority: ["obj-grow", "obj-that-does-not-exist"],
    });
    // The unknown id is ignored; the unranked objective falls in behind.
    assert.deepEqual(managed.managed.map((m) => m.objective), ["obj-grow", "obj-run"]);
  });

  it("NO ordering means no opinion, and the manager runs exactly as before", async () => {
    const rows = world([runnable(), direction()]);
    const sr = fakeStore(rows);
    const managed = await tickSuperAgents(sr, {});
    assert.deepEqual(managed.managed.map((m) => m.objective), ["obj-run", "obj-grow"]);
  });

  it("the ordering never crosses tenants — one busy company cannot starve another", async () => {
    // The round-robin is what stops that, and the Brain's ordering is applied
    // INSIDE each workspace so it cannot undo it.
    const other = { ...runnable(), id: "obj-other", workspace_id: "ws-2", plan_id: "plan-other" };
    const rows = world([runnable(), direction()]);
    rows.Objective.push(other);
    rows.Workspace.push({ ...WS, id: "ws-2" });
    rows.Plan.push({ id: "plan-other", workspace_id: "ws-2", objective_id: "obj-other", owner_email: WS.owner_email, steps: [], mission_ids: [] });
    const sr = fakeStore(rows);
    const managed = await tickSuperAgents(sr, { objectivePriority: ["obj-grow", "obj-run", "obj-other"] });
    const seen = managed.managed.map((m) => m.objective);
    assert.ok(seen.includes("obj-other"), "the second tenant was starved by the first tenant's ordering");
  });
});

describe("the Brain cannot stop the company by failing", () => {
  it("a workspace it cannot read has its objectives admitted, not stalled", async () => {
    const rows = world([runnable()], { Workspace: [] });
    const sr = fakeStore(rows);
    const out = await tickCompanyBrain(sr, {});
    assert.deepEqual(out.order, ["obj-run"]);
    assert.equal(out.workspaces[0].error, "workspace_missing");
  });

  it("a store that throws mid-thought still admits that workspace's work", async () => {
    /* Fail OPEN, deliberately and explicitly. An available Brain that silently
     * starved a tenant would be indistinguishable from an outage.
     *
     * The failure is injected by removing an entity the OS load treats as
     * REQUIRED — `Mission` has no optional-chaining guard, so its absence is a
     * TypeError inside the load rather than a swallowed empty result. That
     * distinction matters: most read failures in this stack degrade to `[]`,
     * and a Brain reading `[]` reasons about a company that looks empty. This
     * test is about the other kind — the one that actually reaches the catch. */
    const rows = world([runnable()]);
    const sr = fakeStore(rows);
    delete sr.entities.Mission;
    const out = await tickCompanyBrain(sr, {});
    assert.deepEqual(out.order, ["obj-run"]);
    assert.ok(out.workspaces[0].error, "a thrown workspace reported no error");
  });

  it("a degraded read that LOOKS like an empty company is still reasoned about honestly", async () => {
    /* The other half, and it is not a fail-open case: when the agent read
     * degrades to `[]` the Brain sees a company with nobody hired and says NOT
     * STAFFED — the same thing the founder's dashboard says off the same load.
     * It is recorded here because the two failure shapes produce opposite
     * behaviour and only one of them is an outage. */
    const rows = world([runnable()], { Agent: [] });
    const sr = fakeStore(rows);
    const out = await tickCompanyBrain(sr, {});
    assert.deepEqual(out.order, ["obj-run"], "a degraded read removed work from the queue");
    assert.equal(out.workspaces[0].deferred[0].decision, BRAIN_DECISIONS.FOUNDER_JUDGMENT);
    assert.match(out.workspaces[0].deferred[0].why, /NOT STAFFED/);
  });

  it("with no Objective store at all it reports unavailable and offers no list", async () => {
    const out = await tickCompanyBrain({ entities: {} }, {});
    assert.equal(out.available, false);
    assert.equal(out.order, null, "an unavailable Brain reordered the whole company");
  });
});

/* ── recording ─────────────────────────────────────────────────────────────── */

describe("a reasoning record is written when the decision changes, not when the cron fires", () => {
  it("the first tick writes one deliberation per objective", async () => {
    const rows = world([runnable(), direction()]);
    const sr = fakeStore(rows);
    await tickCompanyBrain(sr, {});
    assert.equal(sr.writes.Deliberation.length, 2);
    const grow = sr.writes.Deliberation.find((d) => d.objective_id === "obj-grow");
    assert.equal(grow.decision, BRAIN_DECISIONS.FOUNDER_JUDGMENT);
    assert.ok(grow.why);
    assert.ok(grow.citations.length > 0, "a reasoning record cited nothing");
    assert.equal(grow.recorded_by, "brain://company");
  });

  it("a second tick over an unchanged company writes none", async () => {
    /* An open mission means this is NOT a cold start — the manager is not
     * invoked from the Brain tick, so the company really is unchanged. */
    const rows = world([runnable(), direction()], {
      Mission: [{ id: "m-open", workspace_id: "ws-1", status: "running" }],
    });
    const sr = fakeStore(rows);
    await tickCompanyBrain(sr, {});
    const afterFirst = sr.writes.Deliberation.length;
    await tickCompanyBrain(sr, {});
    assert.equal(sr.writes.Deliberation.length, afterFirst,
      "a reasoning record appeared for a company that did not change — that measures the cron");
  });

  it("but a changed decision writes a new one", async () => {
    const rows = world([direction()]);
    const sr = fakeStore(rows);
    await tickCompanyBrain(sr, {});
    assert.equal(sr.writes.Deliberation.length, 1);

    // The founder answers the question: the user states what success means.
    rows.Objective[0].target = "20 paying customers by the end of Q4";
    rows.Objective[0].status = "planning";
    rows.Objective[0].blocked_reason = null;
    await tickCompanyBrain(sr, {});
    assert.equal(sr.writes.Deliberation.length, 2);
    assert.equal(sr.writes.Deliberation[1].decision, BRAIN_DECISIONS.PROCEED);
  });

  it("records nothing at all when the entity is not deployed, and does not throw", async () => {
    const rows = world([direction()]);
    rows.__withDeliberation = false;
    rows.__withBelief = false;
    const sr = fakeStore(rows);
    const out = await tickCompanyBrain(sr, {});
    assert.equal(out.available, true);
    assert.equal(out.workspaces[0].recorded.deliberations, 0);
  });
});

describe("a learning is folded once, not every five minutes", () => {
  const achieved = () => ({
    id: "obj-done",
    workspace_id: "ws-1",
    statement: "Ship the tax rounding fix",
    target: "npm test passes",
    status: "blocked",
    blocked_reason: "recovery_exhausted",
    plan_id: "plan-done",
  });

  it("a classified failure becomes a Belief row", async () => {
    const rows = world([achieved()]);
    const sr = fakeStore(rows);
    await tickCompanyBrain(sr, {});
    const kinds = sr.writes.Belief.map((b) => b.kind);
    assert.ok(kinds.includes("failure"), `no failure was recorded: ${JSON.stringify(kinds)}`);
    assert.ok(kinds.includes("learning"), "an unsafe-to-retry failure taught nothing");
    const learning = sr.writes.Belief.find((b) => b.kind === "learning");
    assert.equal(learning.failure_class, "wrong_strategy");
    assert.ok(learning.citations.length > 0);
  });

  it("and the same failure on the next tick is not learned a second time", async () => {
    const rows = world([achieved()]);
    const sr = fakeStore(rows);
    await tickCompanyBrain(sr, {});
    const first = sr.writes.Belief.length;
    assert.ok(first > 0);
    await tickCompanyBrain(sr, {});
    assert.equal(sr.writes.Belief.length, first,
      "the company learned the same thing twice — memory would say it learned it forever");
  });
});

/* ── the door that was removed ─────────────────────────────────────────────── */

describe("a deferred objective is reported, never blocked", () => {
  /* An earlier version wrote `status: "blocked"` with a Brain-authored reason,
   * so a deferral would land in `buildJudgmentQueue`. It was removed: every
   * entry in that queue is something the founder can DO something about, and a
   * deferral is not — it would have grown the "needs you" count without growing
   * the number of things the user can act on, which is the metric this layer exists
   * to shrink. And on an objective the manager had already blocked it raced the
   * manager's reason, so their queue would flicker between two sentences about one
   * problem on alternating ticks. */
  it("the Brain writes nothing at all to the Objective row", async () => {
    const rows = world([direction()]);
    const sr = fakeStore(rows);
    await thinkAboutWorkspace(sr, "ws-1", [direction()], {});
    assert.deepEqual(sr.writes.ObjectiveUpdate, [],
      "the Brain wrote to an objective — it has no door for that");
    assert.equal(rows.Objective[0].status, "planning", "the Brain changed an objective's status");
  });

  it("but the whole reason is on the record, in the row it does own", async () => {
    const rows = world([direction()]);
    const sr = fakeStore(rows);
    const out = await tickCompanyBrain(sr, {});
    assert.equal(out.workspaces[0].deferred[0].decision, BRAIN_DECISIONS.FOUNDER_JUDGMENT);
    const written = sr.writes.Deliberation.find((d) => d.objective_id === "obj-grow");
    assert.ok(written, "a deferral left no reasoning record");
    assert.ok(written.why);
    assert.ok(written.unknowns.length > 0);
  });
});

/* ── the doors it does not have ────────────────────────────────────────────── */

describe("the Brain has no third door", () => {
  it("thinking creates no mission, answers no approval and blocks nothing", async () => {
    const rows = world([runnable(), direction()]);
    const sr = fakeStore(rows);
    let missionCreated = 0;
    let approvalAnswered = 0;
    sr.entities.Mission.create = async () => { missionCreated += 1; return { id: "m-x" }; };
    sr.entities.Approval.update = async () => { approvalAnswered += 1; return null; };

    await thinkAboutWorkspace(sr, "ws-1", [runnable(), direction()], {});

    assert.equal(missionCreated, 0, "the Brain created a mission");
    assert.equal(approvalAnswered, 0, "the Brain answered an approval");
    assert.deepEqual(sr.writes.ObjectiveUpdate, [], "the Brain wrote to an objective");
  });
});

/* ── the pieces, directly ──────────────────────────────────────────────────── */

describe("thinkAboutWorkspace reports the bottleneck and the metric it is judged by", () => {
  it("carries both back on every pass", async () => {
    const rows = world([runnable()]);
    const sr = fakeStore(rows);
    const out = await thinkAboutWorkspace(sr, "ws-1", [runnable()], {});
    assert.ok(out.bottleneck, "no bottleneck section");
    assert.ok(out.attention, "no attention metric");
    assert.equal(out.attention.known, false, "a company with nothing achieved reported a ratio");
  });
});

describe("recordDeliberation and recordBelief refuse what they should", () => {
  it("recordBelief drops a duplicate rather than writing it", async () => {
    const sr = fakeStore(world([]));
    const b = { kind: "learning", statement: "x", citations: [{ type: "objective", id: "o" }] };
    const first = await recordBelief(sr, { ws: WS, members: [WS.owner_email], belief: b, existing: [] });
    assert.ok(first);
    const second = await recordBelief(sr, {
      ws: WS, members: [WS.owner_email], belief: b, existing: [first],
    });
    assert.equal(second, null);
  });

  it("recordDeliberation writes nothing when the store has no such entity", async () => {
    const rows = world([]);
    rows.__withDeliberation = false;
    const sr = fakeStore(rows);
    const out = await recordDeliberation(sr, {
      ws: WS,
      members: [WS.owner_email],
      deliberation: { subject: { id: "o" }, decision: BRAIN_DECISIONS.PROCEED, why: "x" },
    });
    assert.equal(out, null);
  });
});

/* ── EXIT: a cold workspace still gets a manager ───────────────────────────── */

const appendStepFn = async () => null;

describe("a cold workspace takes one Objective to a plan or an honest block", () => {
  it("an empty workspace with nothing to do still invokes nothing — the control", async () => {
    const sr = fakeStore(world([]));
    const out = await tickCompanyBrain(sr, { appendStepFn });
    assert.equal(out.cold_start, false);
    assert.equal(out.managed, null);
    assert.deepEqual(out.order, []);
    assert.equal((sr.writes.MissionCreate || []).length, 0);
  });

  it("tick no longer no-ops solely because no mission is open", async () => {
    const rows = world([direction()]);
    assert.equal((rows.Mission || []).length, 0, "precondition: nothing in flight");
    const sr = fakeStore(rows);
    const out = await tickCompanyBrain(sr, { appendStepFn });
    assert.equal(out.cold_start, true, "an Objective with no open mission was treated as idle");
    assert.ok(out.managed?.managed?.length, "the manager was not invoked");
    assert.ok(OPEN_MISSION_STATUSES.includes("running"));
  });

  it("a direction nothing can judge is blocked and creates no mission", async () => {
    const rows = world([direction()]);
    const sr = fakeStore(rows);
    const out = await tickCompanyBrain(sr, { appendStepFn });
    const managed = out.managed.managed.find((m) => m.objective === "obj-grow");
    assert.equal(managed?.status, "blocked");
    assert.equal(managed?.blocked_reason, "no_target");
    assert.equal(managed?.steps_total, 0, "a plan for an unjudgeable objective is invented work");
    assert.equal((sr.writes.MissionCreate || []).length, 0);
    assert.equal((rows.Mission || []).length, 0);
    assert.equal(planOrBlock({ objective: direction() }).action, "block");
    assert.equal(planOrBlock({ objective: direction() }).reason, "no_target");
  });

  it("a judgeable Objective with no founder steps becomes ONE cited plan, not invented phases", async () => {
    const rows = world([runnable({ status: "planning" })], {
      Repository: [{ id: "repo-1", workspace_id: "ws-1", full_name: "acme/api", status: "active" }],
    });
    const sr = fakeStore(rows);
    const out = await tickCompanyBrain(sr, { appendStepFn });
    assert.equal(out.cold_start, true);
    const managed = out.managed.managed.find((m) => m.objective === "obj-run");
    assert.ok(managed, "the manager never saw the Objective");
    assert.notEqual(managed.status, undefined);
    assert.equal(managed.steps_total, 1, "a decomposition nobody wrote is invented structure");
    assert.equal(managed.plan_source, "objective");

    const planned = planOrBlock({
      objective: { ...runnable({ status: "planning" }), plan: [] },
    });
    assert.equal(planned.ok, true);
    assert.equal(planned.action, "plan");
    assert.equal(planned.steps.length, 1);

    const conjunctive = planOrBlock({
      objective: runnable({
        status: "planning",
        statement: "Fix the tax rounding bug and add a test and then update the README",
        plan: [],
      }),
    });
    assert.equal(conjunctive.steps.length, 1, "splitting on 'and'/'then' is a keyword planner");
  });

  it("an open mission means the Brain tick does not double-invoke the manager", async () => {
    const rows = world([runnable()], {
      Mission: [{ id: "m-open", workspace_id: "ws-1", status: "running" }],
    });
    const sr = fakeStore(rows);
    const out = await tickCompanyBrain(sr, { appendStepFn });
    assert.equal(out.cold_start, false);
    assert.equal(out.managed, null);
    assert.deepEqual(out.order, ["obj-run"], "thinking still ran — this is not a no-op");
  });

  it("invokeManager:false leaves the manager to tickSuperAgents — no double delegate", async () => {
    const rows = world([runnable({ status: "planning" })], {
      Repository: [{ id: "repo-1", workspace_id: "ws-1", full_name: "acme/api", status: "active" }],
    });
    const sr = fakeStore(rows);
    const out = await tickCompanyBrain(sr, { appendStepFn, invokeManager: false });
    assert.equal(out.managed, null);
    assert.equal((sr.writes.MissionCreate || []).length, 0);
    assert.ok(out.order.includes("obj-run"));
  });
});
