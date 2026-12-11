/**
 * WHAT CAN BE UNDONE, AND WHAT A RETIRED ROW NO LONGER COSTS — driven through
 * the REAL `workspace/index.ts`, `Deno.serve` intercepted, the way every probe
 * beside this one works.
 *
 *   · `restore_agent` — a retired employee comes back; a free plan at its one
 *     seat refuses them in `hire_agent`'s words; a failed hire is not restorable;
 *     a returning lead meets the one-lead-per-department refusal; a member and
 *     a machine credential are refused.
 *   · the OS brief's roster — 80 archived rows seeded BEFORE one live
 *     employee: the live one is on the team, and a retired employee a mission
 *     still names keeps their row.
 *   · `archive_environment` / `restore_environment` — an archived machine
 *     drops out of `list_environments`, `connection_health` and the OS brief,
 *     and comes back on restore.
 *
 * Prints one JSON object of named results and exits 0 when every call
 * completed; a throw is a HARNESS failure (exit 1), which the calling suite
 * treats as NOT_MEASURED, never as a pass.
 *
 *   deno run -A test/harness/supabase-plane/undo-probe.mjs
 */
import {
  createClient, dump, resetSupabaseFake, seedAgent, seedMission, seedTenantRow, seedWorkspace,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`undo-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=undo-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const MEMBER = "teammate@example.com";
const RAW_CLI_TOKEN = "stwin_undo_probe_0001";

createClient();

const call = async (body, bearer = OWNER) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed || {} };
};

async function company(plan = "founder") {
  resetSupabaseFake();
  return seedWorkspace({
    owner_email: OWNER, member_emails: [OWNER, MEMBER], plan,
    cli_token_hash: await hashCliToken(RAW_CLI_TOKEN),
  });
}

const agentRow = (id) => {
  const row = dump("agents").find((a) => a.id === id);
  return row ? { status: row.status ?? null, hire_phase: row.hire_phase ?? null } : null;
};
const brief = (r) => ({ status: r.status, reason: r.body.reason ?? null, error: r.body.error ?? null, restored: r.body.restored ?? null, archived: r.body.archived ?? null });

const results = {};

/* ── restore_agent ──────────────────────────────────────────────────────── */
{
  // A free plan whose one seat is taken: the retired employee cannot come back.
  const ws = await company("free");
  const live = seedAgent(ws.id, { display_name: "Ada", status: "active", hire_phase: "ready" });
  const retired = seedAgent(ws.id, { display_name: "Smoke Hire", status: "archived", hire_phase: "retired" });
  const r = await call({ action: "restore_agent", agent_id: retired.id });
  results.restore_at_cap = { ...brief(r), row_after: agentRow(retired.id), live_after: agentRow(live.id) };
}
{
  // A free plan with the seat empty: retire → restore → retire → restore.
  const ws = await company("free");
  const a = seedAgent(ws.id, { display_name: "Ada", status: "active", hire_phase: "ready" });
  const retire1 = await call({ action: "retire_agent", agent_id: a.id });
  const afterRetire = agentRow(a.id);
  const restore1 = await call({ action: "restore_agent", agent_id: a.id });
  const afterRestore = agentRow(a.id);
  const again = await call({ action: "restore_agent", agent_id: a.id });
  const retire2 = await call({ action: "retire_agent", agent_id: a.id });
  const restore2 = await call({ action: "restore_agent", agent_id: a.id });
  results.round_trip = {
    retire1: brief(retire1), after_retire: afterRetire,
    restore1: { ...brief(restore1), agent: restore1.body.agent ?? null }, after_restore: afterRestore,
    again: { ...brief(again), already_on_team: again.body.already_on_team ?? null },
    retire2: brief(retire2), restore2: brief(restore2), final: agentRow(a.id),
  };
}
{
  // Who may: a member and the CLI token are refused, nothing written.
  const ws = await company("founder");
  const r0 = seedAgent(ws.id, { display_name: "Grace", status: "archived", hire_phase: "retired" });
  const member = await call({ action: "restore_agent", agent_id: r0.id }, MEMBER);
  const cli = await call({ action: "restore_agent", agent_id: r0.id }, RAW_CLI_TOKEN);
  results.restore_principals = { member: brief(member), cli: brief(cli), row_after: agentRow(r0.id) };
}
{
  // What may not: a failed hire, a row mid-create, an unknown id, a non-uuid.
  const ws = await company("founder");
  const failed = seedAgent(ws.id, { display_name: "Never hired", status: "archived", hire_phase: "failed" });
  const building = seedAgent(ws.id, { display_name: "Being built", status: "archived", hire_phase: "provisioning" });
  results.restore_refusals = {
    failed: { ...brief(await call({ action: "restore_agent", agent_id: failed.id })), row_after: agentRow(failed.id) },
    provisioning: { ...brief(await call({ action: "restore_agent", agent_id: building.id })), row_after: agentRow(building.id) },
    unknown: brief(await call({ action: "restore_agent", agent_id: crypto.randomUUID() })),
    not_uuid: brief(await call({ action: "restore_agent", agent_id: "Smoke Hire" })),
  };
}
{
  // A returning lead whose department has a new lead.
  const ws = await company("founder");
  seedAgent(ws.id, { display_name: "New lead", status: "active", hire_phase: "ready", department_id: "social", outcome_owner: true, leads_department_id: "social" });
  const old = seedAgent(ws.id, { display_name: "Old lead", status: "archived", hire_phase: "retired", department_id: "social", outcome_owner: true, leads_department_id: "social" });
  const r = await call({ action: "restore_agent", agent_id: old.id });
  results.restore_lead_taken = { ...brief(r), row_after: agentRow(old.id) };
}

/* ── the OS brief's roster ──────────────────────────────────────────────── */
{
  const ws = await company("founder");
  const retiredIds = [];
  for (let i = 0; i < 80; i += 1) {
    retiredIds.push(seedAgent(ws.id, { display_name: `Smoke Hire ${i}`, status: "archived", hire_phase: "retired" }).id);
  }
  const live = seedAgent(ws.id, { display_name: "Ada", status: "active", hire_phase: "ready" });
  const named = retiredIds[41];
  seedMission(ws.id, { agent_id: named, status: "completed", title: "Work a retired employee did" });
  const r = await call({ action: "os" });
  const team = Array.isArray(r.body.team) ? r.body.team : [];
  const hired = Array.isArray(r.body.hired) ? r.body.hired : [];
  const agents = Array.isArray(r.body.agents) ? r.body.agents : [];
  results.brief_roster = {
    status: r.status,
    live_id: live.id,
    named_retired_id: named,
    team_has_live: team.some((t) => t.id === live.id),
    hired_ids: hired.map((h) => h.agent_id ?? h.id),
    headcount: r.body.headcount ?? null,
    agents_has_named_retired: agents.some((a) => a.id === named),
    named_retired_display_name: agents.find((a) => a.id === named)?.display_name ?? null,
    agents_loaded: agents.length,
    agents_truncated: r.body.data_limits?.agents_truncated ?? null,
  };
}

/* ── archive_environment / restore_environment ──────────────────────────── */
{
  const ws = await company("founder");
  const real = seedTenantRow("environments", ws.id, { machine_fingerprint: "fp-real", label: "Sam's MacBook", tools: [], last_seen_at: new Date().toISOString() });
  const fixture = seedTenantRow("environments", ws.id, { machine_fingerprint: "fp-fixture", label: "nulldiag", tools: [], last_seen_at: new Date().toISOString() });
  const other = await (async () => {
    const o = seedWorkspace({ owner_email: "other@example.com", member_emails: ["other@example.com"], plan: "founder" });
    return seedTenantRow("environments", o.id, { machine_fingerprint: "fp-other", label: "other", tools: [] });
  })();
  const listIds = async () => {
    const l = await call({ action: "list_environments" });
    return { status: l.status, ids: (l.body.environments || []).map((e) => e.id) };
  };
  const health = async () => {
    const h = await call({ action: "connection_health" });
    return { status: h.status, environments: h.body.cli?.environments ?? null };
  };
  const osEnvs = async () => {
    const o = await call({ action: "os" });
    return { status: o.status, ids: (o.body.environments || []).map((e) => e.id) };
  };
  const before = { list: await listIds(), health: await health(), os: await osEnvs() };
  const member = await call({ action: "archive_environment", environment_id: fixture.id }, MEMBER);
  const cli = await call({ action: "archive_environment", environment_id: fixture.id }, RAW_CLI_TOKEN);
  const foreign = await call({ action: "archive_environment", environment_id: other.id });
  const archive = await call({ action: "archive_environment", environment_id: fixture.id });
  const archivedRow = dump("environments").find((e) => e.id === fixture.id);
  const during = { list: await listIds(), health: await health(), os: await osEnvs() };
  const again = await call({ action: "archive_environment", environment_id: fixture.id });
  const restore = await call({ action: "restore_environment", environment_id: fixture.id });
  const restoreAgain = await call({ action: "restore_environment", environment_id: fixture.id });
  const after = { list: await listIds(), health: await health(), os: await osEnvs() };
  results.environments = {
    real_id: real.id, fixture_id: fixture.id,
    before, during, after,
    member: brief(member), cli: brief(cli), foreign: brief(foreign),
    foreign_row_after: dump("environments").find((e) => e.id === other.id)?.archived_at ?? null,
    archive: brief(archive), archived_at_set: archivedRow?.archived_at != null,
    row_still_there: dump("environments").some((e) => e.id === fixture.id),
    again: { ...brief(again), already_archived: again.body.already_archived ?? null },
    restore: brief(restore),
    restore_again: { ...brief(restoreAgain), already_listed: restoreAgain.body.already_listed ?? null },
  };
}

console.log(JSON.stringify(results));
