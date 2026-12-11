/**
 * THE COMPANY STATE COMPOSES ONE SHAPE, AND SAYS "unknown" WHERE IT DID NOT READ.
 *
 * Company OS stage 3 (docs/loop/COMPANY-OS-PLAN.md): `company_state` answers
 * "how is my company" in one object. Its pure half —
 * `_shared/company-state.ts` — builds that object from bodies the real
 * handlers already returned: the `os` body, the `connection_health` body, the
 * workspace row, and the seat arming. This file executes it under Node.
 *
 * The fixtures are not hand-typed shapes. The `os` body is assembled the way
 * workspace/index.ts assembles it (the `os` branch): `buildOsBriefSnapshot`
 * for team / headcount / data_limits, `judgmentFromApprovals` for Needs You,
 * `missionsForWorkWindow` for the windowed list. The `connection_health` body
 * is `buildSupabaseWorkspaceHealth` wrapped the way that handler wraps it. So
 * a field the composer reads under a wrong name fails here, not on their screen.
 *
 * What this does NOT prove: that the handler reads the right rows, scopes them
 * to one company, or that the Brief and Needs You render identically from it.
 * Those belong to the handler lane and its plane test.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHARED = join(HERE, "..", "functions", "_shared");
const MODULE = join(SHARED, "company-state.ts");
const load = (name) => import(pathToFileURL(join(SHARED, name)).href);

const NOW = Date.parse("2026-10-12T12:00:00.000Z");
const ago = (s) => new Date(NOW - s * 1000).toISOString();

/* ── the seeded company ─────────────────────────────────────────────────── */

const WS_FREE = Object.freeze({
  id: "ws-a",
  name: "Acme",
  plan: "free",
  owner_email: "founder@a.test",
  member_emails: ["founder@a.test", "mate@a.test"],
  runs_used: 1,
  runs_limit: 3,
  runs_month_key: "2026-10",
  cli_token_hash: "digest",
  last_tick_at: ago(60),
});
const WS_FOUNDER = Object.freeze({ ...WS_FREE, plan: "founder", runs_limit: null, runs_used: 7 });
const WS_PRO = Object.freeze({ ...WS_FREE, plan: "pro" });

function seed() {
  return {
    objectives: [
      { id: "o1", title: "Ship the door", status: "active", created_at: ago(86400 * 2), updated_at: ago(3600 * 5) },
      { id: "o2", title: "Old goal", status: "achieved", created_at: ago(86400 * 3), updated_at: ago(86400 * 2) },
    ],
    agents: [
      { id: "a1", display_name: "Rina", status: "active", hire_phase: "ready", created_at: ago(86400 * 4), updated_at: ago(86400 * 4) },
      { id: "a2", display_name: "Dan", status: "active", hire_phase: "ready", created_at: ago(86400 * 4), updated_at: ago(7200) },
      { id: "a3", display_name: "Noa", status: "active", hire_phase: "failed", created_at: ago(86400 * 3), updated_at: ago(86400 * 3) },
      { id: "a4", display_name: "Gil", status: "active", hire_phase: "ready", created_at: ago(86400 * 3), updated_at: ago(86400 * 3) },
    ],
    missions: [
      { id: "m1", agent_id: "a1", status: "running", goal: "build", created_at: ago(3600), updated_at: ago(600) },
      { id: "m2", agent_id: "a2", status: "awaiting_approval", goal: "deploy?", created_at: ago(7200), updated_at: ago(5400) },
      { id: "m3", agent_id: "a4", status: "completed", goal: "done", created_at: ago(86400), updated_at: ago(80000) },
    ],
    approvals: [
      { id: "ap1", kind: "judgment", answered: false, question: "Deploy?", mission_id: "m2", objective_id: null, created_at: ago(5000) },
      { id: "ap2", kind: "operational", answered: false, question: "ls?", mission_id: "m1", created_at: ago(400) },
    ],
    environments: [
      { id: "e1", label: "mac", last_seen_at: ago(30), tools: {}, machine_fingerprint: "mac:acme/door", hosting: "local" },
      { id: "e2", label: "old", last_seen_at: ago(600), tools: {}, machine_fingerprint: "old:acme/door", hosting: "local" },
    ],
  };
}

