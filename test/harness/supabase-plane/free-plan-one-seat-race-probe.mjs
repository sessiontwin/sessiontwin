/**
 * A FREE COMPANY HAS ONE EMPLOYEE, HOWEVER MANY HIRES ARRIVE AT ONCE —
 * driven through the REAL `workspace/index.ts`, `Deno.serve` intercepted the
 * way every probe beside this one works.
 *
 * The free cap in `hire_agent`, `employee_create` and `restore_agent` is a
 * read of the team followed, several awaits later, by the write that adds to
 * it. Two (or ten) hires sent together each read an empty seat and each
 * wrote a live employee (F7). The fake now copies the database's answer to
 * that — the `agents_free_plan_one_live` trigger (20260929150000) — so what
 * this measures is the handler under the trigger, as a real plane runs it.
 *
 * Prints one JSON line and exits 0. A throw is a HARNESS failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/free-plan-one-seat-race-probe.mjs
 */
import { createClient, dump, resetSupabaseFake, seedAgent, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => {
  throw new Error(`free-plan-one-seat-race-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=free-plan-one-seat-race-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

/* THE READ-SIDE CHECK, BLINDED. Each door reads the team (`id, status,
 * hire_phase`) and refuses a taken seat itself; only a write that got past
 * that read meets the trigger. With the read made to see nobody while a live
 * employee exists, every door's write meets the trigger, so the arm measures
 * exactly one thing: does THIS door answer the trigger's refusal as the plan's
 * 402? (register W3 — this replaces counting `isFreeSeatTaken(` in the text,
 * which a deleted call at one door and an extra one at another would pass). */
const sr = createClient();
const realFrom = sr.from;
let blindSeatRead = false;
sr.from = (name) => {
  const b = realFrom(name);
  if (name !== "agents") return b;
  const origSelect = b.select;
  b.select = (cols, opts) => {
    const out = origSelect.call(b, cols, opts);
    if (blindSeatRead && cols === "id, status, hire_phase") {
      b.then = (ok, ko) => Promise.resolve({ data: [], error: null }).then(ok, ko);
    }
    return out;
  };
  return b;
};

const OWNER = "founder@example.com";
const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, reason: parsed?.reason ?? null };
};
const live = (wsId) => dump("agents").filter((a) => a.workspace_id === wsId
  && String(a.status || "active") !== "archived" && String(a.hire_phase || "ready") !== "failed").length;
const freeCompany = () => {
  resetSupabaseFake();
  return seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "free", runs_limit: 3 });
};
const summary = (rs, wsId) => ({
  statuses: rs.map((r) => r.status),
  reasons: rs.map((r) => r.reason),
  live_after: live(wsId),
});

const TEMPLATE = {
  role: "engineer",
  standard: {
    title: "What good engineering looks like here",
    trigger: "Before you change code in this company",
    body: "Read the tests first. Change the least code that makes the failing test pass. Say what you did not check.",
  },
  skills: [],
};

const results = {};
{
  const ws = freeCompany();
  const a = await call({ action: "hire_agent", display_name: "Ada" });
  const b = await call({ action: "hire_agent", display_name: "Grace" });
  results.hire_sequential = summary([a, b], ws.id);
}
{
  const ws = freeCompany();
  results.hire_two_at_once = summary(await Promise.all([
    call({ action: "hire_agent", display_name: "Ada" }),
    call({ action: "hire_agent", display_name: "Grace" }),
  ]), ws.id);
}
{
  const ws = freeCompany();
  results.hire_ten_at_once = summary(await Promise.all(
    Array.from({ length: 10 }, (_, i) => call({ action: "hire_agent", display_name: `Hire ${i}` })),
  ), ws.id);
}
{
  const ws = freeCompany();
  results.employee_create_two_at_once = summary(await Promise.all([
    call({ action: "employee_create", display_name: "Ada", template: TEMPLATE }),
    call({ action: "employee_create", display_name: "Grace", template: TEMPLATE }),
  ]), ws.id);
}
{
  const ws = freeCompany();
  const r1 = seedAgent(ws.id, { display_name: "Gone One", status: "archived", hire_phase: "retired", executor_uri: "cli://claude-code" });
  const r2 = seedAgent(ws.id, { display_name: "Gone Two", status: "archived", hire_phase: "retired", executor_uri: "cli://claude-code" });
  results.restore_two_at_once = summary(await Promise.all([
    call({ action: "restore_agent", agent_id: r1.id }),
    call({ action: "restore_agent", agent_id: r2.id }),
  ]), ws.id);
}
{
  /* The cap is the free plan's, not everybody's. */
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "pro" });
  results.pro_two_at_once = summary(await Promise.all([
    call({ action: "hire_agent", display_name: "Ada" }),
    call({ action: "hire_agent", display_name: "Grace" }),
  ]), ws.id);
}

/* Every door, alone, on a company whose one seat is taken — with the read-side
 * check blinded, so the refusal can only be the trigger's. */
const triggerOnly = async (door) => {
  const ws = freeCompany();
  seedAgent(ws.id, { display_name: "Seated", status: "active", hire_phase: "ready", executor_uri: "cli://claude-code" });
  const gone = seedAgent(ws.id, { display_name: "Gone", status: "archived", hire_phase: "retired", executor_uri: "cli://claude-code" });
  const body = door === "hire_agent" ? { action: "hire_agent", display_name: "Ada" }
    : door === "employee_create" ? { action: "employee_create", display_name: "Ada", template: TEMPLATE }
    : { action: "restore_agent", agent_id: gone.id };
  blindSeatRead = true;
  let r;
  try { r = await call(body); } finally { blindSeatRead = false; }
  return summary([r], ws.id);
};
results.trigger_only_hire_agent = await triggerOnly("hire_agent");
results.trigger_only_employee_create = await triggerOnly("employee_create");
results.trigger_only_restore_agent = await triggerOnly("restore_agent");

{
  /* Three doors at once on one free company: one seat, whichever door wins. */
  const ws = freeCompany();
  const gone = seedAgent(ws.id, { display_name: "Gone", status: "archived", hire_phase: "retired", executor_uri: "cli://claude-code" });
  results.three_doors_at_once = summary(await Promise.all([
    call({ action: "hire_agent", display_name: "Ada" }),
    call({ action: "employee_create", display_name: "Grace", template: TEMPLATE }),
    call({ action: "restore_agent", agent_id: gone.id }),
  ]), ws.id);
}

console.log(JSON.stringify(results));
