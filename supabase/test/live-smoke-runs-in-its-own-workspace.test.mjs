/**
 * live-smoke runs in its own workspace, never in a company a person uses, and
 * leaves no hire behind.
 *
 * MEASURED 2026-10-12 (docs/loop/TRUTH-CHECK-2026-10-12.md, row 1): the
 * founder's company held 50 active employees and 44 were "Smoke Hire". Them
 * Brief opened on "Smoke is waiting" and "46 more in People". live-smoke ran as
 * their seed, so it hired into their workspace on every run.
 *
 * This holds:
 *   1. the smoke workspace is found by an exact marker (name AND owner),
 *      created once, reused after, and REFUSED, before any write, when the
 *      marked workspace is ambiguous, owned by another address, has a member
 *      who is a person, or is the founder's seed workspace;
 *   2. live-smoke itself, run as a process against an in-memory plane served
 *      over HTTP, sends no request that names the founder's workspace, hires
 *      only into the smoke workspace, and when a check throws mid-run its
 *      teardown still retires the hire and then READS the workspace back to
 *      prove none remain;
 *   3. the teardown's verify line is red when a hire is still on the team.
 *
 * No real network: the plane is a local http server on 127.0.0.1 and HOME is a
 * temporary directory, so ~/.morning is never read.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LIVE_SMOKE = join(ROOT, "scripts/live-smoke.mjs");
const FOUNDER_WS = "2a6733eb-0000-4000-8000-000000000001";
const FOUNDER_AGENT = "2a6733eb-0000-4000-8000-000000000002";
const FOUNDER_ENV = "2a6733eb-0000-4000-8000-000000000003";
const FOUNDER_EMAIL = "founder@example.org";

let fx;
before(async () => {
  fx = await import(pathToFileURL(join(ROOT, "scripts/smoke-fixtures.mjs")).href);
});

/* ── an in-memory REST store, the shape ensureSmokeWorkspace is handed ── */
function memoryRest(tables = {}) {
  const db = { workspaces: [], environments: [], repositories: [], agents: [], ...tables };
  const writes = [];
  const match = (row, filters) => Object.entries(filters).every(([k, v]) => String(row[k]) === String(v));
  return {
    db,
    writes,
    async select(table, filters) {
      return (db[table] || []).filter((r) => match(r, filters)).map((r) => ({ ...r }));
    },
    async insert(table, row) {
      const out = { id: randomUUID(), ...row };
      (db[table] ||= []).push(out);
      writes.push({ op: "insert", table, row: out });
      return { ...out };
    },
    async update(table, filters, patch) {
      const hit = (db[table] || []).filter((r) => match(r, filters));
      for (const r of hit) Object.assign(r, patch);
      writes.push({ op: "update", table, filters, patch });
      return hit.map((r) => ({ ...r }));
    },
  };
}

const smokeWs = (over = {}) => ({
  id: randomUUID(),
  name: "live-smoke fixture (not a company)",
  owner_email: "sessiontwin-live-smoke@example.com",
  member_emails: ["sessiontwin-live-smoke@example.com"],
  plan: "founder",
  ...over,
});

describe("the smoke workspace is judged by an exact marker", () => {
  it("none yet → create", () => {
    assert.deepEqual(fx.judgeSmokeWorkspaces([]), { ok: true, workspace: null });
  });

  it("exactly one, owned by the smoke identity, no people → reuse", () => {
    const ws = smokeWs();
    assert.equal(fx.judgeSmokeWorkspaces([ws]).workspace.id, ws.id);
  });

  it("a person among the members → refused", () => {
    const r = fx.judgeSmokeWorkspaces([smokeWs({ member_emails: ["sessiontwin-live-smoke@example.com", FOUNDER_EMAIL] })]);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "smoke_workspace_has_people");
    assert.match(r.message, /Nothing was written/);
  });

  it("owned by another address → refused", () => {
    const r = fx.judgeSmokeWorkspaces([smokeWs({ owner_email: FOUNDER_EMAIL, member_emails: [] })]);
    assert.equal(r.reason, "smoke_workspace_owned_by_someone_else");
  });

  it("the founder's seed workspace carrying the marker → refused", () => {
    const r = fx.judgeSmokeWorkspaces([smokeWs({ id: FOUNDER_WS })], { refuseWorkspaceIds: [FOUNDER_WS] });
    assert.equal(r.reason, "smoke_workspace_is_a_real_company");
  });

  it("two marked workspaces → refused, never a guess", () => {
    assert.equal(fx.judgeSmokeWorkspaces([smokeWs(), smokeWs()]).reason, "smoke_workspace_ambiguous");
  });

  it("the marker is the whole name, not a prefix", () => {
    assert.deepEqual(fx.judgeSmokeWorkspaces([smokeWs({ name: "live-smoke fixture (not a company) 2" })]), { ok: true, workspace: null });
  });

  it("the marker identity is a reserved domain no person receives mail at", () => {
    assert.match(fx.SMOKE_OWNER_EMAIL, /@example\.com$/);
    assert.notEqual(fx.SMOKE_RUNNER_NAME, fx.SMOKE_HIRE_NAME, "the standing employee is never a 'Smoke Hire'");
  });
});