const TERMINAL = ["completed", "achieved", "failed", "cancelled"];

/**
 * The `os` body, assembled as workspace/index.ts assembles it. `fail` names
 * reads that errored: the handler then OMITS that key (never []), and so does
 * this. `window` is `{hours, since}` as parseWindowHours returns it.
 */
async function osBody(ws, rows, { fail = [], window = { hours: null, since: null }, openTruncated = false } = {}) {
  const { buildOsBriefSnapshot, OS_BRIEF_CAPS, missionsForWorkWindow } = await load("os-brief-edge.ts");
  const { judgmentFromApprovals } = await load("judgment.ts");
  const failed = (k) => fail.includes(k);
  const openApprovals = rows.approvals.filter((a) => a.answered !== true && ["payment", "judgment"].includes(a.kind));
  const missions = failed("missions") ? null : missionsForWorkWindow(rows.missions, window.since, openApprovals);
  const liveObjectives = failed("objectives") ? null : rows.objectives.filter((o) => !TERMINAL.includes(o.status)).length;
  const management = { state: "live", last_tick_at: ws.last_tick_at, age_ms: 60000, live_objectives: liveObjectives, stale_after_ms: 1_800_000 };
  const judgment = failed("approvals")
    ? { omitted: true, reason: "approvals_query_failed" }
    : (() => {
      const base = judgmentFromApprovals(openApprovals, rows.missions, new Set());
      return { ...base, ...(openTruncated ? { truncated: true } : {}), items: base.items };
    })();
  const snapRows = {
    caps: { ...OS_BRIEF_CAPS },
    probes: failed("missions") ? undefined : { missions: rows.missions.length },
    windows: failed("missions") ? undefined : {
      missions: { hours: window.hours, since: window.since, dropped: rows.missions.length - missions.length, exact: true },
    },
  };
  if (!failed("missions")) snapRows.missions = missions;
  if (!failed("agents")) {
    snapRows.agents = rows.agents;
    snapRows.probes = { ...(snapRows.probes || {}), agents: rows.agents.length };
  }
  if (!failed("objectives")) snapRows.objectives = rows.objectives;
  if (!failed("environments")) snapRows.environments = rows.environments;
  if (!failed("approvals")) snapRows.approvals = rows.approvals;
  const snap = buildOsBriefSnapshot(snapRows);
  const win = { hours: window.hours, since: window.since, applied: window.since != null };
  /* JSON round trip: the composer receives a wire body, where undefined keys are gone. */
  return JSON.parse(JSON.stringify({
    ok: true,
    workspace_id: ws.id,
    plan: ws.plan,
    management,
    ...(!failed("agents") ? { team: snap.team, hired: snap.hired, agents: rows.agents } : {}),
    headcount: snap.headcount,
    headcount_source: snap.headcount_source,
    ...(!failed("missions") ? { missions } : {}),
    window: win,
    ...(!failed("objectives") ? { objectives: rows.objectives } : {}),
    judgment,
    judgment_source: failed("approvals") ? "approvals_query_failed" : "approvals",
    ...(!failed("environments") ? { environments: rows.environments } : {}),
    data_limits: snap.data_limits || null,
    platform: "supabase",
  }));
}

/** The `connection_health` body, wrapped as that handler wraps it. */
async function healthBody(ws, envs) {
  const { buildSupabaseWorkspaceHealth, machineToolsFromEnvironments } = await load("connection-health-edge.ts");
  const workspace = buildSupabaseWorkspaceHealth(ws, envs, 1, NOW, { includePrefix: true, missions: [], missionsTruncated: false, hostedWorkerLinked: false });
  return JSON.parse(JSON.stringify({
    ok: true,
    platform: "supabase",
    workspace,
    machine_tools: machineToolsFromEnvironments(envs),
    github: { status: "not_configured", note: "OAuth deferred — use register_repo" },
    cli: { status: workspace.cli_linked ? "linked" : "missing", environments: envs.length, repositories: 1 },
    deferred: ["github", "gmail", "stripe"],
  }));
}

