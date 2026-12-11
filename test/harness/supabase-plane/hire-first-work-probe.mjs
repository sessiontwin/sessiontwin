/**
 * ONE HIRE, ONE FIRST MISSION — the hire sequence the SPA runs, driven through
 * the REAL `workspace/index.ts` (`Deno.serve` intercepted, the way every probe
 * beside this one works) with the SPA's REAL decision code
 * (`src/lib/brain-judgment.js`) deciding what happens after `hire_agent` answers.
 *
 * `hire_agent` queues the first work itself when a goal is present and the Mac
 * is online (`wantsHireFirstWork`), and says so as `first_work.mission_id`. The
 * SPA (OS.runtime.jsx `handleHire`, Formation.jsx `runActivate`) must read that
 * answer before it calls `start_machine_mission`; if it does not, one hire makes
 * two running missions and reserves two runs.
 *
 *   · spa_sequence  — the /os Hire panel payload (HirePanel.jsx), Mac online:
 *                     hire, then exactly what the SPA's decision says to do.
 *   · formation     — the /formation payload (formation-recommend.js), same.
 *   · backstop      — the SPA's enqueue fork is reached anyway after the server
 *                     queued (a stale client, a second tab): the start it sends
 *                     must land on the hire's own mission, not a second one.
 *
 * Prints one JSON object of named results and exits 0 when every call
 * completed; a throw is a HARNESS failure (exit 1), which the calling suite
 * treats as NOT_MEASURED, never as a pass.
 *
 *   deno run -A test/harness/supabase-plane/hire-first-work-probe.mjs
 */
import {
  createClient, dump, resetSupabaseFake, seedRepository, seedTenantRow, seedWorkspace,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import * as spa from "../../../src/lib/brain-judgment.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`hire-first-work-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=hire-first-work-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
createClient();

const call = async (body, bearer = OWNER) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed || {} };
};

/* A free-plan company (runs_limit 3) with one repo and a Mac seen just now. */
async function company() {
  resetSupabaseFake();
  const ws = seedWorkspace({
    owner_email: OWNER, member_emails: [OWNER], plan: "free", runs_limit: 3,
    cli_token_hash: await hashCliToken("stwin_hire_first_work_0001"), cli_token_prefix: "stwin_hir",
  });
  seedRepository(ws.id, "acme/billing");
  seedTenantRow("environments", ws.id, {
    machine_fingerprint: "fp-live", label: "Mac", tools: ["claude-code"],
    last_seen_at: new Date().toISOString(), archived_at: null,
  });
  return ws;
}

/* What the SPA's own health read says for that company: linked, online. */
const ONLINE = { workspace: { cli_linked: true, worker_online: true } };

/* The start request the SPA sends. Before the fix the SPA built it inline with
 * no dedupe_key (OS.runtime.jsx handleHire; Formation.jsx runActivate); the
 * fix routes both through `hireFirstWorkStart`. */
function startArgs({ agentId, goal, repo, executorUri }) {
  if (typeof spa.hireFirstWorkStart === "function") {
    return spa.hireFirstWorkStart({ agentId, goal, repo, executorUri });
  }
  const exec = String(executorUri || "");
  return { agent_id: agentId, goal, repo: repo || null, executor: exec.startsWith("cli://") ? exec : undefined };
}

const count = (ws, agentId) => ({
  missions_for_agent: dump("missions").filter((m) => m.agent_id === agentId).length,
  runs_used: dump("workspaces").find((w) => w.id === ws.id).runs_used,
});

/* The SPA's post-hire step, in the order OS.runtime.jsx takes it. */
async function spaAfterHire(ws, payload, res) {
  const agentId = res.body.agent?.id;
  const executorUri = String(res.body.agent?.executor_uri || payload.executor_uri || "");
  const decision = spa.resolveHireFirstWork({
    executorUri,
    cloudDispatched: Boolean(res.body.dispatched),
    connectionHealth: ONLINE,
    serverFirstWork: res.body.first_work,
  });
  const serverQueued = Boolean(res.body.machine_queued) || decision.action === "queued";
  let second = null;
  if (!serverQueued && decision.action === "enqueue" && agentId && payload.primary_mission_goal) {
    second = await call({
      action: "start_machine_mission", workspace_id: ws.id,
      ...startArgs({ agentId, goal: payload.primary_mission_goal, repo: payload.repo, executorUri }),
    });
  }
  return { decision: decision.action, second_status: second?.status ?? null };
}

const results = {};

/* ── the /os Hire panel ───────────────────────────────────────────────── */
{
  const ws = await company();
  const payload = {
    display_name: "Ada", role_title: "Engineer", department_id: "engineering",
    primary_mission_goal: "Own Engineering mission", outcome_owner: false,
    executor_uri: "cli://claude-code", hire_request_id: "hire-probe-1",
  };
  const hire = await call({ action: "hire_agent", workspace_id: ws.id, ...payload });
  const agentId = hire.body.agent?.id;
  const afterHire = count(ws, agentId);
  const spaStep = await spaAfterHire(ws, payload, hire);
  results.spa_sequence = {
    hire_status: hire.status,
    server_first_work: Boolean(hire.body.first_work?.mission_id),
    after_hire: afterHire,
    ...spaStep,
    ...count(ws, agentId),
  };
}

/* ── /formation activate ──────────────────────────────────────────────── */
{
  const ws = await company();
  const payload = {
    display_name: "Grace", role_title: "Engineering lead", department_id: "engineering",
    primary_mission_goal: "Own the billing service", outcome_owner: true,
    executor_uri: "cli://claude-code", repo: "acme/billing", hire_request_id: "formation:draft-1",
  };
  const hire = await call({ action: "hire_agent", workspace_id: ws.id, ...payload });
  const agentId = hire.body.agent?.id;
  const spaStep = await spaAfterHire(ws, payload, hire);
  results.formation = {
    hire_status: hire.status,
    server_first_work: Boolean(hire.body.first_work?.mission_id),
    ...spaStep,
    ...count(ws, agentId),
  };
}

/* ── the enqueue fork reached anyway ──────────────────────────────────── */
{
  const ws = await company();
  const payload = {
    display_name: "Lin", role_title: "Engineer", department_id: "engineering",
    primary_mission_goal: "Own Engineering mission", outcome_owner: false,
    executor_uri: "cli://claude-code", hire_request_id: "hire-probe-3",
  };
  const hire = await call({ action: "hire_agent", workspace_id: ws.id, ...payload });
  const agentId = hire.body.agent?.id;
  const start = await call({
    action: "start_machine_mission", workspace_id: ws.id,
    ...startArgs({ agentId, goal: payload.primary_mission_goal, repo: null, executorUri: payload.executor_uri }),
  });
  results.backstop = {
    hire_status: hire.status,
    server_first_work: Boolean(hire.body.first_work?.mission_id),
    start_status: start.status,
    start_idempotent: start.body.idempotent ?? null,
    same_mission: Boolean(start.body.mission_id) && start.body.mission_id === hire.body.first_work?.mission_id,
    ...count(ws, agentId),
  };
}

console.log(JSON.stringify(results));
