/**
 * THE COMPANY IN ONE SHAPE, AGAINST THE SEPARATE READS — the real
 * `workspace/index.ts` (`company_state`, `os`, `brief`, `connection_health`,
 * `worker_pulse`) and the real `billing/index.ts` (`status`), both run
 * unmodified behind an intercepted `Deno.serve`, on one seeded fake plane.
 *
 * Company A is seeded with every section the one read summarises: an owner
 * and a member; three objectives, one terminal; three employees, one
 * archived; missions running, completed and awaiting approval; an open
 * founder-blocking approval; two machines with known heartbeats; a free plan
 * with one of three runs spent. Company B has rows of its own. A also has a
 * linked Mac (CLI token) and a service token. Every caller is driven:
 * A's owner (the separate reads, then `company_state` twice — the second with
 * the first read's cursor — then once more after one mission moves), A's
 * member, B's owner naming A, B's owner on B, a stranger, both of A's machine
 * credentials, a cursor that is not one, a founder-plan company, a Company-
 * plan company with per-employee billing armed (fetch stays blocked), and
 * one read fault each on environments, agents and approvals.
 *
 * A PROBE: prints one JSON object of raw bodies and exits 0 when every call
 * completed; a throw is a harness failure (exit 1), which the calling test
 * reads as a failure, never a pass. Every assertion is the test's.
 *
 *   deno run -A test/harness/supabase-plane/company-state-probe.mjs
 *
 * Caller: supabase/test/company-state-equals-the-separate-reads.test.mjs
 */
import { createClient, resetSupabaseFake, seedAgent, seedApproval, seedMission, seedObjective, seedTenantRow, seedWorkspace } from "./supabase-fake.js";
import { faultableClient, loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { monthKey } from "../../../supabase/functions/_shared/plan-limits.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

/* The workspace handler first: `loadWorkspaceHandler` blocks real fetch. */
const handler = await loadWorkspaceHandler("company-state-probe");
const call = workspaceCaller(handler);
const { setFaults, fired } = faultableClient();

let billingHandler = null;
{
  const realServe = Deno.serve;
  Deno.serve = (h) => { billingHandler = h; return { finished: Promise.resolve() }; };
  await import(new URL("functions/billing/index.ts", ROOT).href + "?v=company-state-probe");
  Deno.serve = realServe;
  if (!billingHandler) throw new Error("billing never called Deno.serve");
}
async function billing(bearer) {
  const realError = console.error;
  console.error = () => {};
  let res;
  try {
    res = await billingHandler(new Request("http://fn/billing", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ action: "status" }),
    }));
  } finally {
    console.error = realError;
  }
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = { unparsed: text.slice(0, 200) }; }
  return { status: res.status, body };
}

resetSupabaseFake();
const client = createClient();

const NOW = Date.now();
const ago = (s) => new Date(NOW - s * 1000).toISOString();
const ahead = (s) => new Date(NOW + s * 1000).toISOString();
const DAY = 24 * 3600;
const MONTH = monthKey(new Date(NOW));

const OWNER_A = "founder-a@example.com";
const MEMBER_A = "teammate-a@example.com";
const OWNER_B = "founder-b@example.org";
const OWNER_F = "founder-f@example.net";
const OWNER_D = "founder-d@example.net";
const STRANGER = "nobody@example.io";