async function arming(env = {}) {
  const { employeeSeatArming, readStripeEnv } = await load("stripe-checkout.ts");
  return employeeSeatArming(readStripeEnv((k) => env[k]));
}
const ARMED_ENV = { STRIPE_PRICE_ID: "price_company1234", STRIPE_EMPLOYEE_PRICE_ID: "price_seat12345", SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES: "1" };

async function compose(over = {}, mod = null) {
  const m = mod || (await import(pathToFileURL(MODULE).href));
  const ws = over.workspace || WS_FREE;
  const rows = over.rows || seed();
  return m.composeCompanyState({
    workspace: ws,
    os: over.os || (await osBody(ws, rows, over.osOpts)),
    health: "health" in over ? over.health : await healthBody(ws, rows.environments),
    nowMs: NOW,
    since: over.since ?? null,
    seatArming: "seatArming" in over ? over.seatArming : await arming(),
  });
}

/** The honesty rule the planted defect below must trip. */
function assertHeartbeatHonest(company) {
  assert.equal(company.machines.last_heartbeat_at, "unknown", "a heartbeat nobody sent is unknown, never an age or a 0");
  assert.equal(company.machines.last_heartbeat_age_s, "unknown");
}

/** Every leaf, with its path, so a 0 can be named where it sits. */
function leaves(v, path = "", out = []) {
  if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) leaves(x, path ? `${path}.${k}` : k, out);
  } else out.push([path, v]);
  return out;
}

/* ── the tests ──────────────────────────────────────────────────────────── */

describe("the module and its constants", () => {
  it("exists, with the schema name and the unknown word", async () => {
    assert.ok(existsSync(MODULE), "_shared/company-state.ts is missing");
    const m = await import(pathToFileURL(MODULE).href);
    assert.equal(m.COMPANY_STATE_SCHEMA, "company_state.v1");
    assert.equal(m.COMPANY_STATE_UNKNOWN, "unknown");
    const c = await compose();
    assert.equal(c.schema, "company_state.v1");
    assert.equal(c.workspace_id, "ws-a");
    assert.equal(c.read_at, new Date(NOW).toISOString());
  });
});

describe("the cursor is parsed, and garbage is refused", () => {
  it("absent or null is a first read", async () => {
    const { parseCompanyStateCursor } = await import(pathToFileURL(MODULE).href);
    assert.deepEqual(parseCompanyStateCursor(undefined), { ok: true, since: null });
    assert.deepEqual(parseCompanyStateCursor(null), { ok: true, since: null });
  });

  it("a readable date string is accepted and normalised to ISO", async () => {
    const { parseCompanyStateCursor } = await import(pathToFileURL(MODULE).href);
    assert.deepEqual(parseCompanyStateCursor("2026-10-12T11:00:00.000Z"), { ok: true, since: "2026-10-12T11:00:00.000Z" });
    assert.deepEqual(parseCompanyStateCursor("2026-10-12T14:00:00+03:00"), { ok: true, since: "2026-10-12T11:00:00.000Z" });
  });

  for (const [label, v] of [
    ["a number (Date.parse(String(1)) is a real date)", 1],
    ["epoch milliseconds", NOW],
    ["true", true],
    ["false", false],
    ["an object", { since: "2026-10-12T11:00:00.000Z" }],
    ["an array", ["2026-10-12T11:00:00.000Z"]],
    ["an empty string", ""],
    ["garbage", "yesterday-ish"],
    ["an injection-shaped string", "2026-10-12' or 1=1 --"],
  ]) {
    it(`refuses ${label}`, async () => {
      const { parseCompanyStateCursor } = await import(pathToFileURL(MODULE).href);
      const r = parseCompanyStateCursor(v);
      assert.equal(r.ok, false);
      assert.equal(r.reason, "company_state_cursor_invalid");
      assert.equal(typeof r.error, "string");
      assert.ok(!("since" in r), "a refused cursor carries no since");
    });
  }

  it("the composer refuses a since that did not come through the parser", async () => {
    await assert.rejects(() => compose({ since: "not a date" }), RangeError);
  });
});

