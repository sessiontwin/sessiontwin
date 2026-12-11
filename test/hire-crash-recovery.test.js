/**
 * Crash-safe hire — interrupt / orphan states + reconcile recovery.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  validateHireInput,
  executeHireTransaction,
  reconcileIncompleteHires,
  isHireReadyForTeam,
  mergeAgentsIntoTeam,
  HIRE_GRACE_MS,
} from "../base44/shared/hire-agent.js";

function memorySr({ crashAfter = Infinity } = {}) {
  const tables = {
    Agent: new Map(),
    Mission: new Map(),
    Step: new Map(),
    Contract: new Map(),
    Workspace: new Map([["ws1", {
      id: "ws1", owner_email: "owner@x.co", member_emails: ["owner@x.co"], acl_epoch: 0,
    }]]),
  };
  let seq = 0;
  let writes = 0;
  const id = (p) => `${p}-${++seq}`;

  function track(fn) {
    return async (...args) => {
      const result = await fn(...args);
      writes += 1;
      if (writes >= crashAfter) {
        throw Object.assign(new Error(`CRASH_AFTER_WRITE_${writes}`), { code: "CRASH" });
      }
      return result;
    };
  }

  const matchQ = (r, q) => Object.entries(q).every(([k, v]) => {
    if (v && typeof v === "object" && !Array.isArray(v) && "$ne" in v) {
      if (r[k] === undefined || r[k] === null) return true;
      return String(r[k]) !== String(v.$ne);
    }
    return r[k] === v;
  });

  return {
    tables,
    entities: {
      Workspace: {
        async get(wid) { return tables.Workspace.get(wid) || null; },
      },
      Agent: {
        create: track(async (row) => {
          const rec = { id: id("agent"), ...row };
          tables.Agent.set(rec.id, rec);
          return { ...rec };
        }),
        update: track(async (aid, patch) => {
          const cur = tables.Agent.get(aid);
          const next = { ...cur, ...patch };
          tables.Agent.set(aid, next);
          return { ...next };
        }),
        async delete(aid) { tables.Agent.delete(aid); },
        async filter(q, _sort, limit = 50) {
          return [...tables.Agent.values()].filter((r) => matchQ(r, q)).slice(0, limit);
        },
        async get(aid) { return tables.Agent.get(aid) || null; },
      },
      Mission: {
        create: track(async (row) => {
          const rec = { id: id("mission"), ...row };
          tables.Mission.set(rec.id, rec);
          return { ...rec };
        }),
        update: track(async (mid, patch) => {
          const cur = tables.Mission.get(mid);
          const next = { ...cur, ...patch };
          tables.Mission.set(mid, next);
          return next;
        }),
        async delete(mid) { tables.Mission.delete(mid); },
        async filter(q, _sort, limit = 50) {
          return [...tables.Mission.values()].filter((r) => matchQ(r, q)).slice(0, limit);
        },
      },
      Contract: {
        create: track(async (row) => {
          const rec = { id: id("contract"), ...row };
          tables.Contract.set(rec.id, rec);
          return { ...rec };
        }),
        async delete(cid) { tables.Contract.delete(cid); },
        async get(cid) { return tables.Contract.get(cid) || null; },
      },
      Step: {
        async filter(q) {
          return [...tables.Step.values()].filter((r) => matchQ(r, q));
        },
        create: track(async (row) => {
          const rec = { id: id("step"), seq: 0, ...row };
          tables.Step.set(rec.id, rec);
          return rec;
        }),
      },
    },
  };
}

/** Seed without crash counter (direct table write). */
function seedAgent(sr, row) {
  const id = `seed-agent-${sr.tables.Agent.size + 1}`;
  const rec = { id, ...row };
  sr.tables.Agent.set(id, rec);
  return rec;
}

function seedMission(sr, row) {
  const id = row.id || `seed-mission-${sr.tables.Mission.size + 1}`;
  const rec = { id, ...row };
  sr.tables.Mission.set(id, rec);
  return rec;
}

function seedStep(sr, row) {
  const id = `seed-step-${sr.tables.Step.size + 1}`;
  const rec = { id, seq: 0, ...row };
  sr.tables.Step.set(id, rec);
  return rec;
}

const hire = validateHireInput({
  display_name: "Crash",
  department_id: "design",
  role_title: "Designer",
  primary_mission_goal: "Survive",
  executor_uri: "agent://worker",
}).data;

