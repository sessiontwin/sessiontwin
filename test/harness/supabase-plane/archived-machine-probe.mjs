/**
 * AN ARCHIVED MACHINE IS NOT OFFERED WORK — driven through the REAL
 * `workspace/index.ts`, `Deno.serve` intercepted the way every probe beside
 * this one works.
 *
 * `archive_environment` takes a machine off every list the Setup view reads,
 * and the five doors that take a machine BY ID — hire_agent, employee_create,
 * start_machine_mission, start_fleet_mission, assign_agent_environment —
 * checked only that the id was this company's (F9). So an employee could be
 * hired onto, and work started on, a machine the user had archived.
 *
 * Each door is called twice: with a listed machine (the control) and with an
 * archived one. Prints one JSON line and exits 0. A throw is a HARNESS
 * failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/archived-machine-probe.mjs
 */
import { createClient, dump, resetSupabaseFake, seedAgent, seedRepository, seedTenantRow, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => {
  throw new Error(`archived-machine-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=archived-machine-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

/* The door's machine read (`environments` by id, `id, archived_at`) can be
 * made to fail, so the third outcome — UNKNOWN, not "not found" — is driven
 * through the real handler too (register W5). */
const MARK = "ENVMARK_unreadable_machine";
const sr = createClient();
const realFrom = sr.from;
let machineUnreadable = false;
sr.from = (name) => {
  const b = realFrom(name);
  if (name !== "environments") return b;
  const origSelect = b.select;
  b.select = (cols, opts) => {
    const out = origSelect.call(b, cols, opts);
    if (machineUnreadable && cols === "id, archived_at") {
      const fail = { data: null, error: { code: "42501", message: `permission denied for relation public.${MARK}` } };
      b.then = (ok, ko) => Promise.resolve(fail).then(ok, ko);
      b.maybeSingle = async () => fail;
    }
    return out;
  };
  return b;
};

const OWNER = "founder@example.com";
const REPO = "acme/billing";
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
  try { parsed = JSON.parse(text); } catch { parsed = null; }
  return {
    status: res.status,
    reason: parsed?.reason ?? null,
    error: typeof parsed?.error === "string" ? parsed.error.slice(0, 200) : null,
    marker_in_body: text.includes(MARK),
    marker_in_log: log.some((l) => l.includes(MARK)),
  };
};

const TEMPLATE = {
  role: "engineer",
  standard: {
    title: "What good engineering looks like here",
    trigger: "Before you change code in this company",
    body: "Read the tests first. Change the least code that makes the failing test pass. Say what you did not check.",
  },
  skills: [],
};

const DOORS = {
  hire_agent: () => ({ action: "hire_agent", display_name: "Ada" }),
  employee_create: () => ({ action: "employee_create", display_name: "Ada", template: TEMPLATE }),
  start_machine_mission: () => ({ action: "start_machine_mission", goal: "Add a health check to the billing service", repo: REPO }),
  start_fleet_mission: () => ({
    action: "start_fleet_mission", goal: "Add a health check to the billing service", repo: REPO, done_when: "npm-test",
    streams: [
      { stream_key: "a", goal: "Do the first half", path_prefix: "src/a/", done_when: "npm-test" },
      { stream_key: "b", goal: "Do the second half", path_prefix: "src/b/", done_when: "npm-test" },
    ],
  }),
  assign_agent_environment: (agentId) => ({ action: "assign_agent_environment", agent_id: agentId }),
};

/** `state`: "listed" | "archived" | "missing" (an id this company does not
 *  have) | "unread" (the machine read fails). */
async function attempt(door, state) {
  const archived = state === "archived";
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedRepository(ws.id, REPO);
  const agent = seedAgent(ws.id, { display_name: "Grace", executor_uri: "cli://claude-code", repo: REPO, hire_phase: "ready" });
  const env = seedTenantRow("environments", ws.id, {
    machine_fingerprint: "fp-probe", label: "old-mac", tools: [], last_seen_at: new Date().toISOString(),
    archived_at: archived ? new Date().toISOString() : null,
  });
  const environmentId = state === "missing" ? crypto.randomUUID() : env.id;
  machineUnreadable = state === "unread";
  let r;
  try {
    r = await call({ workspace_id: ws.id, ...DOORS[door](agent.id), environment_id: environmentId });
  } finally {
    machineUnreadable = false;
  }
  const boundAgents = dump("agents").filter((a) => a.environment_id === env.id).length;
  const boundMissions = dump("missions").filter((m) => m.environment_id === env.id).length;
  return { ...r, bound_to_that_machine: boundAgents + boundMissions };
}

const results = {};
for (const door of Object.keys(DOORS)) {
  results[door] = {
    listed: await attempt(door, "listed"),
    archived: await attempt(door, "archived"),
    missing: await attempt(door, "missing"),
    unread: await attempt(door, "unread"),
  };
}
console.log(JSON.stringify(results));
