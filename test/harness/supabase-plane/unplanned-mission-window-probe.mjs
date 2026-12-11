/**
 * AN UNPLANNED OBJECTIVE MUST SEE ITS NEWEST MISSION — the `advance` tick's
 * missions read, driven through the REAL `workspace/index.ts` handler with
 * `Deno.serve` intercepted exactly as `lifetime-cap-probe.mjs` does, so
 * `supabase/test/*.test.mjs` (Node, which cannot execute the handler) can
 * assert on EXECUTED behaviour rather than source text.
 *
 * A PROBE, not a pass/fail harness: prints one JSON object of named results
 * to stdout and exits 0 whenever every call completed. A thrown error is a
 * HARNESS failure and exits 1 — the calling test must read that as
 * NOT_MEASURED, never as its assertions quietly finding nothing.
 *
 *   deno run -A test/harness/supabase-plane/unplanned-mission-window-probe.mjs
 *
 * The defect (audit F53, 2026-09-29): the read was
 * `.order("created_at", { ascending: true }).limit(objectivePlan ? WINDOW : 5)`
 * — for an objective with NO plan, the OLDEST five missions — and the
 * truncation guard was `Boolean(objectivePlan) && …`, so the no-plan branch
 * never noticed. From the sixth mission on the tick was blind to the newest.
 * Three objectives, each in its own workspace so no enqueue or run reserve can
 * be mistaken for another's:
 *
 *   sixthFailed  — 5 failed attempts, 4 recovery grants the user approved, and the
 *                  6th mission (them 4th grant) FAILED. 6 failures > 1 + 4, so
 *                  the rule says ask them. Expected: no 7th mission, one open
 *                  recovery card, the 6th mission's dedupe key untouched.
 *   sixthPassed  — the same history, the 6th mission COMPLETED with an
 *                  independent PASS Verdict. Expected: objective `achieved`,
 *                  no 7th mission.
 *   fullWindow   — 40 failed attempts (the whole window), 40 grants, and a
 *                  41st mission RUNNING. Expected: the tick refuses to guess —
 *                  a `skipped` entry naming the truncated missions read, no
 *                  42nd mission, the objective still `executing`.
 *   fetchCalls   — real network calls made (must be 0)
 */
import {
  resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, seedMission, seedApproval,
  seedTenantRow, dump,
} from "./supabase-fake.js";
import {
  escalationPattern, RECOVERY_EXHAUSTED,
} from "../../../supabase/functions/_shared/super-agent-observe-edge.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`unplanned-mission-window-probe: unexpected real fetch — ${args[0]}`);
};

const realServe = Deno.serve;
const captured = [];
Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=unplanned-mission-window-probe");
Deno.serve = realServe;
if (!captured.length) throw new Error("workspace never called Deno.serve");
const handler = captured[0];

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

resetSupabaseFake();

const MIN = 60 * 1000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const RECOVERY = escalationPattern(RECOVERY_EXHAUSTED);

