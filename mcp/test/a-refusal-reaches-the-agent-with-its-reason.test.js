/**
 * A REFUSAL REACHES THE AGENT WITH ITS REASON — or it is not a reason.
 *
 * The README promises a machine-readable reason on every refused tool
 * ("answers with a named reason and a next step"; `reason:
 * function_not_on_plane`), the server's own instructions repeat it, and four
 * tool descriptions name theirs (`cli_token_not_owner`,
 * `cli_token_cannot_answer`, `function_not_on_plane`). The client sets
 * `err.reason` on each of those refusals. Then the handler throws, and the
 * MCP SDK turns a throw into `createToolError(error.message)` — text only.
 * `err.reason`, `err.status`, `err.plane` and the plane's own `upgrade` hint
 * were dropped on the wire, so a customer's agent could not tell a permanent
 * refusal from an outage from a plan limit.
 *
 * And the transport failures had no words at all: an unreachable plane
 * surfaced as undici's bare "fetch failed", a hung plane hung the tool for as
 * long as the socket stayed open, and a 502 with an empty body became the
 * statusText or nothing.
 *
 * Every row here runs under a temporary HOME with MORNING_CREDENTIAL_STORE=file
 * and a dummy STWIN_TOKEN, so the operator's ~/.morning and login Keychain are
 * neither read nor written (docs/loop/PROMPT.md §3). Every plane is a local
 * 127.0.0.1 listener this file starts and stops, or no plane at all.
 */
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { SessionTwinClient } from "../src/client.js";
import { loadConfig } from "../src/config.js";
import { createSessionTwinMcpServer } from "../src/server.js";
import { createApp } from "../src/app.js";

const TOKEN = "stwin_dummy_refusal_reason_0123456789abcdef";
const WORKSPACE = "ws_refusal_reason";
const ENV_KEYS = [
  "HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "MORNING_TOKEN_TTL_MS",
  "STWIN_TOKEN", "STWIN_WORKSPACE_ID", "STWIN_API_BASE", "STWIN_ACCESS_TOKEN",
];
let saved;
let home;
let savedFetch;
const realHome = homedir();

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  savedFetch = globalThis.fetch;
  home = realpathSync(mkdtempSync(join(tmpdir(), "mcp-refusal-reason-")));
  process.env.HOME = home;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  for (const k of ["MORNING_HOME", "MORNING_TOKEN_TTL_MS", "STWIN_API_BASE", "STWIN_ACCESS_TOKEN"]) {
    delete process.env[k];
  }
  process.env.STWIN_TOKEN = TOKEN;
  process.env.STWIN_WORKSPACE_ID = WORKSPACE;
  assert.equal(homedir(), home, "HOME did not move — refusing to touch the operator's home");
  assert.notEqual(home, realHome);
});

afterEach(() => {
  globalThis.fetch = savedFetch;
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(home, { recursive: true, force: true });
});

async function connectedClient() {
  const server = createSessionTwinMcpServer();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "refusal-reason-test", version: "0.0.0" });
  await client.connect(clientSide);
  return {
    client,
    close: async () => { await client.close(); await server.close(); },
  };
}

/** The tool result's single text block, parsed. A text-only error fails HERE, by name. */
function parsedError(res, tool) {
  const text = (res.content || []).map((c) => c.text || "").join("\n");
  assert.equal(res.isError, true, `${tool} was answered, not refused:\n${text}`);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    assert.fail(`${tool}'s error is not JSON — the reason was dropped on the wire. The agent received only:\n${text}`);
  }
  assert.equal(body.ok, false, `${tool}: ok must be false on an error:\n${text}`);
  assert.equal(typeof body.error, "string", `${tool}: error must be the message:\n${text}`);
  assert.ok(body.error.length > 0, `${tool}: the error message is empty`);
  assert.ok(!text.includes(TOKEN), `${tool}: the CLI token reached the agent in an error body`);
  return body;
}

/** A local plane that answers every POST with one status and body, recording what it saw. */
function fixedPlane(status, bodyText) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      seen.push({ url: req.url, raw });
      res.writeHead(status, bodyText ? { "Content-Type": "application/json" } : {});
      res.end(bodyText || "");
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    base: `http://127.0.0.1:${server.address().port}/functions/v1`,
    seen,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  })));
}

