/**
 * /HEALTH'S FAILURE ARMS REACH THE LOG (audit F117) — the real
 * `health/index.ts` with `Deno.serve` intercepted and the fake service
 * client, as `health-probe.mjs` does.
 *
 * The header promises the raw message "stays where an operator can already
 * read it, in the function's own logs". Three failing states, each with the
 * response and every line written to stdout/stderr during the call:
 *
 *   dbFailed      the liveness select answers an error carrying MARKER
 *   threw         the client throws, after configuration, with MARKER
 *   unconfigured  SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY unset
 *
 * A PROBE: one JSON object on the last stdout line, exit 0 when every call
 * completed; a throw is a harness failure.
 */
import { createClient, resetSupabaseFake } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
const MARKER = "tbl_secret_marker_f117";

globalThis.fetch = (...args) => { throw new Error(`health-log-probe: unexpected real fetch — ${args[0]}`); };

const realServe = Deno.serve;
const captured = [];
Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
await import(new URL("functions/health/index.ts", ROOT).href + "?v=health-log-probe");
Deno.serve = realServe;
if (!captured.length) throw new Error("health never called Deno.serve");
const handler = captured[0];

const lines = [];
const realLog = console.log;
const realError = console.error;
console.log = (...a) => { lines.push(a.map(String).join(" ")); };
console.error = (...a) => { lines.push(a.map(String).join(" ")); };

resetSupabaseFake();
const client = createClient();
const realFrom = client.from;

const call = async () => {
  const before = lines.length;
  const res = await handler(new Request("http://fn/health", { method: "GET" }));
  return { status: res.status, text: await res.text(), log: lines.slice(before) };
};

const results = { marker: MARKER };

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

client.from = (name) => {
  const b = realFrom(name);
  if (name !== "workspaces") return b;
  const answer = { data: null, error: { code: "57P01", message: `terminating connection due to administrator command ${MARKER}` } };
  b.then = (ok, ko) => Promise.resolve(answer).then(ok, ko);
  return b;
};
results.dbFailed = await call();

client.from = () => { throw new Error(`column workspaces.${MARKER} does not exist`); };
results.threw = await call();
client.from = realFrom;

Deno.env.delete("SUPABASE_URL");
Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
results.unconfigured = await call();

console.log = realLog;
console.error = realError;
realLog(JSON.stringify(results));
