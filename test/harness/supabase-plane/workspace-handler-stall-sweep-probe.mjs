/**
 * A MISSION NOTHING IS PROGRESSING MUST REACH THEM — WHATEVER CREATED IT.
 *
 * Driven through the REAL `workspace/index.ts` with `Deno.serve` intercepted.
 *
 * `inflightDecision` is the only thing on this plane that notices a mission no
 * worker is working on. Before this it was reachable from exactly one read:
 * the advance loop's `.eq("objective_id", …).eq("kind", "machine_queue")` over
 * OPEN objectives. Every other enqueue path writes objective_id null —
 * `enqueue`, `schedules_due` (the standing instructions that exist so the user stops
 * watching), the repository scan — and fleet streams and scans carry different
 * kinds. All of them ran unobserved: no escalation, no reap, `running` for ever.
 *
 * Each scenario seeds ONE mission and one tick, and reports what the tick did
 * to the row and to the approvals table.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling Node suite must treat as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-handler-stall-sweep-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedAgent, createClient, dump } from "./supabase-fake.js";
import { stalledPattern } from "../../../supabase/functions/_shared/super-agent-observe-edge.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  throw new Error(`stall-sweep-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=stall-sweep-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const MIN = 60 * 1000;
const MISSION_ID = "m-orphan";

/**
 * One workspace with NO objectives at all — which is the honest fixture for
 * this defect: a standing instruction produces a mission and no objective, and
 * the per-objective loop has nothing to iterate. `seed` places the mission and
 * anything else the scenario needs.
 */
async function tick(seed) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedAgent(ws.id, { display_name: "Engineering Claude", role_title: "Engineer" });
  const sr = createClient();
  await seed({ sr, ws });
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify({ action: "advance", workspace_id: ws.id }),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  const approvals = dump("approvals");
  return {
    status: res.status,
    stalled: parsed?.stalled ?? null,
    missions: dump("missions").map((m) => ({ id: m.id, kind: m.kind, status: m.status })),
    /* Open cards raised about a stalled mission, by the observer's own pattern.
     * Keyed by mission id so a scenario with several missions can be read. */
    openStallCards: approvals
      .filter((a) => a.answered === false && String(a.pattern || "").includes("mission_stalled"))
      .map((a) => ({
        pattern: a.pattern,
        objective_id: a.objective_id ?? null,
        mission_id: a.mission_id ?? null,
        kind: a.kind,
      })),
  };
}

const mission = (sr, ws, over) =>
  sr.from("missions").insert({
    workspace_id: ws.id,
    // The defect in one field: nothing links this row to an objective.
    objective_id: null,
    kind: "machine_queue",
    status: "running",
    source: "cli",
    goal: "Run the founder's 09:00 standing instruction",
    leased_at: new Date(Date.now() - 180 * MIN).toISOString(),
    created_at: new Date(Date.now() - 240 * MIN).toISOString(),
    ...over,
  });

const results = {};

/* 1 — the orphan. Silent for three hours, belongs to no objective. Must
 * produce exactly one question, carrying a null objective_id. */
results.orphan = await tick(async ({ sr, ws }) => {
  await mission(sr, ws, { id: MISSION_ID });
});

/* 2 — asked already. One card open for this mission. Must not ask twice. */
results.alreadyAsked = await tick(async ({ sr, ws }) => {
  await mission(sr, ws, { id: MISSION_ID });
  await sr.from("approvals").insert({
    workspace_id: ws.id,
    objective_id: null,
    mission_id: MISSION_ID,
    pattern: stalledPattern(MISSION_ID),
    question: "A mission has been running without a check-in…",
    answered: false,
    raised_by: "super-agent",
  });
});

/* 3 — the user answered "approve": stop it. The mission must actually stop. */
results.approvedStop = await tick(async ({ sr, ws }) => {
  await mission(sr, ws, { id: MISSION_ID });
  await sr.from("approvals").insert({
    workspace_id: ws.id,
    objective_id: null,
    mission_id: MISSION_ID,
    pattern: stalledPattern(MISSION_ID),
    question: "A mission has been running without a check-in…",
    answered: true,
    answer: "approve",
    answered_at: new Date(Date.now() - 30 * MIN).toISOString(),
    raised_by: "super-agent",
  });
});

/* 4 — the user answered "deny": leave it running. Must not be stopped, and must not
 * be asked about again. */
results.deniedStop = await tick(async ({ sr, ws }) => {
  await mission(sr, ws, { id: MISSION_ID });
  await sr.from("approvals").insert({
    workspace_id: ws.id,
    objective_id: null,
    mission_id: MISSION_ID,
    pattern: stalledPattern(MISSION_ID),
    question: "A mission has been running without a check-in…",
    answered: true,
    answer: "deny",
    answered_at: new Date(Date.now() - 30 * MIN).toISOString(),
    raised_by: "super-agent",
  });
});

/* 5 — a worker that checked in five minutes ago. Nothing is wrong; asking about
 * it would be paging them about the system working. */
results.alive = await tick(async ({ sr, ws }) => {
  await mission(sr, ws, {
    id: MISSION_ID,
    leased_at: new Date(Date.now() - 5 * MIN).toISOString(),
  });
});

/* 6 — the other two leased kinds. A fleet stream and a repository scan hold a
 * lease exactly like a machine_queue job, and go silent the same way. */
results.otherKinds = await tick(async ({ sr, ws }) => {
  await mission(sr, ws, { id: "m-fleet", kind: "fleet_queue" });
  await mission(sr, ws, { id: "m-scan", kind: "scan_queue" });
});

globalThis.fetch = realFetch;
console.log(JSON.stringify(results));
