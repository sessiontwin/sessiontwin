/**
 * `mission_detail` read `mission_steps` seq ASCENDING, limit 401, and kept the
 * first 400 — so on a mission with more than 400 steps `card.last_step` was
 * step 400 and the newest steps (the close / verify tail) never reached the
 * page.
 *
 * Drives the REAL `workspace/index.ts` (`mission_detail`) on the supabase-fake,
 * once over 405 steps and once over 3. Prints one JSON line; a throw is a
 * harness failure.
 */
import {
  resetSupabaseFake, seedWorkspace, seedMission, seedTenantRow,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`mission_detail probe: unexpected real fetch — ${args[0]}`); };
let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=mission-detail-last-step");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";

async function scenario(total) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const m = seedMission(ws.id, { status: "completed" });
  for (let seq = 1; seq <= total; seq++) {
    const last = seq === total;
    seedTenantRow("mission_steps", ws.id, {
      mission_id: m.id, seq, kind: last ? "completed" : "note",
      title: last ? "Mission completed" : `step ${seq}`, detail: "", payload: {},
    });
  }
  const realLog = console.log;
  console.log = () => {};
  let res;
  try {
    res = await handler(new Request("http://fn/workspace", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
      body: JSON.stringify({ action: "mission_detail", workspace_id: ws.id, mission_id: m.id }),
    }));
  } finally {
    console.log = realLog;
  }
  const b = await res.json();
  const seqs = (b.steps || []).map((s) => s.seq);
  return {
    status: res.status,
    steps_returned: seqs.length,
    first_seq: seqs[0] ?? null,
    last_seq: seqs[seqs.length - 1] ?? null,
    ascending: seqs.every((s, i) => i === 0 || seqs[i - 1] < s),
    steps_truncated: b.steps_truncated ?? null,
    card_last_step: b.card?.last_step ? { seq: b.card.last_step.seq, title: b.card.last_step.title } : null,
  };
}

console.log(JSON.stringify({
  long: await scenario(405),
  short: await scenario(3),
}));
