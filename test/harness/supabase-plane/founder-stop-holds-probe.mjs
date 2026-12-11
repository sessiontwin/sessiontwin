/**
 * THE FOUNDER STOPS AN OBJECTIVE'S MISSION — DOES THE NEXT TICK START IT AGAIN?
 *
 * Driven through the REAL `workspace/index.ts` with `Deno.serve` intercepted,
 * over the in-memory client beside this file. `cancel_mission` records them
 * stop as `failed` (the only terminal word the plane has for it) and
 * `advance` then reads the objective's missions. The probe walks one
 * objective through: stop → tick → approve the card → tick → stop again →
 * tick → deny → tick, and one control objective whose mission really failed.
 *
 * Answers are written onto the card row directly (answered/answer/
 * answered_at), the columns `advance` reads — the answer door is another
 * function and is not what is measured here.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/founder-stop-holds-probe.mjs
 */
import {
  createClient, resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, dump,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`founder-stop-holds-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=founder-stop-holds-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const REPO = "acme/billing";
const OBJ = "obj-stop";
const sr = createClient();

let ws;
const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify({ workspace_id: ws.id, ...body }),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed || {} };
};

async function fresh(first) {
  resetSupabaseFake();
  ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedRepository(ws.id, REPO);
  const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: REPO });
  await sr.from("objectives").insert({
    id: OBJ, workspace_id: ws.id, status: "executing",
    statement: "Fix the tax rounding in billing", owner_agent_id: agent.id,
  });
  await sr.from("missions").insert({
    id: "m-first", workspace_id: ws.id, objective_id: OBJ, kind: "machine_queue",
    source: "cli", goal: "Fix the tax rounding in billing", repo: REPO, agent_id: agent.id,
    created_at: new Date(Date.now() - 60_000).toISOString(), dedupe_key: `obj-advance:${OBJ}`,
    ...first,
  });
}

const missions = () => dump("missions").filter((m) => m.objective_id === OBJ)
  .map((m) => ({ id: m.id, status: m.status, dedupe_key: m.dedupe_key ?? null }));
const openCards = () => dump("approvals").filter((a) => a.objective_id === OBJ && !a.answered)
  .map((a) => ({ id: a.id, pattern: a.pattern ?? null, question: a.question }));
const runsUsed = () => Number(dump("workspaces").find((w) => w.id === ws.id)?.runs_used ?? NaN);
const objectiveStatus = () => dump("objectives").find((o) => o.id === OBJ)?.status ?? null;
const running = () => dump("missions").find((m) => m.objective_id === OBJ && m.status === "running");

async function answer(card, word) {
  await sr.from("approvals").update({
    answered: true, answer: word, answered_by: OWNER, answered_at: new Date().toISOString(),
  }).eq("id", card.id);
}

async function tick() {
  const before = runsUsed();
  const r = await call({ action: "advance" });
  return {
    status: r.status,
    missions: missions(),
    openCards: openCards(),
    runsSpent: runsUsed() - before,
    objective: objectiveStatus(),
  };
}

const results = {};

/* ── the walk: their stops ─────────────────────────────────────────────── */
await fresh({
  status: "running", leased_at: new Date().toISOString(), lease_holder: "digest",
});
const stop1 = await call({ action: "cancel_mission", mission_id: "m-first", reason: "not now" });
const afterStop1 = await tick();
const card1 = afterStop1.openCards[0] || null;
const repeatTick = await tick();
let afterApprove = null, stop2 = null, afterStop2 = null, afterDeny = null;
if (card1) {
  await answer(card1, "approve");
  afterApprove = await tick();
  const retry = running();
  if (retry) {
    stop2 = await call({ action: "cancel_mission", mission_id: retry.id });
    afterStop2 = await tick();
    const card2 = afterStop2.openCards[0] || null;
    if (card2) {
      await answer(card2, "deny");
      afterDeny = await tick();
    }
  }
}
results.stops = {
  stop1: stop1.status,
  afterStop1,
  repeatTick,
  afterApprove,
  stop2: stop2 ? stop2.status : null,
  afterStop2,
  afterDeny,
};

/* ── control: a mission that really failed is still retried once ────── */
await fresh({ status: "failed", summary: "tests failed: 3 of 40" });
results.realFailure = await tick();

console.log(JSON.stringify(results));
