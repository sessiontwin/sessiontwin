/**
 * Free-tier reserve / release — hire and chat share this gate.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  canStartMission,
  reserveMissionRun,
  releaseMissionRun,
  usageForWorkspace,
  FREE_RUNS_PER_MONTH,
  monthKey,
} from "../base44/shared/billing.js";

function workspaceSr(seed = {}) {
  const ws = {
    id: "ws1",
    plan: "free",
    runs_this_month: 0,
    runs_month_key: monthKey(),
    ...seed,
  };
  const tables = { Workspace: new Map([[ws.id, { ...ws }]]) };
  return {
    tables,
    entities: {
      Workspace: {
        async get(id) {
          const row = tables.Workspace.get(id);
          return row ? { ...row } : null;
        },
        async update(id, patch) {
          const cur = tables.Workspace.get(id);
          const next = { ...cur, ...patch };
          tables.Workspace.set(id, next);
          return { ...next };
        },
      },
    },
  };
}

describe("billing reserve/release", () => {
  it("canStartMission blocks at free cap", () => {
    const gate = canStartMission({
      plan: "free",
      runs_this_month: FREE_RUNS_PER_MONTH,
      runs_month_key: monthKey(),
    });
    assert.equal(gate.allowed, false);
  });

  it("reserveMissionRun bumps free usage; releaseMissionRun restores it", async () => {
    const sr = workspaceSr();
    const reserved = await reserveMissionRun(sr, sr.tables.Workspace.get("ws1"));
    assert.equal(reserved.ok, true);
    assert.equal(usageForWorkspace(reserved.workspace).used, 1);

    const released = await releaseMissionRun(sr, reserved.workspace);
    assert.equal(released.ok, true);
    assert.equal(usageForWorkspace(released.workspace).used, 0);
  });

  it("pro never consumes a slot", async () => {
    const sr = workspaceSr({ plan: "pro", runs_this_month: 0 });
    const reserved = await reserveMissionRun(sr, sr.tables.Workspace.get("ws1"));
    assert.equal(reserved.ok, true);
    assert.equal(usageForWorkspace(sr.tables.Workspace.get("ws1")).used, 0);
    const released = await releaseMissionRun(sr, sr.tables.Workspace.get("ws1"));
    assert.equal(released.ok, true);
  });

  it("concurrent reserves cannot overshoot the free cap", async () => {
    const sr = workspaceSr({ runs_this_month: FREE_RUNS_PER_MONTH - 1 });
    const results = await Promise.all([
      reserveMissionRun(sr, sr.tables.Workspace.get("ws1")),
      reserveMissionRun(sr, sr.tables.Workspace.get("ws1")),
      reserveMissionRun(sr, sr.tables.Workspace.get("ws1")),
    ]);
    const ok = results.filter((r) => r.ok).length;
    const used = usageForWorkspace(sr.tables.Workspace.get("ws1")).used;
    assert.ok(ok >= 1);
    assert.ok(used <= FREE_RUNS_PER_MONTH, `used=${used} exceeded cap`);
    assert.equal(ok + results.filter((r) => !r.ok).length, 3);
  });
});
