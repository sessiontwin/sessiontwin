#!/usr/bin/env node
/**
 * Live smoke: auth, enqueue, pending, dual-claim, close, SQL CAS via REST rpc.
 *
 * Runs ONLY in the dedicated smoke workspace (SMOKE_WORKSPACE_NAME, owned by
 * SMOKE_OWNER_EMAIL — see smoke-fixtures.mjs), created on the first run and
 * reused after. It refuses, before any write, when that workspace cannot be
 * found or created safely. It never writes into the founder's seed workspace.
 */
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  ensureSmokeOwnerSession,
  ensureSmokeWorkspace,
  mintSmokeMachineToken,
  retireHiredAgent,
  verifyNoSmokeHireRemains,
} from "./smoke-fixtures.mjs";

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const m = t.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (process.env[m[1]] == null || process.env[m[1]] === "") process.env[m[1]] = v;
  }
}
loadEnvFile(join(homedir(), ".morning/sessiontwin-supabase.env"));

const URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const ANON = process.env.SUPABASE_ANON_KEY || "";
if (!URL || !KEY || !ANON) {
  console.error(JSON.stringify({
    ok: false,
    error: "need SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY + SUPABASE_ANON_KEY (set in shell or ~/.morning/sessiontwin-supabase.env)",
  }));
  process.exit(1);
}
const base = `${URL}/functions/v1`;

/* THE FOUNDER'S SEED IS READ FOR ONE THING: the id this smoke must never write
 * into. It used to be the smoke's TARGET — every hire, objective, approval and
 * mission landed in their company (44 "Smoke Hire" of 50 employees, 2026-10-12).
 * Absent or unreadable, nothing is refused on its account; the marker rules in
 * smoke-fixtures.mjs still hold. */
function readFounderSeed() {
  try {
    return JSON.parse(readFileSync(join(homedir(), ".morning/sessiontwin-supabase-seed.json"), "utf8"));
  } catch {
    return null;
  }
}
const founderSeed = readFounderSeed();
const refuseWorkspaceIds = founderSeed?.workspace_id ? [String(founderSeed.workspace_id)] : [];

const srHeaders = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
const eqQuery = (filters) => Object.entries(filters)
  .map(([k, v]) => `${encodeURIComponent(k)}=eq.${encodeURIComponent(String(v))}`).join("&");
const rest = {
  async select(table, filters, columns) {
    const res = await fetch(`${URL}/rest/v1/${table}?${eqQuery(filters)}&select=${columns}`, { headers: srHeaders });
    const data = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(data)) throw new Error(`${table} could not be read (HTTP ${res.status})`);
    return data;
  },
  async insert(table, row) {
    const res = await fetch(`${URL}/rest/v1/${table}`, {
      method: "POST", headers: { ...srHeaders, Prefer: "return=representation" }, body: JSON.stringify(row),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${table} could not be written (HTTP ${res.status})`);
    return Array.isArray(data) ? data[0] : data;
  },
  async update(table, filters, patch) {
    const res = await fetch(`${URL}/rest/v1/${table}?${eqQuery(filters)}`, {
      method: "PATCH", headers: { ...srHeaders, Prefer: "return=representation" }, body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(data)) throw new Error(`${table} could not be updated (HTTP ${res.status})`);
    return data;
  },
};
const authJson = async (res) => ({ status: res.status, data: await res.json().catch(() => ({})) });
const authApi = {
  createUser: (attrs) => fetch(`${URL}/auth/v1/admin/users`, {
    method: "POST", headers: srHeaders, body: JSON.stringify(attrs),
  }).then(authJson),
  listUsers: (page) => fetch(`${URL}/auth/v1/admin/users?page=${page}&per_page=200`, { headers: srHeaders }).then(authJson),
  updateUser: (id, attrs) => fetch(`${URL}/auth/v1/admin/users/${encodeURIComponent(id)}`, {
    method: "PUT", headers: srHeaders, body: JSON.stringify(attrs),
  }).then(authJson),
  passwordGrant: (creds) => fetch(`${URL}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify(creds),
  }).then(authJson),
};

/* THE TARGET: the dedicated smoke workspace, created once and reused, or a
 * refusal before anything is written. */