describe("objectives", () => {
  it("copies os.objectives, takes live from management and truncated from data_limits", async () => {
    const rows = seed();
    const os = await osBody(WS_FREE, rows);
    const c = await compose({ os });
    assert.deepEqual(c.objectives.items, os.objectives);
    assert.equal(c.objectives.count, 2);
    assert.equal(c.objectives.live, os.management.live_objectives);
    assert.equal(c.objectives.live, 1);
    assert.equal(c.objectives.truncated, false);
  });

  it("a cut objectives read says truncated", async () => {
    const os = await osBody(WS_FREE, seed());
    os.data_limits.objectives_truncated = true;
    const c = await compose({ os });
    assert.equal(c.objectives.truncated, true);
  });

  it("an unread objectives table is unknown with its reason, never an empty list", async () => {
    const c = await compose({ osOpts: { fail: ["objectives"] } });
    assert.deepEqual(c.objectives, { state: "unknown", reason: "objectives_read_failed" });
  });

  it("a live count nobody took is unknown, not 0", async () => {
    const os = await osBody(WS_FREE, seed());
    os.management.live_objectives = null;
    const c = await compose({ os });
    assert.equal(c.objectives.live, "unknown");
  });
});

describe("people", () => {
  it("names the owner and the members from the workspace row", async () => {
    const c = await compose();
    assert.equal(c.people.owner_email, "founder@a.test");
    assert.deepEqual(c.people.members, ["founder@a.test", "mate@a.test"]);
  });

  it("an unreadable member list is unknown", async () => {
    const c = await compose({ workspace: { ...WS_FREE, member_emails: null, owner_email: null } });
    assert.equal(c.people.members, "unknown");
    assert.equal(c.people.owner_email, "unknown");
  });

  it("copies every team card and derives working / waiting_on_you / not_hired / idle", async () => {
    const os = await osBody(WS_FREE, seed());
    const c = await compose({ os });
    assert.equal(c.people.employees.length, os.team.length);
    for (const [i, card] of os.team.entries()) {
      const { state, ...copied } = c.people.employees[i];
      assert.deepEqual(copied, card, `card ${card.id} is copied field for field`);
    }
    const by = Object.fromEntries(c.people.employees.map((e) => [e.id, e.state]));
    assert.deepEqual(by, { a1: "working", a2: "waiting_on_you", a3: "not_hired", a4: "idle" });
  });

  it("claimed and verifying are working too", async () => {
    for (const status of ["claimed", "verifying"]) {
      const rows = seed();
      rows.missions[2].status = status;
      const c = await compose({ rows });
      assert.equal(c.people.employees.find((e) => e.id === "a4").state, "working", status);
    }
  });

  it("headcount and its source come from os", async () => {
    const os = await osBody(WS_FREE, seed());
    const c = await compose({ os });
    assert.equal(c.people.headcount, os.headcount);
    assert.equal(c.people.headcount, 3);
    assert.equal(c.people.headcount_source, "hiredEmployees");
  });

  it("an unread team is unknown, and so is the headcount — never 0", async () => {
    const c = await compose({ osOpts: { fail: ["agents"] } });
    assert.deepEqual(c.people.employees, { state: "unknown", reason: "agents_read_failed" });
    assert.equal(c.people.headcount, "unknown");
    assert.equal(c.people.headcount_source, "unknown");
  });

  it("with the missions unread, no employee's state is known", async () => {
    const c = await compose({ osOpts: { fail: ["missions"] } });
    assert.ok(c.people.employees.length > 0);
    for (const e of c.people.employees) assert.equal(e.state, "unknown", e.id);
  });

  it("with Needs You unread, an employee whose mission is not running cannot be called idle", async () => {
    const c = await compose({ osOpts: { fail: ["approvals"] } });
    const by = Object.fromEntries(c.people.employees.map((e) => [e.id, e.state]));
    assert.equal(by.a1, "working");
    assert.equal(by.a2, "unknown");
    assert.equal(by.a4, "unknown");
    assert.equal(by.a3, "not_hired");
  });
});