/* ── company A ─────────────────────────────────────────────────────────── */
const wsA = seedWorkspace({
  name: "A Co", owner_email: OWNER_A, member_emails: [OWNER_A, MEMBER_A],
  plan: "free", runs_limit: 3, runs_used: 1, runs_month_key: MONTH,
  last_tick_at: ago(120), created_at: ago(30 * DAY), updated_at: ago(30 * DAY),
});
const objA1 = seedObjective(wsA.id, { statement: "Ship the billing page", status: "open", created_at: ago(5 * DAY), updated_at: ago(4 * DAY) });
const objA2 = seedObjective(wsA.id, { statement: "Answer support within a day", status: "in_progress", created_at: ago(4 * DAY), updated_at: ago(3 * DAY) });
const objA3 = seedObjective(wsA.id, { statement: "Migrate the old site", status: "achieved", created_at: ago(9 * DAY), updated_at: ago(2 * DAY) });
const agA1 = seedAgent(wsA.id, { display_name: "Ada", role_title: "Engineer", status: "active", hire_phase: "ready", created_at: ago(20 * DAY), updated_at: ago(20 * DAY) });
const agA2 = seedAgent(wsA.id, { display_name: "Grace", role_title: "Support", status: "active", hire_phase: "ready", created_at: ago(19 * DAY), updated_at: ago(19 * DAY) });
const agA3 = seedAgent(wsA.id, { display_name: "Retired Rex", role_title: "Writer", status: "archived", hire_phase: "ready", created_at: ago(25 * DAY), updated_at: ago(10 * DAY) });
const mRun = seedMission(wsA.id, { title: "Build the billing page", goal: "Build the billing page", repo: "acme/app", status: "running", objective_id: objA1.id, agent_id: agA1.id, created_at: ago(3 * 3600), updated_at: ago(2 * 3600) });
const mDone = seedMission(wsA.id, { title: "Draft the FAQ", goal: "Draft the FAQ", repo: "acme/app", status: "completed", objective_id: objA2.id, agent_id: agA2.id, created_at: ago(6 * 3600), updated_at: ago(5 * 3600) });
const mWait = seedMission(wsA.id, { title: "Refund policy reply", goal: "Refund policy reply", repo: "acme/app", status: "awaiting_approval", objective_id: objA2.id, agent_id: agA2.id, created_at: ago(4 * 3600), updated_at: ago(3 * 3600) });
const mOld = seedMission(wsA.id, { title: "Old site export", goal: "Old site export", repo: "acme/app", status: "completed", objective_id: objA3.id, agent_id: agA3.id, created_at: ago(8 * DAY), updated_at: ago(7 * DAY) });
const apA = seedApproval(wsA.id, { mission_id: mWait.id, objective_id: objA2.id, question: "Send this refund reply?", kind: "judgment", answered: false, created_at: ago(3 * 3600), updated_at: ago(3 * 3600) });
const apAnswered = seedApproval(wsA.id, { mission_id: mDone.id, question: "Publish the FAQ?", kind: "judgment", answered: true, answer: "approve", answered_at: ago(5 * 3600), created_at: ago(6 * 3600), updated_at: ago(5 * 3600) });
const envA1 = seedTenantRow("environments", wsA.id, { machine_fingerprint: "mac-a:acme/app", label: "Mac A1", tools: ["claude-code"], last_seen_at: ago(30), archived_at: null, created_at: ago(20 * DAY), updated_at: ago(30) });
const envA2 = seedTenantRow("environments", wsA.id, { machine_fingerprint: "mac-a2:acme/site", label: "Mac A2", tools: [], last_seen_at: ago(900), archived_at: null, created_at: ago(15 * DAY), updated_at: ago(900) });
seedTenantRow("repositories", wsA.id, { full_name: "acme/app", status: "active" });

/* A's machine credentials. */
const RAW_SVC_A = "stsa_company_state_probe_a_0001";
const RAW_CLI_A = "stwin_company_state_probe_a_0001";
seedTenantRow("service_tokens", wsA.id, { token_prefix: "stsa_company_…", token_hash: await hashServiceToken(RAW_SVC_A), scopes: ["workspace:read", "mission:read"], expires_at: ahead(200 * DAY), created_at: ago(10 * DAY) });
await client.from("workspaces").update({ cli_token_hash: await hashCliToken(RAW_CLI_A), cli_token_prefix: "stwin_company" }).eq("id", wsA.id);

/* ── company B, its own rows ───────────────────────────────────────────── */
const wsB = seedWorkspace({ name: "B Co", owner_email: OWNER_B, member_emails: [OWNER_B], plan: "free", runs_limit: 3, runs_used: 2, runs_month_key: MONTH });
const objB = seedObjective(wsB.id, { statement: "B's own objective", status: "open", created_at: ago(DAY), updated_at: ago(DAY) });
const agB = seedAgent(wsB.id, { display_name: "Bea", status: "active", hire_phase: "ready", created_at: ago(DAY), updated_at: ago(DAY) });
const mB = seedMission(wsB.id, { title: "B's mission", goal: "B's mission", status: "running", objective_id: objB.id, agent_id: agB.id, created_at: ago(3600), updated_at: ago(3600) });
seedApproval(wsB.id, { mission_id: mB.id, question: "B's question?", kind: "judgment", answered: false, created_at: ago(1800), updated_at: ago(1800) });
seedTenantRow("environments", wsB.id, { machine_fingerprint: "mac-b:b/repo", label: "Mac B", tools: [], last_seen_at: ago(5), archived_at: null });

/* ── a founder-plan company, and a Company-plan one for the seat arm ───── */
const wsF = seedWorkspace({ name: "F Co", owner_email: OWNER_F, member_emails: [OWNER_F], plan: "founder", runs_limit: null, runs_used: 7, runs_month_key: MONTH });
seedObjective(wsF.id, { statement: "F's objective", status: "open", created_at: ago(DAY), updated_at: ago(DAY) });
const wsD = seedWorkspace({ name: "D Co", owner_email: OWNER_D, member_emails: [OWNER_D], plan: "pro", runs_limit: null, runs_used: 0, runs_month_key: MONTH });
for (const [name, status] of [["Dee", "active"], ["Dan", "active"], ["Dot", "active"], ["Old Don", "archived"]]) {
  seedAgent(wsD.id, { display_name: name, status, hire_phase: "ready", created_at: ago(DAY), updated_at: ago(DAY) });
}

