/**
 * THE CLOSE TOOL CARRIES THE CLAIM TOKEN THE PLANE REQUIRES — audit F178.
 *
 * `report` `close` refuses without a claim token
 * (supabase/functions/report/index.ts, `action === "close"`:
 * `if (!missionId || !clientToken) return json({ error: "mission_id and
 * claim_token required" }, 400)`), and `start` returns one (`claim_token:
 * claimTok`). `sessiontwin_close_mission` declared no `claim_token` field, and
 * zod strips a key the schema does not name before the handler runs — so the
 * documented flow, start then append_steps then close, could never close: every
 * close was answered 400 even when the model passed the token start returned,
 * and the mission stayed `running` with its run reserved until a stall sweep.
 *
 * Driven end to end here: the real MCP server, an in-memory MCP client, and a
 * fake plane that enforces the close condition exactly as report/index.ts does.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createSessionTwinMcpServer } from "../src/server.js";

const CLAIM = "ct_local_start_1";

function startFakePlane() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      seen.push({ path: req.url, body });
      const send = (status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
      if (req.url !== "/report") return send(404, { error: "not found" });
      if (body.action === "start") return send(200, { ok: true, mission_id: "m1", claim_token: CLAIM });
      if (body.action === "steps") return send(200, { ok: true, written: [] });
      if (body.action === "close") {
        // report/index.ts, action === "close", verbatim condition.
        const missionId = String(body.mission_id || "");
        const clientToken = String(body.claim_token || "");
        if (!missionId || !clientToken) return send(400, { error: "mission_id and claim_token required" });
        if (clientToken !== CLAIM) return send(403, { error: "claim_token does not hold this mission" });
        return send(200, { ok: true, mission_id: missionId, status: "completed" });
      }
      return send(400, { error: "unknown action" });
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    base: `http://127.0.0.1:${server.address().port}`,
    seen,
    close: () => new Promise((r) => server.close(() => r())),
  })));
}

test("start then close closes the mission, carrying the claim_token start returned", async () => {
  const plane = await startFakePlane();
  const home = mkdtempSync(join(tmpdir(), "close-claim-"));
  const keys = ["HOME", "STWIN_API_BASE", "STWIN_TOKEN", "STWIN_WORKSPACE_ID", "STWIN_ACCESS_TOKEN"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  Object.assign(process.env, {
    HOME: home, STWIN_API_BASE: plane.base, STWIN_TOKEN: "stwin_operator", STWIN_WORKSPACE_ID: "ws-operator",
  });
  delete process.env.STWIN_ACCESS_TOKEN;
  const client = new Client({ name: "close-claim-test", version: "0.0.0" });
  try {
    const server = createSessionTwinMcpServer();
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    await client.connect(clientSide);

    const started = await client.callTool({ name: "sessiontwin_start_cli_mission", arguments: { goal: "fix tests" } });
    assert.ok(!started.isError, `start failed: ${started.content?.[0]?.text}`);
    const { mission_id, claim_token } = JSON.parse(started.content[0].text);
    assert.equal(claim_token, CLAIM);

    const steps = await client.callTool({
      name: "sessiontwin_append_steps",
      arguments: { mission_id, claim_token, steps: [{ kind: "note", title: "ran" }] },
    });
    assert.ok(!steps.isError, `append_steps failed: ${steps.content?.[0]?.text}`);

    const closed = await client.callTool({
      name: "sessiontwin_close_mission",
      arguments: { mission_id, claim_token, status: "completed", passed: true },
    });
    const closeBody = plane.seen.find((r) => r.body.action === "close")?.body;
    assert.equal(closeBody?.claim_token, CLAIM, `the close tool dropped the claim_token the plane requires: ${JSON.stringify(closeBody)}`);
    assert.ok(!closed.isError, `close failed: ${closed.content?.[0]?.text}`);
    assert.equal(JSON.parse(closed.content[0].text).status, "completed");

    const stepsBody = plane.seen.find((r) => r.body.action === "steps")?.body;
    assert.equal(stepsBody?.claim_token, CLAIM, "append_steps dropped the claim_token a leased mission requires");
  } finally {
    await client.close().catch(() => {});
    await plane.close();
    rmSync(home, { recursive: true, force: true });
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
