/**
 * AN OBJECTIVE BEHIND FORTY OLDER ONES IS STILL WORKED ON — AND COUNTED.
 *
 * `advance` read its open objectives oldest-first with `.limit(40)`: no
 * cursor, no rotation, no truncation flag. Objectives close only on a PASS or
 * a denied escalation, so forty long-running ones pile up, and the 41st —
 * the one the user just stated — was in no list on any tick, got no mission, and
 * `management.live_objectives` said 40 while the table held 41 (audit F200).
 *
 * Seeds N older open objectives, each with healthy work in flight (so the
 * tick rightly skips them), plus one NEW objective with nothing started, and
 * runs three ticks of the real handler. `Math.random` is pinned per tick to
 * the draws named in the scenario, so a rotated window is reproducible here
 * and random in production.
 *
 * Prints one JSON object and exits 0; a throw is a harness failure, which the
 * calling test reads as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/objective-window-probe.mjs
 */
import {
  resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, seedMission, dump,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`objective-window-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=objective-window-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const MIN = 60_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const realRandom = Math.random;

async function call(body, draw) {
  Math.random = () => draw;
  try {
    const res = await handler(new Request("http://fn/workspace", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
      body: JSON.stringify(body),
    }));
    return { status: res.status, body: await res.json() };
  } finally {
    Math.random = realRandom;
  }
}

async function scenario(nOld, draws) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", runs_used: 0 });
  seedRepository(ws.id, "acme/billing");
  const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
  for (let i = 0; i < nOld; i++) {
    const o = seedObjective(ws.id, {
      statement: `Older outcome ${i}`, status: "executing", owner_agent_id: agent.id,
      created_at: ago((1000 - i) * 60 * MIN),
    });
    // Work already in flight and healthy: leased two minutes ago.
    seedMission(ws.id, {
      objective_id: o.id, agent_id: agent.id, status: "running", claim_count: 1,
      lease_holder: "mac-one", leased_at: ago(2 * MIN), created_at: ago(10 * MIN),
    });
  }
  const fresh = seedObjective(ws.id, {
    statement: "Ship the invoice export", status: "open", owner_agent_id: agent.id, created_at: ago(1 * MIN),
  });
  const ticks = [];
  for (const draw of draws) {
    const r = await call({ action: "advance", workspace_id: ws.id }, draw);
    const mention = (list) => (r.body?.[list] || []).some((e) => e.objective_id === fresh.id);
    ticks.push({
      status: r.status,
      fresh_named: mention("advanced") || mention("blocked") || mention("skipped"),
      live_objectives: r.body?.management?.live_objectives ?? null,
      objective_window: r.body?.objective_window ?? null,
    });
  }
  return {
    open_objectives_in_db: dump("objectives").filter((o) => !["completed", "failed", "cancelled"].includes(o.status)).length,
    fresh_missions: dump("missions").filter((m) => m.objective_id === fresh.id).length,
    ticks,
  };
}

console.log(JSON.stringify({
  control_39_older: await scenario(39, [0]),
  behind_40_older: await scenario(40, [0, 0.5, 0.999]),
}));
