import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MACHINE_TOOLS,
  machineToolConnectSteps,
  resolveMachineToolStatus,
  machineToolFlags,
  preferFounderExecutor,
} from "../base44/shared/machine-tools.js";

test("preferFounderExecutor never starts Cursor/Codex/Gemini", () => {
  assert.equal(
    preferFounderExecutor({
      machine_tools: [{ id: "cursor", uri: "cli://cursor", connected: true }],
    }),
    "cli://claude-code",
  );
  assert.equal(
    preferFounderExecutor({
      machine_tools: [{ id: "codex", uri: "cli://codex", connected: true }],
      workspace: { worker_tools: ["cli://gemini"] },
    }),
    "cli://claude-code",
  );
  assert.equal(
    preferFounderExecutor({
      machine_tools: [{ id: "claude-code", uri: "cli://claude-code", connected: true }],
    }),
    "cli://claude-code",
  );
});

test("MACHINE_TOOLS covers Claude Code and Cursor", () => {
  const ids = MACHINE_TOOLS.map((t) => t.id);
  assert.ok(ids.includes("claude-code"));
  assert.ok(ids.includes("cursor"));
  assert.ok(ids.includes("codex"));
  assert.ok(ids.includes("gemini"));
  const cursor = MACHINE_TOOLS.find((t) => t.id === "cursor");
  assert.equal(cursor.binary, "cursor-agent");
  assert.equal(cursor.uri, "cli://cursor");
  assert.match(cursor.blurb, /not only the IDE/i);
  for (const id of ["codex", "gemini"]) {
    const t = MACHINE_TOOLS.find((x) => x.id === id);
    assert.equal(t.ungoverned, true, `${id} must stay labelled ungoverned`);
    assert.equal(t.founder_available, false, `${id} must not be founder-available`);
    assert.match(t.blurb, /UNGOVERNED/);
    assert.match(t.blurb, /Not founder-available/);
  }
});

test("resolveMachineToolStatus marks tools from online environments only", () => {
  const now = Date.now();
  const statuses = resolveMachineToolStatus([
    {
      id: "e1",
      label: "Mac",
      last_seen_at: new Date(now - 30_000).toISOString(),
      tools: ["cli://claude-code", "cli://cursor"],
    },
    {
      id: "e2",
      label: "Stale",
      last_seen_at: new Date(now - 20 * 60_000).toISOString(),
      tools: ["cli://codex"],
    },
  ], now);
  const byId = Object.fromEntries(statuses.map((s) => [s.id, s]));
  assert.equal(byId["claude-code"].connected, true);
  assert.equal(byId.cursor.connected, false, "Cursor stays unproven until LIVE-PROVEN");
  assert.equal(byId.codex.connected, false);
  assert.equal(byId.gemini.connected, false);
  assert.equal(byId["claude-code"].environment_label, "Mac");
});

test("an online worker advertising Codex/Gemini does not mark them connected", () => {
  const now = Date.now();
  const statuses = resolveMachineToolStatus([
    {
      id: "e1",
      label: "Mac",
      last_seen_at: new Date(now - 30_000).toISOString(),
      tools: ["cli://claude-code", "cli://codex", "cli://gemini"],
    },
  ], now);
  const byId = Object.fromEntries(statuses.map((s) => [s.id, s]));
  assert.equal(byId["claude-code"].connected, true);
  assert.equal(byId.codex.connected, false, "PATH advertisement must not founder-connect Codex");
  assert.equal(byId.gemini.connected, false, "PATH advertisement must not founder-connect Gemini");
  assert.equal(byId.codex.ungoverned, true);
  assert.equal(byId.gemini.ungoverned, true);
});

test("machineToolFlags expose checklist fields", () => {
  const flags = machineToolFlags([
    { id: "claude-code", connected: true },
    { id: "cursor", connected: false },
  ]);
  assert.equal(flags.claude_code_connected, true);
  assert.equal(flags.cursor_connected, false);
  assert.equal(flags.any_machine_tool_connected, true);
});

test("machineToolFlags ignore a lying Codex/Gemini connected bit", () => {
  const flags = machineToolFlags([
    { id: "codex", connected: true, ungoverned: true },
    { id: "gemini", connected: true },
  ]);
  assert.equal(flags.codex_connected, false);
  assert.equal(flags.gemini_connected, false);
  assert.equal(flags.any_machine_tool_connected, false);
});

test("machineToolConnectSteps ask for vendor login not cloud OAuth", () => {
  const steps = machineToolConnectSteps("cli://claude-code", {
    cli_linked: true,
    worker_online: false,
  });
  assert.ok(steps.some((s) => s.cmd === "claude login"));
  assert.ok(steps.some((s) => s.cmd === "morning watch"));
  assert.ok(!steps.some((s) => /oauth/i.test(s.title)));
});

test("ungoverned vendors do not get a Connect-with install path", () => {
  for (const uri of ["cli://codex", "cli://gemini"]) {
    const steps = machineToolConnectSteps(uri, { cli_linked: true, worker_online: true });
    assert.equal(steps.length, 1);
    assert.match(steps[0].title, /ungoverned/i);
    assert.ok(!steps.some((s) => s.cmd === "morning watch"));
    assert.ok(!steps.some((s) => /login/i.test(s.cmd || "")));
  }
});

test("Cursor stays Blocked until LIVE-PROVEN (hub honesty)", async () => {
  const { machineToolStatusPill } = await import("../base44/shared/github-connector-status.js");
  assert.equal(machineToolStatusPill({ id: "cursor", connected: false }).label, "Blocked");
  assert.equal(
    machineToolStatusPill({ id: "cursor", connected: true }).label,
    "Blocked",
    "PATH/advertisement must not show Connected before LIVE-PROVEN",
  );
  assert.equal(machineToolStatusPill({ id: "claude-code", connected: false }).label, "Not connected");
});

test("Codex and Gemini stay Ungoverned even when a worker advertises them", async () => {
  const { machineToolStatusPill } = await import("../base44/shared/github-connector-status.js");
  for (const id of ["codex", "gemini"]) {
    assert.equal(machineToolStatusPill({ id, connected: false }).label, "Ungoverned");
    assert.equal(machineToolStatusPill({ id, connected: true }).label, "Ungoverned",
      `${id}: Connected pill advertised an ungoverned vendor`);
    assert.equal(machineToolStatusPill({ id, connected: true }).blocked, true);
  }
});
