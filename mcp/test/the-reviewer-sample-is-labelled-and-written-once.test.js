/**
 * bin/seed-reviewer.mjs: three labelled sample missions in ONE workspace,
 * written through report start/steps/close, never twice, and never against
 * sessiontwin.ai without --i-am-the-founder. A fake plane on loopback; no
 * network.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { seedReviewer, refusal, SAMPLE_LABEL, SAMPLE_EXECUTOR, tagOf } from "../bin/seed-reviewer.mjs";

const SCRIPT = fileURLToPath(new URL("../bin/seed-reviewer.mjs", import.meta.url));
const TOKEN = "stwin_reviewer_fake";

function startFakePlane({ truncated = false, noMissions = false } = {}) {
  const missions = [];
  const seen = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      seen.push({ path: req.url, body, auth: req.headers.authorization });
      const send = (status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "bad token" });
      if (req.url === "/workspace" && body.action === "os") {
        return send(200, {
          ok: true,
          workspace_id: "ws-review",
          ...(noMissions ? {} : { missions: missions.map(({ id, goal, title, status }) => ({ id, goal, title, status })) }),
          data_limits: { missions_read: !noMissions, missions_truncated: truncated },
        });
      }
      if (req.url !== "/report") return send(404, { error: "not found" });
      if (body.action === "start") {
        if (!String(body.goal || "").trim()) return send(400, { error: "goal is required" });
        const m = { id: `m${++n}`, goal: body.goal, title: body.title, executor: body.executor, status: "running", claim: `ct_${n}`, steps: [], summary: null };
        missions.push(m);
        return send(200, { ok: true, mission_id: m.id, claim_token: m.claim });
      }
      const m = missions.find((x) => x.id === body.mission_id);
      if (!m) return send(404, { error: "CLI mission not found" });
      if (body.action === "steps") {
        if (m.status !== "running") return send(409, { error: "mission already closed" });
        m.steps.push(...body.steps);
        return send(200, { ok: true });
      }
      if (body.action === "close") {
        if (!body.mission_id || !body.claim_token) return send(400, { error: "mission_id and claim_token required" });
        if (body.claim_token !== m.claim || m.status !== "running") return send(409, { error: "close refused — lost lease or already closed" });
        m.status = body.status;
        m.summary = body.summary;
        return send(200, { ok: true });
      }
      return send(400, { error: "unknown action" });
    });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({
    base: `http://127.0.0.1:${server.address().port}`,
    missions,
    seen,
    close: () => new Promise((c) => server.close(() => c())),
  })));
}

test("seeds three labelled samples: completed, failed, still running", async () => {
  const plane = await startFakePlane();
  try {
    const out = await seedReviewer({ apiBase: plane.base, token: TOKEN });
    assert.equal(out.exit, 0, JSON.stringify(out));
    assert.deepEqual(out.results.map((r) => r.outcome), ["created", "created", "created"]);
    assert.deepEqual(plane.missions.map((m) => m.status), ["completed", "failed", "running"]);
    for (const m of plane.missions) {
      assert.ok(m.goal.startsWith(SAMPLE_LABEL), m.goal);
      assert.equal(m.executor, SAMPLE_EXECUTOR);
      assert.ok(m.steps.length >= 1);
      assert.ok(m.steps.every((s) => /No work was run/.test(s.detail)));
    }
    assert.match(plane.missions[0].summary, /not a PASS verdict/);
  } finally {
    await plane.close();
  }
});

test("a second run writes nothing", async () => {
  const plane = await startFakePlane();
  try {
    await seedReviewer({ apiBase: plane.base, token: TOKEN });
    const before = plane.seen.filter((s) => s.path === "/report").length;
    const again = await seedReviewer({ apiBase: plane.base, token: TOKEN });
    assert.equal(again.exit, 0);
    assert.deepEqual(again.results.map((r) => r.outcome), ["present", "present", "present"]);
    assert.equal(plane.seen.filter((s) => s.path === "/report").length, before);
    assert.equal(plane.missions.length, 3);
  } finally {
    await plane.close();
  }
});

test("a partly seeded workspace gets only what is missing", async () => {
  const plane = await startFakePlane();
  try {
    plane.missions.push({ id: "old", goal: `x ${tagOf("failed")}`, title: "", status: "failed", steps: [] });
    const out = await seedReviewer({ apiBase: plane.base, token: TOKEN });
    assert.deepEqual(out.results.map((r) => r.outcome), ["created", "present", "created"]);
    assert.equal(plane.missions.length, 3);
  } finally {
    await plane.close();
  }
});

for (const [name, opts] of [["truncated", { truncated: true }], ["absent", { noMissions: true }]]) {
  test(`a ${name} mission list is not proof of absence: nothing is started`, async () => {
    const plane = await startFakePlane(opts);
    try {
      const out = await seedReviewer({ apiBase: plane.base, token: TOKEN });
      assert.equal(out.exit, 1);
      assert.deepEqual(out.results.map((r) => r.outcome), ["UNKNOWN", "UNKNOWN", "UNKNOWN"]);
      assert.equal(plane.seen.filter((s) => s.path === "/report").length, 0);
    } finally {
      await plane.close();
    }
  });
}

test("refuses without both variables, and sessiontwin.ai without the founder flag", () => {
  assert.match(refusal({ apiBase: "", token: TOKEN }), /STWIN_API_BASE/);
  assert.match(refusal({ apiBase: "http://127.0.0.1:1", token: "" }), /STWIN_TOKEN/);
  for (const base of ["https://sessiontwin.ai/functions/v1", "https://mcp.sessiontwin.ai", "https://API.SessionTwin.ai./x"]) {
    assert.match(refusal({ apiBase: base, token: TOKEN }), /i-am-the-founder/, base);
    assert.equal(refusal({ apiBase: base, token: TOKEN, founder: true }), null, base);
  }
  assert.equal(refusal({ apiBase: "https://notsessiontwin.ai/x", token: TOKEN }), null);
});

test("the CLI exits 2 before any request when refused", () => {
  const env = { ...process.env };
  delete env.STWIN_API_BASE;
  delete env.STWIN_TOKEN;
  const none = spawnSync(process.execPath, [SCRIPT], { env, encoding: "utf8" });
  assert.equal(none.status, 2, none.stderr);
  assert.match(none.stderr, /STWIN_API_BASE is not set/);
  // If the gate regresses, the CLI must still not reach the founder's host:
  // fetch is replaced before the script loads and any call exits 97.
  const noNet = "--import=data:text/javascript,globalThis.fetch=async(u)=>{process.stderr.write('NETWORK-ATTEMPT '+u);process.exit(97)}";
  const prod = spawnSync(process.execPath, [noNet, SCRIPT], {
    env: { ...env, STWIN_API_BASE: "https://mcp.sessiontwin.ai", STWIN_TOKEN: TOKEN }, encoding: "utf8",
  });
  assert.equal(prod.status, 2, prod.stderr);
  assert.match(prod.stderr, /i-am-the-founder/);
  assert.doesNotMatch(prod.stderr, /NETWORK-ATTEMPT/);
});
