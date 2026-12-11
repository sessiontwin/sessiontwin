/**
 * AN OBJECTIVE CANNOT BE REFRESHED FOREVER — the lifetime mission cap, driven
 * through the REAL `workspace/index.ts` `advance` tick with `Deno.serve`
 * intercepted exactly as `run.js` and `cancel-mission-probe.mjs` do, so
 * `supabase/test/*.test.mjs` (Node, which cannot execute the handler) can
 * assert on EXECUTED behaviour rather than source text.
 *
 * A PROBE, not a pass/fail harness: prints one JSON object of named results
 * to stdout and exits 0 whenever every call completed. A thrown error is a
 * HARNESS failure and exits 1 — the calling test must read that as
 * NOT_MEASURED, never as its assertions quietly finding nothing.
 *
 *   deno run -A test/harness/supabase-plane/lifetime-cap-probe.mjs
 *
 * docs/AUDIT.md §4: "Missing: lifetime mission cap per objective (founder can
 * refresh forever)." The history seeded here IS that refresh-forever: every
 * mission failed, and the user approved recovery every time the user was asked. Three
 * objectives, ticked in the same workspace:
 *
 *   atCap      — 24 failed missions, 23 recovery grants. The loop's own rule
 *                says retry (failed ≤ 1 + grants). Expected: NO 25th mission;
 *                one `judgment` card whose pattern names lifetime_mission_cap
 *                and whose question carries the count 24; no run reserved.
 *                Tick again: still one card, still 24 (open card → skip).
 *                Answer it approve, tick: exactly ONE more mission (25).
 *                Tick while it runs: nothing new — it is in flight.
 *                It fails; tick: a recovery card (25 failures > 1 + 23).
 *                The user approves it; tick: a second lifetime card — past the
 *                cap, every mission is a ruling.
 *   underCap   — 23 failed missions, 22 grants, in a SECOND workspace so its
 *                enqueue cannot be mistaken for the first workspace's run
 *                reserve. Expected: the 24th mission is enqueued on the first
 *                tick; no lifetime card. The cap is 24, not 23.
 *   denied     — 24 failed missions, 23 grants, and the lifetime card already
 *                DENIED. Expected: the objective closes `failed` with that
 *                card as its evidence, and nothing is enqueued.
 *   fetchCalls — real network calls made (must be 0)
 */
import {
  resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, seedMission, seedApproval, dump,
  createClient,
} from "./supabase-fake.js";
import {
  escalationPattern, LIFETIME_MISSION_CAP, OBJECTIVE_LIFETIME_MISSION_CAP, RECOVERY_EXHAUSTED,
} from "../../../supabase/functions/_shared/super-agent-observe-edge.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`lifetime-cap-probe: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=lifetime-cap-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

resetSupabaseFake();

const call = async (fn, body, bearer) => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body ?? {}),
  }));
  return { status: res.status, body: await res.json() };
};

const MIN = 60 * 1000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const CAP = OBJECTIVE_LIFETIME_MISSION_CAP;
const LIFETIME_PATTERN = escalationPattern(LIFETIME_MISSION_CAP);
const RECOVERY_PATTERN = escalationPattern(RECOVERY_EXHAUSTED);

const missionsFor = (objectiveId) => dump("missions").filter((m) => m.objective_id === objectiveId);
const lifetimeCards = (objectiveId) => dump("approvals")
  .filter((a) => a.objective_id === objectiveId && a.pattern === LIFETIME_PATTERN)
  .map((a) => ({ id: a.id, kind: a.kind, risk: a.risk, answered: a.answered, question: a.question, mission_id: a.mission_id, raised_by: a.raised_by }));
const objectiveRow = (id) => dump("objectives").find((o) => o.id === id) || null;
const forObjective = (res, list, objectiveId) =>
  (res.body?.[list] || []).filter((e) => e.objective_id === objectiveId);

/* ── fixtures ──────────────────────────────────────────────────────────── */

const OWNER = "founder@example.com";
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", runs_used: 0 });
seedRepository(ws.id, "acme/billing");
const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
const OWNER_B = "other-founder@example.com";
const wsB = seedWorkspace({ owner_email: OWNER_B, member_emails: [OWNER_B], plan: "founder", runs_used: 0 });
seedRepository(wsB.id, "acme/billing");
const agentB = seedAgent(wsB.id, { display_name: "Bea", executor_uri: "cli://claude-code", repo: "acme/billing" });

/** An objective that failed `count` times and was granted `count - 1` retries. */
function seedRefreshedForever(workspace, employee, name, count) {
  const objective = seedObjective(workspace.id, { statement: `Objective ${name}`, status: "executing" });
  for (let i = 0; i < count; i++) {
    seedMission(workspace.id, {
      objective_id: objective.id, agent_id: employee.id, status: "failed",
      summary: `Attempt ${i + 1} failed`, claim_count: 1,
      created_at: ago((count - i + 10) * 60 * MIN),
    });
  }
  for (let i = 0; i < count - 1; i++) {
    seedApproval(workspace.id, {
      objective_id: objective.id, pattern: RECOVERY_PATTERN, answered: true, answer: "approve",
      answered_at: ago((count - i + 9) * 60 * MIN), created_at: ago((count - i + 9) * 60 * MIN + MIN),
    });
  }
  return objective;
}