describe("ensureSmokeWorkspace creates once, reuses after, refuses without writing", () => {
  it("creates the marked workspace and its machine, repository and standing employee", async () => {
    const rest = memoryRest();
    const t = await fx.ensureSmokeWorkspace({ rest, refuseWorkspaceIds: [FOUNDER_WS] });
    assert.equal(t.ok, true);
    assert.equal(t.created, true);
    const ws = rest.db.workspaces.find((w) => w.id === t.workspace_id);
    assert.equal(ws.name, fx.SMOKE_WORKSPACE_NAME);
    assert.equal(ws.owner_email, fx.SMOKE_OWNER_EMAIL);
    assert.deepEqual(ws.member_emails, [fx.SMOKE_OWNER_EMAIL]);
    assert.ok(rest.writes.every((w) => w.table === "workspaces" || w.row.workspace_id === t.workspace_id),
      "every row it writes is inside the smoke workspace");
    assert.equal(rest.db.agents.find((a) => a.id === t.agent_id).display_name, fx.SMOKE_RUNNER_NAME);
  });

  it("a second run reuses everything and writes nothing", async () => {
    const rest = memoryRest();
    const first = await fx.ensureSmokeWorkspace({ rest });
    const n = rest.writes.length;
    const second = await fx.ensureSmokeWorkspace({ rest });
    assert.equal(second.created, false);
    assert.equal(second.workspace_id, first.workspace_id);
    assert.equal(second.agent_id, first.agent_id);
    assert.equal(rest.writes.length, n);
  });

  it("a marked workspace with a person in it is refused and NOTHING is written", async () => {
    const rest = memoryRest({ workspaces: [smokeWs({ member_emails: [FOUNDER_EMAIL] })] });
    const t = await fx.ensureSmokeWorkspace({ rest });
    assert.equal(t.ok, false);
    assert.equal(t.reason, "smoke_workspace_has_people");
    assert.deepEqual(rest.writes, []);
  });

  it("the founder's workspace is never reused even when it carries the marker", async () => {
    const rest = memoryRest({ workspaces: [smokeWs({ id: FOUNDER_WS })] });
    const t = await fx.ensureSmokeWorkspace({ rest, refuseWorkspaceIds: [FOUNDER_WS] });
    assert.equal(t.ok, false);
    assert.deepEqual(rest.writes, []);
  });
});

describe("verifyNoSmokeHireRemains: the teardown proves it, read-only", () => {
  const H = "11111111-1111-4111-8111-111111111111";
  it("green when the hire is archived and no other smoke hire is on the team", () => {
    const line = fx.verifyNoSmokeHireRemains({ agents: [{ id: H, display_name: "Smoke Hire", status: "archived" }], hiredIds: [H] });
    assert.equal(line.ok, true);
  });
  it("red when the hire is still active", () => {
    const line = fx.verifyNoSmokeHireRemains({ agents: [{ id: H, display_name: "Smoke Hire", status: "active" }], hiredIds: [H] });
    assert.equal(line.ok, false);
    assert.deepEqual(line.detail.still_on_team, [H]);
  });
  it("red when an earlier run's smoke hire is still on the team", () => {
    const line = fx.verifyNoSmokeHireRemains({ agents: [{ id: H, display_name: "Smoke Hire", status: "active" }], hiredIds: [] });
    assert.equal(line.ok, false);
    assert.deepEqual(line.detail.other_smoke_hires_on_team, [H]);
  });
  it("red, and UNVERIFIED, when the read failed", () => {
    const line = fx.verifyNoSmokeHireRemains({ agents: null, hiredIds: [H] });
    assert.equal(line.ok, false);
    assert.match(line.detail.error, /UNVERIFIED/);
  });
  it("'Smokey Test' on the team is not a smoke hire", () => {
    assert.equal(fx.verifyNoSmokeHireRemains({ agents: [{ id: H, display_name: "Smokey Test", status: "active" }] }).ok, true);
  });
});