describe("needs_you", () => {
  it("is os.judgment.items verbatim, counted", async () => {
    const os = await osBody(WS_FREE, seed());
    const c = await compose({ os });
    assert.deepEqual(c.needs_you.items, os.judgment.items);
    assert.equal(c.needs_you.count, 1);
    assert.equal(c.needs_you.items[0].approval_id, "ap1");
    assert.equal(c.needs_you.at_least, false);
  });

  it("a cut open-approvals read makes the count a floor", async () => {
    const c = await compose({ osOpts: { openTruncated: true } });
    assert.equal(c.needs_you.at_least, true);
  });

  it("an omitted judgment is unknown with the handler's own reason", async () => {
    const c = await compose({ osOpts: { fail: ["approvals"] } });
    assert.deepEqual(c.needs_you, { state: "unknown", reason: "approvals_query_failed" });
  });

  it("a body with no judgment, or no items, is unknown — never count 0", async () => {
    const os = await osBody(WS_FREE, seed());
    delete os.judgment;
    assert.deepEqual((await compose({ os })).needs_you, { state: "unknown", reason: "judgment_absent" });
    const os2 = await osBody(WS_FREE, seed());
    delete os2.judgment.items;
    assert.deepEqual((await compose({ os: os2 })).needs_you, { state: "unknown", reason: "judgment_unreadable" });
  });
});

describe("money", () => {
  it("free plan: runs deep-equals billing's usage, runs_left is a number", async () => {
    const { runsAllowance } = await load("plan-limits.ts");
    const c = await compose({ workspace: WS_FREE });
    assert.deepEqual(c.money.runs, { ...runsAllowance(WS_FREE, new Date(NOW)), verification_consulted: false });
    assert.equal(c.money.runs_left, 2);
    assert.equal(c.money.plan, "free");
  });

  it("founder plan: runs_left is 'unlimited', never a large number or null", async () => {
    const { runsAllowance } = await load("plan-limits.ts");
    const c = await compose({ workspace: WS_FOUNDER });
    assert.deepEqual(c.money.runs, { ...runsAllowance(WS_FOUNDER, new Date(NOW)), verification_consulted: false });
    assert.equal(c.money.runs_left, "unlimited");
  });

  it("a stale month key resets the period, as billing does", async () => {
    const ws = { ...WS_FREE, runs_used: 3, runs_month_key: "2026-09" };
    const c = await compose({ workspace: ws });
    assert.equal(c.money.runs_left, 3);
  });

  it("unarmed, or armed on a plan that is not seat-billed: no per-employee billing", async () => {
    assert.deepEqual((await compose({ workspace: WS_PRO })).money.seats, { per_employee_billing: false });
    const armed = await arming(ARMED_ENV);
    assert.equal(armed.armed, true);
    assert.deepEqual((await compose({ workspace: WS_FREE, seatArming: armed })).money.seats, { per_employee_billing: false });
  });

  it("armed on pro: included from arming, active from the live roster, seats beyond, Stripe never called", async () => {
    const { liveEmployeeCount } = await load("employee-seats.ts");
    const rows = seed();
    const os = await osBody(WS_PRO, rows);
    const c = await compose({ workspace: WS_PRO, os, seatArming: await arming(ARMED_ENV) });
    assert.equal(c.money.seats.per_employee_billing, true);
    assert.equal(c.money.seats.included, 1);
    assert.equal(c.money.seats.active, liveEmployeeCount(os.agents));
    assert.equal(c.money.seats.active, 3);
    assert.equal(c.money.seats.seats, 2);
    assert.equal(c.money.seats.billed_quantity, "unknown");
    assert.equal(c.money.seats.billed_quantity_absent_because, "company_state_does_not_call_stripe");
  });

  it("armed with the roster unread or cut: active and seats are unknown", async () => {
    const seatArming = await arming(ARMED_ENV);
    const c1 = await compose({ workspace: WS_PRO, osOpts: { fail: ["agents"] }, seatArming });
    assert.equal(c1.money.seats.active, "unknown");
    assert.equal(c1.money.seats.seats, "unknown");
    const os = await osBody(WS_PRO, seed());
    os.data_limits.agents_truncated = true;
    const c2 = await compose({ workspace: WS_PRO, os, seatArming });
    assert.equal(c2.money.seats.active, "unknown");
    assert.equal(c2.money.seats.seats, "unknown");
  });

  it("an arming nobody read is unknown, not 'unarmed'", async () => {
    const c = await compose({ workspace: WS_PRO, seatArming: null });
    assert.deepEqual(c.money.seats, { state: "unknown", reason: "seat_arming_not_read" });
  });
});

