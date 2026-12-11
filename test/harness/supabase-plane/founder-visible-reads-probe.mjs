/**
 * A READ THAT FAILED IS NOT AN EMPTY COMPANY — the fifteen founder-visible
 * sites of docs/open/DECISIONS-2026-09-06.md #2, EXECUTED through the real
 * `workspace/index.ts` with one table (or one specific chain on it) made to
 * fail, exactly the way the 2026-09-05 audit found the first seven.
 *
 * A PROBE: prints one JSON object of named results and exits 0 when every
 * call completed; a throw is a harness failure (exit 1), which the calling
 * test reads as NOT_MEASURED, never as a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/founder-visible-reads-probe.mjs
 *
 * `failing` names a table and, optionally, a substring of the `.select()`
 * projection, so ONE chain on a table can fail while the others on the same
 * table answer — hire_agent reads `repositories` twice, advance reads
 * `missions` more than once. Every case also records a CONTROL call with
 * nothing failing, so a refusal cannot pass by being the only answer the
 * action ever gives.
 */
import {
  createClient, resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, dump,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`founder-visible-reads-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=founder-visible-reads-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

/* ── the failing-table wrapper ─────────────────────────────────────────── */
const client = createClient();
const realFrom = client.from;
let failing = null; // { table, select? }
const fail = (table) => ({ data: null, error: { code: "XX000", message: `probe: ${table} is unreadable` } });
client.from = (name) => {
  const b = realFrom(name);
  if (!failing || failing.table !== name) return b;
  let hit = !failing.select;
  const realSelect = b.select.bind(b);
  const realThen = b.then.bind(b);
  const realMaybe = b.maybeSingle.bind(b);
  b.select = (cols) => { realSelect(cols); if (failing.select && String(cols ?? "").includes(failing.select)) hit = true; return b; };
  b.then = (ok, ko) => (hit ? Promise.resolve(fail(name)).then(ok, ko) : realThen(ok, ko));
  b.maybeSingle = async () => (hit ? fail(name) : realMaybe());
  return b;
};

const OWNER = "founder@example.com";
/* The function log. Since 2026-09-28 a server-side failure's own sentence goes
 * there (`_shared/client-error.ts`) and the caller gets a code, so a case that
 * needs to know WHY a call failed reads it from `log`, not from the body. */
const call = async (body) => {
  const log = [];
  const realError = console.error;
  console.error = (...a) => { log.push(a.map(String).join(" ")); };
  let res;
  try {
    res = await handler(new Request("http://fn/workspace", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
      body: JSON.stringify(body),
    }));
  } finally {
    console.error = realError;
  }
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 200) }; }
  return { status: res.status, body: parsed, log };
};

let ws, agent;
async function fresh() {
  resetSupabaseFake();
  ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: "x".repeat(64) });
  seedRepository(ws.id, "acme/billing");
  agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
  // Awaited: the fake builder executes on `.then`, so an un-awaited insert
  // inserts nothing — which is how this probe's first run reported a Mac
  // offline that it believed it had seeded online.
  await client.from("environments").insert({ workspace_id: ws.id, label: "mac", tools: ["claude-code"], last_seen_at: new Date().toISOString(), machine_fingerprint: "f".repeat(32) });
}

const pick = (res, keys) => {
  const out = { status: res.status, reason: res.body?.reason ?? null, unknown: res.body?.unknown ?? null, log: res.log };
  for (const k of keys) out[k] = res.body?.[k] ?? null;
  return out;
};

/** One site: the control call, then the same call with `failing` set. */
async function site(name, body, failure, keys = []) {
  await fresh();
  failing = null;
  const control = await call(body);
  await fresh();
  failing = failure;
  const failed = await call(body);
  failing = null;
  return { [name]: { control: pick(control, keys), failed: pick(failed, keys) } };
}

const results = {};
Object.assign(results, await site("list_environments", { action: "list_environments", workspace_id: null }, { table: "environments" }, ["environments"]));
Object.assign(results, await site("list_repositories", { action: "list_repositories" }, { table: "repositories" }, ["repositories"]));
Object.assign(results, await site("list_github_repos", { action: "list_github_repos" }, { table: "repositories" }, ["repos"]));
Object.assign(results, await site("social_accounts", { action: "social_accounts" }, { table: "social_account" }, ["accounts"]));
Object.assign(results, await site("start_repo_scan", { action: "start_repo_scan" }, { table: "repositories", select: "id, full_name, status" }, ["error"]));
Object.assign(results, await site("founder_instruct", { action: "founder_instruct", instruction: "Add a health check to the billing service", agent_id: null }, { table: "repositories", select: "full_name, status" }, ["error", "blocked"]));
Object.assign(results, await site("start_machine_mission", { action: "start_machine_mission", goal: "Add a health check to the billing service" }, { table: "repositories", select: "id, full_name, status" }, ["error", "blocked"]));
Object.assign(results, await site("start_fleet_mission", { action: "start_fleet_mission", goal: "Add a health check to the billing service", done_when: "npm-test", streams: [{ stream_key: "a", goal: "Do the first half", path_prefix: "src/a/", done_when: "npm-test" }, { stream_key: "b", goal: "Do the second half", path_prefix: "src/b/", done_when: "npm-test" }] }, { table: "repositories", select: "id, full_name, status" }, ["error", "blocked"]));
Object.assign(results, await site("hire_health", { action: "hire_agent", display_name: "Bob", enqueue_first_work: true, first_work_goal: "Add a health check to the billing service" }, { table: "environments" }, ["activity", "blocked", "first_work", "health"]));
Object.assign(results, await site("hire_repos", { action: "hire_agent", display_name: "Bob", enqueue_first_work: true, first_work_goal: "Add a health check to the billing service" }, { table: "repositories", select: "full_name, status" }, ["activity", "blocked", "first_work"]));

/* advance: one open objective, one agent, nothing running — the tick reaches the repo read. */
async function advanceSite(name, failure) {
  await fresh();
  seedObjective(ws.id, { statement: "Ship the billing health check", status: "executing", owner_agent_id: agent.id });
  failing = null;
  const control = await call({ action: "advance" });
  await fresh();
  seedObjective(ws.id, { statement: "Ship the billing health check", status: "executing", owner_agent_id: agent.id });
  failing = failure;
  const failed = await call({ action: "advance" });
  failing = null;
  const shape = (r) => ({ status: r.status, reason: r.body?.reason ?? null, advanced: r.body?.advanced?.length ?? null, blocked: r.body?.blocked ?? null, ok: r.body?.ok ?? null });
  return { [name]: { control: shape(control), failed: shape(failed) } };
}
Object.assign(results, await advanceSite("advance_objectives", { table: "objectives" }));
Object.assign(results, await advanceSite("advance_agents", { table: "agents" }));
Object.assign(results, await advanceSite("advance_missions", { table: "missions", select: "id, kind, status, objective_id" }));
Object.assign(results, await advanceSite("advance_repos", { table: "repositories", select: "package_manager" }));

console.log(JSON.stringify(results));
