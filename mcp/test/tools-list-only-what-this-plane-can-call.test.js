/**
 * TOOLS/LIST IS WHAT A CLIENT TAKES AS CALLABLE — and what a connector
 * reviewer calls, one by one.
 *
 * Anthropic's connector review ("every tool must return a successful response
 * with valid parameters", "narrow, accurate descriptions", "readOnlyHint:true
 * or destructiveHint:true as applicable", actionable errors, reasonably sized
 * responses) failed this server on: 7 of 19 tools with no success path on the
 * Supabase plane, six state-changing tools marked destructiveHint:false,
 * descriptions and instructions full of operator env vars, error text and the
 * auth-status resource carrying the plane's address and a server home path,
 * and pretty-printed unbounded results. Each row below fails with that state.
 *
 * Every plane here is a URL string or a function stub; nothing leaves the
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
/* Read through the namespaces, so a tree without these exports fails its rows
 * by name instead of failing the whole file to link. */
import * as toolsModule from "../src/tools.js";
import * as clientModule from "../src/client.js";

const BASE44_SESSION_ONLY_TOOLS = toolsModule.BASE44_SESSION_ONLY_TOOLS || [];
const MAX_RESULT_CHARS = clientModule.MAX_RESULT_CHARS ?? Infinity;
const { jsonText, SessionTwinClient } = clientModule;
import { runWithAuth } from "../src/auth-context.js";

const NEVER = ["sessiontwin_list_inbox", "sessiontwin_route_mission"];
const NO_SUPABASE_PATH = [
  "sessiontwin_list_inbox", "sessiontwin_route_mission", "sessiontwin_audit_ledger",
  "sessiontwin_start_cloud_mission", "sessiontwin_founder_instruct", "sessiontwin_register_repo",
  "sessiontwin_answer_approval",
];
const BASE44 = "https://sessiontwin-ai.base44.app/api/functions";
const LOOPBACK = "http://127.0.0.1:9/functions/v1";
const ENV_KEYS = ["HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "STWIN_TOKEN", "STWIN_WORKSPACE_ID", "STWIN_API_BASE", "STWIN_ACCESS_TOKEN"];
/* Operator words a claude.ai user cannot act on. */
const OPERATOR_WORDS = /STWIN_|base44|§|iam\.ts|stsa_|THE-COMPANY|cloud\.json|Runtime fold/i;

let saved;
let home;
let savedFetch;
let fetched;

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  home = realpathSync(mkdtempSync(join(tmpdir(), "mcp-tools-list-")));
  process.env.HOME = home;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  for (const k of ["MORNING_HOME", "STWIN_API_BASE", "STWIN_ACCESS_TOKEN"]) delete process.env[k];
  process.env.STWIN_TOKEN = "stwin_dummy_tools_list_0123456789";
  process.env.STWIN_WORKSPACE_ID = "ws_tools_list";
  savedFetch = globalThis.fetch;
  fetched = [];
  globalThis.fetch = async (url) => { fetched.push(String(url)); throw new Error(`no network in this file: ${url}`); };
});

afterEach(() => {
  globalThis.fetch = savedFetch;
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(home, { recursive: true, force: true });
});

