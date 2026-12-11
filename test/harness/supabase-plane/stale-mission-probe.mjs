/**
 * A MISSION AT THE CLAIM CAP DOES NOT WAIT FOR A WORKER THAT IS NOT COMING —
 * driven through the REAL `workspace/index.ts` `advance` tick (and the real
 * `report/index.ts` door, for parity), `Deno.serve` intercepted exactly as
 * `run.js` and `cancel-mission-probe.mjs` do, so `supabase/test/*.test.mjs`
 * (Node, which cannot execute these handlers) can assert on EXECUTED
 * behaviour rather than source text.
 *
 * A PROBE, not a pass/fail harness: prints one JSON object of named results
 * to stdout and exits 0 whenever every call completed. A thrown error is a
 * HARNESS failure and exits 1 — the calling test must read that as
 * NOT_MEASURED, never as its assertions quietly finding nothing.
 *
 *   deno run -A test/harness/supabase-plane/stale-mission-probe.mjs
 *
 * The question (TO-100-LOOP M1-2, BACKLOG P0 2026-08-26): after
 * MACHINE_CLAIM_CAP, does a queued mission reach a terminal state with an
 * honest reason, or does it sit? Four objectives, one advance tick each, the
 * rows read back afterwards:
 *
 *   capped     — claim_count 3, lease expired 20 min ago (the worker that
 *                held it died and will never poll `pending` again). Expected:
 *                the tick fails it AT THE CAP — status failed, the cap's own
 *                summary, lease cleared, one ABANDONED outcome row — and asks
 *                the founder NOTHING about a stall. A second tick then treats
 *                it as an ordinary failure: one retry mission is enqueued.
 *   held       — claim_count 3, lease refreshed 5 min ago. The current holder
 *                always gets to finish: untouched, skipped as active.
 *   unclaimed  — claim_count 0, never leased, created 90 min ago. Nothing
 *                measured says it failed; silence is UNKNOWN. Expected: still
 *                running, and exactly one MISSION_STALLED judgment card — the
 *                reap path counts from created_at when nothing ever claimed.
 *   quiet      — claim_count 1, lease expired 20 min ago (an ordinary
 *                handover window). Expected: untouched, no card.
 *   reportSweep — parity: a fifth capped row in a SECOND workspace, swept by
 *                the worker door (`report pending`) rather than the tick, so
 *                both callers of the one shared transition are executed.
 *   fetchCalls — real network calls made (must be 0)
 */
import {
  resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, seedMission, dump,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`stale-mission-probe: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=stale-mission-probe");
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
const missionRow = (id) => dump("missions").find((m) => m.id === id) || null;
const missionsFor = (objectiveId) => dump("missions").filter((m) => m.objective_id === objectiveId);
const outcomesFor = (id) => dump("mission_outcomes").filter((o) => o.mission_id === id);
const approvalsFor = (objectiveId) => dump("approvals").filter((a) => a.objective_id === objectiveId);
const forObjective = (res, list, objectiveId) =>
  (res.body?.[list] || []).filter((e) => e.objective_id === objectiveId);

/* ── fixtures ──────────────────────────────────────────────────────────── */

const OWNER = "founder@example.com";
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
seedRepository(ws.id, "acme/billing");
const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });

const seedCase = (name, mission) => {
  const objective = seedObjective(ws.id, { statement: `Case ${name}`, status: "executing" });
  const row = seedMission(ws.id, { objective_id: objective.id, agent_id: agent.id, ...mission });
  return { objective, mission: row };
};

const capped = seedCase("capped", {
  claim_count: 3, lease_holder: "claimdig:" + "a".repeat(64), leased_at: ago(20 * MIN), created_at: ago(75 * MIN),
});
const held = seedCase("held", {
  claim_count: 3, lease_holder: "claimdig:" + "b".repeat(64), leased_at: ago(5 * MIN), created_at: ago(75 * MIN),
});
const unclaimed = seedCase("unclaimed", {
  claim_count: 0, lease_holder: null, leased_at: null, created_at: ago(90 * MIN),
});
const quiet = seedCase("quiet", {
  claim_count: 1, lease_holder: "claimdig:" + "c".repeat(64), leased_at: ago(20 * MIN), created_at: ago(40 * MIN),
});

/* Parity fixture: the worker door sweeps a capped row in its own workspace. */
const OWNER_B = "other-founder@example.com";
const wsB = seedWorkspace({ owner_email: OWNER_B, member_emails: [OWNER_B], plan: "founder" });
seedRepository(wsB.id, "other/repo");
const CLI_B = "stwin_probe_stale_mission_b";
wsB.cli_token_hash = await hashCliToken(CLI_B);
const cappedB = seedMission(wsB.id, {
  repo: "other/repo", claim_count: 3, lease_holder: "claimdig:" + "d".repeat(64), leased_at: ago(20 * MIN),
  created_at: ago(75 * MIN),
});

/* ── scenarios ─────────────────────────────────────────────────────────── */

const results = {};

const tick1 = await call("workspace", { action: "advance" }, OWNER);
if (tick1.status !== 200) throw new Error(`advance failed ${tick1.status} ${JSON.stringify(tick1.body)}`);

const snapshot = (c, res) => ({
  row: missionRow(c.mission.id),
  outcomes: outcomesFor(c.mission.id),
  approvals: approvalsFor(c.objective.id).map((a) => ({ pattern: a.pattern, kind: a.kind, answered: a.answered, mission_id: a.mission_id })),
  skipped: forObjective(res, "skipped", c.objective.id),
  escalated: forObjective(res, "escalated", c.objective.id),
  advanced: forObjective(res, "advanced", c.objective.id),
  missions: missionsFor(c.objective.id).length,
});

results.capped = snapshot(capped, tick1);
results.held = snapshot(held, tick1);
results.unclaimed = snapshot(unclaimed, tick1);
results.quiet = snapshot(quiet, tick1);

/* The tick after: the capped failure is an ordinary failure now, and the
 * loop takes it from there — one retry mission, no founder question. */
const tick2 = await call("workspace", { action: "advance" }, OWNER);
if (tick2.status !== 200) throw new Error(`advance 2 failed ${tick2.status} ${JSON.stringify(tick2.body)}`);
results.cappedNextTick = {
  ...snapshot(capped, tick2),
  retry: missionsFor(capped.objective.id).filter((m) => m.id !== capped.mission.id)
    .map((m) => ({ status: m.status, summary: m.summary, dedupe_key: m.dedupe_key, claim_count: m.claim_count })),
};
/* And the stall card is asked once — the second tick must not ask again. */
results.unclaimedNextTick = snapshot(unclaimed, tick2);

/* Parity: the worker door sweeps a capped row. */
const pending = await call("report", {
  action: "pending", machine_id: "mac-b", repo: "other/repo", tools: ["cli://claude-code"],
}, CLI_B);
results.reportSweep = {
  status: pending.status,
  offered: (pending.body?.missions || pending.body?.queue || []).length,
  row: missionRow(cappedB.id),
  outcomes: outcomesFor(cappedB.id),
};

results.fetchCalls = fetchCalls;

console.log(JSON.stringify(results));