describe("machines", () => {
  it("carries connection_health verbatim, cli_linked from it, and online by ENV_ONLINE_MS", async () => {
    const { ENV_ONLINE_MS } = await load("connection-health-edge.ts");
    const rows = seed();
    const health = await healthBody(WS_FREE, rows.environments);
    const c = await compose({ rows, health });
    assert.deepEqual(c.machines.connection_health, health);
    assert.equal(c.machines.cli_linked, health.workspace.cli_linked);
    assert.equal(c.machines.cli_linked, true);
    const on = Object.fromEntries(c.machines.environments.map((e) => [e.id, e.online]));
    assert.deepEqual(on, { e1: 30_000 <= ENV_ONLINE_MS, e2: 600_000 <= ENV_ONLINE_MS });
    assert.deepEqual(on, { e1: true, e2: false });
  });

  it("the heartbeat is worker_pulse's derivation over the same rows", async () => {
    const { workerPulse } = await load("worker-pulse.ts");
    const rows = seed();
    const os = await osBody(WS_FREE, rows);
    const c = await compose({ rows, os });
    const p = workerPulse({ environments: os.environments, serviceTokens: [], cliLinked: true, nowMs: NOW });
    assert.equal(c.machines.last_heartbeat_at, p.last_heartbeat_at);
    assert.equal(c.machines.last_heartbeat_at, ago(30));
    assert.equal(c.machines.last_heartbeat_age_s, 30);
    assert.equal(c.machines.last_heartbeat_absent_because, null);
  });

  it("nothing reported: the heartbeat is unknown with worker_pulse's reason, never an age of 0", async () => {
    const rows = { ...seed(), environments: [] };
    const c = await compose({ rows });
    assertHeartbeatHonest(c);
    assert.equal(c.machines.last_heartbeat_absent_because, "no_linked_machine_has_reported");
    assert.deepEqual(c.machines.environments, []);
  });

  it("a machine that never reported is online 'unknown', as connection_health calls it", async () => {
    const rows = { ...seed(), environments: [{ id: "e9", label: "new", last_seen_at: null, tools: {}, machine_fingerprint: "n:a/b" }] };
    const c = await compose({ rows });
    assert.equal(c.machines.environments[0].online, "unknown");
    assertHeartbeatHonest(c);
  });

  it("an unread environments table: environments and the heartbeat are unknown", async () => {
    const c = await compose({ osOpts: { fail: ["environments"] } });
    assert.deepEqual(c.machines.environments, { state: "unknown", reason: "environments_read_failed" });
    assertHeartbeatHonest(c);
    assert.equal(c.machines.last_heartbeat_absent_because, "environments_read_failed");
  });

  it("an unreadable connection_health — null, an error body — is unknown", async () => {
    const want = { state: "unknown", reason: "connection_health_unreadable" };
    assert.deepEqual((await compose({ health: null })).machines, want);
    const errBody = { error: "connection health could not be read", reason: "connection_health_unreadable" };
    assert.deepEqual((await compose({ health: errBody })).machines, want);
  });

  it("a health body with no workspace leaves cli_linked unknown", async () => {
    const c = await compose({ health: { ok: true, platform: "supabase" } });
    assert.equal(c.machines.cli_linked, "unknown");
  });
});

