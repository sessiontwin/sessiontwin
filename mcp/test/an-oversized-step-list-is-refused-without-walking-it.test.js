/**
 * AN OVERSIZED STEP LIST IS REFUSED ON ITS LENGTH, NOT WALKED ELEMENT BY ELEMENT.
 *
 * zod below 4.6.6 (GHSA-mrhx-c7xc-m3w5) validated every element of an array
 * before checking its max, and kept one issue per bad element: a single
 * append_steps call with 100,000 malformed steps produced 100,000+ issues and
 * an error text of megabytes, so memory grew with the attacker's input. With
 * zod >= 4.6.6 the call is refused with one too_big issue naming the 50-step
 * limit, and no request is sent.
 *
 * fetch is a stub; nothing leaves the process. HOME is a temporary directory.
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createSessionTwinMcpServer } from "../src/server.js";

const ENV_KEYS = ["HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "STWIN_TOKEN", "STWIN_WORKSPACE_ID", "STWIN_API_BASE", "STWIN_ACCESS_TOKEN"];

let saved;
let home;
let savedFetch;
let fetched;

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  home = realpathSync(mkdtempSync(join(tmpdir(), "mcp-oversized-")));
  process.env.HOME = home;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  for (const k of ["MORNING_HOME", "STWIN_API_BASE", "STWIN_ACCESS_TOKEN"]) delete process.env[k];
  process.env.STWIN_TOKEN = "stwin_dummy_oversized_0123456789";
  process.env.STWIN_WORKSPACE_ID = "ws_oversized";
  savedFetch = globalThis.fetch;
  fetched = [];
  globalThis.fetch = async (url) => {
    fetched.push(String(url));
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };
});

afterEach(() => {
  globalThis.fetch = savedFetch;
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(home, { recursive: true, force: true });
});

test("100,000 malformed steps: one refusal naming the 50-step limit, no per-element issues, no request", async () => {
  const server = createSessionTwinMcpServer();
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "oversized-test", version: "0.0.0" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  try {
    const steps = Array.from({ length: 100_000 }, () => ({ kind: 1, title: 2 }));
    const r = await client.callTool({ name: "sessiontwin_append_steps", arguments: { mission_id: "m1", steps } });
    assert.equal(r.isError, true);
    const text = r.content.map((c) => c.text).join("\n");
    assert.match(text, /at most 50 steps per call/);
    assert.ok(text.length < 4000, `error text is ${text.length} characters: the elements were walked`);
    assert.deepEqual(fetched, []);
  } finally {
    await client.close();
    await server.close();
  }
});
