/**
 * A MISSION THE STALL SWEEP STOPS LEAVES ITS OUTCOME ROW.
 *
 * When the founder approves "stop it" on a stall card, the loop's reap (a
 * mission inside an open objective) marks it failed and writes ABANDONED to
 * `mission_outcomes`. The workspace-level sweep's reap — a fleet parent, a
 * scan, a schedule or a hand enqueue, all objective_id null — marked it failed
 * and wrote nothing, so the outcome ledger silently lacked every mission
 * stopped that way (audit F56).
 *
 * One `advance` of the real `workspace/index.ts` over two missions silent for
 * three hours with "stop it" approved: one with no objective (the sweep's) and
 * one inside an open objective (the loop's — the control). Prints one JSON
 * object and exits 0; a throw is a harness failure, which the calling test
 * reads as NOT_MEASURED.
 *
 *   deno run -A test/harness/supabase-plane/sweep-reap-outcome-probe.mjs
 */
import {
  resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, seedMission, seedApproval, dump,
} from "./supabase-fake.js";
import { stalledPattern } from "../../../supabase/functions/_shared/super-agent-observe-edge.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`sweep-reap-outcome-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=sweep-reap-outcome-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const MIN = 60_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

resetSupabaseFake();
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
seedRepository(ws.id, "acme/billing");
const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
const stopApproved = (mission, objectiveId = null) => seedApproval(ws.id, {
  mission_id: mission.id, objective_id: objectiveId, pattern: stalledPattern(mission.id),
  answered: true, answer: "approve", answered_at: ago(10 * MIN), created_at: ago(60 * MIN),
});

// The sweep's case: a fleet parent with no objective, silent for three hours, stop approved.
const fleet = seedMission(ws.id, { kind: "fleet_queue", status: "running", agent_id: agent.id, leased_at: null, created_at: ago(180 * MIN) });
stopApproved(fleet);
// The loop's case, the control: the same silence inside an open objective.
const objective = seedObjective(ws.id, { statement: "Control", status: "executing" });
const inObjective = seedMission(ws.id, { objective_id: objective.id, status: "running", agent_id: agent.id, leased_at: null, created_at: ago(180 * MIN) });
stopApproved(inObjective, objective.id);

const res = await handler(new Request("http://fn/workspace", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
  body: JSON.stringify({ action: "advance", workspace_id: ws.id }),
}));
const body = await res.json();
const status = (id) => dump("missions").find((m) => m.id === id)?.status ?? null;
const outcomes = (id) => dump("mission_outcomes").filter((o) => o.mission_id === id);

console.log(JSON.stringify({
  http: res.status,
  sweep: {
    status: status(fleet.id),
    reaped_by_sweep: (body.stalled || []).some((s) => s.mission_id === fleet.id && s.action === "reap"),
    outcome_verdicts: outcomes(fleet.id).map((o) => o.verdict),
    outcome_employee: outcomes(fleet.id)[0]?.employee_id ?? null,
    outcome_kind: outcomes(fleet.id)[0]?.workflow_kind ?? null,
  },
  loop: { status: status(inObjective.id), outcome_verdicts: outcomes(inObjective.id).map((o) => o.verdict) },
  agent_id: agent.id,
}));
