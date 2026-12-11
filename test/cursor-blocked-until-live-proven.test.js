/**
 * C2 / D2.6 — Cursor is product-Blocked until LIVE-PROVEN.
 * Mutation: flip CURSOR_LIVE_PROVEN without evidence, or let PATH mark Connected,
 * and this file goes red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertExecutorHireable, validateHireInput } from "../base44/shared/hire-agent.js";
import {
  CURSOR_LIVE_PROVEN,
  MACHINE_TOOLS,
  machineToolConnection,
  machineToolFounderAvailable,
  machineToolIsUnproven,
  machineToolIsUngoverned,
} from "../base44/shared/machine-tools.js";
import { machineToolStatusPill } from "../base44/shared/github-connector-status.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const advertised = [
  { id: "cursor", uri: "cli://cursor", connected: true, online: true },
];

describe("Cursor is Blocked until LIVE-PROVEN — no half-claim available", () => {
  it("CURSOR_LIVE_PROVEN stays false in CODE-READY", () => {
    assert.equal(CURSOR_LIVE_PROVEN, false);
  });

  it("Cursor is unproven, not ungoverned", () => {
    const t = MACHINE_TOOLS.find((x) => x.id === "cursor");
    assert.ok(t);
    assert.equal(machineToolIsUngoverned(t), false);
    assert.equal(machineToolIsUnproven(t), true);
    assert.equal(machineToolFounderAvailable(t), false);
  });

  it("PATH advertisement never yields Connected / hireable", () => {
    const conn = machineToolConnection("cli://cursor", advertised);
    assert.equal(conn.connected, false);
    assert.equal(conn.unproven, true);

    const pill = machineToolStatusPill({ id: "cursor", connected: true, online: true });
    assert.equal(pill.label, "Blocked");
    assert.notEqual(pill.label, "Connected");
    assert.notEqual(pill.label, "Ungoverned");

    const gate = assertExecutorHireable("cli://cursor", { machine_tools: advertised });
    assert.equal(gate.ok, false);
    assert.match(gate.error, /Blocked until LIVE-PROVEN/i);

    const v = validateHireInput({
      display_name: "Sam",
      department_id: "engineering",
      executor_uri: "cli://cursor",
      machine_tools: advertised,
    });
    assert.equal(v.ok, false);
  });

  it("founder-facing copy never says available / Runs on Cursor", () => {
    const files = [
      "base44/shared/machine-tools.js",
      "base44/shared/hire-agent.js",
      "src/components/MachineToolConnectors.jsx",
      "src/components/ConnectionChecklist.jsx",
      "src/components/os/views/ConnectionsView.jsx",
      "src/components/os/HirePanel.jsx",
      "src/lib/companion-discovery.js",
      "src/components/ConnectWorkspacePreview.jsx",
    ];
    for (const rel of files) {
      const src = readFileSync(join(root, rel), "utf8");
      assert.doesNotMatch(src, /["'`]Runs on Cursor["'`]/, rel);
      assert.doesNotMatch(src, /Connect with Cursor/, rel);
    }
    const tools = readFileSync(join(root, "base44/shared/machine-tools.js"), "utf8");
    assert.match(tools, /CURSOR_LIVE_PROVEN = false/);
    assert.match(tools, /BLOCKED in product until Cursor is LIVE-PROVEN/);
    const start = readFileSync(join(root, "base44/functions/workspace/entry.js"), "utf8");
    assert.match(start, /assertExecutorHireable\(resolvedExecutor\)/);
    assert.doesNotMatch(start, /Assign a cli:\/\/ tool \(Claude Code, Codex, Cursor\)/);
    const report = readFileSync(join(root, "base44/functions/report/entry.js"), "utf8");
    assert.match(report, /assertExecutorHireable\(reportExecutor\)/);
    assert.match(report, /assertExecutorHireable\(startExecutor\)/);
  });
});