const out = {
  ids: {
    wsA: wsA.id, wsB: wsB.id, wsF: wsF.id, wsD: wsD.id,
    objectivesA: [objA1.id, objA2.id, objA3.id],
    agentsA: [agA1.id, agA2.id, agA3.id],
    missionsA: { running: mRun.id, completed: mDone.id, awaiting: mWait.id, old: mOld.id },
    approvalsA: { open: apA.id, answered: apAnswered.id },
    environmentsA: [envA1.id, envA2.id],
  },
  emails: { ownerA: OWNER_A, memberA: MEMBER_A, ownerB: OWNER_B },
};
const raw = (r) => ({ status: r.status, body: r.body });
const WINDOW = 168;

/* ── A's owner: the separate reads, then the one read ─────────────────── */
out.os = raw(await call({ action: "os", window_hours: WINDOW }, OWNER_A));
out.brief = raw(await call({ action: "brief", window_hours: WINDOW }, OWNER_A));
out.connection_health = raw(await call({ action: "connection_health" }, OWNER_A));
out.worker_pulse = raw(await call({ action: "worker_pulse" }, OWNER_A));
out.billing = raw(await billing(OWNER_A));
out.first = raw(await call({ action: "company_state", window_hours: WINDOW }, OWNER_A));
const cursor = out.first.body?.company?.cursor ?? null;
out.second = raw(await call({ action: "company_state", window_hours: WINDOW, since: cursor }, OWNER_A));
/* One mission moves, strictly after the cursor. */
const cursorMs = Date.parse(String(cursor));
const bumpAt = new Date(Number.isFinite(cursorMs) ? Math.max(Date.now(), cursorMs + 1000) : Date.now()).toISOString();
await client.from("missions").update({ status: "verifying", updated_at: bumpAt }).eq("id", mRun.id);
out.bumped = { mission_id: mRun.id, updated_at: bumpAt };
out.third = raw(await call({ action: "company_state", window_hours: WINDOW, since: cursor }, OWNER_A));

/* ── every other caller ────────────────────────────────────────────────── */
out.memberA = raw(await call({ action: "company_state" }, MEMBER_A));
out.ownerBNamingA = raw(await call({ action: "company_state", workspace_id: wsA.id }, OWNER_B));
out.ownerBOwn = raw(await call({ action: "company_state" }, OWNER_B));
out.stranger = raw(await call({ action: "company_state" }, STRANGER));
out.strangerNamingA = raw(await call({ action: "company_state", workspace_id: wsA.id }, STRANGER));
out.cliTokenA = raw(await call({ action: "company_state" }, RAW_CLI_A));
out.serviceTokenA = raw(await call({ action: "company_state" }, RAW_SVC_A));
out.garbageSince = raw(await call({ action: "company_state", since: "garbage" }, OWNER_A));

/* ── the founder plan ──────────────────────────────────────────────────── */
out.founderPlan = {
  billing: raw(await billing(OWNER_F)),
  company_state: raw(await call({ action: "company_state" }, OWNER_F)),
};

/* ── per-employee billing armed; fetch stays blocked ───────────────────── */
Deno.env.set("STRIPE_EMPLOYEE_PRICE_ID", "price_company_state_probe_seat");
Deno.env.set("SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES", "1");
out.seatsArmed = {
  billing: raw(await billing(OWNER_D)),
  company_state: raw(await call({ action: "company_state" }, OWNER_D)),
};
Deno.env.delete("STRIPE_EMPLOYEE_PRICE_ID");
Deno.env.delete("SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES");

/* ── one read fault each, for the length of one company_state call ─────── *
 * Each fault fails every select on its table during that one call, so both
 * inner reads (`os` and `connection_health`) see the outage. The cursor is
 * sent, so `changes` is seen to name the unread list rather than empty it. */
out.faults = {};
for (const table of ["environments", "agents", "approvals"]) {
  setFaults([{ table, op: "select" }]);
  const r = await call({ action: "company_state", window_hours: WINDOW, since: cursor }, OWNER_A);
  out.faults[table] = { ...raw(r), fired: fired() };
  setFaults([]);
}
/* Only `os`'s environments read fails (it is the first select on the table);
 * `connection_health` answers, so the heartbeat itself is what goes unknown. */
setFaults([{ table: "environments", op: "select", times: 1 }]);
out.faults.environments_os_only = { ...raw(await call({ action: "company_state", window_hours: WINDOW, since: cursor }, OWNER_A)), fired: fired() };
setFaults([]);
/* The seat count with the team unread, per-employee billing armed. */
Deno.env.set("STRIPE_EMPLOYEE_PRICE_ID", "price_company_state_probe_seat");
Deno.env.set("SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES", "1");
setFaults([{ table: "agents", op: "select" }]);
out.faults.agents_seats_armed = { ...raw(await call({ action: "company_state" }, OWNER_D)), fired: fired() };
setFaults([]);
Deno.env.delete("STRIPE_EMPLOYEE_PRICE_ID");
Deno.env.delete("SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES");

console.log(JSON.stringify(out));