const tick = async (label, owner) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${owner}` },
    body: JSON.stringify({ action: "advance" }),
  }));
  const body = await res.json();
  if (res.status !== 200) throw new Error(`${label}: advance failed ${res.status} ${JSON.stringify(body)}`);
  return body;
};

/** One workspace, one employee, one UNPLANNED objective with `failed` failed
 *  missions and `grants` approved recovery escalations. */
function seedHistory(label, failed, grants) {
  const owner = `${label}@example.com`;
  const ws = seedWorkspace({ owner_email: owner, member_emails: [owner], plan: "founder", runs_used: 0 });
  seedRepository(ws.id, "acme/billing");
  const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
  const objective = seedObjective(ws.id, { statement: `Objective ${label}`, status: "executing" });
  for (let i = 0; i < failed; i++) {
    seedMission(ws.id, {
      objective_id: objective.id, agent_id: agent.id, status: "failed",
      summary: `Attempt ${i + 1} failed`, claim_count: 1, done_when: "npm-test",
      dedupe_key: null,
      created_at: ago((failed + 20 - i) * 60 * MIN),
    });
  }
  for (let i = 0; i < grants; i++) {
    seedApproval(ws.id, {
      objective_id: objective.id, pattern: RECOVERY, answered: true, answer: "approve",
      answered_at: ago((grants + 10 - i) * 60 * MIN), created_at: ago((grants + 10 - i) * 60 * MIN + MIN),
    });
  }
  return { owner, ws, agent, objective };
}

const missionsOf = (o) => dump("missions").filter((m) => m.objective_id === o.id);
const openRecoveryCards = (o) =>
  dump("approvals").filter((a) => a.objective_id === o.id && a.pattern === RECOVERY && !a.answered);
const objectiveStatus = (o) => dump("objectives").find((r) => r.id === o.id)?.status ?? null;
const forObjective = (body, list, o) => (body?.[list] || []).filter((e) => e.objective_id === o.id);

/* ── sixthFailed / sixthPassed: the newest mission is the 6th ─────────── */

const A = seedHistory("sixth-failed", 5, 4);
const aSixth = seedMission(A.ws.id, {
  objective_id: A.objective.id, agent_id: A.agent.id, status: "failed",
  summary: "Attempt 6 failed", claim_count: 1, done_when: "npm-test",
  dedupe_key: `obj-retry:${A.objective.id}:6`, created_at: ago(5 * 60 * MIN),
});
const B = seedHistory("sixth-passed", 5, 4);
const bSixth = seedMission(B.ws.id, {
  objective_id: B.objective.id, agent_id: B.agent.id, status: "completed",
  summary: "Attempt 6 completed", claim_count: 1, done_when: "npm-test",
  dedupe_key: `obj-retry:${B.objective.id}:6`, created_at: ago(5 * 60 * MIN),
});
seedTenantRow("verdicts", B.ws.id, { mission_id: bSixth.id, passed: true, verdict: "PASS", created_at: ago(4 * 60 * MIN) });

/* ── fullWindow: forty failures fill the window; the 41st is running ──── */

const C = seedHistory("full-window", 40, 40);
seedMission(C.ws.id, {
  objective_id: C.objective.id, agent_id: C.agent.id, status: "running",
  summary: "Attempt 41 running", claim_count: 1, done_when: "npm-test",
  lease_holder: "mac-1", leased_at: ago(1 * MIN),
  dedupe_key: `obj-retry:${C.objective.id}:41`, created_at: ago(2 * MIN),
});

const results = {};

const tA = await tick("sixthFailed", A.owner);
results.sixthFailed = {
  missions: missionsOf(A.objective).length,
  openRecoveryCards: openRecoveryCards(A.objective).length,
  advanced: forObjective(tA, "advanced", A.objective).length,
  sixthDedupeKey: dump("missions").find((m) => m.id === aSixth.id)?.dedupe_key ?? null,
  expectedSixthDedupeKey: `obj-retry:${A.objective.id}:6`,
  objective: objectiveStatus(A.objective),
};

const tB = await tick("sixthPassed", B.owner);
results.sixthPassed = {
  missions: missionsOf(B.objective).length,
  objective: objectiveStatus(B.objective),
  closed: forObjective(tB, "closed", B.objective).map((c) => ({ to: c.to, verdict_ids: c.verdict_ids })),
  advanced: forObjective(tB, "advanced", B.objective).length,
};

const tC = await tick("fullWindow", C.owner);
results.fullWindow = {
  missions: missionsOf(C.objective).length,
  objective: objectiveStatus(C.objective),
  advanced: forObjective(tC, "advanced", C.objective).length,
  escalated: forObjective(tC, "escalated", C.objective).length,
  skipped: forObjective(tC, "skipped", C.objective).map((s) => s.why),
};

results.fetchCalls = fetchCalls;

console.log(JSON.stringify(results));
