/**
 * THE TWIN SEES THE EMPLOYEE THE USER JUST HIRED, HOWEVER MANY CAME BEFORE.
 *
 * `advance` read the Twin fold's `agents` with an unordered `.limit(80)` and
 * a literal 80, while two comments said the fold "reads every row" (register
 * W8). live-smoke hires and retires one employee per run, so a company past
 * eighty rows is ordinary — and the window the database happened to return
 * decided whether a new hire was in the Twin at all, and so whether
 * `employee_hired` ever fired for them.
 *
 * Drives the real `workspace/index.ts` (`Deno.serve` intercepted): eighty
 * older, retired employees; one tick; one new hire; a second tick. Records
 * whether the second tick's snapshot names the new hire, the deltas it
 * produced, and the fold's own `people.truncated` bit.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/twin-fold-agents-window-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedAgent, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`twin-fold-agents-window-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=twin-fold-agents-window-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

/** Bound to the fold's own cap, so moving the cap moves the fixture. */
const { TWIN_FOLD_CAPS } = await import(new URL("functions/_shared/twin-fold.ts", ROOT).href);
const CAP = Number(TWIN_FOLD_CAPS.agents);
if (!Number.isFinite(CAP) || CAP < 1) throw new Error(`could not read TWIN_FOLD_CAPS.agents (got ${CAP})`);

const OWNER = "founder@example.com";
const at = (i) => new Date(Date.UTC(2026, 7, 1) + i * 60_000).toISOString();

const tick = async (wsId) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify({ action: "advance", workspace_id: wsId }),
  }));
  const body = await res.json();
  return { status: res.status, twin: body?.twin ?? null };
};

resetSupabaseFake();
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
for (let i = 0; i < CAP; i++) {
  seedAgent(ws.id, { display_name: `Smoke ${i}`, department_id: "engineering", status: "archived", created_at: at(i) });
}
const t1 = await tick(ws.id);
const hire = seedAgent(ws.id, { display_name: "Ada", department_id: "content", status: "active", created_at: new Date().toISOString() });
const t2 = await tick(ws.id);

const snaps = dump("twin_snapshots").filter((s) => s.workspace_id === ws.id).sort((a, b) => Number(b.seq) - Number(a.seq));
const people = snaps[0]?.state?.people ?? null;

console.log(JSON.stringify({
  cap: CAP,
  t1: { status: t1.status, error: t1.twin?.error ?? null },
  t2: { status: t2.status, error: t2.twin?.error ?? null, delta_kinds: t2.twin?.delta_kinds ?? null },
  hired_in_state: Boolean(people?.employees?.some((e) => e.id === hire.id)),
  employees_in_state: people?.employees?.length ?? null,
  people_truncated: people?.truncated ?? null,
}));
