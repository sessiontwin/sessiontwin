import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, DEFAULT_API_BASE, APP_ID } from "../src/config.js";
import { jsonText } from "../src/client.js";
import { createSessionTwinMcpServer } from "../src/server.js";

test("config defaults", () => {
  const prev = { ...process.env };
  delete process.env.STWIN_TOKEN;
  delete process.env.STWIN_ACCESS_TOKEN;
  delete process.env.STWIN_WORKSPACE_ID;
  delete process.env.STWIN_API_BASE;

  // Ignore operator cloud.json so this asserts the built-in default, not a local machine.
  const cfg = loadConfig({ cloud: null });
  assert.equal(cfg.apiBase, DEFAULT_API_BASE);
  assert.equal(cfg.hasCli, false);
  assert.equal(cfg.hasSession, false);

  process.env.STWIN_TOKEN = "stwin_test";
  process.env.STWIN_WORKSPACE_ID = "ws_test";
  const cfg2 = loadConfig({ cloud: null });
  assert.equal(cfg2.hasCli, true);
  assert.equal(cfg2.workspaceId, "ws_test");

  process.env = prev;
});

test("jsonText writes compact JSON", () => {
  assert.equal(jsonText({ ok: true }), '{"ok":true}');
});

test("MCP server registers tools", async () => {
  const server = createSessionTwinMcpServer();
  assert.ok(server);
  assert.equal(typeof server.connect, "function");
  assert.equal(APP_ID.length, 24);
});
