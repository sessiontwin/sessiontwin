/**
 * DOES `ask_before_repo` HOLD THE REPOSITORY ADVANCE IS ABOUT TO WORK IN, OR
 * ONLY THE ONE WRITTEN ON THE EMPLOYEE ROW?
 *
 * Driven through the REAL `workspace/index.ts` with `Deno.serve` intercepted,
 * the way `workspace-handler-advance-approvals-probe.mjs` beside it is. No
 * network, no database — `deno.json` in this directory remaps supabase-js onto
 * `supabase-fake.js`.
 *
 * One registered repository (acme/app) — the default single-repo company. One
 * open objective owned by one employee. One active `ask_before_repo` policy.
 * Four scenarios, varying only the employee's binding and the policy's repo:
 *
 *   bound            — employee.repo = acme/app, policy acme/app. The case that
 *                      always held. Control: must raise a card, enqueue nothing.
 *   unbound          — employee.repo = null, policy acme/app. `resolveMachineRepo`
 *                      falls back to the only registered repo, so the mission
 *                      is enqueued ON acme/app. The defect: the policy was
 *                      checked against `agent.repo` (null) and never fired.
 *   unbound_url      — employee.repo = "https://github.com/acme/app.git" (a row
 *                      written before hire normalised its input), policy
 *                      acme/app. The mission runs in acme/app; so must the check.
 *   unbound_other    — employee.repo = null, policy acme/other. Control the
 *                      other way: a policy on a repo advance is NOT working in
 *                      must not hold, or the fix is "hold everything".
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling Node suite must treat as NOT_MEASURED, never a quiet pass.
 */
import {
  resetSupabaseFake, seedWorkspace, seedAgent, seedRepository, seedObjective, createClient, dump,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => {
  throw new Error(`ask-before-repo-advance-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=ask-before-repo-advance-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";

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

async function scenario({ agentRepo, policyRepo }) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER] });
  seedRepository(ws.id, "acme/app");
  const agent = seedAgent(ws.id, {
    display_name: "Engineering Claude",
    role_title: "Engineer",
    department_id: "engineering",
    executor_uri: "cli://claude-code",
    repo: agentRepo,
    hire_phase: "ready",
  });
  seedObjective(ws.id, {
    statement: "Ship the billing page",
    status: "open",
    target: "tests pass",
    owner_agent_id: agent.id,
  });
  const sr = createClient();
  const { error } = await sr.from("policies").insert({
    workspace_id: ws.id, status: "active", kind: "ask_before_repo", params: { repo: policyRepo },
  });
  if (error) throw new Error(`policy seed failed: ${error.message}`);
  const adv = await call({ action: "advance" });
  return {
    status: adv.status,
    escalated: adv.body?.escalated ?? null,
    blocked: adv.body?.blocked ?? null,
    missions: dump("missions")
      .filter((m) => m.workspace_id === ws.id && m.kind === "machine_queue")
      .map((m) => ({ repo: m.repo, goal: m.goal })),
    policy_cards: dump("approvals")
      .filter((a) => a.workspace_id === ws.id && String(a.pattern || "").startsWith("policy:"))
      .map((a) => ({ pattern: a.pattern, question: a.question })),
  };
}

const out = {
  bound: await scenario({ agentRepo: "acme/app", policyRepo: "acme/app" }),
  unbound: await scenario({ agentRepo: null, policyRepo: "acme/app" }),
  unbound_url: await scenario({ agentRepo: "https://github.com/acme/app.git", policyRepo: "acme/app" }),
  unbound_other: await scenario({ agentRepo: null, policyRepo: "acme/other" }),
};
console.log(JSON.stringify(out));
