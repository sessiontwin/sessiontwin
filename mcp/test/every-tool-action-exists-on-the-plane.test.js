/**
 * EVERY `workspace` ACTION A TOOL SENDS IS ONE THE PLANE HANDLES — or the tool
 * refuses it by name before any request.
 *
 * Four tools named actions that `supabase/functions/workspace/index.ts` has no
 * branch for: `missions` (sessiontwin_list_missions), `list_mail_connections`
 * (sessiontwin_gmail_status), `list_inbox` (sessiontwin_list_inbox) and
 * `route_mission` (sessiontwin_route_mission). Each was answered 400
 * "unknown action" — so "list my missions", the first thing a new user asks,
 * failed in them first minutes, with an error that reads like their mistake.
 *
 * The drift row reads both files as text, so it fails the day a tool names an
 * action the plane does not have, whichever side moved. The behaviour rows
 * drive the real MCP server against a loopback fake plane.
 */
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import * as toolsModule from "../src/tools.js";
import { createSessionTwinMcpServer } from "../src/server.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MCP = join(HERE, "..");
const WORKSPACE_FN = join(MCP, "..", "supabase", "functions", "workspace", "index.ts");

/* Actions the plane has no branch for. Their tools were refused on every
 * base and are no longer registered; neither action may be sent again
 * unless the plane gains it. */
const NOT_ON_PLANE = { list_inbox: "sessiontwin_list_inbox", route_mission: "sessiontwin_route_mission" };
void toolsModule;

function sourceOf(name) {
  return readFileSync(join(MCP, "src", name), "utf8");
}

