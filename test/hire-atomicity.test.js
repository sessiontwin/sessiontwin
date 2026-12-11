/**
 * Hire must never leave an active Agent without a charter.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  validateHireInput,
  executeHireTransaction,
  syncWorkspaceAgentMembership,
  findReadyHireByRequestId,
} from "../base44/shared/hire-agent.js";

function matchQuery(r, q) {
  return Object.entries(q).every(([k, v]) => {
    if (v && typeof v === "object" && !Array.isArray(v) && "$ne" in v) {
      if (r[k] === undefined || r[k] === null) return true;
      return String(r[k]) !== String(v.$ne);
    }
    return r[k] === v;
  });
}

function memorySr({ failMission = false, failStep = false, failAgentUpdate = false, failContract = false } = {}) {
  const tables = {
    Agent: new Map(),
    Mission: new Map(),
    Step: new Map(),
    Contract: new Map(),
    Workspace: new Map([["ws1", {
      id: "ws1", owner_email: "owner@x.co", member_emails: ["owner@x.co"], acl_epoch: 0,
    }]]),
    Environment: new Map([["env-mac", {
      id: "env-mac", workspace_id: "ws1", label: "Founder Mac",
    }]]),
  };
  let seq = 0;
  const id = (p) => `${p}-${++seq}`;

  return {
    tables,
    entities: {
      Workspace: {
        async get(wid) { return tables.Workspace.get(wid) || null; },
        async update(wid, patch) {
          const cur = tables.Workspace.get(wid) || { id: wid };
          const next = { ...cur, ...patch };
          tables.Workspace.set(wid, next);
          return next;
        },
      },
      Agent: {
        async create(row) {
          const rec = { id: id("agent"), ...row };
          tables.Agent.set(rec.id, rec);
          return { ...rec };
        },
        async update(aid, patch) {
          if (failAgentUpdate) throw new Error("agent update failed");
          const cur = tables.Agent.get(aid);
          if (!cur) throw new Error("missing agent");
          const next = { ...cur, ...patch };
          tables.Agent.set(aid, next);
          return { ...next };
        },
        async delete(aid) {
          tables.Agent.delete(aid);
        },
        async filter(q) {
          return [...tables.Agent.values()].filter((r) => matchQuery(r, q));
        },
        async get(aid) {
          return tables.Agent.get(aid) || null;
        },
      },
      Environment: {
        async get(eid) {
          return tables.Environment.get(eid) || null;
        },
      },
      Mission: {
        async create(row) {
          if (failMission) throw new Error("mission create failed");
          const rec = { id: id("mission"), ...row };
          tables.Mission.set(rec.id, rec);
          return { ...rec };
        },
        async update(mid, patch) {
          const cur = tables.Mission.get(mid);
          if (!cur) throw new Error("missing mission");
          const next = { ...cur, ...patch };
          tables.Mission.set(mid, next);
          return { ...next };
        },
        async delete(mid) {
          tables.Mission.delete(mid);
        },
        async filter(q) {
          return [...tables.Mission.values()].filter((r) => matchQuery(r, q));
        },
      },
      Contract: {
        async create(row) {
          if (failContract) throw new Error("contract create failed");
          const rec = { id: id("contract"), ...row };
          tables.Contract.set(rec.id, rec);
          return { ...rec };
        },
        async delete(cid) {
          tables.Contract.delete(cid);
        },
        async get(cid) {
          return tables.Contract.get(cid) || null;
        },
      },
      Step: {
        async filter(q = {}) {
          return [...tables.Step.values()].filter((r) => matchQuery(r, q));
        },
        async create(row) {
          const rec = { id: id("step"), ...row };
          tables.Step.set(rec.id, rec);
          return rec;
        },
      },
    },
    failStep,
  };
}

describe("hire atomicity", () => {
  // Cloud auto-dispatch fixture — design stays agent://worker; eng defaults to CLI BYOK.
  const hire = validateHireInput({
    display_name: "Jordan",
    department_id: "design",
    role_title: "UI Designer",
    primary_mission_goal: "Own auth",
    executor_uri: "agent://worker",
  }).data;

  it("happy path creates agent + charter + auto-dispatched first work", async () => {
    const sr = memorySr();
    const appendStepFn = async (_sr, step) => {
      await sr.entities.Step.create(step);
      return step;
    };
    const result = await executeHireTransaction(sr, {
      workspace: { id: "ws1" },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire,
      appendStepFn,
      identity: { runtime: "test" },
    });
    assert.equal(result.ok, true);
    assert.ok(result.agent?.id);
    assert.ok(result.charter_mission_id);
    assert.ok(result.first_mission_id, "worker hire auto-dispatches first work");
    assert.equal(result.dispatched, true);
    assert.equal(result.agent.hire_phase, "ready");
    assert.equal(result.agent.status, "active");
    assert.equal(result.agent.first_mission_id, result.first_mission_id);
    assert.equal(sr.tables.Agent.size, 1);
    assert.equal(sr.tables.Mission.size, 2, "charter + first work");
    assert.equal(sr.tables.Contract.size, 1);
    assert.ok(sr.tables.Step.size >= 3, "charter plan + first-work plan + CODE CONTEXT");
    const first = sr.tables.Mission.get(result.first_mission_id);
    assert.equal(first.status, "running");
    assert.equal(first.agent_id, result.agent.id);
    assert.equal(first.lease_holder, null, "bootstrap lease must clear before advance can tick");
    assert.equal(first.leased_at, null);
    assert.ok(first.contract_id);
  });

  it("contract failure during dispatch leaves no running zombie", async () => {
    const sr = memorySr({ failContract: true });
    const appendStepFn = async (_sr, step) => {
      await sr.entities.Step.create(step);
      return step;
    };
    const result = await executeHireTransaction(sr, {
      workspace: { id: "ws1" },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire,
      appendStepFn,
      identity: {},
    });
    assert.equal(result.ok, false);
    assert.equal(result.rolled_back, true);
    const running = [...sr.tables.Mission.values()].filter((m) => m.status === "running");
    assert.equal(running.length, 0);
    assert.equal(sr.tables.Contract.size, 0);
    assert.equal([...sr.tables.Agent.values()].filter((a) => a.status === "active").length, 0);
  });

  it("findReadyHireByRequestId returns ready hire for retries", async () => {
    const sr = memorySr();
    const appendStepFn = async (_sr, step) => {
      await sr.entities.Step.create(step);
      return step;
    };
    const keyed = validateHireInput({
      display_name: "Jordan",
      department_id: "engineering",
      role_title: "Backend Engineer",
      primary_mission_goal: "Own auth",
      hire_request_id: "req-abc-1",
    }).data;
    const result = await executeHireTransaction(sr, {
      workspace: { id: "ws1" },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire: keyed,
      appendStepFn,
      identity: {},
    });
    assert.equal(result.ok, true);
    const again = await findReadyHireByRequestId(sr, "ws1", "req-abc-1");
    assert.equal(again.id, result.agent.id);
    assert.equal(await findReadyHireByRequestId(sr, "ws1", "other"), null);
  });

  it("concurrent hire_request_id race keeps oldest agent", async () => {
    const sr = memorySr();
    const appendStepFn = async (_sr, step) => {
      await sr.entities.Step.create(step);
      return step;
    };
    const keyed = validateHireInput({
      display_name: "Jordan",
      department_id: "engineering",
      primary_mission_goal: "Own auth",
      hire_request_id: "req-race-1",
    }).data;
    const first = await executeHireTransaction(sr, {
      workspace: { id: "ws1" },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire: keyed,
      appendStepFn,
      identity: {},
    });
    assert.equal(first.ok, true);
    const second = await executeHireTransaction(sr, {
      workspace: { id: "ws1" },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire: keyed,
      appendStepFn,
      identity: {},
    });
    assert.equal(second.ok, true);
    assert.equal(second.idempotent, true);
    assert.equal(second.release_reservation, true);
    assert.equal(second.agent.id, first.agent.id);
    const live = [...sr.tables.Agent.values()].filter((a) => a.hire_phase === "ready");
    assert.equal(live.length, 1);
  });

  it("race against in-flight hire returns in_progress not success", async () => {
    const { resolveHireRequestRace } = await import("../base44/shared/hire-agent.js");
    const sr = memorySr();
    const pending = await sr.entities.Agent.create({
      workspace_id: "ws1",
      hire_request_id: "req-inflight",
      hire_phase: "pending",
      status: "paused",
      hired_at: "2020-01-01T00:00:00.000Z",
    });
    const ghost = await sr.entities.Agent.create({
      workspace_id: "ws1",
      hire_request_id: "req-inflight",
      hire_phase: "pending",
      status: "paused",
      hired_at: "2020-01-02T00:00:00.000Z",
    });
    assert.equal((await resolveHireRequestRace(sr, ghost)).id, pending.id);
    const keyed = validateHireInput({
      display_name: "Jordan",
      department_id: "engineering",
      primary_mission_goal: "Own auth",
      hire_request_id: "req-inflight",
    }).data;
    // Seed winner as pending, then run execute — create will lose to pending.
    const result = await executeHireTransaction(sr, {
      workspace: { id: "ws1" },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire: keyed,
      appendStepFn: async (_sr, step) => sr.entities.Step.create(step),
      identity: {},
    });
    assert.equal(result.ok, false);
    assert.equal(result.in_progress, true);
    assert.equal(result.release_reservation, true);
  });

  it("findReadyHireByRequestId ignores in-flight; findLive sees them", async () => {
    const { findReadyHireByRequestId, findLiveHireByRequestId } = await import("../base44/shared/hire-agent.js");
    const sr = memorySr();
    await sr.entities.Agent.create({
      workspace_id: "ws1",
      hire_request_id: "req-mid",
      hire_phase: "chartered",
      status: "paused",
      hired_at: "2020-01-01T00:00:00.000Z",
    });
    assert.equal(await findReadyHireByRequestId(sr, "ws1", "req-mid"), null);
    assert.equal((await findLiveHireByRequestId(sr, "ws1", "req-mid")).hire_phase, "chartered");
  });

  it("repo hire first-work uses ci_passes contract", async () => {
    const sr = memorySr();
    const appendStepFn = async (_sr, step) => {
      await sr.entities.Step.create(step);
      return step;
    };
    const withRepo = validateHireInput({
      display_name: "Jordan",
      department_id: "engineering",
      primary_mission_goal: "Ship API",
      repo: "acme/api",
      path: "src",
      executor_uri: "agent://worker",
    }).data;
    const result = await executeHireTransaction(sr, {
      workspace: { id: "ws1" },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire: withRepo,
      appendStepFn,
      identity: {},
    });
    assert.equal(result.ok, true);
    const contract = [...sr.tables.Contract.values()][0];
    assert.equal(contract.checks[0].kind, "ci_passes");
    const first = sr.tables.Mission.get(result.first_mission_id);
    assert.equal(first.repo, "acme/api");
    assert.match(first.summary, /repo CI/);
  });

  it("auto_dispatch false keeps charter-only hire", async () => {
    const sr = memorySr();
    const appendStepFn = async (_sr, step) => {
      await sr.entities.Step.create(step);
      return step;
    };
    const noDispatch = validateHireInput({
      display_name: "Sam",
      department_id: "engineering",
      auto_dispatch: false,
      primary_mission_goal: "Own auth",
    }).data;
    const result = await executeHireTransaction(sr, {
      workspace: { id: "ws1" },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire: noDispatch,
      appendStepFn,
      identity: { runtime: "test" },
    });
    assert.equal(result.ok, true);
    assert.equal(result.dispatched, false);
    assert.equal(result.first_mission_id, null);
    assert.equal(sr.tables.Mission.size, 1);
  });

  it("mission create failure archives/deletes agent — no active orphan", async () => {
    const sr = memorySr({ failMission: true });
    const result = await executeHireTransaction(sr, {
      workspace: { id: "ws1" },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire,
      appendStepFn: async () => ({}),
      identity: {},
    });
    assert.equal(result.ok, false);
    assert.equal(result.rolled_back, true);
    const active = [...sr.tables.Agent.values()].filter((a) => a.status === "active");
    assert.equal(active.length, 0);
    assert.equal(sr.tables.Mission.size, 0);
  });

  it("step failure rolls back charter and agent", async () => {
    const sr = memorySr();
    const appendStepFn = async () => {
      throw new Error("step append failed");
    };
    const result = await executeHireTransaction(sr, {
      workspace: { id: "ws1" },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire,
      appendStepFn,
      identity: {},
    });
    assert.equal(result.ok, false);
    assert.equal(result.rolled_back, true);
    assert.equal(sr.tables.Agent.size, 0);
    assert.equal(sr.tables.Mission.size, 0);
  });

  it("retry after partial failure can succeed", async () => {
    let failOnce = true;
    const tables = memorySr();
    const appendStepFn = async (sr, step) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("transient");
      }
      await tables.entities.Step.create(step);
    };
    const first = await executeHireTransaction(tables, {
      workspace: { id: "ws1" },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire,
      appendStepFn,
      identity: {},
    });
    assert.equal(first.ok, false);
    const second = await executeHireTransaction(tables, {
      workspace: { id: "ws1" },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire,
      appendStepFn,
      identity: {},
    });
    assert.equal(second.ok, true);
    const active = [...tables.tables.Agent.values()].filter((a) => a.status === "active");
    assert.equal(active.length, 1);
  });

  it("syncWorkspaceAgentMembership refreshes member_emails on invite/remove", async () => {
    const sr = memorySr();
    await sr.entities.Workspace.update("ws1", {
      member_emails: ["owner@x.co", "new@x.co"],
      acl_epoch: 1,
    });
    const agent = await sr.entities.Agent.create({
      workspace_id: "ws1",
      owner_email: "owner@x.co",
      member_emails: ["owner@x.co"],
      display_name: "A",
      department_id: "engineering",
      executor_uri: "agent://worker",
      status: "active",
      hire_phase: "ready",
      acl_epoch: 0,
    });
    const afterInvite = await syncWorkspaceAgentMembership(sr, {
      id: "ws1",
      owner_email: "owner@x.co",
      member_emails: ["owner@x.co", "new@x.co"],
      acl_epoch: 1,
    });
    assert.ok(afterInvite.updated >= 1);
    assert.equal(afterInvite.stable, true);
    const row = await sr.entities.Agent.get(agent.id);
    assert.ok(row.member_emails.includes("new@x.co"));
    assert.equal(row.acl_epoch, 1);

    await sr.entities.Workspace.update("ws1", {
      member_emails: ["owner@x.co"],
      acl_epoch: 2,
    });
    const afterRemove = await syncWorkspaceAgentMembership(sr, {
      id: "ws1",
      owner_email: "owner@x.co",
      member_emails: ["owner@x.co"],
      acl_epoch: 2,
    });
    assert.ok(afterRemove.updated >= 1);
    const row2 = await sr.entities.Agent.get(agent.id);
    assert.equal(row2.member_emails.includes("new@x.co"), false);
  });

  it("hire refuses an environment_id that is not in this workspace", async () => {
    const sr = memorySr();
    const hire = validateHireInput({
      display_name: "Ghost",
      department_id: "engineering",
      primary_mission_goal: "Own auth",
      environment_id: "no-such-env",
    }).data;
    const result = await executeHireTransaction(sr, {
      workspace: { id: "ws1" },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire,
      appendStepFn: async (_sr, step) => sr.entities.Step.create(step),
      identity: {},
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /environment not found/);
    assert.equal(sr.tables.Agent.size, 0);
  });

  it("hire accepts an environment_id that belongs to the workspace", async () => {
    const sr = memorySr();
    const hire = validateHireInput({
      display_name: "Jordan",
      department_id: "engineering",
      primary_mission_goal: "Own auth",
      environment_id: "env-mac",
    }).data;
    const result = await executeHireTransaction(sr, {
      workspace: { id: "ws1" },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire,
      appendStepFn: async (_sr, step) => sr.entities.Step.create(step),
      identity: {},
    });
    assert.equal(result.ok, true);
    assert.equal(result.agent.environment_id, "env-mac");
  });
});
