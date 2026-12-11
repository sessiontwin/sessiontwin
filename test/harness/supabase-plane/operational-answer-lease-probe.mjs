/**
 * WHAT AN ANSWER TO AN OPERATIONAL APPROVAL DOES TO ITS MISSION — driven
 * through the REAL `answer/index.ts` and `workspace/index.ts` handlers with
 * `Deno.serve` intercepted, the way every probe beside this one works.
 *
 * WHY THIS EXISTS (audit F11, 2026-09-29). `answer` released the mission's
 * lease on ANY answer to a `kind: "operational"` approval and wrote
 * `status: "running"` without reading the mission's status: a mission the
 * founder had stopped (cancel_mission → failed) came back to `running`,
 * unleased, when the still-open approval was answered — even with "deny" —
 * and the next claim ran the work the user had stopped AND denied. A deny on a
 * mission still running dropped the live worker's lease.
 *
 * Status and body as the handlers returned them, and the mission rows they
 * left — never the handler source.
 *
 *   deno run -A test/harness/supabase-plane/operational-answer-lease-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedMission, seedApproval, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  throw new Error(`operational-answer-lease-probe: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["answer", "workspace"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=operational-answer-lease-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";

const call = async (fn, body, bearer) => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST", headers, body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed || {} };
};

/** A running mission leased by mac-1, with one open operational approval about it. */
function world() {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const mission = seedMission(ws.id, {
    status: "running", lease_holder: "mac-1", leased_at: new Date().toISOString(),
  });
  const approval = seedApproval(ws.id, {
    kind: "operational", risk: "low", question: "Run the migration?", mission_id: mission.id,
  });
  return { ws, mission, approval };
}

const missionOf = (id) => {
  const m = dump("missions").find((r) => r.id === id) || {};
  return { status: m.status ?? null, lease_holder: m.lease_holder ?? null };
};

const results = {};

/* Control: approve on a running mission releases the lease, as it always did. */
{
  const { mission, approval } = world();
  const r = await call("answer", { approval_id: approval.id, answer: "approve" }, OWNER);
  results.approveRunning = { status: r.status, lease_released: r.body.lease_released ?? null, mission: missionOf(mission.id) };
}

/* Deny on a running mission: the live worker keeps its lease. */
{
  const { mission, approval } = world();
  const r = await call("answer", { approval_id: approval.id, answer: "deny" }, OWNER);
  results.denyRunning = { status: r.status, lease_released: r.body.lease_released ?? null, mission: missionOf(mission.id) };
}

/* The user stops the mission, then answers the approval that is still open. */
for (const answer of ["deny", "approve"]) {
  const { ws, mission, approval } = world();
  const stop = await call("workspace", { action: "cancel_mission", workspace_id: ws.id, mission_id: mission.id }, OWNER);
  const afterStop = missionOf(mission.id);
  const r = await call("answer", { approval_id: approval.id, answer }, OWNER);
  results[`${answer}AfterStop`] = {
    stop: stop.status,
    afterStop,
    status: r.status,
    lease_released: r.body.lease_released ?? null,
    lease_release_error: r.body.lease_release_error ?? null,
    mission: missionOf(mission.id),
  };
}

globalThis.fetch = realFetch;
console.log(JSON.stringify(results));
