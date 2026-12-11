/**
 * A POLICY BINDS EVERY START OF WORK — EXECUTED.
 *
 * PoliciesView tells the founder "Rules you write bind every start of work and
 * every delegation by a lead". On the Edge plane only `advance` ever read the
 * `policies` table; every other door that inserts a `missions` row started work
 * past an `ask_before_repo` rule — including the two machine credentials
 * (`stwin_` CLI token, `stsa_` service token) that may call
 * `start_machine_mission`, and the clock's `schedules_due`.
 *
 * This probe imports the real `workspace/index.ts` with `Deno.serve`
 * intercepted and drives each start door three times on a fresh fake plane:
 *
 *   control  — no policy: the door starts work (a missions row appears)
 *   held     — an active `ask_before_repo` on the repo the work targets
 *   other    — the same rule on a DIFFERENT repo: the door must still start,
 *              so a "hold" cannot pass by refusing everything
 *   unread   — the policies table fails to read: nothing may start, because
 *              "no rule could be read" is not "no rule exists"
 *   behind_60 — the held rule is the 61st active rule, behind 60 older rules
 *              that do not touch this work: the start doors read 60 rules,
 *              unordered, and started work past it (register W1)
 *   truncated — 501 active rules that do not touch this work: more than the
 *              shared read holds, so nothing may start (`policies_truncated`),
 *              because a rule set seen in part is not "no rule"
 *
 * and records the status, the `reason`, and how many missions rows the call
 * inserted. Prints one JSON object and exits 0 when every call completed; a
 * throw is a harness failure (exit 1), which the calling test reads as
 * NOT_MEASURED, never as a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/policy-binds-every-start-probe.mjs
 */