/* ── live-smoke as a process, against an in-memory plane over HTTP ── */

function fakePlane({ smokeWorkspaces = [] } = {}) {
  const db = {
    workspaces: [
      { id: FOUNDER_WS, name: "SessionTwin", owner_email: FOUNDER_EMAIL, member_emails: [FOUNDER_EMAIL], plan: "founder" },
      ...smokeWorkspaces,
    ],
    environments: [{ id: FOUNDER_ENV, workspace_id: FOUNDER_WS, machine_fingerprint: "seed:x", label: "seed" }],
    repositories: [],
    agents: [{ id: FOUNDER_AGENT, workspace_id: FOUNDER_WS, display_name: "Proof Engineer", status: "active" }],
    missions: [],
    verdicts: [],
  };
  const requests = [];
  const users = [];
  let hiredId = null;
  const filtersOf = (u) => {
    const f = {};
    for (const [k, v] of u.searchParams) if (k !== "select" && v.startsWith("eq.")) f[k] = v.slice(3);
    return f;
  };
  const matches = (row, f) => Object.entries(f).every(([k, v]) => String(row[k]) === v);
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const u = new URL(req.url, "http://x");
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
      requests.push({ method: req.method, url: req.url, body, auth: req.headers.authorization || null });
      const send = (status, data) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };
      const p = u.pathname;
      if (p.startsWith("/rest/v1/rpc/")) return send(500, {});
      if (p.startsWith("/rest/v1/")) {
        const table = p.slice("/rest/v1/".length);
        const rows = (db[table] ||= []);
        const f = filtersOf(u);
        if (req.method === "GET") return send(200, rows.filter((r) => matches(r, f)));
        if (req.method === "POST") {
          const row = { id: randomUUID(), ...body };
          rows.push(row);
          return send(201, [row]);
        }
        if (req.method === "PATCH") {
          const hit = rows.filter((r) => matches(r, f));
          for (const r of hit) Object.assign(r, body);
          return send(200, hit);
        }
        if (req.method === "DELETE") {
          db[table] = rows.filter((r) => !matches(r, f));
          return send(204, {});
        }
      }
      if (p === "/auth/v1/admin/users" && req.method === "POST") {
        const user = { id: randomUUID(), email: body.email };
        users.push(user);
        return send(200, user);
      }
      if (p === "/auth/v1/token") return send(200, { access_token: "owner-session-of-the-smoke-identity" });
      if (p === "/functions/v1/workspace" && body?.action === "hire_agent") {
        hiredId = randomUUID();
        db.agents.push({ id: hiredId, workspace_id: body.workspace_id, display_name: body.display_name, status: "active" });
        return send(200, { ok: true, agent: { id: hiredId } });
      }
      if (p === "/functions/v1/workspace" && body?.action === "create_objective") {
        /* The first check after the hire drops the connection: the run must
         * still retire the hire. */
        return req.socket.destroy();
      }
      if (p === "/functions/v1/workspace" && body?.action === "retire_agent") {
        const row = db.agents.find((a) => a.id === body.agent_id && a.workspace_id === body.workspace_id);
        if (!row) return send(404, { error: "employee not found in this workspace", reason: "agent_not_found" });
        row.status = "archived";
        return send(200, { ok: true, retired: true, agent: { id: row.id } });
      }
      return send(500, {});
    });
  });
  return { server, db, requests, users, get hiredId() { return hiredId; } };
}

