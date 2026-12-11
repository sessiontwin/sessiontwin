/**
 * Deferred CLI first work after the worker comes online.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  agentNeedsDeferredCliFirstWork,
  flushDeferredCliFirstWork,
} from "../base44/shared/deferred-cli-first-work.js";

describe("agentNeedsDeferredCliFirstWork", () => {
  it("only ready CLI hires without a first mission", () => {
    assert.equal(agentNeedsDeferredCliFirstWork({
      status: "active",
      hire_phase: "ready",
      auto_dispatch: true,
      executor_uri: "cli://claude-code",
      primary_mission_goal: "Fix auth",
    }), true);

    assert.equal(agentNeedsDeferredCliFirstWork({
      status: "active",
      hire_phase: "ready",
      auto_dispatch: true,
      executor_uri: "cli://claude-code",
      primary_mission_goal: "Fix auth",
      first_mission_id: "m1",
    }), false);

    assert.equal(agentNeedsDeferredCliFirstWork({
      status: "active",
      hire_phase: "ready",
      auto_dispatch: false,
      executor_uri: "cli://claude-code",
      primary_mission_goal: "Fix auth",
    }), false);

    assert.equal(agentNeedsDeferredCliFirstWork({
      status: "active",
      hire_phase: "ready",
      executor_uri: "agent://worker",
      primary_mission_goal: "Cloud work",
    }), false);
  });
});

describe("flushDeferredCliFirstWork", () => {
  it("skips when worker is offline", async () => {
    const out = await flushDeferredCliFirstWork({
      entities: { Agent: { filter: async () => [] } },
    }, {
      workspace: { id: "ws1", cli_token_hash: "x", owner_email: "a@x.com" },
      connectionHealth: { workspace: { cli_linked: true, worker_online: false } },
      enqueueMachineMission: async () => ({ ok: true, mission_id: "m" }),
      appendStepFn: async () => {},
    });
    assert.equal(out.skipped, "worker_offline");
    assert.deepEqual(out.queued, []);
  });

  it("enqueues ready Claude hire when worker is online", async () => {
    const agents = [{
      id: "ag1",
      status: "active",
      hire_phase: "ready",
      auto_dispatch: true,
      executor_uri: "cli://claude-code",
      primary_mission_goal: "Fix tax rounding",
      display_name: "Alex",
      repo: "acme/demo",
    }];
    const updates = [];
    const enqueues = [];
    const sr = {
      entities: {
        Agent: {
          filter: async () => agents,
          update: async (id, patch) => {
            updates.push({ id, patch });
            Object.assign(agents[0], patch);
            return agents[0];
          },
        },
      },
    };
    const out = await flushDeferredCliFirstWork(sr, {
      workspace: {
        id: "ws1",
        cli_token_hash: "x",
        owner_email: "a@x.com",
        plan: "pro",
      },
      members: ["a@x.com"],
      connectionHealth: {
        workspace: { cli_linked: true, worker_online: true },
        machine_tools: [
          { id: "claude-code", uri: "cli://claude-code", connected: true, online: true },
        ],
      },
      enqueueMachineMission: async (_sr, args) => {
        enqueues.push(args);
        return { ok: true, mission_id: "m-deferred" };
      },
      appendStepFn: async () => {},
    });
    assert.equal(out.queued.length, 1);
    assert.equal(out.queued[0].mission_id, "m-deferred");
    assert.equal(enqueues[0].dedupeKey, "hire-first-deferred:ag1");
    assert.equal(enqueues[0].executor, "cli://claude-code");
    assert.equal(updates[0].patch.first_mission_id, "m-deferred");
  });

  it("does not enqueue Cursor hire when Cursor is not connected", async () => {
    const agents = [{
      id: "ag-c",
      status: "active",
      hire_phase: "ready",
      auto_dispatch: true,
      executor_uri: "cli://cursor",
      primary_mission_goal: "UI polish",
      display_name: "Blake",
    }];
    let enqueued = 0;
    const out = await flushDeferredCliFirstWork({
      entities: {
        Agent: {
          filter: async () => agents,
          update: async () => agents[0],
        },
      },
    }, {
      workspace: { id: "ws1", cli_token_hash: "x", owner_email: "a@x.com", plan: "pro" },
      connectionHealth: {
        workspace: { cli_linked: true, worker_online: true },
        machine_tools: [
          { id: "claude-code", uri: "cli://claude-code", connected: true, online: true },
        ],
      },
      enqueueMachineMission: async () => {
        enqueued += 1;
        return { ok: true, mission_id: "m" };
      },
      appendStepFn: async () => {},
    });
    assert.equal(enqueued, 0);
    assert.deepEqual(out.queued, []);
  });

  it("releases a reserved billing slot when enqueue is a dedupe hit", async () => {
    const agents = [{
      id: "ag1",
      status: "active",
      hire_phase: "ready",
      auto_dispatch: true,
      executor_uri: "cli://claude-code",
      primary_mission_goal: "Fix tax rounding",
      display_name: "Alex",
    }];
    const released = [];
    const out = await flushDeferredCliFirstWork({
      entities: {
        Agent: {
          filter: async () => agents,
          update: async () => agents[0],
        },
      },
    }, {
      workspace: { id: "ws1", cli_token_hash: "x", owner_email: "a@x.com", plan: "founder" },
      connectionHealth: {
        workspace: { cli_linked: true, worker_online: true },
        machine_tools: [
          { id: "claude-code", uri: "cli://claude-code", connected: true, online: true },
        ],
      },
      reserveMissionRun: async () => ({ ok: true, workspace: { plan: "founder" } }),
      releaseMissionRun: async (_sr, ws) => {
        released.push(ws.id);
      },
      enqueueMachineMission: async () => ({
        ok: true,
        mission_id: "m-existing",
        deduped: true,
      }),
      appendStepFn: async () => {},
    });
    assert.equal(out.queued.length, 1);
    assert.deepEqual(released, ["ws1"]);
  });
});
