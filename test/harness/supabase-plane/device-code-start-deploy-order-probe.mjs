/**
 * A MAC CAN START PAIRING WHICHEVER WAS DEPLOYED FIRST — THE EDGE OR THE MIGRATION.
 *
 * `device_pairing_start` was changed by drop-and-recreate (20260929100000):
 * the five-argument function of 20260927120000 was dropped and a
 * seven-argument one created with no defaults, and the Edge was changed in the
 * same commit to send seven. PostgREST resolves an RPC by the NAMES of its
 * arguments, so (register M4):
 *
 *   new Edge, old plane — seven names against the five-argument function:
 *     PGRST202, and every `device_code_start` answered 500.
 *   old Edge, new plane — five names against the seven-argument function:
 *     PGRST202 the same way. (Answered by defaults in the migration; that
 *     half is executed on a real cluster, db-matrices/device-pairing.sql.)
 *
 * This probe drives the real `workspace/index.ts` (`Deno.serve` intercepted)
 * against an RPC that answers the way PostgREST does for three planes:
 *
 *   current — the latest definition: the call the Edge makes succeeds.
 *   old     — only 20260927120000's five named arguments resolve.
 *   none    — no pairing migration at all: every call is PGRST202, and the
 *             operator hint must name the migration that defines the function
 *             today (`hint_names`), not one that no longer does.
 *
 * Prints one JSON object and exits 0; a throw is a harness failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/device-code-start-deploy-order-probe.mjs
 */
import { createClient, resetSupabaseFake } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`device-code-start-deploy-order-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=device-code-start-deploy-order-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
/* The plane has no built-in site (2026-10-24, _shared/site-origin.ts): unset, this door refuses site_url_not_configured. */
Deno.env.set("SITE_URL", "https://sessiontwin.example");

/** 20260927120000's signature — the one a plane without the later migrations has. */
const OLD_ARGS = ["p_device_code_hash", "p_user_code", "p_machine_label", "p_expires_at", "p_max_pending"];

const sr = createClient();
let plane = "current";
const calls = [];
sr.rpc = async (name, params = {}) => {
  if (name !== "device_pairing_start") throw new Error(`probe: unexpected rpc ${name}`);
  const names = Object.keys(params).sort();
  calls.push(names);
  const notFound = {
    data: null,
    error: {
      code: "PGRST202",
      message: `Could not find the function public.device_pairing_start(${names.join(", ")}) in the schema cache`,
    },
  };
  if (plane === "none") return notFound;
  if (plane === "old" && names.join(",") !== [...OLD_ARGS].sort().join(",")) return notFound;
  return { data: { ok: true, id: crypto.randomUUID() }, error: null };
};

const start = async () => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7" },
    body: JSON.stringify({ action: "device_code_start", machine_label: "probe mac" }),
  }));
  const body = await res.json().catch(() => null);
  return {
    status: res.status,
    reason: body?.reason ?? null,
    has_user_code: typeof body?.user_code === "string" && body.user_code.length > 0,
    hint: typeof body?.do === "string" ? body.do : null,
  };
};

const results = {};
for (const p of ["current", "old", "none"]) {
  resetSupabaseFake();
  plane = p;
  calls.length = 0;
  results[p] = { ...(await start()), calls: calls.map((c) => c.join(",")) };
}
console.log(JSON.stringify(results));
