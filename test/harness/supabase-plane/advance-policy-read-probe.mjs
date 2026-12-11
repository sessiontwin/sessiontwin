/**
 * `advance` HOLDS WORK BY EVERY ACTIVE RULE THE USER WROTE — OR STARTS NOTHING.
 *
 * `advance` read their active policies unordered with `.limit(60)`, and
 * `create_policy` has no cap. With 60 other active rules, the 61st —
 * `ask_before_repo acme/billing` — was not among the rows read, so the tick
 * reserved a run and started work on acme/billing with no card (audit F242).
 * Alone, the same rule holds the work and raises one card. And when the
 * policies SELECT itself failed, the tick read that as "no rules" and started
 * the work every active rule would have held (audit F151).
 *
 * Each scenario seeds one open objective owned by an employee bound to
 * acme/billing, the rules named, and runs one `advance` of the real
 * `workspace/index.ts` with `Deno.serve` intercepted. Prints one JSON object
 * and exits 0; a throw is a harness failure, which the calling test reads as
 * NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/advance-policy-read-probe.mjs
 */
import {
  createClient, resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, seedTenantRow, dump,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`advance-policy-read-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=advance-policy-read-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

/* One arm makes the policies table unreadable, the way PostgREST answers when
 * the database refuses: data null, error set. */
const sr = createClient();
const realFrom = sr.from;
let policiesUnreadable = false;
sr.from = (name) => {
  const b = realFrom(name);
  if (!policiesUnreadable || name !== "policies") return b;
  const fail = { data: null, error: { code: "XX000", message: "probe: policies is unreadable" } };
  b.then = (ok, ko) => Promise.resolve(fail).then(ok, ko);
  b.maybeSingle = async () => fail;
  return b;
};

const OWNER = "founder@example.com";
const at = (i) => new Date(Date.UTC(2026, 8, 1) + i * 1000).toISOString();

async function call(body) {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
}

/** `fillers` active rules that do not touch this work, then (optionally) the one that does. */
async function scenario({ fillers = 0, rule = true, unreadable = false }) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", runs_used: 0 });
  seedRepository(ws.id, "acme/billing");
  const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
  for (let i = 0; i < fillers; i++) {
    seedTenantRow("policies", ws.id, {
      kind: "ask_before_department", params: { department_id: "legal" }, status: "active", created_at: at(i),
    });
  }
  if (rule) {
    seedTenantRow("policies", ws.id, {
      kind: "ask_before_repo", params: { repo: "acme/billing" }, status: "active", created_at: at(fillers + 1),
    });
  }
  const obj = seedObjective(ws.id, { statement: "Ship the billing health check", status: "open", owner_agent_id: agent.id });
  policiesUnreadable = unreadable;
  const r = await call({ action: "advance", workspace_id: ws.id });
  policiesUnreadable = false;
  return {
    status: r.status,
    missions_created: dump("missions").filter((m) => m.objective_id === obj.id).length,
    policy_cards: dump("approvals").filter((a) => String(a.pattern || "").startsWith("policy:")).length,
    runs_used: dump("workspaces").find((w) => w.id === ws.id)?.runs_used ?? null,
    blocked_reasons: (r.body?.blocked || []).filter((b) => b.objective_id === obj.id).map((b) => b.reason ?? null),
  };
}

console.log(JSON.stringify({
  no_rule: await scenario({ rule: false }),
  rule_alone: await scenario({}),
  rule_behind_60: await scenario({ fillers: 60 }),
  rule_behind_500: await scenario({ fillers: 500 }),
  rule_unreadable: await scenario({ unreadable: true }),
}));
