/**
 * The os snapshot measures `step_count` / `last_step` for the missions that
 * could still move. That evidence was ONE read over every live mission,
 * `order seq asc limit 2000` — so two missions with 1,500 steps each kept
 * seq 1..1000 of each: "Evidence 1000 steps", and step 1000 as the newest.
 *
 * Drives the REAL `workspace/index.ts` (`os`) on the supabase-fake, with one
 * open approval about the first long mission so the Needs You evidence line is
 * measured too. Prints one JSON line; a throw is a harness failure.
 */
import {
  resetSupabaseFake, seedWorkspace, seedMission, seedTenantRow, seedApproval,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`step evidence probe: unexpected real fetch — ${args[0]}`); };
let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=live-step-evidence");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const T0 = Date.parse("2026-09-01T00:00:00.000Z");
const at = (i) => new Date(T0 + i * 1000).toISOString();

resetSupabaseFake();
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
const long = [];
for (const name of ["long-A", "long-B"]) {
  const m = seedMission(ws.id, { status: "running", goal: name, created_at: at(0) });
  for (let seq = 1; seq <= 1500; seq++) {
    seedTenantRow("mission_steps", ws.id, { mission_id: m.id, seq, kind: "note", title: `${name} step ${seq}`, created_at: at(seq) });
  }
  long.push(m);
}
const short = seedMission(ws.id, { status: "running", goal: "short", created_at: at(1) });
for (let seq = 1; seq <= 3; seq++) {
  seedTenantRow("mission_steps", ws.id, { mission_id: short.id, seq, kind: "note", title: `short step ${seq}`, created_at: at(seq) });
}
seedApproval(ws.id, { mission_id: long[0].id, question: "Push long-A?", kind: "judgment", created_at: at(5000) });

const realLog = console.log;
console.log = () => {};
const res = await handler(new Request("http://fn/workspace", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
  body: JSON.stringify({ action: "os", workspace_id: ws.id }),
}));
const body = await res.json();
console.log = realLog;

const cards = body?.brief?.mission_cards || [];
const card = (m) => {
  const c = cards.find((x) => x.id === m.id);
  return c ? { step_count: c.step_count, last_step: c.last_step?.title ?? null, last_seq: c.last_step?.seq ?? null } : null;
};
const item = (body?.judgment?.items || []).find((i) => i.mission_id === long[0].id);
console.log(JSON.stringify({
  status: res.status,
  longA: card(long[0]),
  longB: card(long[1]),
  short: card(short),
  needs_you_step_count: item?.evidence?.step_count ?? null,
}));
