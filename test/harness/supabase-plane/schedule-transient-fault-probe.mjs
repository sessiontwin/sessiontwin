/**
 * A STANDING INSTRUCTION'S 09:00 AND A FAILURE THAT CLEARS BY ITSELF.
 *
 * `schedules_due` spends an occurrence (moves `next_due_at` to the next one)
 * whenever it reports a row blocked: "The occurrence is spent either way".
 * That is right for a fact that will still be true in five minutes — the
 * employee is gone, the repo is not registered, the plan has no runs left —
 * and wrong for one that will not: a read that failed, an rpc that errored,
 * an insert the database refused for a reason other than the dedupe key.
 * Driven through the REAL handler (workspace-probe-kit.mjs) with the clock's
 * own credential (a service token with `mission:enqueue`):
 *
 *   · control        — nothing fails: enqueued, occurrence spent.
 *   · agent_read     — the employee's row cannot be read.
 *   · reserve_error  — reserve_mission_run errors.
 *   · insert_error   — the mission insert fails (not a dedupe collision).
 *   · run_cap        — the plan has no runs left: a real, lasting "no".
 *
 * Prints one JSON object; a throw is a harness failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/schedule-transient-fault-probe.mjs
 */
import { dump, resetSupabaseFake, seedAgent, seedRepository, seedTenantRow, seedWorkspace } from "./supabase-fake.js";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { faultableClient, loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";

const handler = await loadWorkspaceHandler("schedule-transient-fault-probe");
const { sr, setFaults } = faultableClient();
const call = workspaceCaller(handler);
const OWNER = "founder@example.com";
const TOKEN = "stsa_schedule_transient_fault_0001";
const REPO = "acme/billing";

async function tick(faults, wsOverrides = {}) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", ...wsOverrides });
  seedRepository(ws.id, REPO);
  const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: REPO });
  await sr.from("service_tokens").insert({
    workspace_id: ws.id, token_hash: await hashServiceToken(TOKEN), scopes: ["mission:enqueue"], expires_at: null,
  });
  const due = new Date(Date.now() - 60_000).toISOString();
  const row = seedTenantRow("scheduled_instructions", ws.id, {
    agent_id: agent.id, repo: REPO, goal: "Morning dependency sweep",
    executor: null, done_when: null, active: true,
    hour: 9, minute: 0, weekday: null, timezone: "UTC", next_due_at: due,
  });
  setFaults(faults);
  const res = await call({ action: "schedules_due", workspace_id: ws.id }, TOKEN);
  setFaults([]);
  const after = dump("scheduled_instructions").find((r) => r.id === row.id);
  return {
    status: res.status,
    reason: res.body.reason ?? null,
    results: res.body.results ?? null,
    spent: after.next_due_at !== due,
    missions: dump("missions").length,
    runs_used: Number(dump("workspaces")[0]?.runs_used || 0),
  };
}

console.log(JSON.stringify({
  control: await tick([]),
  agent_read: await tick([{ table: "agents", op: "select" }]),
  reserve_error: await tick([{ rpc: "reserve_mission_run" }]),
  insert_error: await tick([{ table: "missions", op: "insert", code: "08006", message: "probe: connection failure" }]),
  run_cap: await tick([], { plan: "free", runs_limit: 1, runs_used: 1, runs_month_key: new Date().toISOString().slice(0, 7) }),
}));