/** A port nothing listens on: bound, read, released. */
async function closedPort() {
  const s = http.createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

describe("(a) a refusal the client names keeps its name on the wire", () => {
  /* Default plane: no STWIN_API_BASE, so the Supabase plane. The tools these
   * client refusals belonged to are no longer listed there
   * (test/tools-list-only-what-this-plane-can-call.test.js); the client still
   * names each refusal, with no plane address in it. */
  const ROWS = [
    { call: (api) => api.answer({ approval_id: "apr_1", answer: "approve" }), name: "answer", reason: "cli_token_cannot_answer", fn: "answer" },
    { call: (api) => api.audit({ mission_id: "m_1" }), name: "audit", reason: "function_not_on_plane", fn: "audit" },
    { call: (api) => api.workspace("register_repo", { full_name: "acme/app" }), name: "register_repo", reason: "cli_token_not_owner", fn: "workspace" },
  ];

  for (const row of ROWS) {
    test(`client ${row.name}: refused with reason ${row.reason}, before any request, naming no plane address`, async () => {
      const calls = [];
      globalThis.fetch = async (url) => {
        calls.push(String(url));
        throw new Error(`no network in this row: ${url}`);
      };
      const api = new SessionTwinClient(loadConfig());
      const err = await row.call(api).then(() => null, (e) => e);
      assert.ok(err, `${row.name} was answered, not refused`);
      assert.equal(err.reason, row.reason);
      assert.equal(err.plane, "supabase");
      assert.equal(err.function, row.fn);
      assert.equal(err.apiBase, undefined, "the refusal carries the plane's address");
      assert.doesNotMatch(err.message, /supabase\.co|STWIN_|iam\.ts|stsa_/);
      assert.deepEqual(calls, [], `${row.name} reached the network`);
    });
  }

  test("a listed tool's refusal parses as JSON on the wire and carries its reason", async () => {
    delete process.env.STWIN_WORKSPACE_ID;
    const calls = [];
    globalThis.fetch = async (url) => { calls.push(String(url)); throw new Error(`no network in this row: ${url}`); };
    const { client, close } = await connectedClient();
    try {
      const res = await client.callTool({ name: "sessiontwin_get_brief", arguments: {} });
      const body = parsedError(res, "sessiontwin_get_brief");
      assert.equal(body.reason, "workspace_id_required");
      assert.equal(body.plane, "supabase");
      assert.equal(body.status, null);
      assert.doesNotMatch(body.error, /STWIN_/, "an env name reached the agent");
      assert.deepEqual(calls, []);
    } finally {
      await close();
    }
  });
});

describe("(b) a plane that cannot be reached is named, not 'fetch failed'", () => {
  test("an unreachable host: the message names the cause, not the host or an env name; reason plane_unreachable", async () => {
    const port = await closedPort();
    process.env.STWIN_API_BASE = `http://127.0.0.1:${port}/functions/v1`;
    const { client, close } = await connectedClient();
    try {
      const res = await client.callTool({ name: "sessiontwin_link_status", arguments: {} });
      const body = parsedError(res, "sessiontwin_link_status");
      assert.equal(body.reason, "plane_unreachable");
      assert.ok(!body.error.includes(`127.0.0.1`), `the message names the plane's address:\n${body.error}`);
      assert.match(body.error, /^report: could not reach /, body.error);
      assert.match(body.error, /ECONNREFUSED/, `the cause code is missing:\n${body.error}`);
      assert.doesNotMatch(body.error, /STWIN_/, `the message names an env var:\n${body.error}`);
      assert.match(body.error, /operator/, `the message does not say who can fix it:\n${body.error}`);
      assert.equal(body.status, null);
      assert.equal(body.function, "report");
    } finally {
      await close();
    }
  });

  test("a plane that accepts and never answers is abandoned, and the timeout is named", async () => {
    const sockets = new Set();
    const hang = http.createServer(() => { /* never answers */ });
    hang.on("connection", (s) => sockets.add(s));
    await new Promise((r) => hang.listen(0, "127.0.0.1", r));
    const host = `127.0.0.1:${hang.address().port}`;
    try {
      const api = new SessionTwinClient({
        cliToken: TOKEN,
        workspaceId: WORKSPACE,
        apiBase: `http://${host}/functions/v1`,
        timeoutMs: 200,
      });
      /* The row's own deadline, so a client with no timeout fails this row
       * instead of hanging the file: the finally below destroys the socket. */
      const STILL_WAITING = Symbol("still waiting");
      let timer;
      const err = await Promise.race([
        api.report("status").then(
          (v) => new Error(`a hung plane was answered: ${JSON.stringify(v)}`),
          (e) => e,
        ),
        new Promise((r) => { timer = setTimeout(() => r(STILL_WAITING), 3_000); }),
      ]);
      clearTimeout(timer);
      assert.notEqual(err, STILL_WAITING, "after 3 s the request to a plane that never answers was still waiting — no timeout cut it");
      assert.equal(err.reason, "plane_timeout");
      assert.ok(!err.message.includes(host), `the message names the plane's address:\n${err.message}`);
      assert.match(err.message, /200 ms/, `the message does not name the timeout:\n${err.message}`);
      assert.ok(!err.message.includes(TOKEN));
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise((r) => hang.close(r));
    }
  });
});

describe("(c) an HTTP error keeps its status, and the plane's own reason", () => {
  test("a 502 with an empty body: the message is non-empty and names the status", async () => {
    const plane = await fixedPlane(502, "");
    process.env.STWIN_API_BASE = plane.base;
    const { client, close } = await connectedClient();
    try {
      const res = await client.callTool({ name: "sessiontwin_link_status", arguments: {} });
      const body = parsedError(res, "sessiontwin_link_status");
      assert.equal(plane.seen.length, 1, "the request did not reach the local plane");
      assert.equal(body.status, 502);
      assert.match(body.error, /^report answered 502: \S/, body.error);
      assert.equal(body.function, "report");
    } finally {
      await close();
      await plane.close();
    }
  });

  test("a plane refusal with its own reason and upgrade hint reaches the agent with both", async () => {
    const upgrade = { plan: "team", url: "https://sessiontwin.ai/pricing" };
    const plane = await fixedPlane(402, JSON.stringify({ error: "run limit reached for this plan", reason: "run_limit", upgrade }));
    process.env.STWIN_API_BASE = plane.base;
    const { client, close } = await connectedClient();
    try {
      const res = await client.callTool({ name: "sessiontwin_link_status", arguments: {} });
      const body = parsedError(res, "sessiontwin_link_status");
      assert.equal(body.reason, "run_limit");
      assert.equal(body.status, 402);
      assert.deepEqual(body.upgrade, upgrade);
      assert.equal(body.error, "report answered 402: run limit reached for this plan");
    } finally {
      await close();
      await plane.close();
    }
  });
});

describe("(d) on the HTTP transport, each tool error leaves one log line for the operator", () => {
  test("one console.error line names the tool, reason and status, and never the token", async () => {
    const listener = await new Promise((resolve, reject) => {
      const l = createApp({ oauth: false, requireMcpAuth: false }).listen(0, "127.0.0.1", (err) => (err ? reject(err) : resolve(l)));
    });
    const url = new URL(`http://127.0.0.1:${listener.address().port}/mcp`);
    const lines = [];
    const savedError = console.error;
    console.error = (...parts) => { lines.push(parts.map(String).join(" ")); };
    const client = new Client({ name: "refusal-reason-http", version: "0.0.0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(url));
      delete process.env.STWIN_WORKSPACE_ID;
      const res = await client.callTool({ name: "sessiontwin_get_brief", arguments: {} });
      const body = parsedError(res, "sessiontwin_get_brief");
      assert.equal(body.reason, "workspace_id_required");
    } finally {
      console.error = savedError;
      await client.close().catch(() => {});
      listener.closeAllConnections?.();
      await new Promise((r) => listener.close(r));
    }
    const mine = lines.filter((l) => l.includes("sessiontwin_get_brief"));
    assert.equal(mine.length, 1, `expected one log line for the tool error, got:\n${lines.join("\n")}`);
    assert.match(mine[0], /workspace_id_required/);
    assert.match(mine[0], /status/);
    for (const l of lines) assert.ok(!l.includes(TOKEN), `a log line carried the CLI token:\n${l}`);
  });
});
