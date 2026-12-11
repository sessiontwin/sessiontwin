/**
 * EVERY STRING AND RECORD A TOOL TAKES IS BOUNDED, AND AN OVERSIZED ONE IS
 * REFUSED BEFORE ANY REQUEST — with the field and the limit in the error.
 *
 * Unbounded, a tool forwarded whatever it was handed and the plane truncated
 * it without a word (step detail, payload, claim_token, local_event) or
 * dropped it (steps past the 50th of one call). `local_event` was declared a
 * record although the plane stores String(local_event).slice(0, 120), so an
 * object arrived as "[object Object]".
 *
 * Every plane here is a URL string and fetch is a stub; nothing leaves the
 * process. HOME is a temporary directory.
 */
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createSessionTwinMcpServer } from "../src/server.js";

const BASE44 = "https://sessiontwin-ai.base44.app/api/functions";
const ENV_KEYS = ["HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "STWIN_TOKEN", "STWIN_WORKSPACE_ID", "STWIN_API_BASE", "STWIN_ACCESS_TOKEN"];

let saved;
let home;
let savedFetch;
let fetched;

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  home = realpathSync(mkdtempSync(join(tmpdir(), "mcp-bounded-")));
  process.env.HOME = home;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  for (const k of ["MORNING_HOME", "STWIN_API_BASE", "STWIN_ACCESS_TOKEN"]) delete process.env[k];
  process.env.STWIN_TOKEN = "stwin_dummy_bounded_0123456789";
  process.env.STWIN_WORKSPACE_ID = "ws_bounded";
  savedFetch = globalThis.fetch;
  fetched = [];
  globalThis.fetch = async (url, init) => {
    fetched.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };
});

afterEach(() => {
  globalThis.fetch = savedFetch;
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(home, { recursive: true, force: true });
});

async function withClient(fn) {
  const server = createSessionTwinMcpServer();
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "bounded-test", version: "0.0.0" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  try {
    return await fn(client);
  } finally {
    await client.close();
    await server.close();
  }
}

/** Every string schema without maxLength, every array without maxItems, every *_id without a description. */
function unbounded(schema, path, out) {
  if (!schema || typeof schema !== "object") return out;
  const types = [].concat(schema.type || []);
  if (types.includes("string") && !schema.enum && typeof schema.maxLength !== "number") out.push(`${path}: string without maxLength`);
  if (types.includes("array") && typeof schema.maxItems !== "number") out.push(`${path}: array without maxItems`);
  for (const [k, v] of Object.entries(schema.properties || {})) {
    if (/_id$/.test(k) && !v.description) out.push(`${path}.${k}: id without description`);
    unbounded(v, `${path}.${k}`, out);
  }
  if (schema.items) unbounded(schema.items, `${path}[]`, out);
  for (const k of ["anyOf", "oneOf", "allOf"]) for (const s of schema[k] || []) unbounded(s, path, out);
  return out;
}

async function refused(client, name, args, field, limitText) {
  const r = await client.callTool({ name, arguments: args });
  assert.equal(r.isError, true, `${name} accepted oversized ${field}`);
  const text = r.content.map((c) => c.text).join("\n");
  assert.match(text, new RegExp(field), `${name}: error does not name ${field}: ${text}`);
  assert.match(text, new RegExp(limitText), `${name}: error does not state the limit: ${text}`);
  assert.deepEqual(fetched, [], `${name} sent a request for an oversized ${field}`);
}

describe("every listed tool's input schema is bounded", () => {
  for (const [label, setup] of [
    ["Supabase plane (CLI token)", () => {}],
    ["explicit base44 base (all 17 tools)", () => { process.env.STWIN_API_BASE = BASE44; process.env.STWIN_ACCESS_TOKEN = "dev-session-token"; }],
  ]) {
    test(label, async () => {
      setup();
      const { tools } = await withClient((c) => c.listTools());
      assert.ok(tools.length >= 12);
      const gaps = tools.flatMap((t) => unbounded(t.inputSchema, t.name, []));
      assert.deepEqual(gaps, []);
    });
  }
});

describe("an oversized input is refused with its field and limit, before any request", () => {
  const big = (n) => "x".repeat(n);

  test("ids: workspace_id and mission_id over 128", async () => {
    await withClient(async (c) => {
      await refused(c, "sessiontwin_get_brief", { workspace_id: big(129) }, "workspace_id", "128");
      await refused(c, "sessiontwin_get_mission", { mission_id: big(129) }, "mission_id", "128");
    });
  });

  test("free text: query over 2000", async () => {
    await withClient((c) => refused(c, "sessiontwin_founder_query", { query: big(2001) }, "query", "2000"));
  });

  test("goal over 4000 on start_cli_mission", async () => {
    await withClient((c) => refused(c, "sessiontwin_start_cli_mission", { goal: big(4001) }, "goal", "4000"));
  });

  test("claim_token over the 120 characters the plane keeps", async () => {
    await withClient((c) => refused(c, "sessiontwin_close_mission", { mission_id: "m1", claim_token: big(121) }, "claim_token", "120"));
  });

  test("more than 50 steps in one call (the plane keeps the first 50)", async () => {
    const steps = Array.from({ length: 51 }, () => ({ kind: "note", title: "t" }));
    await withClient((c) => refused(c, "sessiontwin_append_steps", { mission_id: "m1", steps }, "steps", "50"));
  });

  test("step detail over 20000 and payload over 32768 bytes of JSON", async () => {
    await withClient(async (c) => {
      await refused(c, "sessiontwin_append_steps", { mission_id: "m1", steps: [{ detail: big(20_001) }] }, "detail", "20000");
      await refused(c, "sessiontwin_append_steps", { mission_id: "m1", steps: [{ payload: { a: big(32_800) } }] }, "payload", "32768");
    });
  });

  test("runtime_snapshot over 32768 bytes of JSON", async () => {
    await withClient((c) => refused(c, "sessiontwin_close_mission", { mission_id: "m1", claim_token: "ct", runtime_snapshot: { a: big(32_800) } }, "runtime_snapshot", "32768"));
  });
});

describe("within bounds, the call reaches the plane unchanged", () => {
  test("append_steps sends local_event as the string the plane stores, never an object", async () => {
    await withClient(async (c) => {
      const r = await c.callTool({
        name: "sessiontwin_append_steps",
        arguments: { mission_id: "m1", claim_token: "ct", steps: [{ kind: "note", title: "t", detail: "d", payload: { k: 1 }, local_event: "ToolUse" }] },
      });
      assert.notEqual(r.isError, true, r.content?.[0]?.text);
      assert.equal(fetched.length, 1);
      assert.deepEqual(fetched[0].body.steps, [{ kind: "note", title: "t", detail: "d", payload: { k: 1 }, local_event: "ToolUse" }]);

      fetched.length = 0;
      const obj = await c.callTool({ name: "sessiontwin_append_steps", arguments: { mission_id: "m1", steps: [{ local_event: { type: "ToolUse" } }] } });
      assert.equal(obj.isError, true, "an object local_event was accepted; the plane would store [object Object]");
      assert.deepEqual(fetched, []);
    });
  });
});