describe("no count or heartbeat is ever 0 when its source was absent", () => {
  it("an os body with every read failed and no health composes no 0 outside the workspace's own meter", async () => {
    const os = await osBody(WS_PRO, seed(), { fail: ["objectives", "missions", "agents", "approvals", "environments"] });
    const c = await compose({ workspace: WS_PRO, os, health: null, seatArming: await arming(ARMED_ENV) });
    const zeros = leaves(c).filter(([p, v]) => v === 0 && !p.startsWith("money.runs."));
    assert.deepEqual(zeros, [], `zeros where nothing was read: ${JSON.stringify(zeros)}`);
    assert.equal(c.objectives.state, "unknown");
    assert.equal(c.people.headcount, "unknown");
    assert.equal(c.needs_you.state, "unknown");
    assert.equal(c.money.seats.active, "unknown");
    assert.equal(c.machines.state, "unknown");
  });

  it("and the same with health readable but no environments read", async () => {
    const os = await osBody(WS_PRO, seed(), { fail: ["objectives", "missions", "agents", "approvals", "environments"] });
    const c = await compose({ workspace: WS_PRO, os, seatArming: await arming(ARMED_ENV) });
    const zeros = leaves(c)
      .filter(([p, v]) => v === 0 && !p.startsWith("money.runs.") && !p.startsWith("machines.connection_health."));
    assert.deepEqual(zeros, [], `zeros where nothing was read: ${JSON.stringify(zeros)}`);
    assertHeartbeatHonest(c);
  });
});

describe("the cursor", () => {
  it("is the newest timestamp over objectives, missions, Needs You items, agents and environments", async () => {
    const c = await compose();
    /* e1's last_seen_at (30 s ago) is the newest seeded timestamp. */
    assert.equal(c.cursor, ago(30));
    const rows = seed();
    rows.environments = [];
    assert.equal((await compose({ rows })).cursor, ago(600), "m1.updated_at is newest without machines");
  });

  it("a dated Needs You item moves the cursor", async () => {
    const os = await osBody(WS_FREE, seed());
    os.judgment.items[0].created_at = ago(5);
    assert.equal((await compose({ os })).cursor, ago(5));
  });

  it("is null when nothing carries a timestamp", async () => {
    const empty = { objectives: [], agents: [], missions: [], approvals: [], environments: [] };
    assert.equal((await compose({ rows: empty })).cursor, null);
  });
});

