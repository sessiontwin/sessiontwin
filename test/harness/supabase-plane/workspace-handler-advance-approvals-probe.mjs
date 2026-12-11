/**
 * DOES ADVANCE STILL SEE THE APPROVAL IT ALREADY RAISED, AND THE ANSWER THE USER
 * ALREADY GAVE, WHEN THE WORKSPACE HOLDS MORE APPROVALS THAN ONE PAGE?
 *
 * Driven through the REAL `workspace/index.ts` with `Deno.serve` intercepted,
 * the same way `owner-gate-probe.mjs` beside it drives the owner gate. No
 * network, no database — `deno.json` in this directory remaps the supabase-js
 * specifier onto `supabase-fake.js`.
 *
 * Five scenarios. Four share one mission that has been silent for three hours;
 * the fifth swaps it for a failed one so the tick gets past the stall check and
 * reaches the run reserve:
 *
 *   duplicate — the founder has an OPEN `mission_stalled:<id>` escalation for
 *     that mission, plus NOISE unanswered approvals inserted BEFORE it. If the
 *     tick dedupes from a truncated workspace-wide page, the genuine row is off
 *     the end of it, and advance raises a SECOND identical card. A five-minute
 *     cron then does that 288 times a day.
 *
 *   answered — the founder has ANSWERED "approve" about that mission (stop it),
 *     with NOISE answers that are all more recent. If the tick reads only the
 *     newest page of answers, their decision is invisible and advance asks them
 *     the same question again instead of reaping the mission.
 *
 *   flood / control — the two ends of the same boundary: past the window the
 *     tick must refuse rather than decide, and with no noise at all it must
 *     behave exactly as it always did.
 *
 *   billing — the workspace-level "you are out of runs" card, which is not
 *     attached to any objective and so cannot be found in the per-objective
 *     reads. Same truncation, same duplicate.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling Node suite must treat as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-handler-advance-approvals-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedAgent, createClient, dump } from "./supabase-fake.js";
import { stalledPattern } from "../../../supabase/functions/_shared/super-agent-observe-edge.ts";
import { BILLING_EXHAUSTED_PATTERN } from "../../../supabase/functions/_shared/judgment.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  throw new Error(`advance-approvals-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=advance-approvals-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const HOURS = 60 * 60 * 1000;

/**
 * How much noise to bury the real row under — derived from the handler's own
 * window, never a number typed here.
 *
 * The two scenarios need opposite sides of the same boundary and both must
 * move when the window moves: `WITHIN` fills the objective to just under the
 * window, so the genuine row IS readable and a tick that still misses it is
 * reading the wrong set (the defect: a workspace-wide `.limit(80)`); `FLOOD`
 * pushes past the window, where the honest answer is to refuse rather than
 * decide from a prefix. Bound to the constant that governs them, so a later
 * edit to the window cannot leave this probe testing nothing.
 */
const SRC = await Deno.readTextFile(new URL("functions/workspace/index.ts", ROOT));
const WINDOW = Number(
  SRC.match(/const OBJECTIVE_APPROVAL_WINDOW = (\d+);/)?.[1] ?? NaN,
);
if (!Number.isFinite(WINDOW) || WINDOW < 20) {
  throw new Error(`could not read OBJECTIVE_APPROVAL_WINDOW from the handler (got ${WINDOW})`);
}
const WITHIN = WINDOW - 10;
const FLOOD = WINDOW + 10;

const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed };
};

/**
 * One workspace, one open objective, one machine_queue mission that has been
 * running with no heartbeat for three hours — the state `inflightDecision`
 * escalates about.
 */
async function scenario(seedApprovals, { workspace = {}, mission = {} } = {}) {
  resetSupabaseFake();
  const ws = seedWorkspace({
    owner_email: OWNER,
    member_emails: [OWNER],
    plan: "founder",
    ...workspace,
  });
  seedAgent(ws.id, { display_name: "Engineering Claude", role_title: "Engineer" });
  const sr = createClient();
  const objectiveId = "obj-stall-probe";
  const missionId = "m-silent";
  await sr.from("objectives").insert({
    id: objectiveId,
    workspace_id: ws.id,
    status: "executing",
    statement: "Ship the thing",
  });
  await sr.from("missions").insert({
    id: missionId,
    workspace_id: ws.id,
    objective_id: objectiveId,
    kind: "machine_queue",
    status: "running",
    goal: "Advance objective: Ship the thing",
    leased_at: new Date(Date.now() - 3 * HOURS).toISOString(),
    created_at: new Date(Date.now() - 4 * HOURS).toISOString(),
    ...mission,
  });
  const pattern = stalledPattern(missionId);
  await seedApprovals({ sr, ws, objectiveId, missionId, pattern });
  const res = await call({ action: "advance", workspace_id: ws.id }, OWNER);
  const approvals = dump("approvals");
  return {
    status: res.status,
    escalated: res.body?.escalated ?? null,
    skipped: res.body?.skipped ?? null,
    blocked: res.body?.blocked ?? null,
    /* The number that matters: how many OPEN cards now exist for this one
     * stalled mission. Two is the flood. */
    openForPattern: approvals.filter((a) => a.pattern === pattern && a.answered === false).length,
    openBilling: approvals.filter(
      (a) => a.pattern === BILLING_EXHAUSTED_PATTERN && a.answered === false,
    ).length,
    missionStatus: dump("missions").find((m) => m.id === missionId)?.status ?? null,
  };
}

