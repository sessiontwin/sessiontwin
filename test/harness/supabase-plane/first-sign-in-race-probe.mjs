/**
 * ONE FIRST SIGN-IN OPENS ONE COMPANY — driven through the REAL
 * `workspace/index.ts`, `Deno.serve` intercepted the way every probe beside
 * this one works.
 *
 * The auto-create block before dispatch is a lookup (`workspaceForEmail`)
 * followed by an insert. A newly admitted person's first requests arriving
 * together (two tabs, a retry, parallel boot calls) each looked, each found
 * nothing, and each inserted: four requests, four companies named "Company",
 * only the oldest ever reachable (F89).
 *
 * Prints one JSON line and exits 0. A throw is a HARNESS failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/first-sign-in-race-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, createClient, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => {
  throw new Error(`first-sign-in-race-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=first-sign-in-race-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("SIGNUP_ADMIN_EMAILS", "");

const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed };
};

const OWNER = "founder@example.com";
const sr = createClient();

async function scenario(concurrent, newcomer) {
  resetSupabaseFake();
  seedWorkspace({ name: "Probe Co", owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  await sr.from("signup_invites").insert({ email: newcomer, created_by: OWNER, note: "" });
  const replies = concurrent
    ? await Promise.all([1, 2, 3, 4].map(() => call({ action: "list" }, newcomer)))
    : [await call({ action: "list" }, newcomer), await call({ action: "list" }, newcomer)];
  const owned = dump("workspaces").filter((w) => w.owner_email === newcomer);
  return {
    statuses: replies.map((r) => r.status),
    companies_for_one_person: owned.length,
    listed_ids: [...new Set(replies.map((r) => String(r.body?.workspaces?.[0]?.id ?? "")))].length,
  };
}

console.log(JSON.stringify({
  sequential: await scenario(false, "newcomer-a@example.org"),
  burst_of_4: await scenario(true, "newcomer-b@example.org"),
}));
