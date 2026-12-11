/**
 * WHAT EMPLOYEE CHAT TELLS A CLIENT WHEN A QUERY FAILS — executed through the
 * real `workspace/index.ts` (whose chat actions live in
 * `_shared/employee-chat.ts`), with one table made to fail in the shape
 * PostgREST fails. Same shape as `server-error-probe.mjs` beside it.
 *
 * WHY THIS EXISTS (audit F13, 2026-09-29). `employee_chat_list` and the two
 * appends answered 500 `{ error: error.message }`, and a failed `agents` read
 * answered 503 with the database's sentence in parentheses. The workspace
 * guard scans only `workspace/index.ts`, so the shared module was never read.
 *
 *   deno run -A test/harness/supabase-plane/employee-chat-server-error-probe.mjs
 */
import { createClient, resetSupabaseFake, seedAgent, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
const MARKER = "tbl_secret_marker_chat_91c2";

globalThis.fetch = (...args) => { throw new Error(`employee-chat-server-error-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=employee-chat-server-error-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const logged = [];
const realError = console.error;
const realLog = console.log;
console.error = (...args) => { logged.push(args.map(String).join(" ")); };

const client = createClient();
const realFrom = client.from;
let failing = null; // table name
const pgError = (table) => ({
  code: "42501",
  message: `permission denied for relation public.${table}_${MARKER}`,
  details: null,
  hint: null,
});
client.from = (name) => {
  const b = realFrom(name);
  if (failing !== name) return b;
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
  return { status: res.status, text: await res.text() };
};

async function site(name, bodyFor, table) {
  const run = async (fail) => {
    resetSupabaseFake();
    const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
    const agent = seedAgent(ws.id, { display_name: "Dana" });
    const before = logged.length;
    failing = fail ? table : null;
    const out = await call(bodyFor(agent));
    failing = null;
    return { ...out, log: logged.slice(before) };
  };
  const control = await run(false);
  const failed = await run(true);
  return { [name]: { control: { status: control.status, text: control.text }, failed } };
}

const results = { marker: MARKER };
Object.assign(results, await site("list", (a) => ({ action: "employee_chat_list", agent_id: a.id }), "employee_chat_messages"));
Object.assign(results, await site("append", (a) => ({ action: "employee_chat_append", agent_id: a.id, text: "Hello" }), "employee_chat_messages"));
Object.assign(results, await site("agent_read", (a) => ({ action: "employee_chat_list", agent_id: a.id }), "agents"));

console.error = realError;
realLog(JSON.stringify(results));