const noiseOpen = async (sr, ws, objectiveId, n, tag) => {
  for (let i = 0; i < n; i += 1) {
    await sr.from("approvals").insert({
      workspace_id: ws.id,
      objective_id: objectiveId,
      pattern: `${tag}:${i}`,
      question: `noise ${i}`,
      answered: false,
      raised_by: "super-agent",
    });
  }
};

const openStalled = (sr, ws, objectiveId, missionId, pattern) =>
  sr.from("approvals").insert({
    workspace_id: ws.id,
    objective_id: objectiveId,
    mission_id: missionId,
    pattern,
    question: "A mission has been running without a check-in…",
    answered: false,
    raised_by: "super-agent",
  });

const noiseAnswered = async (sr, ws, objectiveId, n) => {
  for (let i = 0; i < n; i += 1) {
    await sr.from("approvals").insert({
      workspace_id: ws.id,
      objective_id: objectiveId,
      pattern: `noise_answered:${i}`,
      question: `noise ${i}`,
      answered: true,
      answer: "approve",
      /* Every one of these is more recent than their real answer below, so a
       * newest-first page that is too small drops the row that decides. */
      answered_at: new Date(Date.now() - 60 * 1000 * (n - i)).toISOString(),
      raised_by: "super-agent",
    });
  }
};

const results = { windowSize: WINDOW, withinCount: WITHIN, floodCount: FLOOD };

/* 1 — an open escalation already exists for this exact mission, buried under
 * noise inserted BEFORE it, with the objective still inside the window.
 * Advance must skip, not ask twice. */
results.duplicate = await scenario(async ({ sr, ws, objectiveId, missionId, pattern }) => {
  await noiseOpen(sr, ws, objectiveId, WITHIN, "noise_open");
  await openStalled(sr, ws, objectiveId, missionId, pattern);
});

/* 2 — the user already answered "approve" (stop it). Their answer is the OLDEST, and
 * the objective is still inside the window. Advance must reap the mission, not
 * ask them the same question again. */
results.answered = await scenario(async ({ sr, ws, objectiveId, missionId, pattern }) => {
  await sr.from("approvals").insert({
    workspace_id: ws.id,
    objective_id: objectiveId,
    mission_id: missionId,
    pattern,
    question: "A mission has been running without a check-in…",
    answered: true,
    answer: "approve",
    answered_at: new Date(Date.now() - 3 * HOURS).toISOString(),
    raised_by: "super-agent",
  });
  await noiseAnswered(sr, ws, objectiveId, WITHIN);
});

/* 3 — past the window. Nothing here can tell whether the card that decides is
 * inside the read, so the honest move is to decide nothing and say so. Not a
 * duplicate, not a silent pass. */
results.flood = await scenario(async ({ sr, ws, objectiveId, missionId, pattern }) => {
  await noiseOpen(sr, ws, objectiveId, FLOOD, "noise_open");
  await openStalled(sr, ws, objectiveId, missionId, pattern);
});

/* 4 — control. No noise at all, one open escalation. If this one asks twice the
 * probe is measuring a broken fixture rather than a truncation defect. */
results.control = await scenario(async ({ sr, ws, objectiveId, missionId, pattern }) => {
  await openStalled(sr, ws, objectiveId, missionId, pattern);
});

/* 5 — the WORKSPACE-level question. The plan is out of runs, so the reserve
 * refuses and the tick wants to tell their once. The runs-exhausted card is
 * already open, buried under a page of unanswered approvals attached to OTHER
 * objectives — the shape that used to hide it. The mission is `failed` rather
 * than silent, so the observer asks for a retry and the tick gets all the way
 * to the reserve instead of stopping at the stall check.
 *
 * A second card is not a smaller defect than the stalled one. It is the same
 * unanswerable duplicate, on the question that is standing between their company
 * and doing any work at all. */
results.billing = await scenario(async ({ sr, ws }) => {
  for (let i = 0; i < WITHIN; i += 1) {
    await sr.from("approvals").insert({
      workspace_id: ws.id,
      objective_id: `other-objective-${i}`,
      pattern: `noise_open:${i}`,
      question: `noise ${i}`,
      answered: false,
      raised_by: "super-agent",
    });
  }
  await sr.from("approvals").insert({
    workspace_id: ws.id,
    objective_id: null,
    mission_id: null,
    pattern: BILLING_EXHAUSTED_PATTERN,
    question: "Your company has used every run on its plan…",
    answered: false,
    raised_by: "super-agent",
  });
}, {
  workspace: {
    plan: "free",
    runs_limit: 0,
    runs_used: 0,
    // Same month key the fake's reserve_mission_run computes, or the month
    // rolls over and the cap is lifted instead of refusing.
    runs_month_key: new Date().toISOString().slice(0, 7),
  },
  mission: { status: "failed", summary: "the run did not finish", leased_at: null },
});

globalThis.fetch = realFetch;
console.log(JSON.stringify(results));
