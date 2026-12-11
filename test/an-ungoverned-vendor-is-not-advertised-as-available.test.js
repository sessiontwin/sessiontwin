/**
 * R5 — Codex and Gemini must not be founder-advertised as available/proven
 * without governance. PATH advertisement is not a hook path.
 *
 * Mutation: if Hire allows cli://codex when a worker advertises it, or if
 * copy says "Runs on Codex" / "Connect with Gemini" as an available CTA,
 * this file goes red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertExecutorHireable,
  validateHireInput,
} from "../base44/shared/hire-agent.js";
import {
  MACHINE_TOOLS,
  machineToolConnection,
  machineToolFounderAvailable,
  machineToolIsUngoverned,
} from "../base44/shared/machine-tools.js";
import { machineToolStatusPill } from "../base44/shared/github-connector-status.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const UNGOVERNED = ["codex", "gemini"];
const advertised = (id) => ([
  { id: "claude-code", uri: "cli://claude-code", connected: true, online: true },
  { id, uri: `cli://${id}`, connected: true, online: true },
]);

describe("an ungoverned vendor is not advertised as available", () => {
  it("MACHINE_TOOLS keeps Codex/Gemini visible but not founder-available", () => {
    for (const id of UNGOVERNED) {
      const t = MACHINE_TOOLS.find((x) => x.id === id);
      assert.ok(t, `${id} vanished from the list — remove deliberately or keep as ungoverned`);
      assert.equal(machineToolIsUngoverned(t), true);
      assert.equal(machineToolFounderAvailable(t), false);
      assert.match(t.blurb, /UNGOVERNED/);
      assert.doesNotMatch(t.blurb, /Runs on Codex/i);
      assert.doesNotMatch(t.blurb, /Runs on Gemini/i);
    }
  });

  it("worker PATH advertisement does not connect or hire an ungoverned vendor", () => {
    for (const id of UNGOVERNED) {
      const uri = `cli://${id}`;
      const conn = machineToolConnection(uri, advertised(id));
      assert.equal(conn.connected, false, `${id}: PATH advertisement marked connected`);
      assert.equal(conn.ungoverned, true);

      const gate = assertExecutorHireable(uri, { machine_tools: advertised(id) });
      assert.equal(gate.ok, false, `${id}: hire succeeded without a hook path`);
      assert.match(gate.error, /ungoverned/i);

      const unmeasured = assertExecutorHireable(uri, {});
      assert.equal(unmeasured.ok, false, `${id}: unmeasured hire advertised availability`);

      const v = validateHireInput({
        display_name: "Sam",
        department_id: "engineering",
        executor_uri: uri,
        machine_tools: advertised(id),
      });
      assert.equal(v.ok, false, `${id}: validateHireInput accepted an ungoverned executor`);
    }
  });

  it("pills never say Connected for Codex/Gemini", () => {
    for (const id of UNGOVERNED) {
      const pill = machineToolStatusPill({ id, connected: true, online: true });
      assert.notEqual(pill.label, "Connected", `${id}: Connected pill without governance`);
      assert.equal(pill.label, "Ungoverned");
      assert.equal(pill.blocked, true);
    }
  });

  it("founder-facing copy does not advertise Runs on / Connect with Codex or Gemini", () => {
    const files = [
      "src/components/os/views/ConnectionsView.jsx",
      "src/components/os/views/EmployeesView.jsx",
      "src/components/os/views/EmployeeDetailView.jsx",
      "src/components/os/HirePanel.jsx",
      "src/components/os/EmployeeOffice.jsx",
      "src/components/MachineToolConnectors.jsx",
      "src/components/ConnectionChecklist.jsx",
      "base44/shared/machine-tools.js",
      "base44/shared/hire-agent.js",
    ];
    for (const rel of files) {
      const src = readFileSync(join(root, rel), "utf8");
      assert.doesNotMatch(src, /["'`]Runs on Codex["'`]/, rel);
      assert.doesNotMatch(src, /["'`]Runs on Gemini["'`]/, rel);
      assert.doesNotMatch(src, />Runs on Codex</, rel);
      assert.doesNotMatch(src, />Runs on Gemini</, rel);
      assert.doesNotMatch(src, /Connect with Codex/, rel);
      assert.doesNotMatch(src, /Connect with Gemini/, rel);
      assert.doesNotMatch(src, /Connect with Claude Code, Cursor, Codex, or Gemini/, rel);
    }
    const tools = readFileSync(join(root, "base44/shared/machine-tools.js"), "utf8");
    assert.match(tools, /UNGOVERNED: no hook path/);
    const conn = readFileSync(join(root, "src/components/os/views/ConnectionsView.jsx"), "utf8");
    // Founder words for the same refusal (2026-09-17): "not governed".
    assert.match(conn, /Codex and Gemini not governed/);
    const checklist = readFileSync(join(root, "src/components/ConnectionChecklist.jsx"), "utf8");
    // The checklist says it in founder words (2026-09-17); the lib keeps
    // LIVE-PROVEN / UNGOVERNED, asserted above. Same refusal, both spellings.
    assert.match(checklist, /Cursor is Blocked until proven live/);
    assert.match(checklist, /not governed — not available/);
  });
});