function runLiveSmoke(plane) {
  return new Promise((resolve) => {
    plane.server.listen(0, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${plane.server.address().port}`;
      const home = mkdtempSync(join(tmpdir(), "live-smoke-isolation-"));
      mkdirSync(join(home, ".morning"));
      const tokenFile = join(home, ".morning", "seed.token");
      writeFileSync(tokenFile, "stwin_founder_seed_token\n");
      /* The founder's seed, shaped like the real one. Before this lane it was
       * live-smoke's TARGET. */
      writeFileSync(join(home, ".morning", "sessiontwin-supabase-seed.json"), JSON.stringify({
        workspace_id: FOUNDER_WS,
        agent_id: FOUNDER_AGENT,
        environment_id: FOUNDER_ENV,
        repo: "founder/repo",
        owner_email: FOUNDER_EMAIL,
        api_base: `${url}/functions/v1`,
        token_file: tokenFile,
      }));
      execFile(process.execPath, [LIVE_SMOKE], {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          SUPABASE_URL: url,
          SUPABASE_SERVICE_ROLE_KEY: "service-role-of-the-fake-plane",
          SUPABASE_ANON_KEY: "anon-of-the-fake-plane",
          MORNING_CREDENTIAL_STORE: "file",
        },
        timeout: 60_000,
      }, (err, stdout, stderr) => {
        plane.server.close();
        rmSync(home, { recursive: true, force: true });
        resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr });
      });
    });
  });
}

const namesFounderWorkspace = (r) => r.url.includes(FOUNDER_WS) || JSON.stringify(r.body ?? "").includes(FOUNDER_WS);
const isWrite = (r) => r.method !== "GET";

describe("live-smoke, run as a process, never touches the founder's workspace", () => {
  let plane;
  let run;
  before(async () => {
    plane = fakePlane();
    run = await runLiveSmoke(plane);
  });

  it("no request it sends names the founder's workspace", () => {
    assert.deepEqual(plane.requests.filter(namesFounderWorkspace).map((r) => `${r.method} ${r.url}`), []);
  });

  it("it hired into the marked smoke workspace, and only there", () => {
    const hires = plane.requests.filter((r) => r.body?.action === "hire_agent");
    assert.equal(hires.length, 1);
    const ws = plane.db.workspaces.find((w) => w.id === hires[0].body.workspace_id);
    assert.ok(ws, "the hire named a workspace that exists");
    assert.equal(ws.name, "live-smoke fixture (not a company)");
    assert.equal(ws.owner_email, "sessiontwin-live-smoke@example.com");
    assert.equal(plane.db.agents.filter((a) => a.workspace_id === FOUNDER_WS).length, 1, "the founder's team is unchanged");
  });

  it("a check that threw after the hire still retired it, by the returned id", () => {
    const retires = plane.requests.filter((r) => r.body?.action === "retire_agent");
    assert.equal(retires.length, 1);
    assert.equal(retires[0].body.agent_id, plane.hiredId);
    assert.equal(plane.db.agents.find((a) => a.id === plane.hiredId).status, "archived");
  });

  it("the report carries the throw, the retire and the read-back proof, and the run is red", () => {
    assert.equal(run.code, 1, run.stderr);
    const out = JSON.parse(run.stdout);
    const line = (n) => out.results.find((r) => r.name === n);
    assert.equal(line("a_check_threw")?.ok, false);
    assert.equal(line("teardown_retire_smoke_hire")?.ok, true);
    assert.equal(line("teardown_verify_no_smoke_hire_remains")?.ok, true);
  });

  it("the read-back came AFTER the retire", () => {
    const retireAt = plane.requests.findIndex((r) => r.body?.action === "retire_agent");
    const readAt = plane.requests.findLastIndex((r) => r.method === "GET" && r.url.startsWith("/rest/v1/agents?"));
    assert.ok(retireAt >= 0 && readAt > retireAt);
  });
});

describe("live-smoke refuses, before any write, when the marked workspace is not safe", () => {
  it("a marked workspace a person uses: refused, no write, no function call", async () => {
    const plane = fakePlane({
      smokeWorkspaces: [smokeWs({ member_emails: ["sessiontwin-live-smoke@example.com", FOUNDER_EMAIL] })],
    });
    const run = await runLiveSmoke(plane);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /smoke_workspace_has_people/);
    assert.deepEqual(plane.requests.filter(isWrite).map((r) => `${r.method} ${r.url}`), []);
    assert.equal(plane.requests.filter((r) => r.url.startsWith("/functions/")).length, 0);
  });

  it("the founder's own workspace renamed to the marker: refused, no write", async () => {
    const plane = fakePlane();
    const founder = plane.db.workspaces.find((w) => w.id === FOUNDER_WS);
    Object.assign(founder, { name: "live-smoke fixture (not a company)", owner_email: "sessiontwin-live-smoke@example.com", member_emails: [] });
    const run = await runLiveSmoke(plane);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /smoke_workspace_is_a_real_company/);
    assert.deepEqual(plane.requests.filter(isWrite).map((r) => `${r.method} ${r.url}`), []);
  });
});
