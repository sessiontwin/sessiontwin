/**
 * The os snapshot grades each mission card from the `verdicts` rows it read.
 * That read was the newest 80 verdict rows of the WHOLE workspace, one row per
 * attempt, capped apart from the 80 missions it grades — so one re-verified
 * mission pushed the oldest mission's PASS row out, and that card read
 * UNVERIFIED / "absence": "nothing graded it", over a mission that PASSED.
 *
 * Drives the REAL `workspace/index.ts` (`os` and `founder_query`) on the
 * supabase-fake. Prints one JSON line; a throw is a harness failure.
 */
import {
  resetSupabaseFake, seedWorkspace, seedMission, seedTenantRow,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`verdicts probe: unexpected real fetch — ${args[0]}`); };
let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=verdicts-for-the-missions-in-hand");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const T0 = Date.parse("2026-09-01T00:00:00.000Z");
const at = (i) => new Date(T0 + i * 60_000).toISOString();

async function call(body) {
  const realLog = console.log;
  console.log = () => {};
  try {
    const res = await handler(new Request("http://fn/workspace", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
      body: JSON.stringify(body),
    }));
    return { status: res.status, body: await res.json() };
  } finally {
    console.log = realLog;
  }
}

/* `attempts(i)` verdict rows for mission i, all PASS; `graded(i)` false leaves
 * mission i with no verdict at all — the honest UNVERIFIED. */
async function scenario({ missions, attempts, graded = () => true }) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const ms = [];
  for (let i = 0; i < missions; i++) {
    ms.push(seedMission(ws.id, { status: "completed", goal: `Job ${i}`, created_at: at(i), updated_at: at(i + 1) }));
  }
  let t = 1000;
  for (let i = 0; i < missions; i++) {
    if (!graded(i)) continue;
    for (let a = 1; a <= attempts(i); a++) {
      seedTenantRow("verdicts", ws.id, { mission_id: ms[i].id, attempt: a, passed: true, verdict: "PASS", created_at: at(t++) });
    }
  }
  const os = await call({ action: "os", workspace_id: ws.id });
  const q = await call({ action: "founder_query", workspace_id: ws.id, query: "what completed overnight" });
  const cards = os.body?.brief?.mission_cards || [];
  const tally = {};
  for (const c of cards) {
    const k = `${c.verdict_state}/${c.verdict_state_source}`;
    tally[k] = (tally[k] || 0) + 1;
  }
  const oldest = cards.find((c) => c.id === ms[0].id);
  return {
    status: os.status,
    cards: cards.length,
    tally,
    oldest: oldest ? { verdict_state: oldest.verdict_state, verdict_state_source: oldest.verdict_state_source } : null,
    verdicts_truncated: os.body?.data_limits?.verdicts_truncated ?? null,
    query_answer: q.body?.answer ?? null,
  };
}

console.log(JSON.stringify({
  /* The finding: 80 PASSed missions, the newest one verified twice. */
  reverified: await scenario({ missions: 80, attempts: (i) => (i === 79 ? 2 : 1) }),
  /* Control: a mission nobody graded is still UNVERIFIED by absence. */
  ungraded: await scenario({ missions: 80, attempts: () => 1, graded: (i) => i !== 0 }),
  /* More attempts than any bounded read holds: a card whose rows were cut is
   * UNKNOWN (the read could not say), never UNVERIFIED (nothing graded it). */
  overflowing: await scenario({ missions: 80, attempts: () => 5 }),
}));
