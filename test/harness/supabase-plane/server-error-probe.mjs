/**
 * WHAT A CLIENT IS TOLD WHEN A QUERY FAILS — executed through the real
 * `workspace/index.ts`, with one table made to fail in the shape PostgREST
 * fails: a message that names a relation, a column and a constraint.
 *
 * A PROBE: prints one JSON object of named results and exits 0 when every
 * call completed; a throw is a harness failure (exit 1), which the calling
 * test reads as NOT_MEASURED, never as a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/server-error-probe.mjs
 *
 * Every failing call carries the planted MARKER in its database sentence.
 * The caller asserts the marker reaches the function log (stderr, captured
 * here) and never the response body. Each case records a CONTROL call with
 * nothing failing, so a 500 cannot pass by being the only answer the action
 * gives.
 */
import { createClient, resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
const MARKER = "tbl_secret_marker_7f3a";

globalThis.fetch = (...args) => { throw new Error(`server-error-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=server-error-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

/* ── the log, captured ──────────────────────────────────────────────────── */
const logged = [];
const realError = console.error;
const realLog = console.log;
console.error = (...args) => { logged.push(args.map(String).join(" ")); };

/* ── the failing-table wrapper ─────────────────────────────────────────── */
const client = createClient();
const realFrom = client.from;
let failing = null; // { table, mode: "error" | "throw" }
const pgError = (table) => ({
  code: "23505",
  message: `duplicate key value violates unique constraint "${table}_${MARKER}_key" on relation "public.${table}"`,
  details: `Key (workspace_id, ${MARKER})=(x) already exists.`,
  hint: null,
});
client.from = (name) => {
  if (failing && failing.table === name && failing.mode === "throw") {
    throw new Error(`column ${name}.${MARKER} does not exist`);
  }
  const b = realFrom(name);
  if (!failing || failing.table !== name) return b;
  b.then = (ok, ko) => Promise.resolve({ data: null, error: pgError(name) }).then(ok, ko);
  b.maybeSingle = async () => ({ data: null, error: pgError(name) });
  return b;
};

const OWNER = "founder@example.com";
const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body),
  }));
  const text = await res.text();
  return { status: res.status, text };
};

async function fresh() {
  resetSupabaseFake();
  seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: "x".repeat(64) });
}

/** One site: the control call, then the same call with `failure` set. */
async function site(name, body, failure) {
  await fresh();
  failing = null;
  const control = await call(body);
  await fresh();
  const before = logged.length;
  failing = failure;
  const failed = await call(body);
  failing = null;
  return {
    [name]: {
      control: { status: control.status },
      failed: { status: failed.status, text: failed.text },
      log: logged.slice(before),
    },
  };
}

const results = { marker: MARKER };
Object.assign(results, await site("skills", { action: "skills" }, { table: "skills", mode: "error" }));
Object.assign(results, await site("social_slots", { action: "social_slots" }, { table: "social_slot", mode: "error" }));
Object.assign(results, await site("schedules", { action: "schedules" }, { table: "scheduled_instructions", mode: "error" }));
Object.assign(results, await site("list_repositories", { action: "list_repositories" }, { table: "repositories", mode: "error" }));
Object.assign(results, await site("connection_health", { action: "connection_health" }, { table: "environments", mode: "error" }));
Object.assign(results, await site("department_subscriptions", { action: "department_subscriptions" }, { table: "department_subscriptions", mode: "error" }));
/* A helper that flattened `.message` into its own `.error` string before the
 * handler saw it (web-push `forgetSubscription`, F157). */
Object.assign(results, await site("unregister_push", { action: "unregister_push", endpoint: "https://push.example/device" }, { table: "push_subscriptions", mode: "error" }));
/* The catch-all: a query that THROWS rather than returning an error. */
Object.assign(results, await site("catch_all", { action: "skills" }, { table: "skills", mode: "throw" }));

console.error = realError;
realLog(JSON.stringify(results));