import {
  createClient, resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedTenantRow, dump,
} from "./supabase-fake.js";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`policy-binds-every-start-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=policy-binds-every-start-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const sr = createClient();
const realFrom = sr.from;
let policiesUnreadable = false;
sr.from = (name) => {
  const b = realFrom(name);
  if (!policiesUnreadable || name !== "policies") return b;
  const fail = { data: null, error: { code: "XX000", message: "probe: policies is unreadable" } };
  b.then = (ok, ko) => Promise.resolve(fail).then(ok, ko);
  b.maybeSingle = async () => fail;
  return b;
};

const OWNER = "founder@example.com";
const RAW_CLI_TOKEN = "stwin_policy_binds_every_start_0001";
const RAW_SERVICE_TOKEN = "stsa_policy_binds_every_start_0001";
const REPO = "acme/billing";

/** Rules seeded before the one under test are OLDER, so an ordered read sees
 *  them first — the held rule is the (fillers + 1)th. */
const at = (i) => new Date(Date.UTC(2026, 8, 1) + i * 1000).toISOString();

let ws, agent;
async function fresh(policyRepo, fillers = 0) {
  resetSupabaseFake();
  ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedRepository(ws.id, REPO);
  seedRepository(ws.id, "acme/other");
  agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: REPO });
  await sr.from("environments").insert({
    workspace_id: ws.id, label: "mac", tools: ["claude-code"],
    last_seen_at: new Date().toISOString(), machine_fingerprint: "f".repeat(32),
  });
  await sr.from("workspaces").update({ cli_token_hash: await hashCliToken(RAW_CLI_TOKEN) }).eq("id", ws.id);
  await sr.from("service_tokens").insert({
    workspace_id: ws.id,
    token_hash: await hashServiceToken(RAW_SERVICE_TOKEN),
    scopes: ["mission:enqueue"],
    expires_at: null,
  });
  for (let i = 0; i < fillers; i++) {
    seedTenantRow("policies", ws.id, {
      schema: "sessiontwin.policy.v1",
      kind: "ask_before_department",
      params: { department_id: "legal" },
      note: null,
      status: "active",
      created_at: at(i),
    });
  }
  if (policyRepo) {
    seedTenantRow("policies", ws.id, {
      schema: "sessiontwin.policy.v1",
      kind: "ask_before_repo",
      params: { repo: policyRepo },
      note: null,
      status: "active",
      created_at: at(fillers + 1),
    });
  }
}

const call = async (body, bearer) => {
  const log = [];
  const realError = console.error;
  console.error = (...a) => { log.push(a.map(String).join(" ")); };
  let res;
  try {
    res = await handler(new Request("http://fn/workspace", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ workspace_id: ws.id, ...body }),
    }));
  } finally {
    console.error = realError;
  }
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 200) }; }
  return { status: res.status, body: parsed, log };
};

const DOORS = {
  start_machine_mission_owner: {
    bearer: () => OWNER,
    body: () => ({ action: "start_machine_mission", goal: "Add a health check to the billing service", repo: REPO }),
  },
  start_machine_mission_cli_token: {
    bearer: () => RAW_CLI_TOKEN,
    body: () => ({ action: "start_machine_mission", goal: "Add a health check to the billing service", repo: REPO }),
  },
  start_machine_mission_service_token: {
    bearer: () => RAW_SERVICE_TOKEN,
    body: () => ({ action: "start_machine_mission", goal: "Add a health check to the billing service", repo: REPO }),
  },
  founder_instruct: {
    bearer: () => OWNER,
    body: () => ({ action: "founder_instruct", instruction: "Add a health check to the billing service", agent_id: agent.id }),
  },
  founder_instruct_service_token: {
    bearer: () => RAW_SERVICE_TOKEN,
    body: () => ({ action: "founder_instruct", instruction: "Add a health check to the billing service", agent_id: agent.id }),
  },
  start_fleet_mission: {
    bearer: () => OWNER,
    body: () => ({
      action: "start_fleet_mission", goal: "Add a health check to the billing service", repo: REPO, done_when: "npm-test",
      streams: [
        { stream_key: "a", goal: "Do the first half", path_prefix: "src/a/", done_when: "npm-test" },
        { stream_key: "b", goal: "Do the second half", path_prefix: "src/b/", done_when: "npm-test" },
      ],
    }),
  },
  hire_agent_first_work: {
    bearer: () => OWNER,
    body: () => ({
      action: "hire_agent", display_name: "Bob", repo: REPO,
      enqueue_first_work: true, first_work_goal: "Add a health check to the billing service",
    }),
  },
  start_repo_scan: {
    bearer: () => OWNER,
    body: () => ({ action: "start_repo_scan", repo: REPO }),
  },
  schedules_due: {
    bearer: () => RAW_SERVICE_TOKEN,
    before: () => {
      seedTenantRow("scheduled_instructions", ws.id, {
        agent_id: agent.id, repo: REPO, goal: "Morning dependency sweep",
        executor: null, done_when: null, active: true,
        hour: 9, minute: 0, weekday: null, timezone: "UTC",
        next_due_at: new Date(Date.now() - 60_000).toISOString(),
      });
    },
    body: () => ({ action: "schedules_due" }),
  },
};

async function drive(name, door, policyRepo, unreadable = false, fillers = 0) {
  await fresh(policyRepo, fillers);
  door.before?.();
  const before = dump("missions").length;
  const runsBefore = Number(dump("workspaces")[0]?.runs_used || 0);
  policiesUnreadable = unreadable;
  let res;
  try {
    res = await call(door.body(), door.bearer());
  } finally {
    policiesUnreadable = false;
  }
  const inserted = dump("missions").length - before;
  const reserved = Number(dump("workspaces")[0]?.runs_used || 0) - runsBefore;
  return {
    status: res.status,
    reason: res.body?.reason ?? null,
    inserted,
    reserved,
    first_work: name === "hire_agent_first_work" ? (res.body?.first_work ?? null) : undefined,
    results: name === "schedules_due" ? (res.body?.results ?? null) : undefined,
    log: res.status >= 500 ? res.log?.slice(0, 2) : undefined,
    error: typeof res.body?.error === "string" ? res.body.error.slice(0, 200) : null,
  };
}

const results = {};
for (const [name, door] of Object.entries(DOORS)) {
  results[name] = {
    control: await drive(name, door, null),
    held: await drive(name, door, REPO),
    other: await drive(name, door, "acme/other"),
    unread: await drive(name, door, null, true),
    behind_60: await drive(name, door, REPO, false, 60),
    truncated: await drive(name, door, null, false, 501),
  };
}

console.log(JSON.stringify(results));
