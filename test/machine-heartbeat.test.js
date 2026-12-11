/**
 * Session A EXIT — machine heartbeat + stale tick liveness.
 *
 * A machine principal can advance in-scope. It cannot mint tokens. It cannot
 * aim at another tenant. Removing `advance` from the allowlist turns the
 * suite red. The Overview shows a stale Super Agent as dead, not patient.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  MACHINE_ALLOWED_ACTIONS,
  MACHINE_HEARTBEAT_CAP,
  SUPER_AGENT_DEFAULT_SCOPES,
  machineAdvanceGate,
  machineHeartbeatGate,
  machineMayRequestAction,
} from "../base44/shared/service-token.js";
import { managementLine } from "../src/lib/super-agent-presentation.js";
import { managementLiveness } from "../base44/shared/os-brief.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("Session A · machine can advance in-scope", () => {
  it("advance is on the machine allowlist and the handler implements it", () => {
    assert.ok(MACHINE_ALLOWED_ACTIONS.includes("advance"));
    assert.equal(machineMayRequestAction("advance"), true);
    const entry = read("base44/functions/workspace/entry.js");
    assert.match(entry, /action === "advance"/);
    assert.match(entry, /machineAdvanceGate/);
    assert.match(entry, /machineHeartbeatGate/);
    assert.match(entry, /runMachineHeartbeat/);
    assert.match(entry, /last_outcome: "ok"/);
    assert.equal(MACHINE_HEARTBEAT_CAP, 4);
  });

  it("same-tenant mission with mission:enqueue is allowed", () => {
    const gate = machineAdvanceGate({
      workspace_id: "ws-a",
      mission: { id: "m1", workspace_id: "ws-a" },
      scopes: [...SUPER_AGENT_DEFAULT_SCOPES],
    });
    assert.deepEqual(gate, { ok: true, mission_id: "m1" });
  });

  it("heartbeat with no mission_id is this tenant only", () => {
    const gate = machineHeartbeatGate({
      workspace_id: "ws-a",
      scopes: [...SUPER_AGENT_DEFAULT_SCOPES],
    });
    assert.deepEqual(gate, { ok: true, workspace_id: "ws-a", heartbeat: true });
  });
});

describe("Session A · machine cannot mint tokens", () => {
  it("create/list/revoke service tokens are closed to a machine", () => {
    for (const action of ["create_service_token", "list_service_tokens", "revoke_service_token"]) {
      assert.equal(machineMayRequestAction(action), false, action);
      assert.ok(!MACHINE_ALLOWED_ACTIONS.includes(action), action);
    }
    const entry = read("base44/functions/workspace/entry.js");
    const allowlistCheck = entry.indexOf("machineMayRequestAction(action)");
    const mint = entry.indexOf('if (action === "create_service_token")');
    assert.ok(allowlistCheck > 0 && allowlistCheck < mint,
      "allowlist must refuse mint before the mint handler runs");
  });
});

describe("Session A · machine cannot cross tenant", () => {
  it("a mission in another workspace is mission-not-found, never 403", () => {
    const gate = machineAdvanceGate({
      workspace_id: "ws-a",
      mission: { id: "m-b", workspace_id: "ws-b" },
      scopes: [...SUPER_AGENT_DEFAULT_SCOPES],
    });
    assert.equal(gate.ok, false);
    assert.equal(gate.status, 404);
    assert.equal(gate.reason, "cross_tenant");
    assert.equal(gate.error, "mission not found");
  });

  it("the workspace door rewrites workspace_id from the token row, not the body", () => {
    const entry = read("base44/functions/workspace/entry.js");
    assert.match(entry, /body\.workspace_id = resolved\.token\.workspace_id/);
    assert.match(entry, /requestedWs && requestedWs !== String\(resolved\.token\.workspace_id\)/);
  });
});

describe("Session A · mutation: remove allowlist → red", () => {
  it("dropping advance from MACHINE_ALLOWED_ACTIONS closes the door", () => {
    const without = MACHINE_ALLOWED_ACTIONS.filter((a) => a !== "advance");
    assert.equal(without.includes("advance"), false);
    assert.equal(MACHINE_ALLOWED_ACTIONS.includes("advance"), true);
    // The live export is what the handler imports. Delete the "advance" line
    // in service-token.js and this assertion is the red.
    const src = read("base44/shared/service-token.js");
    const block = src.slice(
      src.indexOf("export const MACHINE_ALLOWED_ACTIONS"),
      src.indexOf("export const MACHINE_HEARTBEAT_CAP"),
    );
    assert.match(block, /"advance"/);
    assert.match(read("base44/functions/workspace/entry.js"), /machineMayRequestAction\(action\)/);
  });
});

describe("Session A · UI shows stale tick", () => {
  it("stale management is warn + dead, not patient", () => {
    const now = Date.parse("2026-08-12T12:00:00.000Z");
    const stale = managementLine(managementLiveness(
      [{ id: "o1", status: "executing", last_tick_at: new Date(now - 40 * 60_000).toISOString() }],
      now,
    ));
    assert.equal(stale.tone, "warn");
    assert.equal(stale.blocked_on_ops, true);
    assert.match(stale.detail, /dead Super Agent, not a patient one/);
    // 2026-08-21: the warn copy names the live clock (pg_cron in the production
    // DB, every 5 minutes) instead of the retired BLOCKED-ON-OPS badge.
    assert.match(stale.detail, /pg_cron/);
    assert.doesNotMatch(stale.detail, /BLOCKED-ON-OPS/);
  });

  it("Overview marks stale on the liveness section", () => {
    const src = read("src/components/os/views/OverviewView.jsx");
    assert.match(src, /data-stale=\{management\?\.state === "stale"/);
    assert.match(src, /management-liveness/);
    const css = read("src/styles/os-cursor.css");
    assert.match(css, /management-liveness\.tone-warn/);
  });
});
