/**
 * RETIRED EMPLOYEES DO NOT CROWD A LIVE ONE OUT OF `advance`.
 *
 * `advance` routed work from one unfiltered, unordered `.limit(80)` over every
 * `agents` row, archived included. With 80 retired rows (live-smoke hires and
 * retires one per run) ahead of one live employee, an objective the user OWNS came
 * back blocked "staffed employee — Hire an Engineering Claude employee or set
 * owner_agent_id", and no mission was started (audit F6). The OS brief had
 * already been fixed for exactly this class; the tick that delegates work had
 * not.
 *
 * Drives the real `workspace/index.ts` with `Deno.serve` intercepted, one
 * `advance` per scenario. Prints one JSON object and exits 0; a throw is a
 * harness failure, which the calling test reads as NOT_MEASURED.
 *
 *   deno run -A test/harness/supabase-plane/advance-live-roster-probe.mjs
 */
import {
  createClient, resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, dump,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`advance-live-roster-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=advance-live-roster-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

/* One arm makes a by-id `agents` read fail, the way PostgREST answers when
 * the database refuses: data null, error set. Every other read is untouched. */
const sr = createClient();
const realFrom = sr.from;
let ownerByIdUnreadable = false;
sr.from = (name) => {
  const b = realFrom(name);
  if (!ownerByIdUnreadable || name !== "agents") return b;
  const realEq = b.eq;
  let byId = false;
  b.eq = (col, val) => { if (col === "id") byId = true; realEq(col, val); return b; };
  const realMaybeSingle = b.maybeSingle;
  b.maybeSingle = async () => (byId
    ? { data: null, error: { code: "XX000", message: "probe: agents by id is unreadable" } }
    : realMaybeSingle());
  return b;
};

const OWNER = "founder@example.com";
const MIN = 60_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

async function call(body) {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
}

/** `retired` archived rows and `otherLive` live rows, all older than Ada. */
async function scenario({ retired, otherLive = 0, owned, ownerUnreadable = false }) {
  resetSupabaseFake();
  ownerByIdUnreadable = ownerUnreadable;
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", runs_used: 0 });
  seedRepository(ws.id, "acme/billing");
  let n = 0;
  for (let i = 0; i < retired; i++) {
    seedAgent(ws.id, {
      display_name: `Smoke Hire ${i}`, status: "archived", hire_phase: "retired",
      executor_uri: "cli://claude-code", repo: "acme/billing", created_at: ago((2000 - n++) * MIN),
    });
  }
  for (let i = 0; i < otherLive; i++) {
    seedAgent(ws.id, {
      display_name: `Designer ${i}`, status: "active", hire_phase: "ready", department_id: "design",
      executor_uri: "cli://claude-code", repo: "acme/billing", created_at: ago((2000 - n++) * MIN),
    });
  }
  const ada = seedAgent(ws.id, {
    display_name: "Ada", status: "active", hire_phase: "ready", department_id: "engineering",
    executor_uri: "cli://claude-code", repo: "acme/billing", created_at: ago(1 * MIN),
  });
  const obj = seedObjective(ws.id, {
    statement: "Fix the failing billing tests", status: "open", ...(owned ? { owner_agent_id: ada.id } : {}),
  });
  const r = await call({ action: "advance", workspace_id: ws.id });
  ownerByIdUnreadable = false;
  const missions = dump("missions").filter((m) => m.objective_id === obj.id);
  return {
    status: r.status,
    missions_for_objective: missions.length,
    mission_agent_is_ada: missions.some((m) => m.agent_id === ada.id),
    blocked: (r.body?.blocked || []).filter((b) => b.objective_id === obj.id).map((b) => b.missing),
    blocked_reasons: (r.body?.blocked || []).filter((b) => b.objective_id === obj.id).map((b) => b.reason ?? null),
    live_agents_truncated: r.body?.live_agents_truncated ?? null,
  };
}

console.log(JSON.stringify({
  owned_0_retired: await scenario({ retired: 0, owned: true }),
  owned_80_retired: await scenario({ retired: 80, owned: true }),
  sole_live_80_retired: await scenario({ retired: 80, owned: false }),
  owned_behind_200_live: await scenario({ retired: 0, otherLive: 200, owned: true }),
  owned_behind_200_live_owner_unreadable: await scenario({ retired: 0, otherLive: 200, owned: true, ownerUnreadable: true }),
}));
