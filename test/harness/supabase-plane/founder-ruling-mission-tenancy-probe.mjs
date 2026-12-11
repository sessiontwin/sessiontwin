/**
 * MAY COMPANY A'S RULING CITE COMPANY B'S MISSION AS ITS mission_id?
 *
 * Drives the REAL `workspace/index.ts` handler (Deno.serve intercepted) with a
 * `document` ruling — one of the two kinds that carry `mission_id` as
 * provenance. The subject_* ids were already checked against the workspace;
 * `mission_id` was not, so A could store a row pointing at B's mission, and
 * the founder_rulings FK (`on delete no action`) then refused B's own
 * workspace deletion, with no way to remove the append-only row.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure.
 *
 *   deno run -A test/harness/supabase-plane/founder-ruling-mission-tenancy-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedMission, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...a) => { throw new Error(`founder-ruling-mission-tenancy-probe: unexpected fetch ${a[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=ruling-mission-tenancy-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json().catch(() => null) };
};

resetSupabaseFake();
const A = "a-owner@example.com";
const B = "b-owner@example.com";
const wsA = seedWorkspace({ name: "A Co", owner_email: A, member_emails: [A] });
const wsB = seedWorkspace({ name: "B Co", owner_email: B, member_emails: [B] });
const missionA = seedMission(wsA.id, { id: "11111111-1111-4111-8111-111111111111", status: "completed" });
const missionB = seedMission(wsB.id, { id: "22222222-2222-4222-8222-222222222222", status: "completed" });
const base = {
  action: "founder_ruling",
  workspace_id: wsA.id,
  subject_kind: "document",
  subject_path: "docs/x.md",
  subject_digest: "a".repeat(64),
  ruling: "accepted",
};

const control = await call({ ...base, mission_id: missionA.id }, A);
const foreign = await call({ ...base, mission_id: missionB.id }, A);
const missing = await call({ ...base, mission_id: "33333333-3333-4333-8333-333333333333" }, A);
const foreignSubject = await call({
  action: "founder_ruling",
  workspace_id: wsA.id,
  subject_kind: "mission",
  subject_mission_id: missionB.id,
  ruling: "accepted",
}, A);
const rows = dump("founder_rulings");

console.log(JSON.stringify({
  control: { status: control.status, mission_id: control.body?.ruling?.mission_id ?? null },
  foreign: { status: foreign.status, mission_id: foreign.body?.ruling?.mission_id ?? null, error: foreign.body?.error ?? null },
  missing: { status: missing.status, error: missing.body?.error ?? null },
  foreignSubject: { status: foreignSubject.status, error: foreignSubject.body?.error ?? null },
  storedInA_citingB: rows.filter((r) => r.workspace_id === wsA.id && r.mission_id === missionB.id).length,
}));