const atCap = seedRefreshedForever(ws, agent, "atCap", CAP);
const underCap = seedRefreshedForever(wsB, agentB, "underCap", CAP - 1);
const denied = seedRefreshedForever(ws, agent, "denied", CAP);
const deniedCard = seedApproval(ws.id, {
  objective_id: denied.id, pattern: LIFETIME_PATTERN, answered: true, answer: "deny",
  // Theirs, as answer/index.ts writes an owner's answer — only a human deny closes (audit F65).
  answered_by: "human",
  answered_at: ago(2 * MIN), created_at: ago(3 * MIN),
});

/* ── scenarios ─────────────────────────────────────────────────────────── */

const results = { cap: CAP, pattern: LIFETIME_PATTERN };
const runsUsed = (workspace) => Number(dump("workspaces").find((w) => w.id === workspace.id)?.runs_used || 0);
const runsBefore = runsUsed(ws);

const tick = async (label, owner = OWNER) => {
  const res = await call("workspace", { action: "advance" }, owner);
  if (res.status !== 200) throw new Error(`${label}: advance failed ${res.status} ${JSON.stringify(res.body)}`);
  return res;
};
const snapshot = (objective, res) => ({
  missions: missionsFor(objective.id).length,
  cards: lifetimeCards(objective.id),
  escalated: forObjective(res, "escalated", objective.id),
  skipped: forObjective(res, "skipped", objective.id),
  advanced: forObjective(res, "advanced", objective.id),
  blocked: forObjective(res, "blocked", objective.id),
  closed: forObjective(res, "closed", objective.id),
  objective: { status: objectiveRow(objective.id)?.status, outcome_evidence: objectiveRow(objective.id)?.outcome_evidence ?? null },
});

const t1 = await tick("tick 1");
results.atCap = snapshot(atCap, t1);
results.denied = snapshot(denied, t1);
results.denied.deniedCardId = deniedCard.id;
/* Workspace A holds only atCap and denied on this tick: neither may reserve. */
results.runsReservedTick1 = runsUsed(ws) - runsBefore;
const t1b = await tick("tick 1 (workspace B)", OWNER_B);
results.underCap = snapshot(underCap, t1b);
results.underCapRunsReserved = runsUsed(wsB);

const t2 = await tick("tick 2");
results.atCapAgain = snapshot(atCap, t2);

/* The user rules: approve exactly one more. A missing card is not a harness
 * failure — it is the product's failure the calling test must see by name
 * (the mutation that removes the cap leaves nothing here to answer), so the
 * answer step is skipped and recorded rather than thrown. */
const card = lifetimeCards(atCap.id)[0];
results.cardAnswered = Boolean(card);
if (card) {
  /* `dump` hands back copies; answer the live row through the same builder
   * the handlers use, so the write is the one a founder's `answer` would make. */
  await createClient().from("approvals").update({
    answered: true, answer: "approve", answered_at: new Date().toISOString(),
  }).eq("id", card.id);
}

const t3 = await tick("tick 3");
results.atCapAfterApprove = snapshot(atCap, t3);
results.atCapAfterApprove.newest = missionsFor(atCap.id)
  .sort((a, b) => (a.created_at > b.created_at ? 1 : -1)).slice(-1)
  .map((m) => ({ status: m.status, summary: m.summary, dedupe_key: m.dedupe_key }));

/* While the 25th mission is still running there is nothing to rule on: the
 * tick must see it in flight and wait. Until audit F53 (2026-09-29) this tick
 * read an unplanned objective's OLDEST five missions, could not see the 25th,
 * and raised the second card here — against a mission that had not finished. */
const t4 = await tick("tick 4 (25th mission running)");
results.atCapWhileRunning = snapshot(atCap, t4);

/* The 25th mission fails, as the worker's report would record it. */
const twentyFifth = missionsFor(atCap.id)
  .sort((a, b) => (a.created_at > b.created_at ? 1 : -1)).slice(-1)[0];
if (twentyFifth) {
  await createClient().from("missions").update({
    status: "failed", summary: "Attempt 25 failed", updated_at: new Date().toISOString(),
  }).eq("id", twentyFifth.id);
}

/* 25 failures against 1 + 23 recovery grants: the per-attempt rule asks them
 * first, before the lifetime cap is reached at all. */
const t5 = await tick("tick 5 (25th mission failed)");
results.atCapAfterFailure = snapshot(atCap, t5);
results.atCapAfterFailure.openRecoveryCards = dump("approvals")
  .filter((a) => a.objective_id === atCap.id && a.pattern === RECOVERY_PATTERN && !a.answered)
  .map((a) => a.id);

/* The user approves that attempt too; the enqueue it produces is past the cap, so
 * it must become a second lifetime ruling rather than a mission. */
for (const id of results.atCapAfterFailure.openRecoveryCards) {
  await createClient().from("approvals").update({
    answered: true, answer: "approve", answered_at: new Date().toISOString(),
  }).eq("id", id);
}

const t6 = await tick("tick 6");
results.atCapOneMore = snapshot(atCap, t6);

results.fetchCalls = fetchCalls;

console.log(JSON.stringify(results));
