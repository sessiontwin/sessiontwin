/**
 * `advance` DOES NOT RESERVE A RUN IT ALREADY KNOWS IT CANNOT START.
 *
 * Whether their rule set was read whole (`policies_truncated`) or read at all
 * (`policies_read_failed`) is a fact about the whole tick, known before the
 * objective loop begins. The loop reserved a run for each objective first and
 * only then tested those two flags, releasing by hand (register W2) — so on a
 * tick with an unreadable rule set every objective spent a reserve and a
 * release, and any throw between the two would have kept the run.
 *
 * Each scenario seeds one open objective owned by an employee bound to
 * acme/billing and runs one `advance` of the real `workspace/index.ts`, with
 * the fake client's `rpc` counted. Prints one JSON object and exits 0; a throw
 * is a harness failure, which the calling test reads as NOT_MEASURED.
 *
 *   deno run -A test/harness/supabase-plane/advance-reserve-after-rules-probe.mjs
 */
import {
  createClient, resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, seedTenantRow, dump,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`advance-reserve-after-rules-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=advance-reserve-after-rules-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const sr = createClient();
const realFrom = sr.from;
const realRpc = sr.rpc;
let policiesUnreadable = false;
const calls = { reserve: 0, release: 0 };
sr.from = (name) => {
  const b = realFrom(name);
  if (!policiesUnreadable || name !== "policies") return b;
  const fail = { data: null, error: { code: "XX000", message: "probe: policies is unreadable" } };
  b.then = (ok, ko) => Promise.resolve(fail).then(ok, ko);
  b.maybeSingle = async () => fail;
  return b;
};
sr.rpc = (name, params) => {
  if (name === "reserve_mission_run") calls.reserve += 1;
  if (name === "release_mission_run") calls.release += 1;
  return realRpc(name, params);
};

const OWNER = "founder@example.com";
const at = (i) => new Date(Date.UTC(2026, 8, 1) + i * 1000).toISOString();

async function scenario({ fillers = 0, unreadable = false }) {
  resetSupabaseFake();
  calls.reserve = 0;
  calls.release = 0;
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", runs_used: 0 });
  seedRepository(ws.id, "acme/billing");
  const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
  for (let i = 0; i < fillers; i++) {
    seedTenantRow("policies", ws.id, {
      kind: "ask_before_department", params: { department_id: "legal" }, status: "active", created_at: at(i),
    });
  }
  const obj = seedObjective(ws.id, { statement: "Ship the billing health check", status: "open", owner_agent_id: agent.id });
  policiesUnreadable = unreadable;
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify({ action: "advance", workspace_id: ws.id }),
  }));
  policiesUnreadable = false;
  const body = await res.json();
  return {
    status: res.status,
    reserve_calls: calls.reserve,
    release_calls: calls.release,
    runs_used: dump("workspaces").find((w) => w.id === ws.id)?.runs_used ?? null,
    missions_created: dump("missions").filter((m) => m.objective_id === obj.id).length,
    blocked_reasons: (body?.blocked || []).filter((b) => b.objective_id === obj.id).map((b) => b.reason ?? null),
  };
}

console.log(JSON.stringify({
  readable: await scenario({}),
  truncated: await scenario({ fillers: 501 }),
  unreadable: await scenario({ unreadable: true }),
}));
