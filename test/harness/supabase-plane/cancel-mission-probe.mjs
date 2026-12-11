/**
 * THE FOUNDER STOPS ONE MISSION — driven through the REAL `workspace/index.ts`
 * and `report/index.ts` handlers, `Deno.serve` intercepted exactly as
 * `run.js` and `employee-binding-probe.mjs` do, so `supabase/test/*.test.mjs`
 * (Node, which cannot execute these handlers) can assert on EXECUTED
 * behaviour rather than source text.
 *
 * A PROBE, not a pass/fail harness: prints one JSON object of named results
 * to stdout and exits 0 whenever every call completed. A thrown error is a
 * HARNESS failure and exits 1 — the calling test must read that as
 * NOT_MEASURED, never as its assertions quietly finding nothing.
 *
 *   deno run -A test/harness/supabase-plane/cancel-mission-probe.mjs
 *
 * Scenarios, each a named key in the output:
 *
 *   member          — an invited teammate's browser session → 403 owner_only
 *   machine         — the workspace's own CLI token → 403 (a worker cannot
 *                     stop the work it may be running, §19)
 *   noMissionId     — owner, no mission_id → 400
 *   otherWorkspace  — owner A stopping owner B's mission → 404, B's row
 *                     untouched
 *   stop            — owner stops their own LEASED mission → 200; the row
 *                     reads failed, lease_holder/leased_at NULL, summary
 *                     names them; one `note` step with source founder_stop;
 *                     exactly one mission_outcomes row, ABANDONED; zero
 *                     verdicts rows
 *   stopAgain       — the same mission again → 409, still one outcome row
 *   workerAfterStop — the worker's old claim token trying to write a step
 *                     after the stop → refused
 *   fetchCalls      — real network calls made (must be 0)
 */
import {
  resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, dump,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`cancel-mission-probe: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=cancel-mission-probe");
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

const missionRow = (id) => dump("missions").find((m) => m.id === id) || null;
const stepsFor = (id) => dump("mission_steps").filter((s) => s.mission_id === id);
const outcomesFor = (id) => dump("mission_outcomes").filter((o) => o.mission_id === id);
const verdictsFor = (id) => dump("verdicts").filter((v) => v.mission_id === id);

/* ── fixtures: two companies, one machine credential each ─────────────── */

const OWNER_A = "founder@example.com";
const MEMBER_A = "member@example.com";
const OWNER_B = "other-founder@example.com";

const wsA = seedWorkspace({ owner_email: OWNER_A, member_emails: [OWNER_A, MEMBER_A], plan: "founder" });
const wsB = seedWorkspace({ owner_email: OWNER_B, member_emails: [OWNER_B], plan: "founder" });
seedRepository(wsA.id, "acme/billing");
seedRepository(wsB.id, "other/repo");
const agentA = seedAgent(wsA.id, { display_name: "Ada", executor_uri: "cli://claude-code" });

const CLI_A = "stwin_probe_cancel_mission_a";
wsA.cli_token_hash = await hashCliToken(CLI_A);

/* A's mission, enqueued by A's owner and CLAIMED by A's machine — so a lease
 * is genuinely held when the founder presses Stop. */
const enqueued = await call("workspace", {
  action: "start_machine_mission", goal: "Fix the tax rounding in billing", repo: "acme/billing", agent_id: agentA.id,
}, OWNER_A);
if (enqueued.status !== 200 || !enqueued.body.mission_id) {
  throw new Error(`fixture: enqueue failed ${enqueued.status} ${JSON.stringify(enqueued.body)}`);
}
const missionId = enqueued.body.mission_id;

const claimed = await call("report", {
  action: "claim", mission_id: missionId, machine_id: "mac-one", repo: "acme/billing", tools: ["cli://claude-code"],
}, CLI_A);
if (claimed.status !== 200 || !claimed.body.claim_token) {
  throw new Error(`fixture: claim failed ${claimed.status} ${JSON.stringify(claimed.body)}`);
}
const claimToken = claimed.body.claim_token;
const leasedBefore = missionRow(missionId);

/* B's mission — the one A must not be able to reach. */
const enqueuedB = await call("workspace", {
  action: "start_machine_mission", goal: "Something of B's", repo: "other/repo",
}, OWNER_B);
if (enqueuedB.status !== 200 || !enqueuedB.body.mission_id) {
  throw new Error(`fixture: B enqueue failed ${enqueuedB.status} ${JSON.stringify(enqueuedB.body)}`);
}
const missionB = enqueuedB.body.mission_id;

/* ── scenarios ─────────────────────────────────────────────────────────── */

const results = {};

results.member = await call("workspace", { action: "cancel_mission", mission_id: missionId }, MEMBER_A);
results.machine = await call("workspace", { action: "cancel_mission", mission_id: missionId }, CLI_A);
results.noMissionId = await call("workspace", { action: "cancel_mission" }, OWNER_A);
results.otherWorkspace = {
  ...(await call("workspace", { action: "cancel_mission", mission_id: missionB }, OWNER_A)),
  rowAfter: missionRow(missionB),
};

/* Nothing above may have changed A's leased mission. */
results.untouchedByRefusals = {
  status: missionRow(missionId)?.status,
  lease_holder: missionRow(missionId)?.lease_holder,
  leaseWasHeldBefore: Boolean(leasedBefore?.lease_holder),
  outcomes: outcomesFor(missionId).length,
};

const stop = await call("workspace", {
  action: "cancel_mission", mission_id: missionId, reason: "wrong repo, start over",
}, OWNER_A);
results.stop = {
  ...stop,
  rowAfter: missionRow(missionId),
  steps: stepsFor(missionId).map((s) => ({ kind: s.kind, title: s.title, detail: s.detail, payload: s.payload })),
  outcomes: outcomesFor(missionId),
  verdicts: verdictsFor(missionId).length,
};

results.stopAgain = {
  ...(await call("workspace", { action: "cancel_mission", mission_id: missionId }, OWNER_A)),
  outcomes: outcomesFor(missionId).length,
  rowAfter: missionRow(missionId),
};

results.workerAfterStop = await call("report", {
  action: "step", mission_id: missionId, claim_token: claimToken, kind: "edit", title: "still here?",
}, CLI_A);

results.workerCloseAfterStop = await call("report", {
  action: "close", mission_id: missionId, claim_token: claimToken, status: "completed",
}, CLI_A);

results.fetchCalls = fetchCalls;

console.log(JSON.stringify(results));