function refuse(target) {
  console.error(JSON.stringify({ ok: false, refused: true, reason: target.reason, error: target.message }, null, 2));
  process.exit(1);
}
const target = await ensureSmokeWorkspace({ rest, refuseWorkspaceIds }).catch((e) => ({
  ok: false,
  reason: "smoke_workspace_unreadable",
  message: `The smoke workspace could not be found or created: ${String(e?.message || e)}`,
}));
if (!target.ok) refuse(target);

const owner = await ensureSmokeOwnerSession({ authApi }).catch((e) => ({
  ok: false, reason: "smoke_owner_unavailable", message: String(e?.message || e),
}));
if (!owner.ok) refuse(owner);

const machine = mintSmokeMachineToken();
const tokenSet = await rest.update("workspaces", { id: target.workspace_id }, { cli_token_hash: machine.hash })
  .then((rows) => rows.length === 1 ? null : `${rows.length} rows matched`)
  .catch((e) => String(e?.message || e));
if (tokenSet) {
  refuse({ reason: "smoke_machine_token_unwritten", message: `The smoke workspace's machine token could not be set: ${tokenSet}` });
}

/* Every id below is the smoke workspace's. `meta` keeps its old name so the
 * checks read as they did; it no longer comes from the founder's seed. */
const meta = {
  workspace_id: target.workspace_id,
  agent_id: target.agent_id,
  environment_id: target.environment_id,
  repo: target.repo,
  /* The signup-door check compares replies for a known address; the founder's
   * is the strongest known one, and it is only sent to the PUBLIC door. */
  owner_email: founderSeed?.owner_email || target.owner_email,
};
const machineId = target.machine_fingerprint;

/* Two principals, because the plane has two: `report` and `verify` take a
 * machine credential only (requireMachineCredential); hiring, retiring,
 * answering and billing take the owner (a CLI token is refused owner_only). */
const MACHINE_FUNCTIONS = new Set(["report", "verify"]);
async function call(fn, body) {
  const bearer = MACHINE_FUNCTIONS.has(fn) ? machine.token : owner.access_token;
  const res = await fetch(`${base}/${fn}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${bearer}`,
      apikey: ANON,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function rpc(name, args) {
  const res = await fetch(`${URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data, ok: res.ok };
}

async function restInsert(table, row) {
  const res = await fetch(`${URL}/rest/v1/${table}`, {
    method: "POST",
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(row),
  });
  const data = await res.json();
  return Array.isArray(data) ? data[0] : data;
}

async function restDelete(table, id) {
  await fetch(`${URL}/rest/v1/${table}?id=eq.${id}`, {
    method: "DELETE",
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}` },
  });
}

const results = [];
let mid;
let tok;
/* The agent THIS run hired, by the id the plane returned — and nothing else.
 * The finally-block below retires exactly this one, so a run no longer leaves
 * a "Smoke Hire" behind (44 had accumulated by 2026-09-28). */
let smokeHiredId = null;

{
  const res = await fetch(`${base}/report`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: ANON },
    body: JSON.stringify({ action: "status" }),
  });
  results.push({ name: "reject_no_bearer", ok: res.status === 401 });
}

{
  const r = await call("report", { action: "status", workspace_id: meta.workspace_id });
  results.push({ name: "status", ok: r.status === 200 && r.data.ok === true && r.data.platform === "supabase" });
}

{
  const r = await call("workspace", {
    action: "start_machine_mission",
    workspace_id: meta.workspace_id,
    agent_id: meta.agent_id,
    environment_id: meta.environment_id,
    repo: meta.repo,
    goal: "LIVE smoke: write docs/LIVE-PROOF-NOTE.md one UTC line",
  });
  mid = r.data.mission_id;
  // Carry the refusal. This check used to push a bare `ok: false` with no detail,
  // so a reader saw nine reds and no reason for any of them — and the one reason
  // was always the same. A failing check that does not say why is half a check.
  results.push({
    name: "enqueue",
    ok: r.status === 200 && r.data.queued === true && Boolean(mid),
    detail: { status: r.status, error: r.data?.error ?? null, mission_id: mid ?? null },
  });
}

{
  const r = await call("report", {
    action: "pending",
    workspace_id: meta.workspace_id,
    repo: meta.repo,
    // Must match env fingerprint (missions are env-pinned after cutover).
    machine_id: machineId,
    tools: ["cli://claude-code"],
  });
  const hit = (r.data.missions || []).some((m) => m.mission_id === mid);
  results.push({
    name: "pending",
    ok: r.status === 200 && r.data.count >= 1 && hit,
    detail: { status: r.status, count: r.data.count, err: r.data.error },
  });
}

