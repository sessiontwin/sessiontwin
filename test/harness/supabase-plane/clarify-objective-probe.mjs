/**
 * WHAT `clarify_objective` TELLS THEM ABOUT WORK ALREADY DONE.
 *
 * Driven through the REAL `workspace/index.ts` with `Deno.serve` intercepted,
 * over the in-memory client beside this file. Three objectives: one never
 * started, one executing with a finished mission, and one whose missions
 * cannot be read. Each gets a target, and the probe records the sentence.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/clarify-objective-probe.mjs
 */
import { createClient, resetSupabaseFake, seedWorkspace, seedObjective, seedMission } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`clarify-objective-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=clarify-objective-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const sr = createClient();
const realFrom = sr.from;
let missionsUnreadable = false;
sr.from = (name) => {
  const b = realFrom(name);
  if (!missionsUnreadable || name !== "missions") return b;
  const fail = { data: null, error: { code: "57014", message: "probe: missions read timed out" } };
  b.then = (ok, ko) => Promise.resolve(fail).then(ok, ko);
  b.maybeSingle = async () => fail;
  return b;
};

async function clarify({ status, missions = [], unreadable = false }) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const objective = seedObjective(ws.id, { status, statement: "Make checkout faster" });
  for (const m of missions) seedMission(ws.id, { objective_id: objective.id, kind: "machine_queue", ...m });
  missionsUnreadable = unreadable;
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify({ workspace_id: ws.id, action: "clarify_objective", objective_id: objective.id, target: "tests pass" }),
  }));
  missionsUnreadable = false;
  const body = await res.json().catch(() => ({}));
  return { status: res.status, state: body.state ?? null, next: body.next ?? null };
}

console.log(JSON.stringify({
  neverStarted: await clarify({ status: "open" }),
  executingWithFinished: await clarify({ status: "executing", missions: [{ status: "completed" }] }),
  blockedAfterAFailure: await clarify({ status: "blocked", missions: [{ status: "failed", summary: "tests failed" }] }),
  missionsUnread: await clarify({ status: "executing", missions: [{ status: "completed" }], unreadable: true }),
}));
