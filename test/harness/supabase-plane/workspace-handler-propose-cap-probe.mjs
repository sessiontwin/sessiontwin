/**
 * IS A FOLLOW-UP QUESTION CUT BY TWIN_PROPOSE_CAP ASKED ON A LATER TICK?
 *
 * The Twin's PROPOSE step turns this tick's deltas into cards, at most
 * TWIN_PROPOSE_CAP per tick, and the skip it records says "the rest wait for
 * the next one". But deltas are derived from diffTwin(prev, next) only, and
 * the snapshot holding them is written BEFORE the cards are raised — so on
 * the next tick the previous snapshot already contains every verdict, the
 * diff is empty, and the capped proposal was never asked (audit F25).
 *
 * Driven through the REAL `workspace/index.ts` with `Deno.serve` intercepted,
 * the same way `workspace-handler-admit-past-declined-probe.mjs` beside it is.
 *
 * Two scenarios, each on a fresh workspace with an engineer and a writer:
 *
 *   capped — a content subscription on product_changed exists; TWIN_PROPOSE_CAP
 *     + 1 engineering PASS verdicts land between two ticks; then two more ticks.
 *   before — the same verdicts land and are folded BEFORE the subscription is
 *     created; then two more ticks. Work that was already folded when the user
 *     subscribed must not be proposed after the fact.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling Node suite must treat as NOT_MEASURED, never a pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-handler-propose-cap-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedAgent, seedMission, createClient, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => {
  throw new Error(`propose-cap-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=propose-cap-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

/** Bound to the handler's own constant, so moving the cap moves the fixture. */
const SRC = await Deno.readTextFile(new URL("functions/workspace/index.ts", ROOT));
const CAP = Number(SRC.match(/const TWIN_PROPOSE_CAP = (\d+);/)?.[1] ?? NaN);
if (!Number.isFinite(CAP) || CAP < 1) throw new Error(`could not read TWIN_PROPOSE_CAP (got ${CAP})`);

const OWNER = "founder@example.com";
const sr = createClient();

const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed };
};

const tick = async (wsId) => {
  const t = await call({ action: "advance", workspace_id: wsId });
  return {
    status: t.status,
    error: t.body?.twin?.error ?? null,
    propose_error: t.body?.twin?.propose_error ?? null,
    proposed: (t.body?.twin?.proposed || []).length,
    skipped: (t.body?.twin?.propose_skipped || []).map((s) => s.reason),
  };
};

const subscribe = (wsId) => call({
  action: "department_subscription_create",
  workspace_id: wsId,
  on_delta: "product_changed",
  department_id: "content",
  title_template: "Write up {{subject_id}}",
  goal_template: "Document verdict {{subject_id}} on mission {{mission_id}}",
});

async function landVerdicts(wsId, engId, n) {
  for (let i = 0; i < n; i++) {
    const m = seedMission(wsId, { status: "completed", agent_id: engId, title: `eng ${i}` });
    await sr.from("verdicts").insert({
      workspace_id: wsId, mission_id: m.id, verdict: "PASS", attempt: 1, evidence: [],
      head_authenticated: true, created_at: new Date(Date.now() + i).toISOString(),
    });
  }
}

const cards = (wsId) =>
  dump("approvals").filter((a) => a.workspace_id === wsId && a.raised_by === "twin-subscription");

const N = CAP + 1;
const out = { cap: CAP, verdicts: N };

{
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const eng = seedAgent(ws.id, { display_name: "Eng", department_id: "engineering" });
  seedAgent(ws.id, { display_name: "Writer", department_id: "content" });
  const created = await subscribe(ws.id);
  const t1 = await tick(ws.id);
  await landVerdicts(ws.id, eng.id, N);
  const t2 = await tick(ws.id);
  const afterT2 = cards(ws.id).length;
  const t3 = await tick(ws.id);
  const t4 = await tick(ws.id);
  const all = cards(ws.id);
  out.capped = {
    create_status: created.status,
    ticks: [t1, t2, t3, t4],
    cards_after_t2: afterT2,
    cards_after_t4: all.length,
    distinct_patterns_after_t4: new Set(all.map((a) => a.pattern)).size,
  };
}

{
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const eng = seedAgent(ws.id, { display_name: "Eng", department_id: "engineering" });
  seedAgent(ws.id, { display_name: "Writer", department_id: "content" });
  const t1 = await tick(ws.id);
  await landVerdicts(ws.id, eng.id, N);
  const t2 = await tick(ws.id);
  // Later than every snapshot so far — the subscription is strictly newer.
  await new Promise((r) => setTimeout(r, 5));
  const created = await subscribe(ws.id);
  const t3 = await tick(ws.id);
  const t4 = await tick(ws.id);
  out.before = {
    create_status: created.status,
    ticks: [t1, t2, t3, t4],
    cards_after_t4: cards(ws.id).length,
  };
}

console.log(JSON.stringify(out));