describe("changes", () => {
  it("with no previous read, it is unknown — not 'nothing changed'", async () => {
    const c = await compose();
    assert.deepEqual(c.changes, { since: null, state: "unknown", reason: "no_previous_read" });
  });

  it("since equal to the cursor: every list is empty", async () => {
    const first = await compose();
    const c = await compose({ since: first.cursor });
    for (const k of ["objectives", "missions", "needs_you", "employees", "machines"]) {
      assert.deepEqual(c.changes[k].changed, [], k);
    }
    assert.equal(c.changes.since, first.cursor);
  });

  it("one bumped row is picked up, and only it", async () => {
    const first = await compose();
    const rows = seed();
    rows.missions[2].updated_at = new Date(Date.parse(first.cursor) + 1000).toISOString();
    const c = await compose({ rows, since: first.cursor });
    assert.deepEqual(c.changes.missions.changed, ["m3"]);
    for (const k of ["objectives", "needs_you", "employees", "machines"]) assert.deepEqual(c.changes[k].changed, [], k);
  });

  it("strictly greater: a row stamped exactly at since is not a change", async () => {
    const rows = seed();
    const c = await compose({ rows, since: rows.missions[0].updated_at });
    assert.ok(!c.changes.missions.changed.includes("m1"));
    assert.deepEqual(c.changes.machines.changed, ["e1"]);
  });

  it("the live Needs You shape carries no created_at: those items are undated and the answer is inexact", async () => {
    const first = await compose();
    const c = await compose({ since: first.cursor });
    assert.deepEqual(c.changes.needs_you.undated, ["approval:ap1"]);
    assert.equal(c.changes.exact, false);
  });

  it("exact when every list is read, dated, uncut, and the window covers since", async () => {
    const rows = seed();
    rows.approvals = [];
    const first = await compose({ rows });
    const c = await compose({ rows, since: first.cursor });
    assert.equal(c.changes.exact, true);
  });

  it("any *_truncated in data_limits makes it inexact", async () => {
    const rows = seed();
    rows.approvals = [];
    const os = await osBody(WS_FREE, rows);
    os.data_limits.environments_truncated = true;
    const c = await compose({ rows, os, since: ago(60) });
    assert.equal(c.changes.exact, false);
  });

  it("a window that starts after since makes it inexact", async () => {
    const rows = seed();
    rows.approvals = [];
    const since = ago(86400 * 5);
    const c = await compose({ rows, since, osOpts: { window: { hours: 24, since: ago(86400) } } });
    assert.equal(c.changes.exact, false);
    const c2 = await compose({ rows, since: ago(3600), osOpts: { window: { hours: 24, since: ago(86400) } } });
    assert.equal(c2.changes.exact, true);
  });

  it("an unread list is unknown with its reason, and the answer is inexact", async () => {
    const c = await compose({ since: ago(60), osOpts: { fail: ["missions", "environments", "objectives", "agents", "approvals"] } });
    assert.deepEqual(c.changes.missions, { state: "unknown", reason: "missions_read_failed" });
    assert.deepEqual(c.changes.machines, { state: "unknown", reason: "environments_read_failed" });
    assert.deepEqual(c.changes.objectives, { state: "unknown", reason: "objectives_read_failed" });
    assert.deepEqual(c.changes.employees, { state: "unknown", reason: "agents_read_failed" });
    assert.deepEqual(c.changes.needs_you, { state: "unknown", reason: "judgment_unreadable" });
    assert.equal(c.changes.exact, false);
  });
});

describe("planted defect: a composer that defaults a missing heartbeat to 0", () => {
  it("the unknown check fails on the mutant and passes on the real module", async () => {
    const src = readFileSync(MODULE, "utf8");
    const anchor = "last_heartbeat_at: pulse?.last_heartbeat_at ?? COMPANY_STATE_UNKNOWN,";
    assert.equal(src.split(anchor).length - 1, 1, "HARNESS: the heartbeat default line moved — the planted defect would not apply");
    const mutant = src
      .replace(anchor, "last_heartbeat_at: pulse?.last_heartbeat_at ?? 0,")
      .replace(/from "\.\/([\w.-]+\.ts)"/g, (_, f) => `from ${JSON.stringify(pathToFileURL(join(SHARED, f)).href)}`);
    assert.notEqual(mutant, src);
    const dir = mkdtempSync(join(tmpdir(), "company-state-mutant-"));
    try {
      const file = join(dir, "company-state-mutant.ts");
      writeFileSync(file, mutant);
      const mod = await import(pathToFileURL(file).href);
      const rows = { ...seed(), environments: [] };
      const bad = await compose({ rows }, mod);
      assert.equal(bad.machines.last_heartbeat_at, 0, "HARNESS: the mutant did not plant the 0");
      assert.throws(() => assertHeartbeatHonest(bad), assert.AssertionError);
      assertHeartbeatHonest(await compose({ rows }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
