/**
 * MISSIONS THE USER CHOSE TO LEAVE RUNNING DO NOT BLIND THE STALL SWEEP.
 *
 * The sweep read the 20 OLDEST open leased missions and nothing else.
 * Answering "deny" to a stall card means "leave it running": the mission
 * stays open, is never asked about again, and keeps its place among the
 * oldest. After 20 of those, a newer standing-instruction mission whose Mac
 * went silent three hours ago got no card and no `stalled` entry; with 19,
 * it was escalated (audit F203).
 *
 *   denied_19 / denied_20  — N old missions with a denied stall card, plus one
 *                            new silent mission.
 *   denied_250             — more open missions than one tick reads.
 *   silent_30              — thirty undecided silent missions: the tick still
 *                            raises at most STALL_SWEEP_CAP cards, and says
 *                            the rest wait.
 *
 * Drives the real `workspace/index.ts` with `Deno.serve` intercepted, one
 * `advance` per scenario. Prints one JSON object and exits 0; a throw is a
 * harness failure, which the calling test reads as NOT_MEASURED.
 *
 *   deno run -A test/harness/supabase-plane/stall-sweep-window-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedAgent, seedMission, seedApproval, dump } from "./supabase-fake.js";
import { stalledPattern } from "../../../supabase/functions/_shared/super-agent-observe-edge.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`stall-sweep-window-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=stall-sweep-window-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const MIN = 60_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

async function scenario({ denied = 0, silent = 0 }) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedAgent(ws.id, { display_name: "Engineering Claude", role_title: "Engineer" });
  for (let i = 0; i < denied; i++) {
    const m = seedMission(ws.id, {
      source: "cli", status: "running", goal: `Old standing instruction ${i}`,
      leased_at: ago((3000 - i) * MIN), created_at: ago((3100 - i) * MIN),
    });
    seedApproval(ws.id, {
      mission_id: m.id, pattern: stalledPattern(m.id), question: "A mission has been running without a check-in…",
      answered: true, answer: "deny", answered_at: ago(2000 * MIN),
    });
  }
  const silentIds = [];
  for (let i = 0; i < silent; i++) {
    silentIds.push(seedMission(ws.id, {
      source: "cli", status: "running", goal: `Silent instruction ${i}`,
      leased_at: ago((600 - i) * MIN), created_at: ago((700 - i) * MIN),
    }).id);
  }
  const fresh = seedMission(ws.id, {
    source: "cli", status: "running", goal: "Run the founder's 09:00 standing instruction",
    leased_at: ago(180 * MIN), created_at: ago(240 * MIN),
  });
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify({ action: "advance", workspace_id: ws.id }),
  }));
  const body = await res.json();
  const stalled = body.stalled || [];
  return {
    status: res.status,
    new_silent_mission_card: dump("approvals").some((a) => a.mission_id === fresh.id && a.answered === false),
    stalled_mentions_new: stalled.some((s) => s.mission_id === fresh.id),
    cards_raised: dump("approvals").filter((a) => a.answered === false).length,
    unexamined_notes: stalled.filter((s) => s.action === "unmeasured" && /not examined/.test(String(s.why))).map((s) => s.why),
  };
}

console.log(JSON.stringify({
  denied_19: await scenario({ denied: 19 }),
  denied_20: await scenario({ denied: 20 }),
  denied_250: await scenario({ denied: 250 }),
  silent_30: await scenario({ silent: 30 }),
}));
