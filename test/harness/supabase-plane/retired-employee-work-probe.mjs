/**
 * A RETIRED EMPLOYEE IS HANDED NO WORK — driven through the REAL
 * `workspace/index.ts`, `Deno.serve` intercepted the way every probe beside
 * this one works.
 *
 * `retire_agent` says the employee drops out of the team, the headcount, the
 * free-plan cap and routing. `schedules_due` and chat honoured that; the four
 * doors that take an explicit `agent_id` did not (F8): start_machine_mission
 * and founder_instruct queued a running mission on a retired employee (and
 * spent a reserve_mission_run slot doing it), start_fleet_mission did the
 * same for a fleet, and create_objective made one its owner.
 *
 * Each door is called once with a retired employee and once with an active
 * one (the control), on a fresh plane each time.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling suite treats as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/retired-employee-work-probe.mjs
 */
import { dump, resetSupabaseFake, seedAgent, seedRepository, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => {
  throw new Error(`retired-employee-work-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=retired-employee-work-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const REPO = "acme/billing";

const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body ?? {}),
  }));
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 300) }; }
  return { status: res.status, body: parsed };
};

const DOORS = {
  start_machine_mission: (agentId) => ({
    action: "start_machine_mission", goal: "fix the build", agent_id: agentId, repo: REPO, done_when: "npm-test",
  }),
  founder_instruct: (agentId) => ({
    action: "founder_instruct", instruction: "fix the build", agent_id: agentId, repo: REPO, done_when: "npm-test",
  }),
  start_fleet_mission: (agentId) => ({
    action: "start_fleet_mission", goal: "Add a health check to the billing service", agent_id: agentId,
    repo: REPO, done_when: "npm-test",
    streams: [
      { stream_key: "a", goal: "Do the first half", path_prefix: "src/a/", done_when: "npm-test" },
      { stream_key: "b", goal: "Do the second half", path_prefix: "src/b/", done_when: "npm-test" },
    ],
  }),
  create_objective: (agentId) => ({
    action: "create_objective", statement: "Keep the billing service green", owner_agent_id: agentId,
  }),
};

const results = {};
for (const [door, body] of Object.entries(DOORS)) {
  for (const who of ["retired", "active"]) {
    resetSupabaseFake();
    const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
    seedRepository(ws.id, REPO);
    const agent = seedAgent(ws.id, who === "retired"
      ? { display_name: "Gone", status: "archived", hire_phase: "retired", repo: REPO, executor_uri: "cli://claude-code" }
      : { display_name: "Here", status: "active", hire_phase: "ready", repo: REPO, executor_uri: "cli://claude-code" });
    const res = await call({ ...body(agent.id), workspace_id: ws.id });
    results[`${door}:${who}`] = {
      status: res.status,
      reason: res.body?.reason ?? null,
      error: typeof res.body?.error === "string" ? res.body.error.slice(0, 200) : null,
      missions_on_agent: dump("missions").filter((m) => m.agent_id === agent.id).length,
      objectives_owned: dump("objectives").filter((o) => o.owner_agent_id === agent.id).length,
      runs_used: Number(dump("workspaces").find((w) => w.id === ws.id)?.runs_used ?? 0),
    };
  }
}

console.log(JSON.stringify(results));
