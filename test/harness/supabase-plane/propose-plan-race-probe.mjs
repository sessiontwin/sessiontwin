/**
 * A PLAN CARD NEVER OUTLIVES THE DECISION A TICK ALREADY MADE.
 *
 * `propose_plan` sets the proposal (compare-and-set), re-checks missions, and
 * only THEN inserts the "Plan proposed for: …" card. A clock tick that lands
 * between the two sees a proposal with no open card, records it declined and
 * starts the one-mission fallback — and `propose_plan` then raised the card
 * anyway and answered ok. Needs You showed "Approve to run these steps in
 * order"; their Approve adopted nothing, and the objective ran as the single
 * mission Deny would have given them (audit F196).
 *
 *   race_in_propose — the tick runs while propose_plan's card insert is in
 *                     flight (after the proposal is set, before the card).
 *   race_in_tick    — the card lands while the tick is between its card read
 *                     and its decline write (the other interleaving).
 *
 * Drives the real `workspace/index.ts` with `Deno.serve` intercepted. Prints
 * one JSON object and exits 0; a throw is a harness failure, which the
 * calling test reads as NOT_MEASURED.
 *
 *   deno run -A test/harness/supabase-plane/propose-plan-race-probe.mjs
 */
import {
  createClient, resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, seedApproval, dump,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`propose-plan-race-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=propose-plan-race-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const CLI = "stwin_propose_plan_race_probe_token";
const PLAN = [{ goal: "Add the invoice table" }, { goal: "Send invoices by email" }];

async function call(body, bearer) {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json().catch(() => null) };
}

const sr = createClient();
const realFrom = sr.from;

async function company() {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", runs_used: 0 });
  ws.cli_token_hash = await hashCliToken(CLI);
  seedRepository(ws.id, "acme/billing");
  const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
  return { ws, agent };
}

function outcome(objectiveId) {
  const obj = dump("objectives").find((o) => o.id === objectiveId);
  const cards = dump("approvals").filter((a) => a.objective_id === objectiveId && a.pattern === "plan_proposal");
  return {
    plan_decision: obj?.plan_decision ?? null,
    missions_started: dump("missions").filter((m) => m.objective_id === objectiveId).length,
    open_plan_cards: cards.filter((a) => a.answered === false).length,
    plan_cards: cards.length,
  };
}

/* The tick runs exactly while propose_plan's card insert is in flight. */
async function raceInPropose() {
  const { ws, agent } = await company();
  const obj = seedObjective(ws.id, { statement: "Ship invoicing", status: "open", target: "invoices send", owner_agent_id: agent.id });
  let tick = null;
  sr.from = (table) => {
    const b = realFrom(table);
    if (table !== "approvals") return b;
    const realInsert = b.insert;
    b.insert = (row) => {
      // approvals.answered defaults to false in the database; the fake does not apply defaults.
      const withDefault = row && !Array.isArray(row) && row.answered === undefined ? { ...row, answered: false } : row;
      realInsert(withDefault);
      if (withDefault?.pattern === "plan_proposal" && !tick) {
        const realThen = b.then;
        b.then = (ok, ko) => (async () => {
          tick = await call({ action: "advance", workspace_id: ws.id }, OWNER);
        })().then(() => realThen.call(b, ok, ko));
      }
      return b;
    };
    return b;
  };
  let proposed;
  try {
    proposed = await call({ action: "propose_plan", workspace_id: ws.id, objective_id: obj.id, plan: PLAN }, CLI);
  } finally {
    sr.from = realFrom;
  }
  if (tick?.status !== 200) throw new Error(`HARNESS: the interleaved tick did not run (${JSON.stringify(tick)})`);
  return { propose_status: proposed.status, propose_ok: proposed.body?.ok ?? null, propose_reason: proposed.body?.reason ?? null, ...outcome(obj.id) };
}

/* The card lands after the tick read "no open card" and before it writes "declined". */
async function raceInTick() {
  const { ws, agent } = await company();
  const at = new Date().toISOString();
  const obj = seedObjective(ws.id, {
    statement: "Ship invoicing", status: "open", target: "invoices send", owner_agent_id: agent.id,
    proposed_plan: PLAN, plan_proposed_at: at, plan_decision: null,
  });
  sr.from = (table) => {
    const b = realFrom(table);
    if (table !== "objectives") return b;
    const realUpdate = b.update;
    b.update = (patch) => {
      if (patch?.plan_decision === "declined") {
        seedApproval(ws.id, { objective_id: obj.id, pattern: "plan_proposal", raised_by: "worker_plan", question: "Plan proposed for: Ship invoicing" });
      }
      realUpdate(patch);
      return b;
    };
    return b;
  };
  let tick;
  try {
    tick = await call({ action: "advance", workspace_id: ws.id }, OWNER);
  } finally {
    sr.from = realFrom;
  }
  return { tick_status: tick.status, ...outcome(obj.id) };
}

console.log(JSON.stringify({
  race_in_propose: await raceInPropose(),
  race_in_tick: await raceInTick(),
}));