{
  const a = await call("report", {
    action: "claim",
    mission_id: mid,
    repo: meta.repo,
    machine_id: machineId,
    tools: ["cli://claude-code"],
  });
  const b = await call("report", {
    action: "claim",
    mission_id: mid,
    repo: meta.repo,
    machine_id: machineId,
    tools: ["cli://claude-code"],
  });
  tok = a.data.claim_token;
  const aOk = a.status === 200 && Boolean(tok) && !JSON.stringify(a.data).includes('"lease_holder"');
  results.push({
    name: "dual_claim",
    ok: aOk && b.status === 409,
    a: a.status,
    b: b.status,
    a_err: a.data.error,
    b_err: b.data.error,
  });
}

{
  const r = await call("report", {
    action: "close",
    mission_id: mid,
    claim_token: tok,
    status: "completed",
    summary: "smoke close",
  });
  results.push({
    name: "close",
    ok: r.status === 200 && r.data.ok === true && r.data.verified === false,
    detail: { verified: r.data.verified, status: r.data.status },
  });
}

{
  const m = await restInsert("missions", {
    workspace_id: meta.workspace_id,
    source: "cli",
    kind: "machine_queue",
    status: "running",
    goal: "cas race",
    repo: meta.repo,
    executor: "cli://claude-code",
  });
  const d1 = "claimdig:" + "a".repeat(64);
  const d2 = "claimdig:" + "b".repeat(64);
  const r1 = await rpc("claim_mission_first", {
    p_mission_id: m.id,
    p_workspace_id: meta.workspace_id,
    p_lease_digest: d1,
    p_lease_ttl_seconds: 900,
  });
  const r2 = await rpc("claim_mission_first", {
    p_mission_id: m.id,
    p_workspace_id: meta.workspace_id,
    p_lease_digest: d2,
    p_lease_ttl_seconds: 900,
  });
  // PostgREST may return a null-filled object when plpgsql RETURNS null.
  const won = Boolean(r1.data && r1.data.id);
  const lost = !r2.data || !r2.data.id;
  results.push({ name: "sql_cas_exclusive", ok: r1.status === 200 && won && lost });
  await restDelete("missions", m.id);
}

{
  const agentId = meta.agent_id;
  const append = await call("workspace", {
    action: "employee_chat_append",
    workspace_id: meta.workspace_id,
    agent_id: agentId,
    text: "LIVE smoke: employee chat founder append",
    cite: "smoke · founder",
  });
  results.push({
    name: "employee_chat_append",
    ok: append.status === 200 && append.data.ok === true && append.data.message?.role === "user",
  });

  const spoof = await call("workspace", {
    action: "employee_chat_append",
    workspace_id: meta.workspace_id,
    agent_id: agentId,
    role: "employee",
    text: "spoof",
  });
  results.push({
    name: "employee_chat_append_rejects_employee_role",
    ok: spoof.status === 400,
  });

  const note = await call("workspace", {
    action: "employee_chat_effect",
    workspace_id: meta.workspace_id,
    agent_id: agentId,
    role: "employee",
    text: "System note from smoke",
    effect: { kind: "recorded" },
  });
  results.push({
    name: "employee_chat_effect_system_note",
    ok: note.status === 200 && note.data.message?.role === "system",
  });

  const listed = await call("workspace", {
    action: "employee_chat_list",
    workspace_id: meta.workspace_id,
    agent_id: agentId,
  });
  const n = Array.isArray(listed.data?.messages) ? listed.data.messages.length : 0;
  results.push({
    name: "employee_chat_list",
    ok: listed.status === 200 && listed.data.ok === true && n >= 2,
  });
}

