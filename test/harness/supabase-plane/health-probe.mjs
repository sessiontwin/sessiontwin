/**
 * /HEALTH, EXECUTED — the real `health/index.ts` with `Deno.serve`
 * intercepted and the fake service client, exactly as `run.js` and the
 * other probes do. A PROBE: prints one JSON object of named results and
 * exits 0 when every call completed; a throw is a harness failure (exit 1),
 * which the calling test reads as NOT_MEASURED, never as a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/health-probe.mjs
 *
 * The question (2026-09-17): when the four operability signals cannot be
 * read, does /health say UNKNOWN — or a zero? Four states:
 *   unmigrated  the rpc does not exist (the fake answers "no rpc") →
 *               signals null, signals_absent_because named.
 *   measured    the rpc answers four numbers → they pass through, and a
 *               count of 0 passes as 0 (a measurement, not an absence).
 *   partial     the rpc answers one number and names why another is null →
 *               that one keeps its name; keys the answer did not carry are
 *               null with `not_in_answer`; nothing is coerced to 0.
 *   garbage     the rpc answers a string → the whole object is null.
 * Plus: no uuid, email or name reaches the anonymous caller in any state,
 * and the three closed reason words are the only ones emitted.
 */
import { createClient, resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`health-probe: unexpected real fetch — ${args[0]}`);
};

const realServe = Deno.serve;
const captured = [];
Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
await import(new URL("functions/health/index.ts", ROOT).href + "?v=health-probe");
Deno.serve = realServe;
if (!captured.length) throw new Error("health never called Deno.serve");
const handler = captured[0];

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
resetSupabaseFake();
// A tenant row with recognisable strings, so "nothing per-tenant leaves" is a
// real assertion and not an empty fixture.
seedWorkspace({ owner_email: "leak-canary@example.com", name: "Leak Canary Ltd", member_emails: ["leak-canary@example.com"] });

const client = createClient();
const realRpc = client.rpc;

/* WHO ASKS (D5, 2026-10-29): the four signals are plane-wide counts summed
 * across every company, so since D5 only the plane operator — a bearer equal to
 * the deployment's service-role key — gets them. The four states below are
 * asked AS THE OPERATOR, exactly what they always asserted; the `anon_*`
 * states ask the same rpc answers as a stranger, which `a-public-health-
 * answer-carries-no-counts.test.mjs` judges. */
const OPERATOR = "fake-service-role-key";
const call = async (bearer = OPERATOR) => {
  const headers = bearer ? { authorization: `Bearer ${bearer}` } : {};
  const res = await handler(new Request("http://fn/health", { method: "GET", headers }));
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
};

const results = {};

results.unmigrated = await call();
results.anon_unmigrated = await call(null);

client.rpc = async (name) => (name === "health_signals"
  // The answer carries a key the handler must NOT forward: whatever the
  // function returns, only the four named numbers may cross to a stranger.
  ? { data: { tick_age_s: 42, oldest_queued_mission_age_s: 610, stale_running_missions: 0, unresolved_subscription_events: 2, absent_because: {}, owner_email: "leak-canary@example.com" }, error: null }
  : realRpc(name));
results.measured = await call();
results.anon_measured = await call(null);
results.anon_wrong_bearer = await call("stsa_" + "0".repeat(48));

client.rpc = async (name) => (name === "health_signals"
  ? { data: { tick_age_s: 5, oldest_queued_mission_age_s: null, absent_because: { oldest_queued_mission_age_s: "no_queued_mission" } }, error: null }
  : realRpc(name));
results.partial = await call();
results.anon_partial = await call(null);

client.rpc = async (name) => (name === "health_signals"
  ? { data: { tick_age_s: 1200, oldest_queued_mission_age_s: 30, stale_running_missions: 3, unresolved_subscription_events: 0, absent_because: {} }, error: null }
  : realRpc(name));
results.anon_degraded = await call(null);

client.rpc = async (name) => (name === "health_signals" ? { data: "not an object", error: null } : realRpc(name));
results.garbage = await call();

client.rpc = realRpc;
results.fetchCalls = fetchCalls;
console.log(JSON.stringify(results));
