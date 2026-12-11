/**
 * WHAT start_fleet_mission SAYS WHEN ITS STREAMS COULD NOT BE STORED — driven
 * through the REAL `workspace/index.ts`, `Deno.serve` intercepted the way
 * every probe beside this one works.
 *
 * Two writes are made to fail in PostgREST's shape, each carrying a planted
 * MARKER in the database's sentence: the `fleet_streams` insert, and then the
 * UPDATE that closes the parent mission as refused. The 500 used to hand the
 * caller that second sentence under `parent_refuse_error` (F57) — the source
 * guard in a-server-failure-names-no-table.test.mjs missed it because the
 * message passed through a local variable first.
 *
 * Cases: both writes fail; only the streams insert fails (the parent closes).
 * The function log (console.error) is captured: the marker belongs there.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling suite treats as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/fleet-streams-write-failed-probe.mjs
 */
import { createClient, dump, resetSupabaseFake, seedRepository, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
const MARKER = "zq_marker_7731";

globalThis.fetch = (...args) => {
  throw new Error(`fleet-streams-write-failed-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=fleet-streams-write-failed-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const logged = [];
const realError = console.error;
const realLog = console.log;
console.error = (...args) => { logged.push(args.map(String).join(" ")); };

/* One operation on one table fails; everything else is the fake plane. */
const pgError = (table) => ({
  code: "42703", message: `column ${table}.${MARKER} does not exist`, details: null, hint: null,
});
const failingChain = (table) => {
  const chain = new Proxy({}, {
    get: (_o, k) => k === "then"
      ? (ok, ko) => Promise.resolve({ data: null, error: pgError(table) }).then(ok, ko)
      : k === "maybeSingle" || k === "single"
        ? async () => ({ data: null, error: pgError(table) })
        : () => chain,
  });
  return chain;
};
const client = createClient();
const realFrom = client.from;
let failing = []; // [{ table, op }]
client.from = (name) => {
  const b = realFrom(name);
  for (const f of failing) {
    if (f.table === name) b[f.op] = () => failingChain(name);
  }
  return b;
};

const OWNER = "fleet@example.com";
const REPO = "acme/billing";

async function attempt(failures) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedRepository(ws.id, REPO);
  const before = logged.length;
  failing = failures;
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify({
      action: "start_fleet_mission", workspace_id: ws.id, goal: "Add a health check", repo: REPO, done_when: "npm-test",
      streams: [
        { stream_key: "a", goal: "Do the first half", path_prefix: "src/a/", done_when: "npm-test" },
        { stream_key: "b", goal: "Do the second half", path_prefix: "src/b/", done_when: "npm-test" },
      ],
    }),
  }));
  failing = [];
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = null; }
  const parent = dump("missions").find((m) => m.workspace_id === ws.id && m.kind === "fleet_queue") || null;
  return {
    status: res.status,
    text,
    body: parsed,
    parent_status: parent?.status ?? null,
    log: logged.slice(before),
  };
}

const results = { marker: MARKER };
results.bothFail = await attempt([{ table: "fleet_streams", op: "insert" }, { table: "missions", op: "update" }]);
results.streamsOnly = await attempt([{ table: "fleet_streams", op: "insert" }]);

console.error = realError;
realLog(JSON.stringify(results));