async function connected() {
  const server = createSessionTwinMcpServer();
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "tools-list-test", version: "0.0.0" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

async function listed() {
  const { client, close } = await connected();
  try {
    const { tools } = await client.listTools();
    return { tools, instructions: client.getInstructions() || "" };
  } finally {
    await close();
  }
}

describe("1. tools/list names only tools this plane and credential can call", () => {
  test("Supabase plane (default): none of the 7 dead tools is listed", async () => {
    const { tools } = await listed();
    const names = tools.map((t) => t.name);
    assert.ok(names.includes("sessiontwin_get_mission") && names.length >= 10, `listed: ${names.join(", ")}`);
    assert.deepEqual(NO_SUPABASE_PATH.filter((n) => names.includes(n)), []);
    assert.equal(names.length, 12);
  });

  test("a dev or loopback base serves this repository's functions: same 12", async () => {
    process.env.STWIN_API_BASE = LOOPBACK;
    const names = (await listed()).tools.map((t) => t.name);
    assert.deepEqual(NO_SUPABASE_PATH.filter((n) => names.includes(n)), []);
  });

  test("explicit base44 base with the operator's session: the 5 base44 tools are listed, the 2 never", async () => {
    process.env.STWIN_API_BASE = BASE44;
    process.env.STWIN_ACCESS_TOKEN = "dev-session-token";
    const names = (await listed()).tools.map((t) => t.name);
    assert.equal(BASE44_SESSION_ONLY_TOOLS.length, 5, "tools.js exports no BASE44_SESSION_ONLY_TOOLS");
    for (const n of BASE44_SESSION_ONLY_TOOLS) assert.ok(names.includes(n), `${n} is missing on base44`);
    for (const n of NEVER) assert.equal(names.includes(n), false, `${n} is listed`);
    assert.equal(names.length, 17);
  });

  /* CHANGED 2026-11-08 (maintainer decision: an OAuth session is routed on the
   * Supabase plane only). This row asserted get_mission WAS listed here, as a
   * guard against vacuity; on base44 every tool refuses an OAuth session
   * (client.js requireSession / requireCli), so listing any of them is the
   * defect. The non-vacuous Supabase-plane row is in
   * a-signed-in-user-reaches-only-their-workspace.test.js. */
  test("explicit base44 base, but an OAuth-door session: nothing is listed, because nothing would succeed", async () => {
    process.env.STWIN_API_BASE = BASE44;
    const names = await runWithAuth({ principal: "oauth", accessToken: "sb-jwt", cliToken: null, workspaceId: "ws" },
      async () => (await listed()).tools.map((t) => t.name));
    for (const n of NO_SUPABASE_PATH) assert.equal(names.includes(n), false, `${n} is listed for an OAuth session`);
    assert.deepEqual(names, [], "a tool every call of which refuses this session is listed to it");
  });

  test("a call to an unlisted tool reaches no network", async () => {
    const { client, close } = await connected();
    try {
      for (const name of NO_SUPABASE_PATH) {
        const r = await client.callTool({ name, arguments: {} }).catch((e) => ({ isError: true, thrown: String(e) }));
        assert.equal(r.isError, true, name);
      }
      assert.deepEqual(fetched, []);
    } finally {
      await close();
    }
  });
});

describe("2. annotations", () => {
  test("every tool declares readOnlyHint and destructiveHint, and every non-read-only tool is destructive", async () => {
    process.env.STWIN_API_BASE = BASE44;
    process.env.STWIN_ACCESS_TOKEN = "dev-session-token";
    const { tools } = await listed();
    assert.equal(tools.length, 17);
    for (const t of tools) {
      const a = t.annotations || {};
      assert.equal(typeof a.readOnlyHint, "boolean", `${t.name}: readOnlyHint`);
      assert.equal(typeof a.destructiveHint, "boolean", `${t.name}: destructiveHint`);
      assert.equal(typeof a.openWorldHint, "boolean", `${t.name}: openWorldHint`);
      assert.ok(a.readOnlyHint || a.destructiveHint, `${t.name} changes state and is marked destructiveHint:false`);
      assert.equal(a.readOnlyHint && a.destructiveHint, false, `${t.name} is both read-only and destructive`);
    }
    const by = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
    for (const n of ["sessiontwin_start_cli_mission", "sessiontwin_append_steps", "sessiontwin_close_mission"]) {
      assert.equal(by[n].destructiveHint, true, n);
      assert.equal(by[n].openWorldHint, false, `${n} only touches the SessionTwin plane`);
    }
    for (const n of ["sessiontwin_founder_instruct", "sessiontwin_start_cloud_mission", "sessiontwin_register_repo"]) {
      assert.equal(by[n].openWorldHint, true, `${n} reaches outside the plane`);
    }
  });
});

describe("3. model-facing text is narrow and carries no operator notes", () => {
  test("tool descriptions, parameter descriptions and server instructions name no env var, base44 or internal law", async () => {
    process.env.STWIN_API_BASE = BASE44;
    process.env.STWIN_ACCESS_TOKEN = "dev-session-token";
    const { tools, instructions } = await listed();
    for (const t of tools) {
      assert.doesNotMatch(t.description, OPERATOR_WORDS, `${t.name}: ${t.description}`);
      assert.doesNotMatch(t.title || "", /Gmail inbox/i, t.name);
      for (const [p, s] of Object.entries(t.inputSchema?.properties || {})) {
        assert.doesNotMatch(s.description || "", OPERATOR_WORDS, `${t.name}.${p}`);
      }
    }
    assert.match(instructions, /SessionTwin MCP/);
    assert.doesNotMatch(instructions, OPERATOR_WORDS);
    assert.ok(instructions.length <= 800, `instructions are ${instructions.length} characters`);
    assert.doesNotMatch(instructions, /\b(always|must|never call)\b/i, "directive phrasing in the instructions");
  });

  test("gmail_status does not claim to read mail", async () => {
    const t = (await listed()).tools.find((x) => x.name === "sessiontwin_gmail_status");
    assert.match(t.description, /does not read mail/);
  });
});

describe("4. errors and resources leak no internals; results are bounded", () => {
  test("an unreachable plane's error names no address and no env var", async () => {
    const api = new SessionTwinClient({ cliToken: "stwin_x", workspaceId: "ws", apiBase: "https://abcdefghijklmnopqrst.supabase.co/functions/v1" });
    globalThis.fetch = async () => { const e = new TypeError("fetch failed"); e.cause = { code: "ENOTFOUND" }; throw e; };
    const err = await api.report("status").then(() => null, (e) => e);
    assert.equal(err.reason, "plane_unreachable");
    assert.doesNotMatch(err.message, /abcdefghijklmnopqrst|supabase\.co|STWIN_/);
    assert.match(err.message, /ENOTFOUND/);
  });

  test("function_not_on_plane carries no plane address", async () => {
    const api = new SessionTwinClient({ cliToken: "stwin_x", workspaceId: "ws", apiBase: "https://abcdefghijklmnopqrst.supabase.co/functions/v1" });
    const err = await api.audit({ mission_id: "m" }).then(() => null, (e) => e);
    assert.equal(err.reason, "function_not_on_plane");
    assert.equal(err.apiBase, undefined);
    assert.doesNotMatch(err.message, /abcdefghijklmnopqrst|edge function/);
  });

  test("no client refusal names an env var, an internal file or a credential prefix", async () => {
    const msgs = [];
    const grab = async (fn) => { try { await fn(); } catch (e) { msgs.push(e.message); } };
    await grab(() => new SessionTwinClient({ cliToken: null, workspaceId: "ws", apiBase: LOOPBACK }).report("status"));
    await grab(() => new SessionTwinClient({ cliToken: "t", workspaceId: null, apiBase: LOOPBACK }).workspaceId());
    await grab(() => new SessionTwinClient({ cliToken: "t", workspaceId: "ws", apiBase: "" }).report("status"));
    await grab(() => new SessionTwinClient({ cliToken: "t", workspaceId: "ws", apiBase: "https://abcdefghijklmnopqrst.supabase.co/functions/v1" }).workspace("founder_instruct"));
    await grab(() => new SessionTwinClient({ cliToken: null, workspaceId: "ws", apiBase: BASE44, principal: "oauth", accessToken: "j" }).workspace("list"));
    await grab(() => new SessionTwinClient({ cliToken: null, workspaceId: "ws", apiBase: BASE44, accessToken: null }).workspace("list"));
    assert.equal(msgs.length, 6, msgs.join("\n"));
    for (const m of msgs) assert.doesNotMatch(m, /STWIN_|iam\.ts|stsa_|§|base44/i, m);
  });

  test("the auth-status resource carries no plane address and no server path", async () => {
    const { client, close } = await connected();
    try {
      const r = await client.readResource({ uri: "sessiontwin://auth/status" });
      const body = JSON.parse(r.contents[0].text);
      assert.equal(body.api_base, undefined);
      assert.equal(body.morning_config, undefined);
      assert.ok(!r.contents[0].text.includes(home), "the server's home path reached the client");
      assert.equal(body.cli, true);
    } finally {
      await close();
    }
  });

  test("results are compact, and a result past the cap is cut with a marker that says so", () => {
    assert.equal(jsonText({ a: 1 }), '{"a":1}');
    assert.ok(Number.isFinite(MAX_RESULT_CHARS), "client.js exports no MAX_RESULT_CHARS");
    const big = { rows: "x".repeat(MAX_RESULT_CHARS * 2) };
    const out = jsonText(big);
    assert.ok(out.length < MAX_RESULT_CHARS + 300, `${out.length} characters`);
    assert.match(out, /\[TRUNCATED: showing 60000 of \d+ characters/);
    assert.ok(MAX_RESULT_CHARS <= 100_000, "the cap is above Claude Code's ~25k-token guidance");
  });
});