/** Every literal action a source sends through `.workspace(` — and how many calls were not literal. */
function workspaceCalls(src) {
  const literal = [...src.matchAll(/\.workspace\(\s*(["'`])([A-Za-z0-9_]+)\1/g)].map((m) => m[2]);
  const all = [...src.matchAll(/\.workspace\(/g)].length;
  return { literal, nonLiteral: all - literal.length };
}

function planeActions() {
  const ts = readFileSync(WORKSPACE_FN, "utf8");
  return new Set([...ts.matchAll(/action === "([A-Za-z0-9_]+)"/g)].map((m) => m[1]));
}

describe("drift: tool actions against supabase/functions/workspace/index.ts", () => {
  const plane = planeActions();
  const sent = new Map();
  let nonLiteral = 0;
  for (const file of ["tools.js", "resources.js"]) {
    const { literal, nonLiteral: n } = workspaceCalls(sourceOf(file));
    nonLiteral += n;
    for (const a of literal) sent.set(a, [...(sent.get(a) || []), file]);
  }

  test("the measurement is not empty", () => {
    assert.ok(plane.has("list") && plane.has("os") && plane.size > 50,
      `read ${plane.size} actions from ${WORKSPACE_FN} — the parse found nothing to compare against`);
    assert.ok(sent.size >= 8, `found ${sent.size} workspace actions in the tools — the parse found nothing to check`);
    assert.equal(nonLiteral, 0, "a .workspace( call names its action through a variable; this row cannot see what it sends");
  });

  test("every action a tool sends is handled by the plane", () => {
    const missing = [...sent.keys()].filter((a) => !plane.has(a));
    assert.deepEqual(missing, [],
      `answered 400 "unknown action" on every call: ${missing.map((a) => `${a} (${sent.get(a).join(", ")})`).join("; ")}`);
  });

  test("an action the plane lacks is not sent", () => {
    for (const action of Object.keys(NOT_ON_PLANE)) {
      assert.equal(plane.has(action), false, `${action} is on the plane now — its tool could be registered again`);
      assert.equal(sent.has(action), false, `${action} is sent to a plane that has no branch for it`);
    }
  });
});

const ENV_KEYS = ["HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "STWIN_TOKEN", "STWIN_WORKSPACE_ID", "STWIN_API_BASE", "STWIN_ACCESS_TOKEN"];

describe("behaviour, through the real MCP server and a loopback plane", () => {
  let saved;
  let home;
  let plane;
  let client;

  function startFakePlane() {
    const seen = [];
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => {
        const body = JSON.parse(raw || "{}");
        seen.push({ path: req.url, body });
        const send = (status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
        if (req.url !== "/functions/v1/workspace") return send(404, { error: "not found" });
        if (body.action === "os") {
          return send(200, {
            ok: true,
            workspace_id: body.workspace_id,
            missions: [{ id: "m1", title: "fix tests", status: "running" }],
            window: { hours: null, since: null, applied: false },
            data_limits: { missions_truncated: false },
            brief: { headline: "not part of a mission list" },
            team: [{ name: "not part of a mission list" }],
            platform: "supabase",
          });
        }
        if (body.action === "list_connections") {
          return send(200, { ok: true, connections: [{ provider: "gmail", status: "not_configured" }] });
        }
        return send(400, { error: "unknown action" });
      });
    });
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
      base: `http://127.0.0.1:${server.address().port}/functions/v1`,
      seen,
      close: () => new Promise((r) => server.close(() => r())),
    })));
  }

  beforeEach(async () => {
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    home = realpathSync(mkdtempSync(join(tmpdir(), "mcp-tool-actions-")));
    plane = await startFakePlane();
    Object.assign(process.env, {
      HOME: home, MORNING_CREDENTIAL_STORE: "file",
      STWIN_TOKEN: "stwin_operator", STWIN_WORKSPACE_ID: "ws-operator", STWIN_API_BASE: plane.base,
    });
    delete process.env.MORNING_HOME;
    delete process.env.STWIN_ACCESS_TOKEN;
    const server = createSessionTwinMcpServer();
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    client = new Client({ name: "tool-actions-test", version: "0.0.0" });
    await client.connect(clientSide);
  });

  afterEach(async () => {
    await client.close().catch(() => {});
    await plane.close();
    rmSync(home, { recursive: true, force: true });
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });

  test("sessiontwin_list_missions reads the missions of the `os` snapshot", async () => {
    const res = await client.callTool({ name: "sessiontwin_list_missions", arguments: {} });
    assert.ok(!res.isError, `list_missions failed: ${res.content?.[0]?.text}`);
    assert.deepEqual(plane.seen.map((r) => r.body.action), ["os"]);
    assert.equal(plane.seen[0].body.workspace_id, "ws-operator");
    const out = JSON.parse(res.content[0].text);
    assert.deepEqual(out.missions, [{ id: "m1", title: "fix tests", status: "running" }]);
    assert.equal(out.workspace_id, "ws-operator");
    assert.equal(out.brief, undefined, "a mission list is not the whole OS snapshot");
  });

  test("sessiontwin_list_missions says UNKNOWN, not zero, when the snapshot carries no missions", async () => {
    plane.seen.length = 0;
    const prev = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, workspace_id: "ws-operator", platform: "supabase" }), { status: 200 });
    try {
      const res = await client.callTool({ name: "sessiontwin_list_missions", arguments: {} });
      assert.ok(!res.isError, res.content?.[0]?.text);
      const out = JSON.parse(res.content[0].text);
      assert.equal(out.missions, null, "an unread mission list must not render as an empty one");
      assert.match(out.missions_status, /UNKNOWN/);
    } finally {
      globalThis.fetch = prev;
    }
  });

  test("sessiontwin_gmail_status sends list_connections", async () => {
    const res = await client.callTool({ name: "sessiontwin_gmail_status", arguments: {} });
    assert.ok(!res.isError, `gmail_status failed: ${res.content?.[0]?.text}`);
    assert.deepEqual(plane.seen.map((r) => r.body.action), ["list_connections"]);
  });

  test("a tool whose action the plane lacks is not listed", async () => {
    const listed = new Set((await client.listTools()).tools.map((t) => t.name));
    assert.ok(listed.has("sessiontwin_list_missions"), "tools/list is empty — this row would pass vacuously");
    for (const tool of Object.values(NOT_ON_PLANE)) assert.equal(listed.has(tool), false, `${tool} is listed`);
    assert.equal(plane.seen.length, 0);
  });

  test("the README offers neither removed tool as a tool", () => {
    const readme = readFileSync(join(MCP, "README.md"), "utf8");
    for (const tool of Object.values(NOT_ON_PLANE)) {
      const row = readme.split("\n").find((l) => l.startsWith(`| \`${tool}\``));
      assert.equal(row, undefined, `README still has a tool row for ${tool}`);
    }
  });
});