try {
  {
    const hire = await call("workspace", {
      action: "hire_agent",
      workspace_id: meta.workspace_id,
      display_name: "Smoke Hire",
      department_id: "engineering",
      role_title: "Engineer",
      executor_uri: "cli://claude-code",
      environment_id: meta.environment_id || null,
      /* An employee with no repository is not a complete employee, and
       * `founder_instruct` says so: HTTP 400 "repository required — register a repo
       * and bind it to this employee". That refusal is correct and stayed hidden for
       * as long as this check reported a bare ok:false with no detail. The fixture
       * was hiring someone it then could not instruct. */
      repo: meta.repo,
    });
    results.push({
      name: "hire_agent",
      ok: hire.status === 200 && hire.data.ok === true && Boolean(hire.data.agent?.id),
    });
    const hiredId = hire.data.agent?.id;
    /* Any id the plane handed back is an agent that may exist, whatever the
     * status code said — so it is retired, not only a clean 200's. */
    if (hiredId) smokeHiredId = String(hiredId);

    const obj = await call("workspace", {
      action: "create_objective",
      workspace_id: meta.workspace_id,
      statement: "Ship People Chat on Supabase",
      department_id: "engineering",
      owner_agent_id: hiredId || meta.agent_id,
    });
    results.push({
      name: "create_objective",
      ok: obj.status === 200 && obj.data.ok === true && Boolean(obj.data.objective_id),
    });

    const instruct = await call("workspace", {
      action: "founder_instruct",
      workspace_id: meta.workspace_id,
      agent_id: hiredId || meta.agent_id,
      instruction: "LIVE smoke: founder instruct enqueue",
    });
    results.push({
      name: "founder_instruct",
      ok: instruct.status === 200 && instruct.data.ok === true && Boolean(instruct.data.parent_mission_id),
      // Same reason as `enqueue`: a bare ok:false says nothing a reader can act on.
      detail: {
        status: instruct.status,
        error: instruct.data?.error ?? null,
        parent_mission_id: instruct.data?.parent_mission_id ?? null,
      },
    });

    const os = await call("workspace", {
      action: "os",
      workspace_id: meta.workspace_id,
    });
    results.push({
      name: "os_team_shape",
      ok: os.status === 200
        && os.data.platform === "supabase"
        && Array.isArray(os.data.team)
        && os.data.team.length >= 1
        && Array.isArray(os.data.objectives),
    });

    // Phase 3: advance cold-start must enqueue when objective has no active mission.
    const advanceObj = await call("workspace", {
      action: "create_objective",
      workspace_id: meta.workspace_id,
      statement: `LIVE smoke advance cold-start ${Date.now()}`,
      department_id: "engineering",
      owner_agent_id: hiredId || meta.agent_id,
    });
    const advanceObjId = advanceObj.data.objective_id;
    results.push({
      name: "advance_objective_seed",
      ok: advanceObj.status === 200 && Boolean(advanceObjId),
    });

    const advance = await call("workspace", {
      action: "advance",
      workspace_id: meta.workspace_id,
    });
    const advancedHit = (advance.data.advanced || []).some((a) => a.objective_id === advanceObjId && a.mission_id);
    results.push({
      name: "advance_cold_start",
      ok: advance.status === 200
        && advance.data.ok === true
        && (advancedHit || (Array.isArray(advance.data.blocked) && advance.data.blocked.length > 0)),
      detail: {
        advanced: advance.data.advanced,
        blocked: advance.data.blocked,
        skipped: advance.data.skipped,
      },
    });

    // Approvals + answer CAS
    const created = await call("workspace", {
      action: "create_approval",
      workspace_id: meta.workspace_id,
      question: "LIVE smoke: approve Phase 3 judgment?",
      kind: "judgment",
      risk: "medium",
      options: ["approve", "deny"],
      objective_id: advanceObjId || null,
    });
    const approvalId = created.data.approval_id;
    results.push({
      name: "create_approval",
      ok: created.status === 200 && Boolean(approvalId),
    });

    const osJudgment = await call("workspace", {
      action: "os",
      workspace_id: meta.workspace_id,
    });
    const judgmentHit = (osJudgment.data.judgment?.items || []).some(
      (i) => i.approval_id === approvalId || i.id === `approval:${approvalId}`,
    );
    results.push({
      name: "os_judgment_items",
      ok: osJudgment.status === 200 && judgmentHit,
    });

    const answered = await call("answer", {
      approval_id: approvalId,
      answer: "approve",
    });
    results.push({
      name: "answer_approve",
      ok: answered.status === 200 && answered.data.ok === true,
    });

    const answeredAgain = await call("answer", {
      approval_id: approvalId,
      answer: "deny",
    });
    results.push({
      name: "answer_cas_conflict",
      ok: answeredAgain.status === 409,
    });

    // Billing stub
    const billing = await call("billing", {
      action: "status",
      workspace_id: meta.workspace_id,
    });
    results.push({
      name: "billing_status",
      ok: billing.status === 200
        && billing.data.ok === true
        && billing.data.stripe_configured === false
        && (billing.data.plan === "founder" || billing.data.usage?.limit == null),
    });

    // Phase 3 deferred: manual register_repo (no OAuth) + list_connections stubs + richer advance.
    const smokeRepo = `smoke-live/${Date.now()}`;
    const reg = await call("workspace", {
      action: "register_repo",
      workspace_id: meta.workspace_id,
      full_name: smokeRepo,
    });
    results.push({
      name: "register_repo",
      ok: reg.status === 200 && reg.data.ok === true && reg.data.repository?.full_name === smokeRepo,
      detail: { full_name: reg.data.repository?.full_name, note: reg.data.note },
    });

    const listed = await call("workspace", {
      action: "list_repositories",
      workspace_id: meta.workspace_id,
    });
    results.push({
      name: "list_repositories",
      ok: listed.status === 200
        && listed.data.ok === true
        && (listed.data.repositories || []).some((r) => r.full_name === smokeRepo),
    });

    const conns = await call("workspace", {
      action: "list_connections",
      workspace_id: meta.workspace_id,
    });
    const providers = new Set((conns.data.connections || []).map((c) => c.provider));
    const allNotConfigured = (conns.data.connections || []).every(
      (c) => c.status === "not_configured",
    );
    results.push({
      name: "list_connections",
      ok: conns.status === 200
        && conns.data.ok === true
        && providers.has("github")
        && providers.has("gmail")
        && providers.has("stripe")
        && allNotConfigured,
      detail: { connections: conns.data.connections },
    });

    results.push({
      name: "advance_richer_shape",
      ok: advance.status === 200
        && advance.data.ok === true
        && Number(advance.data.enqueue_cap) >= 1
        && Number(advance.data.enqueue_cap) <= 3
        && advance.data.brain
        && advance.data.brain.schema === "sessiontwin.brain.v1"
        && Array.isArray(advance.data.brain.order)
        && !/\bPASS\b/.test(JSON.stringify(advance.data.brain))
        && (advancedHit
          ? (advance.data.advanced || []).some(
            (a) => a.objective_id === advanceObjId && (a.agent_id || a.agent_match),
          )
          : Array.isArray(advance.data.blocked)),
      detail: {
        enqueue_cap: advance.data.enqueue_cap,
        enqueued_this_tick: advance.data.enqueued_this_tick,
        advanced: advance.data.advanced,
      },
    });

    // Invite-only gate (public signup_status + owner invite).
    // Since 2026-10-07 the public door judges no typed address: an anonymous
    // caller gets ONE reply whoever the address belongs to, and admission is
    // decided with their own verified session after the user signs in. So this smoke
    // proves the door is closed as an oracle — a stranger, the founder and a
    // freshly invited address get byte-identical replies with no `admitted`
    // and no `reason`. That an invite admits is proven with a session by the
    // local stranger journey (npm run check:stranger-journey), not here: this
    // smoke holds no Auth session for the invitee.
    {
      const publicStatus = (email) => fetch(`${base}/workspace`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ANON}`,
          apikey: ANON,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "signup_status", email }),
      }).then(async (res) => ({ status: res.status, data: await res.json().catch(() => ({})) }));
      const saysNothingAboutTheAddress = (r) => r.status === 200
        && r.data.ok === true
        && r.data.invite_only === true
        && r.data.admission === "after_verification"
        && !("admitted" in r.data)
        && !("reason" in r.data);

      const stranger = `stranger+smoke-${Date.now()}@example.com`;
      const stStranger = await publicStatus(stranger);
      results.push({
        name: "signup_status_stranger_not_judged",
        ok: saysNothingAboutTheAddress(stStranger),
        detail: stStranger.data,
      });

      const founderEmail = String(meta.owner_email || "").toLowerCase();
      const stFounder = await publicStatus(founderEmail);
      results.push({
        name: "signup_status_founder_same_reply_as_stranger",
        ok: saysNothingAboutTheAddress(stFounder)
          && JSON.stringify(stFounder.data) === JSON.stringify(stStranger.data),
        detail: { founder: stFounder.data, stranger: stStranger.data },
      });

      const invited = `invitee+smoke-${Date.now()}@example.com`;
      const grant = await call("workspace", {
        action: "invite_signup",
        workspace_id: meta.workspace_id,
        email: invited,
        note: "live-smoke",
      });
      results.push({
        name: "invite_signup",
        ok: grant.status === 200 && grant.data.ok === true && grant.data.email === invited,
        detail: { created: grant.data.created, auth_invite: grant.data.auth_invite },
      });

      const stInvited = await publicStatus(invited);
      results.push({
        name: "signup_status_invited_same_reply_as_stranger",
        ok: saysNothingAboutTheAddress(stInvited)
          && JSON.stringify(stInvited.data) === JSON.stringify(stStranger.data),
        detail: { invited: stInvited.data, stranger: stStranger.data },
      });

      const rev = await call("workspace", {
        action: "revoke_signup_invite",
        workspace_id: meta.workspace_id,
        email: invited,
      });
      results.push({
        name: "revoke_signup_invite",
        ok: rev.status === 200 && rev.data.ok === true && Number(rev.data.revoked) >= 1,
        detail: { revoked: rev.data.revoked },
      });
    }

    // Employee chat approval effect unlocked (no longer 503)
    if (approvalId) {
      const effect = await call("workspace", {
        action: "employee_chat_effect",
        workspace_id: meta.workspace_id,
        agent_id: hiredId || meta.agent_id,
        role: "employee",
        text: "Approval applied (smoke)",
        effect: { approval_id: approvalId },
      });
      results.push({
        name: "employee_chat_approval_effect",
        ok: effect.status === 200 && effect.data.ok === true,
      });
    }
  }

  {
    const signedHead = {
      schema: "stwin.ledger.head.v1",
      hash: "3f".repeat(32),
      seq: 4,
      chain_length: 4,
      chain_ok: true,
      keyed: true,
      head_hmac: "ab".repeat(32),
    };
    const before = await fetch(
      `${URL}/rest/v1/verdicts?workspace_id=eq.${meta.workspace_id}&select=id`,
      { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } },
    ).then((r) => r.json());
    const beforeCount = Array.isArray(before) ? before.length : -1;

    const enqueue = await call("workspace", {
      action: "start_machine_mission",
      workspace_id: meta.workspace_id,
      agent_id: meta.agent_id,
      environment_id: meta.environment_id,
      repo: meta.repo,
      goal: "LIVE verdict-writer: independent VerificationVerdict after close",
    });
    const vMid = enqueue.data.mission_id;
    const claim = await call("report", {
      action: "claim",
      mission_id: vMid,
      repo: meta.repo,
      machine_id: machineId,
      tools: ["cli://claude-code"],
    });
    const vTok = claim.data.claim_token;
    const step = await call("report", {
      action: "step",
      mission_id: vMid,
      claim_token: vTok,
      kind: "verify",
      title: "Local verification passed",
      payload: {
        stwin_type: "VerificationVerdict",
        passed: true,
        verdict: "PASS",
        verifier: "independent-verifier",
        /* The citation. Without it the plane records INCONCLUSIVE, not PASS, and
         * says so in the verdict's own reason — observed live 2026-08-31:
         *   "The independent verifier reported PASS; recorded as INCONCLUSIVE
         *    because it cited nothing"
         * That downgrade is the anti-false-PASS law working. So the fixture was
         * taught to cite rather than the assertion below being relaxed to accept
         * INCONCLUSIVE — relaxing it would have deleted the thing this check exists
         * to prove: that STORED evidence beats the caller's claim.
         *
         * KNOWN GAP, named rather than hidden: nothing in this file covers the
         * uncited-report path on its own. It needs a third mission and deserves
         * one — a PASS that cites nothing must land as INCONCLUSIVE every time,
         * and today only a live run has ever shown that. */
        results: [{ id: "npm test", status: "PASS", exit_code: 0 }],
      },
    });
    const close = await call("report", {
      action: "close",
      mission_id: vMid,
      claim_token: vTok,
      status: "completed",
      summary: "worker report — not a Verdict",
      passed: true,
      local_head: signedHead,
    });
    results.push({
      name: "verdict_writer_worker_close_unverified",
      ok: close.status === 200 && close.data.ok === true && close.data.verified === false
        && close.data.verdict == null && Boolean(vMid) && step.status === 200,
      detail: { verified: close.data.verified, mission_id: vMid },
    });

    const afterClose = await fetch(
      `${URL}/rest/v1/verdicts?workspace_id=eq.${meta.workspace_id}&select=id`,
      { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } },
    ).then((r) => r.json());
    results.push({
      name: "verdict_writer_close_does_not_insert",
      ok: Array.isArray(afterClose) && afterClose.length === beforeCount,
      detail: { before: beforeCount, after_close: Array.isArray(afterClose) ? afterClose.length : afterClose },
    });

    const missingEvidence = await call("verify", {
      mission_id: mid,
      passed: true,
    });
    results.push({
      name: "verdict_writer_no_evidence_inconclusive",
      ok: missingEvidence.status === 409 && missingEvidence.data.reason === "no_independent_evidence",
      detail: { status: missingEvidence.status, reason: missingEvidence.data.reason },
    });

    const written = await call("verify", {
      mission_id: vMid,
      passed: false,
    });
    results.push({
      name: "verdict_writer_inserts_from_storage",
      ok: written.status === 200 && written.data.ok === true && written.data.passed === true
        && written.data.unbound === false && Boolean(written.data.verdict_id),
      detail: {
        status: written.status,
        verdict_id: written.data.verdict_id,
        passed: written.data.passed,
        error: written.data.error,
      },
    });

    const brief = await call("workspace", {
      action: "os",
      workspace_id: meta.workspace_id,
    });
      const card = (brief.data.mission_cards || []).find((c) => c.id === vMid);
    results.push({
      name: "verdict_writer_brief_cites_verdict",
      ok: brief.status === 200 && card && card.verdict_source === "verdict" && card.verdict_label === "PASS",
      detail: {
        mission_id: vMid,
        verdict_id: written.data.verdict_id,
        verdict_source: card?.verdict_source || null,
        verdict_label: card?.verdict_label || null,
      },
    });
  }
} catch (e) {
  /* A check that THREW (a dropped connection, a body that was not JSON) is a
   * red line in the report, not a crash: a crash printed no report at all, so
   * the teardown lines below were never seen. */
  results.push({ name: "a_check_threw", ok: false, detail: { error: String(e?.message || e) } });
} finally {
  /* TEARDOWN. Runs whether the checks above passed, failed or threw, and
   * reports as its own result line — a teardown that could not retire the hire
   * is a red line, because a fixture left on the live workspace is the defect
   * this block exists to stop. */
  results.push(await retireHiredAgent({ call, workspaceId: meta.workspace_id, agentId: smokeHiredId }));
  /* ...and then PROVE it: read the smoke workspace back and require that the
   * hire is off the team and no other "Smoke Hire" is on it. Read-only — the
   * teardown retires by the returned id, never by name. */
  let smokeAgents = null;
  try {
    smokeAgents = await rest.select("agents", { workspace_id: meta.workspace_id }, "id,display_name,status");
  } catch {
    smokeAgents = null;
  }
  results.push(verifyNoSmokeHireRemains({ agents: smokeAgents, hiredIds: smokeHiredId ? [smokeHiredId] : [] }));
}

const failed = results.filter((r) => !r.ok);

// Name the root cause when there is one. Every check downstream of `enqueue`
// needs a mission_id, so a refused enqueue produces a fan of failures a reader
// will otherwise count as independent defects. On 2026-08-31 that fan was nine,
// and the single cause was the seed naming the one `cli://cursor` agent out of
// the thirty-six on the plane — a correct governance refusal, not a product
// fault. This does NOT soften the verdict: `ok` and the exit code are unchanged,
// and every check still reports its own result.
const enqueue = results.find((r) => r.name === "enqueue");
const diagnosis =
  enqueue && !enqueue.ok
    ? {
        root_cause: enqueue.detail?.error ?? `enqueue returned HTTP ${enqueue.detail?.status}`,
        consequence:
          "every check needing a mission_id fails as a consequence; read them as one failure, not many",
        fixture: "~/.morning/sessiontwin-supabase-seed.json names the agent this smoke runs as",
      }
    : null;

console.log(
  JSON.stringify(
    { ok: failed.length === 0, ...(diagnosis ? { diagnosis } : {}), results, failed },
    null,
    2,
  ),
);
process.exit(failed.length === 0 ? 0 : 1);