describe("hire crash recovery", () => {
  it("happy path ends hire_phase ready + active", async () => {
    const sr = memorySr();
    const result = await executeHireTransaction(sr, {
      workspace: { id: "ws1", owner_email: "owner@x.co", acl_epoch: 0 },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire,
      appendStepFn: async (s, step) => s.entities.Step.create(step),
      identity: {},
    });
    assert.equal(result.ok, true);
    assert.equal(result.agent.hire_phase, "ready");
    assert.equal(result.agent.status, "active");
    assert.equal(isHireReadyForTeam(result.agent), true);
    assert.equal(result.dispatched, true);
    assert.ok(result.first_mission_id);
    assert.equal(sr.tables.Mission.size, 2);
    assert.equal(sr.tables.Contract.size, 1);
  });

  it("crash after Agent.create leaves pending; reconcile archives after grace", async () => {
    const sr = memorySr({ crashAfter: 1 });
    await assert.rejects(
      () => executeHireTransaction(sr, {
        workspace: { id: "ws1", owner_email: "owner@x.co", acl_epoch: 0 },
        ownerEmail: "owner@x.co",
        members: ["owner@x.co"],
        hire,
        appendStepFn: async (s, step) => s.entities.Step.create(step),
        identity: {},
      }),
      /CRASH_AFTER_WRITE/,
    );
    const pending = [...sr.tables.Agent.values()];
    assert.equal(pending.length, 1);
    assert.equal(pending[0].hire_phase, "pending");
    assert.equal(isHireReadyForTeam(pending[0]), false);

    await reconcileIncompleteHires(sr, { id: "ws1" }, {
      now: Date.now() + HIRE_GRACE_MS + 1,
    });
    const left = [...sr.tables.Agent.values()].filter((a) => a.status !== "archived");
    assert.equal(left.length, 0);
    assert.equal(mergeAgentsIntoTeam([...sr.tables.Agent.values()], [], [], null).length, 0);
  });

  it("chartered without plan step — reconcile archives after grace", async () => {
    const sr = memorySr();
    const agent = seedAgent(sr, {
      workspace_id: "ws1",
      owner_email: "owner@x.co",
      member_emails: ["owner@x.co"],
      display_name: "Orphan",
      role_title: "E",
      department_id: "engineering",
      executor_uri: "agent://worker",
      status: "paused",
      hire_phase: "chartered",
      charter_mission_id: "m-charter",
      hired_at: new Date(Date.now() - HIRE_GRACE_MS - 1000).toISOString(),
    });
    seedMission(sr, {
      id: "m-charter",
      workspace_id: "ws1",
      agent_id: agent.id,
      status: "completed",
      summary: "Charter · hired · awaiting first Runtime work",
    });

    await reconcileIncompleteHires(sr, { id: "ws1" }, { now: Date.now() });
    assert.equal((await sr.entities.Agent.get(agent.id)).status, "archived");
  });

  it("chartered with plan step — reconcile promotes worker only when first-work exists", async () => {
    const sr = memorySr();
    const agent = seedAgent(sr, {
      workspace_id: "ws1",
      owner_email: "owner@x.co",
      member_emails: ["owner@x.co"],
      display_name: "Almost",
      role_title: "E",
      department_id: "engineering",
      executor_uri: "agent://worker",
      status: "paused",
      hire_phase: "chartered",
      charter_mission_id: "m-almost",
      hired_at: new Date().toISOString(),
    });
    seedMission(sr, {
      id: "m-almost",
      workspace_id: "ws1",
      agent_id: agent.id,
      status: "completed",
      kind: "hire_charter",
    });
    seedStep(sr, { mission_id: "m-almost", kind: "plan", title: "Hired" });

    const mid = await reconcileIncompleteHires(sr, { id: "ws1" }, { now: Date.now() });
    assert.equal(mid.promoted, 0, "worker without first-work must not promote");
    assert.equal((await sr.entities.Agent.get(agent.id)).hire_phase, "chartered");

    seedMission(sr, {
      id: "m-first",
      workspace_id: "ws1",
      agent_id: agent.id,
      status: "running",
      kind: "hire_first_work",
      contract_id: "c-first",
    });
    const rec = await reconcileIncompleteHires(sr, { id: "ws1" }, { now: Date.now() });
    assert.ok(rec.promoted >= 1);
    const ready = await sr.entities.Agent.get(agent.id);
    assert.equal(ready.hire_phase, "ready");
    assert.equal(ready.status, "active");
    assert.equal(ready.first_mission_id, "m-first");
    assert.equal(isHireReadyForTeam(ready), true);
  });

  it("chartered CLI hire with plan step — reconcile promotes without first-work", async () => {
    const sr = memorySr();
    const agent = seedAgent(sr, {
      workspace_id: "ws1",
      owner_email: "owner@x.co",
      member_emails: ["owner@x.co"],
      display_name: "Research",
      role_title: "R",
      department_id: "research",
      executor_uri: "cli://gemini",
      status: "paused",
      hire_phase: "chartered",
      charter_mission_id: "m-cli",
      hired_at: new Date().toISOString(),
    });
    seedMission(sr, {
      id: "m-cli",
      workspace_id: "ws1",
      agent_id: agent.id,
      status: "completed",
    });
    seedStep(sr, { mission_id: "m-cli", kind: "plan", title: "Hired" });
    const rec = await reconcileIncompleteHires(sr, { id: "ws1" }, { now: Date.now() });
    assert.ok(rec.promoted >= 1);
    assert.equal((await sr.entities.Agent.get(agent.id)).hire_phase, "ready");
  });

  it("chartered worker with auto_dispatch false promotes without inventing first-work", async () => {
    const sr = memorySr();
    const agent = seedAgent(sr, {
      workspace_id: "ws1",
      owner_email: "owner@x.co",
      member_emails: ["owner@x.co"],
      display_name: "Manual",
      role_title: "E",
      department_id: "engineering",
      executor_uri: "agent://worker",
      auto_dispatch: false,
      status: "paused",
      hire_phase: "chartered",
      charter_mission_id: "m-manual",
      hired_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    });
    seedMission(sr, {
      id: "m-manual",
      workspace_id: "ws1",
      agent_id: agent.id,
      status: "completed",
      kind: "hire_charter",
    });
    seedStep(sr, { mission_id: "m-manual", kind: "plan", title: "Hired" });
    const rec = await reconcileIncompleteHires(sr, { id: "ws1" }, { now: Date.now() });
    assert.ok(rec.promoted >= 1);
    assert.equal(rec.archived, 0);
    const ready = await sr.entities.Agent.get(agent.id);
    assert.equal(ready.hire_phase, "ready");
    assert.equal(ready.first_mission_id == null, true);
  });

  it("in-flight pending within grace is not archived", async () => {
    const sr = memorySr();
    seedAgent(sr, {
      workspace_id: "ws1",
      owner_email: "owner@x.co",
      member_emails: ["owner@x.co"],
      display_name: "Live",
      role_title: "E",
      department_id: "engineering",
      executor_uri: "agent://worker",
      status: "paused",
      hire_phase: "pending",
      hired_at: new Date().toISOString(),
    });
    const rec = await reconcileIncompleteHires(sr, { id: "ws1" }, { now: Date.now() });
    assert.equal(rec.archived, 0);
    assert.equal([...sr.tables.Agent.values()].filter((a) => a.hire_phase === "pending").length, 1);
  });

  it("pending hires never appear on team merge", () => {
    const team = mergeAgentsIntoTeam([{
      id: "a1",
      status: "paused",
      hire_phase: "pending",
      display_name: "Hidden",
      role_title: "E",
      department_id: "engineering",
      executor_uri: "agent://worker",
    }], [], [], null);
    assert.equal(team.length, 0);
  });

  it("orphan charter mission does not become an ephemeral teammate", async () => {
    const missions = [{
      id: "m-charter",
      goal: "Own auth",
      status: "completed",
      executor: "agent://worker",
      agent_id: "a-pending",
      summary: "Charter · hired · awaiting first Runtime work",
      created_date: new Date().toISOString(),
    }];
    const { buildTeamView } = await import("../base44/shared/os-brief.js");
    const executorCards = buildTeamView(missions, [], {}, [], { items: [], count: 0 });
    const team = mergeAgentsIntoTeam([{
      id: "a-pending",
      status: "paused",
      hire_phase: "pending",
      display_name: "Hidden",
      role_title: "E",
      department_id: "engineering",
      executor_uri: "agent://worker",
    }], executorCards, missions, { items: [], count: 0 });
    assert.equal(team.length, 0);
  });

  it("archiveIncompleteHire via reconcile fails orphan charter without charter_mission_id", async () => {
    const sr = memorySr();
    const agent = seedAgent(sr, {
      workspace_id: "ws1",
      owner_email: "owner@x.co",
      member_emails: ["owner@x.co"],
      display_name: "NoStamp",
      role_title: "E",
      department_id: "engineering",
      executor_uri: "agent://worker",
      status: "paused",
      hire_phase: "pending",
      charter_mission_id: null,
      hired_at: new Date(Date.now() - HIRE_GRACE_MS - 1000).toISOString(),
    });
    seedMission(sr, {
      id: "m-orphan-charter",
      workspace_id: "ws1",
      agent_id: agent.id,
      status: "completed",
      summary: "Charter · hired · awaiting first Runtime work",
    });
    await reconcileIncompleteHires(sr, { id: "ws1" }, { now: Date.now() });
    assert.equal((await sr.entities.Agent.get(agent.id)).status, "archived");
    assert.equal(sr.tables.Mission.get("m-orphan-charter").status, "failed");
  });

  it("reconcile pages past archived failed agents (status $ne archived)", async () => {
    const sr = memorySr();
    // Fill page 1 with archived failed (would clog hire_phase:failed without status filter).
    for (let i = 0; i < 100; i++) {
      seedAgent(sr, {
        workspace_id: "ws1",
        owner_email: "owner@x.co",
        member_emails: ["owner@x.co"],
        display_name: `Arch${i}`,
        role_title: "E",
        department_id: "engineering",
        executor_uri: "agent://worker",
        status: "archived",
        hire_phase: "failed",
        hired_at: new Date(Date.now() - i * 1000).toISOString(),
      });
    }
    const live = seedAgent(sr, {
      workspace_id: "ws1",
      owner_email: "owner@x.co",
      member_emails: ["owner@x.co"],
      display_name: "NeedArchive",
      role_title: "E",
      department_id: "engineering",
      executor_uri: "agent://worker",
      status: "paused",
      hire_phase: "pending",
      hired_at: new Date(Date.now() - HIRE_GRACE_MS - 1000).toISOString(),
    });
    const rec = await reconcileIncompleteHires(sr, { id: "ws1" }, { now: Date.now() });
    assert.ok(rec.archived >= 1);
    assert.equal((await sr.entities.Agent.get(live.id)).status, "archived");
  });
});
