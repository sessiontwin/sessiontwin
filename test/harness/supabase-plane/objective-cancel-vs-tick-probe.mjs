/**
 * cancel_objective racing an `advance` tick, driven through the REAL
 * workspace/index.ts with Deno.serve intercepted (the same shape as
 * lifetime-cap-probe.mjs). Consumed by
 * supabase/test/a-cancelled-objective-stays-cancelled.test.mjs.
 *
 * The interleavings are deterministic. Each one runs a complete
 * cancel_objective request at one await inside the tick — a legal schedule of
 * two concurrent HTTP requests, because the tick yields at every await and
 * nothing serialises the two:
 *
 *   before_reserve  cancel runs inside the tick's first `reserve_mission_run`,
 *                   after the tick read the objective as open and before it
 *                   inserts the mission.
 *   after_insert    cancel runs right after the tick's mission insert
 *                   resolves, before the tick touches the objective again.
 *                   Cancel's own "missions still running" read then SEES the
 *                   new mission.
 *   executing       as before_reserve, but the objective was already
 *                   `executing` when the tick read it — no status flip is
 *                   attempted, so only the orphan mission shows the race.
 *
 * Each schedule has a control with no cancel, which proves the tick really
 * enqueues for that objective: without it, "no mission" would pass on a tick
 * that never reached the enqueue at all.
 */
import {
  resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, dump, createClient,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...a) => { throw new Error(`unexpected fetch ${a[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=objective-cancel-vs-tick");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
};

const sr = createClient();
const realRpc = sr.rpc;
const realFrom = sr.from;

function fixture(status) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", runs_used: 0 });
  seedRepository(ws.id, "acme/billing");
  const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
  const obj = seedObjective(ws.id, {
    statement: "Ship the billing health check", status, owner_agent_id: agent.id,
    done_when: "npm_test",
  });
  return { ws, obj };
}

function readBack(ws, obj) {
  const o = dump("objectives").find((r) => r.id === obj.id);
  const missions = dump("missions").filter((m) => m.objective_id === obj.id);
  return {
    objective_status: o?.status ?? null,
    objective_outcome_summary: o?.outcome_summary ?? null,
    missions: missions.map((m) => ({ id: m.id, status: m.status, lease_holder: m.lease_holder ?? null, summary: m.summary ?? null })),
    running_missions: missions.filter((m) => m.status === "running").length,
    outcomes: dump("mission_outcomes").filter((r) => missions.some((m) => m.id === r.mission_id))
      .map((r) => ({ mission_id: r.mission_id, verdict: r.verdict })),
    runs_used: dump("workspaces").find((w) => w.id === ws.id)?.runs_used ?? null,
  };
}

async function control(status) {
  const { ws, obj } = fixture(status);
  const tick = await call({ action: "advance", workspace_id: ws.id });
  return {
    tick_status: tick.status,
    advanced: (tick.body.advanced || []).filter((a) => a.objective_id === obj.id).length,
    ...readBack(ws, obj),
  };
}

async function race(status, where) {
  const { ws, obj } = fixture(status);
  let cancel = null;
  let racing = false;
  const runCancel = async () => {
    if (cancel || racing) return;
    racing = true;
    cancel = await call({ action: "cancel_objective", workspace_id: ws.id, objective_id: obj.id });
  };
  if (where === "before_reserve") {
    sr.rpc = async (name, params) => {
      if (name === "reserve_mission_run") await runCancel();
      return realRpc(name, params);
    };
  } else if (where === "after_insert") {
    sr.from = (table) => {
      const b = realFrom(table);
      if (table !== "missions") return b;
      const realInsert = b.insert;
      b.insert = (row) => {
        realInsert(row);
        const realMaybeSingle = b.maybeSingle;
        b.maybeSingle = async () => {
          const r = await realMaybeSingle();
          await runCancel();
          return r;
        };
        return b;
      };
      return b;
    };
  }
  let tick;
  try {
    tick = await call({ action: "advance", workspace_id: ws.id });
  } finally {
    sr.rpc = realRpc;
    sr.from = realFrom;
  }
  const after = readBack(ws, obj);
  const tick2 = await call({ action: "advance", workspace_id: ws.id });
  const missionsAfterTick2 = dump("missions").filter((m) => m.objective_id === obj.id).length;
  return {
    cancel_status: cancel?.status ?? null,
    cancel_ok: cancel?.body?.ok ?? null,
    cancel_note: cancel?.body?.note ?? null,
    cancel_missions_still_running: cancel?.body?.missions_still_running ?? null,
    tick_status: tick.status,
    tick_advanced: (tick.body.advanced || []).filter((a) => a.objective_id === obj.id).length,
    tick_skipped: (tick.body.skipped || []).filter((s) => s.objective_id === obj.id),
    tick_blocked: (tick.body.blocked || []).filter((s) => s.objective_id === obj.id),
    ...after,
    tick2_status: tick2.status,
    tick2_mentions_objective: JSON.stringify(tick2.body).includes(obj.id),
    missions_after_tick2: missionsAfterTick2,
  };
}

const results = {
  control_open: await control("open"),
  race_open_before_reserve: await race("open", "before_reserve"),
  race_open_after_insert: await race("open", "after_insert"),
  control_executing: await control("executing"),
  race_executing_before_reserve: await race("executing", "before_reserve"),
};

console.log(JSON.stringify(results));
