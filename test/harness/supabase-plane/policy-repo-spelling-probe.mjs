/**
 * DOES AN ask_before_repo POLICY HOLD WORK HOWEVER THE USER SPELLED THE REPO?
 *
 * `create_policy` stored the repo exactly as typed, and `applyPolicies`
 * compared it to the employee's repo with `===`. So a policy typed as a GitHub
 * URL, or with a capital letter, for a registered `acme/billing` was accepted
 * and described back to them as active — and on the next tick work on
 * acme/billing started with no card. A name that is no repository at all was
 * accepted the same way.
 *
 * Runs the REAL workspace handler (create_policy, then advance) once per
 * spelling. Prints one JSON object and exits 0. A throw is a HARNESS failure.
 *
 *   deno run -A test/harness/supabase-plane/policy-repo-spelling-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, createClient, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...a) => { throw new Error(`policy-repo-spelling-probe: unexpected fetch ${a[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=policy-repo-spelling-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json().catch(() => null) };
};

const OWNER = "founder@example.com";
async function scenario(typed) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedRepository(ws.id, "acme/billing");
  const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
  await createClient().from("objectives").insert({
    id: "obj-p", workspace_id: ws.id, status: "open",
    statement: "Fix the tax rounding", target: "tests pass", owner_agent_id: agent.id,
  });
  const created = await call({ action: "create_policy", kind: "ask_before_repo", params: { repo: typed } }, OWNER);
  const tick = created.status === 200 ? await call({ action: "advance" }, OWNER) : null;
  return {
    typed,
    createStatus: created.status,
    storedRepo: dump("policies")[0]?.params?.repo ?? null,
    advanceStatus: tick?.status ?? null,
    missionsEnqueued: dump("missions").filter((m) => m.objective_id === "obj-p").length,
    policyCards: dump("approvals").filter((a) => a.raised_by === "policy").length,
  };
}

console.log(JSON.stringify({
  control: await scenario("acme/billing"),
  url: await scenario("https://github.com/acme/billing"),
  capital: await scenario("Acme/Billing"),
  notARepo: await scenario("billing please"),
}));
