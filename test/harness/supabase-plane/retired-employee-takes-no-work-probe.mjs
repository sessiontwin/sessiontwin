/**
 * A RETIRED EMPLOYEE TAKES NO WORK — EXECUTED.
 *
 * Audit F17 (2026-09-29). `start_machine_mission` and `founder_instruct` read
 * the agent named in the body and went straight on to `reserve_mission_run`
 * without looking at its status, so a run was reserved and a mission queued
 * for an employee the user had retired (`archived`/`retired`), a hire that never
 * happened (`archived`/`failed`), or a row `employee_create` is still building
 * (`archived`/`provisioning`). `employee_chat_list` already refused the same
 * rows ("agent is not active").
 *
 * This probe imports the real `workspace/index.ts` with `Deno.serve`
 * intercepted and drives both doors against one agent row per state on a
 * fresh fake plane, recording status, error, missions inserted and runs
 * reserved. `active` is the control arm: the door must still start, so a
 * refusal cannot pass by refusing everything. Prints one JSON object; a throw
 * is a harness failure (exit 1), which the calling test reads as a failure,
 * never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/retired-employee-takes-no-work-probe.mjs
 */
import {
  createClient, resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, dump,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`retired-employee-takes-no-work-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=retired-employee-takes-no-work-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const sr = createClient();
const OWNER = "founder@example.com";
const REPO = "acme/billing";

const STATES = {
  active: { status: "active", hire_phase: "ready" },
  retired: { status: "archived", hire_phase: "retired" },
  failed_hire: { status: "archived", hire_phase: "failed" },
  provisioning: { status: "archived", hire_phase: "provisioning" },
};

let ws, agent;
async function fresh(state) {
  resetSupabaseFake();
  ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedRepository(ws.id, REPO);
  agent = seedAgent(ws.id, {
    display_name: "Smoke Hire", executor_uri: "cli://claude-code", repo: REPO, ...STATES[state],
  });
  await sr.from("environments").insert({
    workspace_id: ws.id, label: "mac", tools: ["claude-code"],
    last_seen_at: new Date().toISOString(), machine_fingerprint: "f".repeat(32),
  });
}

const call = async (body) => {
  const realError = console.error;
  console.error = () => {};
  let res;
  try {
    res = await handler(new Request("http://fn/workspace", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
      body: JSON.stringify({ workspace_id: ws.id, ...body }),
    }));
  } finally {
    console.error = realError;
  }
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 200) }; }
  return { status: res.status, body: parsed };
};

const DOORS = {
  start_machine_mission: () => ({
    action: "start_machine_mission", goal: "Add a /login page", agent_id: agent.id, repo: REPO,
  }),
  founder_instruct: () => ({
    action: "founder_instruct", instruction: "Add a /login page", agent_id: agent.id,
  }),
};

const results = {};
for (const [door, body] of Object.entries(DOORS)) {
  results[door] = {};
  for (const state of Object.keys(STATES)) {
    await fresh(state);
    const before = dump("missions").length;
    const runsBefore = Number(dump("workspaces")[0]?.runs_used || 0);
    const res = await call(body());
    results[door][state] = {
      status: res.status,
      reason: res.body?.reason ?? null,
      error: typeof res.body?.error === "string" ? res.body.error.slice(0, 200) : null,
      inserted: dump("missions").length - before,
      reserved: Number(dump("workspaces")[0]?.runs_used || 0) - runsBefore,
    };
  }
}
console.log(JSON.stringify(results));
