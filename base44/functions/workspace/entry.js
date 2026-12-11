/**
 * Workspace lifecycle — create, list, missions, membership, CLI tokens.
 * Slack-shaped: sign in → pick/create workspace → runs billed to workspace.
 */
import { createClientFromRequest } from "npm:@base44/sdk";
import { usageForWorkspace, reserveMissionRun, releaseMissionRun } from "./shared/billing.js";
import { mintCliToken, hashCliToken } from "./shared/cli-token.js";
import {
  DEVICE_PAIR_TTL_MS,
  COMPANION_DEFAULT_PORT,
  mintPairId,
  mintExchangeToken,
  hashExchangeToken,
  devicePairIsActive,
  timingSafeEqualHex,
} from "./shared/device-pair.js";
import {
  decryptAndUpgradeGitToken,
  gitConnectionTokenContext,
  mailConnectionTokenContext,
} from "./shared/git-token.js";
import {
  listEmployeeChat,
  appendEmployeeChat,
  appendEmployeeChatEffect,
  resolveWorkspaceAgent,
  scopeInstructForAgent,
} from "./shared/employee-chat.js";
import { normalizeFullName } from "./shared/git-remote.js";
import { githubRepoMeta, githubListUserRepos } from "./shared/git-github.js";
import { saveGitHubConnection } from "./shared/git-connect.js";
import {
  hookCapabilityOf,
  hookCapabilityReason,
  parseGitHubGrantedScopes,
  githubPatHarnessAllowed,
} from "./shared/github-oauth.js";
import { ensureRepoWebhook, checkRepoWebhook, sweepRepoWebhooks } from "./shared/github-webhook.js";
import { observeRepository, codeContextFromObservation } from "./shared/repo-observe.js";
import {
  gmailAccessTokenFromRefresh,
  gmailListMessages,
  gmailListAllMessages,
  buildEmailQueryFromInstruction,
} from "./shared/gmail.js";
import {
  signReplyApproval,
  sendApprovedCaseReply,
  normalizeReplyBody,
  APPROVAL_TTL_SEC,
} from "./shared/case-reply.js";
import { sendCapabilityOf, sendCapabilityReason } from "./shared/gmail-oauth.js";
import { saveGmailConnection, publicMailConnection } from "./shared/gmail-connect.js";
import {
  buildOSSnapshot,
  answerFounderQuery,
  buildMissionControl,
  selectVerdicts,
} from "./shared/os-brief.js";
import {
  ingestCaseMessage,
  buildCustomerOpsDepartment,
  syncChannelMessagesToCases,
  spawnEngineeringMissionFromCase,
  closeCase,
} from "./shared/customer-ops.js";
import { MAILBOX_PAGE_CAP, MAILBOX_MESSAGE_CAP } from "./shared/customer-ops-super-agent.js";
import { buildMissionRoute } from "./shared/mission-router.js";
import { buildConnectionHealth } from "./shared/connection-health.js";
import { buildOpsSnapshot } from "./shared/ops-snapshot.js";
import {
  EVIDENCE_CLAIMS,
  evidenceExportAccess,
  assembleWorkspaceEvidence,
} from "./shared/workspace-evidence.js";
import { appendStep } from "./shared/steps.js";
import { runtimeIdentity } from "./shared/identity.js";
import {
  spawnFounderChain,
  advanceFounderChain,
  formatInstructAnswer,
  isFounderInstruct,
} from "./shared/founder-orchestrator.js";
import {
  validateHireInput,
  executeHireTransaction,
  shouldAutoDispatchHire,
  findReadyHireByRequestId,
  findLiveHireByRequestId,
  inviteWorkspaceMember,
  removeWorkspaceMember,
  reconcileIncompleteHires,
  assertExecutorHireable,
} from "./shared/hire-agent.js";
import { resolveHireFirstWork } from "./shared/brain-judgment.js";
import { loadWorkspaceOSData, loadVerdictsForMissions, memberEmailsList } from "./shared/os-snapshot.js";
import {
  canReadMission,
  canMutateMission,
  can,
  sessionPrincipal,
  serviceAccountPrincipal,
  resolveWorkspaceRole,
  normalizeRole,
  ASSIGNABLE_ROLES,
} from "./shared/access.js";
import {
  MACHINE_ALLOWED_ACTIONS,
  MACHINE_HEARTBEAT_CAP,
  SERVICE_TOKEN_GRANTABLE_SCOPES,
  SUPER_AGENT_DEFAULT_SCOPES,
  DEFAULT_TTL_HOURS,
  MAX_TTL_HOURS,
  bearerFromRequest,
  expiryFrom,
  hashServiceToken,
  isServiceToken,
  machineAdvanceGate,
  machineHeartbeatGate,
  machineMayRequestAction,
  mintServiceToken,
  publicServiceToken,
  resolveRequestedScopes,
  resolveServiceToken,
  resolveTtlHours,
  SERVICE_TOKEN_LIST_CAP,
  serviceTokenPrefix,
} from "./shared/service-token.js";
import { internalArgs } from "./shared/internal.js";
import { publicWorkspace, publicMission, publicObjective, publicPlan } from "./shared/public-sanitize.js";
import { superAgentUri, OBJECTIVE_TERMINAL } from "./shared/super-agent.js";
import { tickSuperAgents } from "./shared/super-agent-tick.js";
import { resolveOwnerAgentId } from "./shared/outcome-ownership.js";
import {
  backlogToPlan,
  selfBuildStatus,
  ENGINEERING_SUPER_AGENT,
} from "./shared/engineering-super-agent.js";
import { DEPARTMENT_REGISTRY, departmentMeta } from "./shared/departments.js";
import {
  publicEnvironment,
  resolveMachineExecutor,
  WORKSPACE_DEFAULT_CLI_EXECUTOR,
  isCliExecutor,
} from "./shared/execution-environment.js";
import { enqueueMachineMission } from "./shared/enqueue-machine-mission.js";
import { doneWhenGate } from "./shared/done-when-vocabulary.js";
import { normalizePolicy, describePolicy, applyPolicies } from "./shared/policy.js";
import { machineMissionUiState } from "./shared/machine-claim.js";
import {
  canAdmitSignup,
  inviteRequiredResponse,
  markSignupInviteConsumed,
  grantSignupInvite,
} from "./shared/signup-gate.js";

function slugify(name) {
  return String(name).trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "workspace";
}

function normEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function isMember(ws, email) {
  const who = normEmail(email);
  if (!ws || !who) return false;
  if (normEmail(ws.owner_email) === who) return true;
  return Array.isArray(ws.member_emails)
    && ws.member_emails.some((m) => normEmail(m) === who);
}

// Deliberately strict but not exotic: one @, a dotted domain, no spaces.
function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function loadWorkspaceGitConnection(sr, workspaceId, connectionId) {
  const conn = await sr.entities.GitConnection.get(connectionId).catch(() => null);
  if (!conn || conn.workspace_id !== workspaceId || conn.status !== "active") return null;
  return conn;
}

/** Sanitize connection for API — never return ciphertext. */
function publicConnection(conn) {
  if (!conn) return null;
  return {
    id: conn.id,
    workspace_id: conn.workspace_id,
    provider: conn.provider,
    auth_type: conn.auth_type,
    github_login: conn.github_login,
    token_prefix: conn.token_prefix,
    status: conn.status,
    created_date: conn.created_date,
    // What this connection MAY do, kept separate from what it has done.
    granted_scopes: parseGitHubGrantedScopes(conn.granted_scopes),
    hook_capability: hookCapabilityOf(conn),
    hook_capability_reason: hookCapabilityReason(conn),
  };
}

function publicRepository(row) {
  if (!row) return null;
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    connection_id: row.connection_id,
    full_name: row.full_name,
    default_branch: row.default_branch,
    local_hint: row.local_hint,
    status: row.status,
    is_private: row.is_private ?? null,
    language: row.language || null,
    package_manager: row.package_manager || null,
    framework: row.framework || null,
    has_tests: row.has_tests ?? null,
    understanding: row.understanding || null,
    /* The hook, as observed. `webhook_install_state` absent reads as "unknown",
     * and `webhook_present_on_github` is meaningless without its timestamp —
     * both are surfaced raw so no caller can round an unknown up to a yes. */
    webhook: {
      install_state: row.webhook_install_state || "unknown",
      hook_id: row.webhook_hook_id || null,
      installed_at: row.webhook_installed_at || null,
      install_error: row.webhook_install_error || null,
      present_on_github: row.webhook_checked_at ? (row.webhook_present_on_github || null) : null,
      checked_at: row.webhook_checked_at || null,
      last_event_at: row.webhook_last_event_at || null,
    },
    created_date: row.created_date,
  };
}

/**
 * Workspace-scoped heartbeat — this tenant only.
 *
 * Not the unscoped cron in `functions/advance` (all workspaces). A machine
 * token may only advance missions and Super Agents that already belong to
 * its workspace. CLI missions stay with morning; this clock does not lease them.
 */
async function runMachineHeartbeat(sr, ws, { identity } = {}) {
  const [run, ver] = await Promise.all([
    sr.entities.Mission.filter({ workspace_id: ws.id, status: "running" }, "created_date", 40).catch(() => []),
    sr.entities.Mission.filter({ workspace_id: ws.id, status: "verifying" }, "created_date", 40).catch(() => []),
  ]);
  const missions = [...run, ...ver]
    .filter((m) => m && m.source !== "cli")
    .slice(0, MACHINE_HEARTBEAT_CAP);
  const advanced = [];
  for (const m of missions) {
    try {
      const res = await sr.functions.invoke("advance", internalArgs({ mission_id: m.id }));
      advanced.push({ mission_id: m.id, result: res?.data ?? res ?? null });
    } catch (e) {
      advanced.push({ mission_id: m.id, error: e?.message ?? String(e) });
    }
  }

  let super_agents = { managed: [], workspace_id: ws.id };
  try {
    const objs = await sr.entities.Objective.filter({ workspace_id: ws.id }, "-created_date", 40).catch(() => []);
    const open = (Array.isArray(objs) ? objs : [])
      .filter((o) => o && !OBJECTIVE_TERMINAL.includes(o.status))
      .slice(0, MACHINE_HEARTBEAT_CAP);
    for (const o of open) {
      const r = await tickSuperAgents(sr, {
        objectiveId: o.id,
        appendStepFn: appendStep,
        identity,
      });
      super_agents.managed.push(r);
    }
  } catch (e) {
    super_agents = {
      error: e?.message ?? String(e),
      workspace_id: ws.id,
      managed: super_agents.managed,
    };
  }
  return { advanced, super_agents };
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const sr = base44.asServiceRole;

    const body = await req.json().catch(() => ({}));
    const action = body.action || "list";

    /* Device companion redeem — no browser session. Capability = exchange_token. */
    if (action === "complete_device_pair") {
      const workspace_id = String(body.workspace_id || "").trim();
      const pair_id = String(body.pair_id || "").trim();
      const exchange_token = String(body.exchange_token || "").trim();
      if (!workspace_id || !pair_id || !exchange_token) {
        return Response.json({ error: "workspace_id, pair_id, and exchange_token are required" }, { status: 400 });
      }
      const ws = await sr.entities.Workspace.get(workspace_id).catch(() => null);
      if (!ws || String(ws.device_pair_id || "") !== pair_id) {
        return Response.json({ error: "pair not found" }, { status: 404 });
      }
      if (!devicePairIsActive(ws)) {
        return Response.json({ error: "pair expired or already used" }, { status: 410 });
      }
      const digest = await hashExchangeToken(exchange_token);
      if (!timingSafeEqualHex(digest, String(ws.device_pair_secret_hash || ""))) {
        return Response.json({ error: "pair not found" }, { status: 404 });
      }

      // Consume the challenge before minting so a parallel redeem cannot reuse
      // the same exchange token. Then mint + write CLI hash; re-read to confirm
      // we won the LWW race before returning the raw token.
      await sr.entities.Workspace.update(ws.id, {
        device_pair_status: "consumed",
        device_pair_secret_hash: null,
        device_pair_id: null,
        device_pair_expires_at: null,
      });

      const token = mintCliToken();
      const tokenHash = await hashCliToken(token);
      await sr.entities.Workspace.update(ws.id, {
        cli_token_hash: tokenHash,
        cli_token_prefix: `${token.slice(0, 12)}…`,
        device_pair_status: "consumed",
        device_pair_secret_hash: null,
        device_pair_id: null,
        device_pair_expires_at: null,
      });
      const again = await sr.entities.Workspace.get(ws.id).catch(() => null);
      if (!again || String(again.cli_token_hash || "") !== tokenHash) {
        return Response.json({ error: "pair already redeemed" }, { status: 409 });
      }
      return Response.json({
        ok: true,
        token,
        workspace_id: ws.id,
        hint: "Store via morning companion / morning link — shown once",
      });
    }

    /* ── the machine door (P0-A) ──────────────────────────────────────────
     * A Super Agent is a program. It presents `stsa_…` in the Authorization
     * header — HEADER ONLY, mirroring report/entry.js:188: a token read from
     * the JSON body ends up in access logs.
     *
     * Preferred over any browser cookie that happens to be attached, so a
     * machine call is never silently upgraded into a human session. This is
     * also why the raw body is parsed first: the action allowlist below runs
     * before dispatch, not inside it.
     */
    const bearer = bearerFromRequest(req);
    let machine = null;
    if (isServiceToken(bearer)) {
      const resolved = await resolveServiceToken(sr, bearer);
      if (!resolved.ok) {
        // The reason is safe to state: you must already hold a well-formed
        // token to see it, and "expired" vs "revoked" is the difference
        // between refreshing and stopping.
        return Response.json({
          error: "Unauthorized — service-account token rejected",
          reason: resolved.reason,
        }, { status: 401 });
      }

      /* START NARROW. An explicit allowlist of what a machine may ask for at
       * all, checked BEFORE dispatch and independent of IAM. An action whose
       * §3 cell would allow it is still refused unless it is named here — the
       * default for anything added to this function later is closed. */
      if (!machineMayRequestAction(action)) {
        return Response.json({
          error: "forbidden",
          reason: "action_not_available_to_machine_principal",
          allowed_actions: MACHINE_ALLOWED_ACTIONS,
        }, { status: 403 });
      }

      /* Tenant binding. The row names the workspace; the caller does not get a
       * vote. A token from workspace A aimed at workspace B is a 404, the same
       * answer a stranger gets — it does not confirm that B exists. */
      const requestedWs = body.workspace_id ? String(body.workspace_id) : null;
      if (requestedWs && requestedWs !== String(resolved.token.workspace_id)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      body.workspace_id = resolved.token.workspace_id;

      const machineWs = await sr.entities.Workspace.get(resolved.token.workspace_id).catch(() => null);
      if (!machineWs) return Response.json({ error: "workspace not found" }, { status: 404 });
      machine = { token: resolved.token, scopes: resolved.scopes, workspace: machineWs };
    }

    /**
     * The acting identity.
     *
     * For a machine this is the workspace owner's EMAIL and nothing else — the
     * row ACL (layer 1) is an email list and cannot express "a program". It is
     * explicitly NOT the owner's role: `role` is `service_account`, the §3
     * matrix row where invite, role change, billing and secret rotation are all
     * `N`, and no scope lifts an `N`. Layer 2 is what withholds founder
     * privileges here, exactly as `serviceAccountPrincipal` already intends.
     */
    let user;
    if (machine) {
      user = { email: normEmail(machine.workspace.owner_email), role: "service_account" };
    } else {
      user = await base44.auth.me();
      if (!user?.email) return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const email = normEmail(user.email);

    /**
     * Tenant IAM gate (docs/ENTERPRISE-IAM-MODEL.md §3), ANDed with the
     * owner/member checks below. The role is derived from the live Workspace
     * row inside `sessionPrincipal` — never from `body`, a header, or the
     * session payload — so a caller cannot name their own role.
     */
    const iam = (permission, ws, resource = null) => {
      // A machine principal is checked against the matrix and NOTHING else.
      // The `user.role === "admin"` branch below is a PLATFORM bypass for a
      // SessionTwin staff account; a token must never be able to reach it, so
      // this returns before that line rather than relying on `role` not
      // happening to be "admin".
      if (machine) {
        return can(
          // Built fresh from the LIVE workspace row on every check, carrying
          // exactly the token's scopes — a scope it does not hold is denied.
          serviceAccountPrincipal(ws, { scopes: machine.scopes, email: ws?.owner_email ?? null }),
          permission,
          { workspace: ws, resource },
        );
      }
      // Platform Base44 admin (SessionTwin staff) stays outside the tenant
      // matrix — §2 note. Every existing admin bypass keeps working.
      return user.role === "admin"
        || can(sessionPrincipal(user, ws), permission, { workspace: ws, resource });
    };

    /**
     * The 403. Async so a machine principal's REFUSAL is written down.
     *
     * Every call site is `return forbidden();` inside this async handler, so
     * awaiting the promise is automatic and no call site changes.
     *
     * Without this the trail could not tell a Super Agent doing its job from a
     * stolen narrow-scope token probing for a permission it does not hold: both
     * left an identical `use_count` increment and nothing else. A refusal is the
     * single most interesting thing a credential can do.
     */
    const forbidden = async () => {
      if (machine) {
        await sr.entities.ServiceAccountToken.update(machine.token.id, {
          last_outcome: "refused",
        }).catch(() => null);
      }
      return Response.json({ error: "forbidden" }, { status: 403 });
    };

    /**
     * Use half of the audit trail. Best-effort: a bookkeeping write never fails
     * a call.
     *
     * Written HERE, before dispatch, and therefore recording a REQUEST rather
     * than an authorized call: at this point the credential has been accepted
     * (valid, unexpired, unrevoked, tenant-bound) and the action has passed the
     * machine allowlist, but `iam()` has not run yet. `last_outcome` starts at
     * `requested` and is moved to `refused` by `forbidden()` — so the row never
     * claims a refused call was an authorized one.
     */
    const noteMachineUse = async () => {
      if (!machine) return;
      await sr.entities.ServiceAccountToken.update(machine.token.id, {
        last_used_at: new Date().toISOString(),
        last_action: String(action).slice(0, 64),
        last_outcome: "requested",
        use_count: (Number(machine.token.use_count) || 0) + 1,
      }).catch(() => null);
    };
    await noteMachineUse();

    if (action === "ensure") {
      const all = await sr.entities.Workspace.filter({}, "-created_date", 200);
      const mine = all.filter((w) => isMember(w, email));
      if (mine.length) {
        const w = mine[0];
        return Response.json({
          ok: true,
          workspace: publicWorkspace(w),
          usage: usageForWorkspace(w),
          created: false,
        });
      }
      return Response.json({ ok: true, workspace: null, created: false });
    }

    if (action === "create") {
      const admit = await canAdmitSignup(sr, email);
      if (!admit.ok) return inviteRequiredResponse();
      const name = String(body.name || "").trim();
      if (!name) return Response.json({ error: "workspace name is required" }, { status: 400 });
      let slug = slugify(body.slug || name);
      const taken = await sr.entities.Workspace.filter({ slug }, "-created_date", 1);
      if (taken.length) slug = `${slug}-${Math.random().toString(36).slice(2, 6)}`;
      const ws = await sr.entities.Workspace.create({
        name,
        slug,
        owner_email: email,
        member_emails: [email],
        plan: "free",
        runs_this_month: 0,
      });
      await markSignupInviteConsumed(sr, email);
      return Response.json({ ok: true, workspace: publicWorkspace(ws), usage: usageForWorkspace(ws) });
    }

    if (action === "list") {
      const all = await sr.entities.Workspace.filter({}, "-created_date", 200);
      const mine = all.filter((w) => isMember(w, email));
      return Response.json({
        ok: true,
        workspaces: mine.map((w) => ({ ...publicWorkspace(w), usage: usageForWorkspace(w) })),
      });
    }

    if (action === "get") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("workspace:read", ws)) return forbidden();
      return Response.json({ ok: true, workspace: publicWorkspace(ws), usage: usageForWorkspace(ws) });
    }

    if (action === "missions") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:read", ws)) return forbidden();
      const missions = (await sr.entities.Mission.filter({ workspace_id: ws.id }, "-created_date", 50))
        .filter((m) => canReadMission(m, email, ws))
        .map(publicMission);
      return Response.json({ ok: true, missions });
    }

    if (action === "os" || action === "brief") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("workspace:read", ws)) return forbidden();
      const windowHours = Math.min(168, Math.max(1, Number(body.window_hours) || 24));
      const { data_limits, ...osData } = await loadWorkspaceOSData(sr, ws.id, windowHours, ws, email);
      const snapshot = buildOSSnapshot({
        workspace: ws,
        ...osData,
      });

      if (action === "brief") {
        return Response.json({ ok: true, brief: snapshot.brief, data_limits });
      }
      return Response.json({ ok: true, ...snapshot, data_limits });
    }

    /**
     * Founder download of sessiontwin.evidence.v1 for this workspace.
     * A third party recomputes; they do not take our word. Not isolation LIVE,
     * not enterprise security, not tamper-proof — see EVIDENCE_CLAIMS.
     */
    if (action === "export_evidence") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      const access = evidenceExportAccess({
        user,
        workspace: ws,
        isMember: Boolean(ws && isMember(ws, email)),
      });
      if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
      if (!iam("audit:read", ws)) return forbidden();
      const result = await assembleWorkspaceEvidence(sr, {
        workspace: ws,
        email,
        missionId: body.mission_id || null,
      });
      if (!result.ok) {
        return Response.json({ error: result.error }, { status: result.status || 400 });
      }
      return Response.json({
        ok: true,
        bundle: result.bundle,
        workspace_id: result.workspace_id,
        mission_id: result.mission_id,
        does_not_prove: result.does_not_prove,
        claims: { ...EVIDENCE_CLAIMS },
      });
    }

    /**
     * Standing founder direction. `founder_priorities` is read by
     * `shared/os-brief.js` into the Brief's `priorities_used`, which is the
     * document the Super Agent works from — so writing this steers autonomous
     * work, not just a screen.
     *
     * Gated on `mission:enqueue`, the same cell as `founder_instruct`,
     * `create_objective` and `cancel_objective`. Direction is direction: a
     * principal who may state an outcome and cancel one already steers the
     * company more directly than a re-ranking of six enum values does, so
     * gating this higher than the objective actions would refuse the weaker
     * power while leaving the stronger one open. What the cell buys is exactly
     * what was missing: `auditor` is `N`, an explicitly assigned `member` is
     * `P` (and a human never satisfies a `P`), a non-member has no role at all,
     * and a principal bound to another tenant is `cross_tenant_principal`.
     *
     * This handler previously checked `isMember` and nothing else, which let
     * every member — a read-only auditor included — write company direction
     * and get `{ok:true}` back. It was the only mutating action in this file
     * that never reached `iam()`; `test/every-mutating-action-reaches-iam.test.js`
     * now asserts that structurally, so the next one cannot arrive quietly.
     */
    if (action === "set_founder_priorities") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:enqueue", ws)) return forbidden();
      const allowed = new Set([
        "revenue", "growth", "product", "engineering", "customer_retention",
        "fundraising", "hiring", "cash_runway", "security", "speed",
      ]);
      const raw = Array.isArray(body.founder_priorities) ? body.founder_priorities : [];
      const founder_priorities = [...new Set(
        raw.map((p) => String(p || "").trim()).filter((p) => allowed.has(p)),
      )].slice(0, 6);
      const updated = await sr.entities.Workspace.update(ws.id, { founder_priorities });
      return Response.json({ ok: true, workspace: publicWorkspace(updated) });
    }

    if (action === "founder_query") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("workspace:read", ws)) return forbidden();
      const query = String(body.query || "").trim();
      if (!query) return Response.json({ error: "query is required" }, { status: 400 });

      const windowHours = Math.min(168, Math.max(1, Number(body.window_hours) || 24));
      const { data_limits, ...osData } = await loadWorkspaceOSData(sr, ws.id, windowHours, ws, email);
      const snapshot = buildOSSnapshot({
        workspace: ws,
        ...osData,
      });
      const result = answerFounderQuery(query, snapshot);
      return Response.json({ ok: true, query, mode: "query", ...result, data_limits });
    }

    if (action === "founder_instruct") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:enqueue", ws)) return forbidden();
      let instruction = String(body.instruction || body.query || "").trim();
      if (!instruction) return Response.json({ error: "instruction is required" }, { status: 400 });

      let targetAgent = null;
      const rawAgentId = String(body.agent_id || "").trim();
      if (rawAgentId) {
        const resolved = await resolveWorkspaceAgent(sr, ws, rawAgentId);
        if (!resolved.ok) {
          return Response.json({ error: resolved.error }, { status: resolved.status || 400 });
        }
        targetAgent = resolved.agent;
        instruction = scopeInstructForAgent(instruction, targetAgent);
      }

      if (!isFounderInstruct(instruction)) {
        return Response.json({ error: "not an instruct command — use founder_query for questions" }, { status: 400 });
      }

      const reserved = await reserveMissionRun(sr, ws);
      if (!reserved.ok) {
        return Response.json({
          error: reserved.gate?.reason || reserved.error || "Free plan limit reached",
          usage: reserved.gate?.usage,
          upgrade: true,
        }, { status: reserved.status || 402 });
      }

      const members = memberEmailsList(ws, email);
      const identity = await runtimeIdentity();
      let plan, parent, children;
      try {
        ({ plan, parent, children } = await spawnFounderChain(sr, {
          workspace: reserved.workspace || ws,
          ownerEmail: email,
          members,
          instruction,
          identity,
          appendStepFn: appendStep,
          agentId: targetAgent?.id || null,
        }));
      } catch (e) {
        await releaseMissionRun(sr, reserved.workspace || ws).catch(() => {});
        return Response.json({ error: e?.message || String(e) }, { status: 400 });
      }
      const tick = await advanceFounderChain(sr, parent.id, identity, appendStep);
      const refreshed = await sr.entities.Mission.filter({ parent_mission_id: parent.id }, "chain_order", 20);
      const answer = formatInstructAnswer(plan, parent, refreshed, tick.paymentApproval);

      return Response.json({
        ok: true,
        mode: "instruct",
        instruction,
        parent_mission_id: parent.id,
        agent_id: targetAgent?.id || null,
        agent_name: targetAgent?.display_name || null,
        chain: plan.steps.map((s, i) => ({
          order: s.order,
          specialist: s.specialist,
          mission_id: children[i]?.id,
          requires_payment: s.requires_payment,
        })),
        payment_approval_id: tick.paymentApproval?.id || null,
        completed: tick.completed,
        answer,
      });
    }

    if (action === "employee_chat_list") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("workspace:read", ws)) return forbidden();
      const listed = await listEmployeeChat(sr, {
        workspace: ws,
        agentId: body.agent_id,
        limit: body.limit,
      });
      if (!listed.ok) {
        return Response.json({ error: listed.error }, { status: listed.status || 400 });
      }
      return Response.json(listed);
    }

    if (action === "employee_chat_append") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:enqueue", ws)) return forbidden();
      // Client path: founder text only. Role/status/effect from the body are ignored.
      if (body.role && String(body.role).toLowerCase() !== "founder") {
        return Response.json({
          error: "client may only append founder messages — use employee_chat_effect for replies",
        }, { status: 400 });
      }
      const members = memberEmailsList(ws, email);
      const appended = await appendEmployeeChat(sr, {
        workspace: ws,
        ownerEmail: email,
        members,
        agentId: body.agent_id,
        text: body.text,
        cite: body.cite,
      });
      if (!appended.ok) {
        return Response.json({ error: appended.error }, { status: appended.status || 400 });
      }
      return Response.json(appended);
    }

    if (action === "employee_chat_effect") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:enqueue", ws)) return forbidden();
      const members = memberEmailsList(ws, email);
      const appended = await appendEmployeeChatEffect(sr, {
        workspace: ws,
        ownerEmail: email,
        members,
        agentId: body.agent_id,
        text: body.text,
        cite: body.cite,
        effect: body.effect,
        role: body.role === "system" ? "system" : "employee",
        source: "client",
      });
      if (!appended.ok) {
        return Response.json({ error: appended.error }, { status: appended.status || 400 });
      }
      return Response.json(appended);
    }

    /**
     * The founder states an outcome. This is the ONE thing the user still does.
     *
     * Deliberately not on `MACHINE_ALLOWED_ACTIONS`: a Super Agent that can
     * create its own objectives has no owner, and "Founder = Direction" (§19)
     * stops being a law the moment the management layer can write direction.
     * Everything after this row — planning, choosing an employee, creating the
     * mission, watching it, recovering it — belongs to the Super Agent.
     *
     * Nothing is executed here. Creating an Objective creates no mission and
     * spends no budget; the next tick does that, or explains why it cannot. A
     * plan that has not run is not progress, so this handler refuses to imply it
     * has: the response says `planning`, not `started`.
     */
    if (action === "create_objective") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:enqueue", ws)) return forbidden();
      if (!sr.entities.Objective?.create) {
        return Response.json({ error: "Objective entity is not deployed yet" }, { status: 503 });
      }

      const statement = String(body.statement || "").trim();
      if (!statement) return Response.json({ error: "statement is required" }, { status: 400 });
      const target = String(body.target || "").trim();

      const department_id = body.department_id
        ? String(body.department_id).trim()
        : null;
      if (department_id && !departmentMeta(department_id)) {
        return Response.json({
          error: `unknown department: ${department_id}`,
          departments: DEPARTMENT_REGISTRY.map((d) => d.id),
        }, { status: 400 });
      }

      // Plan steps are founder-authored text, so `done_when` on them is caller
      // input on a network boundary — the same string `start_machine_mission`
      // gates. Gate it here too, before a row exists, and store the verifier
      // NAME. A plan that carries a command is a plan that hands one to a shell.
      const rawPlan = Array.isArray(body.plan) ? body.plan.slice(0, 12) : [];
      const plan = [];
      for (const [i, s] of rawPlan.entries()) {
        const goal = String(s?.goal || "").trim();
        if (!goal) continue;
        const gate = doneWhenGate(s?.done_when);
        if (gate.error) return gate.error;
        plan.push({
          order: i + 1,
          title: String(s?.title || goal).slice(0, 120),
          goal: goal.slice(0, 4000),
          department_id: s?.department_id ? String(s.department_id) : department_id,
          done_when: gate.verifier || null,
          status: "pending",
          mission_id: null,
          agent_id: null,
          environment_id: null,
          attempts: 0,
          reassignments: 0,
          dedupe_key: null,
          last_error: null,
        });
      }

      if (!sr.entities.Plan?.create) {
        return Response.json({ error: "Plan entity is not deployed yet" }, { status: 503 });
      }

      const agentsForLead = sr.entities.Agent?.filter
        ? await sr.entities.Agent.filter({ workspace_id: ws.id }, "-created_date", 200).catch(() => [])
        : [];
      const owner_agent_id = resolveOwnerAgentId(agentsForLead || [], department_id);

      const objective = await sr.entities.Objective.create({
        workspace_id: ws.id,
        owner_email: normEmail(ws.owner_email),
        workspace_member_emails: memberEmailsList(ws, email),
        acl_epoch: Number(ws.acl_epoch) || 0,
        department_id,
        statement: statement.slice(0, 2000),
        target: target.slice(0, 1000) || null,
        horizon: String(body.horizon || "").trim().slice(0, 120) || null,
        status: "planning",
        owner_super_agent: superAgentUri(department_id),
        owner_agent_id,
        source: "founder",
        created_by: email,
        evidence: [],
        tick_count: 0,
      });

      /* The plan is its own row, written second because it needs the objective's
       * id. If this write fails the objective exists with no `plan_id`, and the
       * next tick blocks it with `plan_missing` — visible in the ONE judgment
       * queue. That is the safe half of the saga: an objective that says it is
       * stuck is recoverable, an objective that silently manages an invented
       * empty plan is not. */
      const planRow = await sr.entities.Plan.create({
        workspace_id: ws.id,
        objective_id: objective.id,
        owner_email: normEmail(ws.owner_email),
        workspace_member_emails: memberEmailsList(ws, email),
        acl_epoch: Number(ws.acl_epoch) || 0,
        owner_super_agent: superAgentUri(department_id),
        steps: plan,
        revision: 0,
        revisions: [],
        mission_ids: [],
      }).catch(() => null);

      const linked = planRow?.id
        ? await sr.entities.Objective.update(objective.id, { plan_id: planRow.id }).catch(() => null)
        : null;

      return Response.json({
        ok: true,
        objective: publicObjective(linked || { ...objective, plan_id: planRow?.id || null }, planRow),
        plan: publicPlan(planRow),
        // Said out loud so nothing downstream reads "created" as "running".
        state: "planning",
        next: target
          ? "Nothing has run yet — the next tick picks this up if an employee, a repo, and this Mac are online."
          : "No target was given — say what success means before the company starts. Nothing has run yet.",
      });
    }

    /**
     * The founder hands over their self-build BACKLOG — the same document
     * `stwin backlog` already runs on their laptop.
     *
     * This is the only new door the internal company needed, and it is a door
     * into machinery that already exists: the backlog becomes ONE Objective and
     * ONE Plan, and from that moment the Engineering Super Agent manages it
     * exactly as it manages any other outcome — selects a real hired employee,
     * delegates ONE step through `enqueueMachineMission`, waits for an
     * INDEPENDENT verdict, retries once, reassigns once, and escalates into the
     * ONE judgment queue. No second mission system, no second queue, no second
     * state file. `.stwin/backlog-state.json` has no cloud counterpart: an
     * item's PASS is read back from its plan step, and a plan step is only
     * `verified` because a verifier said so.
     *
     * Founder-only, like `create_objective` and for the identical reason: a
     * Super Agent that can hand itself a backlog has set its own direction, and
     * §19 stops being a law. `MACHINE_ALLOWED_ACTIONS` does not list this, so a
     * service-account principal is refused before this line is reached.
     *
     * Nothing runs here. The response says `planning`, never `started`.
     */
    if (action === "submit_backlog") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:enqueue", ws)) return forbidden();
      if (!sr.entities.Objective?.create || !sr.entities.Plan?.create) {
        return Response.json({ error: "Objective/Plan entity is not deployed yet" }, { status: 503 });
      }

      const built = backlogToPlan(body.backlog ?? body.document ?? null, { createdBy: email });
      if (!built.ok) {
        return Response.json({
          error: built.error,
          ...(built.accepted ? { accepted: built.accepted } : {}),
          ...(built.cycle ? { cycle: built.cycle } : {}),
        }, { status: 400 });
      }

      /* ONE self-build objective in flight per workspace.
       *
       * Two would be two managers racing the same repository, and the second
       * would happily delegate item 1 again while the first was still running
       * it — two real Claude Code sessions, two worktrees, duplicated effects.
       * A finished one does not block a new backlog: that is a new outcome. */
      const existing = sr.entities.Objective.filter
        ? await sr.entities.Objective.filter({ workspace_id: ws.id }, "-created_date", 60).catch(() => [])
        : [];
      const live = (existing || []).find((o) => o?.id
        && o.workspace_id === ws.id
        && o.owner_super_agent === ENGINEERING_SUPER_AGENT
        && o.source === "founder"
        && !o.customer_case_id
        && !OBJECTIVE_TERMINAL.includes(o.status));
      if (live) {
        return Response.json({
          error: "a self-build backlog is already running in this workspace",
          objective_id: live.id,
          status: live.status,
          next: "Cancel it or let it finish. Two managers on one repository would duplicate real effects.",
        }, { status: 409 });
      }

      const engAgents = sr.entities.Agent?.filter
        ? await sr.entities.Agent.filter({ workspace_id: ws.id }, "-created_date", 200).catch(() => [])
        : [];
      const engLeadId = resolveOwnerAgentId(
        engAgents || [],
        built.objective?.department_id || "engineering",
      );

      const objective = await sr.entities.Objective.create({
        ...built.objective,
        workspace_id: ws.id,
        owner_email: normEmail(ws.owner_email),
        workspace_member_emails: memberEmailsList(ws, email),
        acl_epoch: Number(ws.acl_epoch) || 0,
        created_by: email,
        evidence: [],
        tick_count: 0,
        owner_agent_id: engLeadId,
      });

      const planRow = await sr.entities.Plan.create({
        workspace_id: ws.id,
        objective_id: objective.id,
        owner_email: normEmail(ws.owner_email),
        workspace_member_emails: memberEmailsList(ws, email),
        acl_epoch: Number(ws.acl_epoch) || 0,
        owner_super_agent: ENGINEERING_SUPER_AGENT,
        steps: built.steps,
        revision: 0,
        revisions: [{
          revision: 0,
          at: new Date().toISOString(),
          reason: "added",
          detail: `Backlog of ${built.steps.length} item(s) submitted by ${email}`,
        }],
        mission_ids: [],
      }).catch(() => null);

      const linked = planRow?.id
        ? await sr.entities.Objective.update(objective.id, { plan_id: planRow.id }).catch(() => null)
        : null;

      const row = linked || { ...objective, plan_id: planRow?.id || null };
      return Response.json({
        ok: true,
        objective: publicObjective(row, planRow),
        plan: publicPlan(planRow),
        // The order is the dependency graph, flattened. Returned so the founder
        // can see the sequence their `depends` produced without opening the plan.
        order: built.steps.map((s) => s.backlog_id),
        state: "planning",
        self_build: selfBuildStatus(row, planRow),
        next: "Nothing has run yet — the next tick picks this up if an employee, a repo, and this Mac are online.",
      });
    }

    /**
     * Where the internal company actually stands — with UNKNOWN said out loud.
     *
     * Read-only, and it invents nothing: item statuses are read back from the
     * plan steps, `0 of 0` is never reported as progress (an unread plan is
     * `null`), an unstaffed objective says NOT STAFFED, and "the suite is green"
     * is only ever said with the verdict ids that support it.
     */
    if (action === "self_build_status") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("workspace:read", ws)) return forbidden();
      if (!sr.entities.Objective?.filter) return Response.json({ ok: true, self_build: [] });

      const rows = await sr.entities.Objective.filter({ workspace_id: ws.id }, "-created_date", 60).catch(() => []);
      const mine = (rows || []).filter((o) => o?.id
        && o.workspace_id === ws.id
        && o.owner_super_agent === ENGINEERING_SUPER_AGENT
        && o.source === "founder"
        && !o.customer_case_id);

      const out = [];
      for (const o of mine) {
        // Tenancy re-checked rather than trusted from the pointer, exactly as
        // the tick does it: a plan in another workspace reads as NO plan.
        const plan = o.plan_id && sr.entities.Plan?.get
          ? await sr.entities.Plan.get(o.plan_id).catch(() => null)
          : null;
        const usable = plan && plan.workspace_id === ws.id && plan.objective_id === o.id ? plan : null;
        out.push(selfBuildStatus(o, usable));
      }
      return Response.json({
        ok: true,
        self_build: out,
        // Not "0 backlogs, all green". Nothing submitted is nothing submitted.
        note: out.length ? null : "No self-build backlog has been submitted in this workspace.",
      });
    }

    if (action === "list_objectives") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("workspace:read", ws)) return forbidden();
      if (!sr.entities.Objective?.filter) return Response.json({ ok: true, objectives: [] });
      const rows = await sr.entities.Objective.filter({ workspace_id: ws.id }, "-created_date", 60);
      // Plans are read in the same tenant scope, never by following `plan_id`
      // across workspaces. An objective whose plan is not in this list reports
      // its counts as null — UNKNOWN — rather than as zero.
      const planRows = sr.entities.Plan?.filter
        ? await sr.entities.Plan.filter({ workspace_id: ws.id }, "-created_date", 60).catch(() => [])
        : [];
      const byObjective = new Map((planRows || []).map((p) => [p.objective_id, p]));
      return Response.json({
        ok: true,
        objectives: (rows || []).map((o) => publicObjective(o, byObjective.get(o.id) || null)),
      });
    }

    /**
     * The founder stops an outcome. The counterpart of stating one, and the
     * reason the Super Agent never needs a kill switch of its own: `cancelled`
     * is terminal, `tickSuperAgents` skips terminal rows, and the next tick
     * simply has nothing to manage.
     */
    /* ── the founder writes a rule ──────────────────────────────────────
     *
     * §7 lists policy among the seven things the user provides, and it was the one
     * with no way in: the Policies screen regex-filtered organizational memory
     * and rendered the matches, so it showed the same rows as Memory.
     *
     * Every kind these actions can store only ever makes the company ask MORE
     * (see shared/policy.js for why a permission policy is deliberately absent).
     * Authorization comes first, as it does in the mission funnel: a caller who
     * is not a member is told that before anything about the shape of the rule.
     */
    if (action === "create_policy") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      /* The same permission that governs founder direction: writing a rule the
       * company obeys is steering it, not reading it. A machine principal never
       * holds this — `set_founder_priorities` proves that cell already. */
      if (!iam("mission:enqueue", ws)) return forbidden();
      if (!sr.entities.Policy?.create) {
        return Response.json({ error: "Policy entity is not deployed yet" }, { status: 503 });
      }
      const shaped = normalizePolicy(body);
      if (!shaped.ok) return Response.json({ error: shaped.error }, { status: 400 });

      const row = await sr.entities.Policy.create({
        ...shaped.policy,
        workspace_id: ws.id,
        owner_email: normEmail(ws.owner_email),
        workspace_member_emails: memberEmailsList(ws, email),
        acl_epoch: Number(ws.acl_epoch) || 0,
        created_by: email,
      });
      return Response.json({
        ok: true,
        policy: { ...row, description: describePolicy(row) },
        next: "The company will apply this on the next tick. It can only make it ask you more often.",
      });
    }

    if (action === "retire_policy") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:enqueue", ws)) return forbidden();
      const row = await sr.entities.Policy?.get(body.policy_id).catch(() => null);
      if (!row || row.workspace_id !== ws.id) {
        return Response.json({ error: "policy not found" }, { status: 404 });
      }
      /* Retired, never deleted: a company that stopped enforcing a rule on a
       * date is a fact about the company, and a deleted row cannot say when. */
      const updated = await sr.entities.Policy.update(row.id, {
        status: "retired",
        retired_at: new Date().toISOString(),
      });
      return Response.json({ ok: true, policy: updated });
    }

    if (action === "cancel_objective") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:enqueue", ws)) return forbidden();
      const objective = await sr.entities.Objective?.get(body.objective_id).catch(() => null);
      if (!objective || objective.workspace_id !== ws.id) {
        return Response.json({ error: "objective not found" }, { status: 404 });
      }
      const updated = await sr.entities.Objective.update(objective.id, {
        status: "cancelled",
        blocked_reason: null,
        closed_at: new Date().toISOString(),
        outcome_summary: `Cancelled by ${email}.`,
      });
      const cancelledPlan = objective.plan_id && sr.entities.Plan?.get
        ? await sr.entities.Plan.get(objective.plan_id).catch(() => null)
        : null;
      const spawned = cancelledPlan?.mission_ids || [];
      // Missions already in flight are NOT killed here. They belong to the
      // Runtime, are leased by a real machine, and stopping one is `stwin`'s job
      // — the cloud pretending to have stopped a live tool session would be the
      // most expensive kind of fiction. Cancelling means the manager creates no
      // more work.
      return Response.json({
        ok: true,
        objective: publicObjective(updated, cancelledPlan),
        note: spawned.length
          ? "Missions already delegated keep running under the Runtime — cancel those from Mission Control."
          : "No missions had been delegated.",
      });
    }

    /**
     * Founder names what success means on an existing objective — the actable
     * answer to Brain `founder_judgment_required` / Super Agent `no_target`.
     * Same IAM cell as create_objective: direction is the founder's job.
     * Does not invent a target; refuses empty; does not start work.
     */
    if (action === "clarify_objective") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:enqueue", ws)) return forbidden();
      const objective = await sr.entities.Objective?.get(body.objective_id).catch(() => null);
      if (!objective || objective.workspace_id !== ws.id) {
        return Response.json({ error: "objective not found" }, { status: 404 });
      }
      if (["achieved", "failed", "cancelled"].includes(objective.status)) {
        return Response.json({
          error: `objective is ${objective.status} — its definition of success cannot change`,
        }, { status: 409 });
      }
      const target = String(body.target || "").trim();
      if (!target) {
        return Response.json({ error: "target is required — what would be true if this succeeded?" }, { status: 400 });
      }
      const patch = {
        target: target.slice(0, 1000),
      };
      // Unstick a Super Agent block that was waiting on this exact answer.
      if (objective.status === "blocked"
        && (objective.blocked_reason === "no_target" || !objective.blocked_reason)) {
        patch.status = "planning";
        patch.blocked_reason = null;
      }
      const updated = await sr.entities.Objective.update(objective.id, patch);
      const planRow = objective.plan_id && sr.entities.Plan?.get
        ? await sr.entities.Plan.get(objective.plan_id).catch(() => null)
        : null;
      return Response.json({
        ok: true,
        objective: publicObjective(updated, planRow),
        state: updated?.status || patch.status || objective.status,
        next: "Target recorded. Nothing has run yet — the next tick picks this up if an employee, a repo, and this Mac are online.",
      });
    }

    if (action === "hire_agent") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:enqueue", ws)) return forbidden();
      // MVP hub: gate Cursor/Gemini (etc.) on tools the worker actually advertises.
      const health = await buildConnectionHealth(sr, ws).catch(() => null);
      const validated = validateHireInput({
        ...body,
        machine_tools: health?.machine_tools || null,
      });
      if (!validated.ok) {
        return Response.json({
          error: validated.error,
          ...(validated.blocked ? { blocked: validated.blocked } : {}),
        }, { status: 400 });
      }
      const existing = await findReadyHireByRequestId(
        sr,
        ws.id,
        validated.data.hire_request_id,
      );
      if (existing) {
        return Response.json({
          ok: true,
          agent: existing,
          charter_mission_id: existing.charter_mission_id || null,
          first_mission_id: existing.first_mission_id || null,
          dispatched: Boolean(existing.first_mission_id),
          idempotent: true,
        });
      }
      const inFlight = await findLiveHireByRequestId(
        sr,
        ws.id,
        validated.data.hire_request_id,
      );
      if (inFlight) {
        return Response.json({
          error: "hire already in progress",
          in_progress: true,
          agent: inFlight,
          charter_mission_id: inFlight.charter_mission_id || null,
          first_mission_id: inFlight.first_mission_id || null,
        }, { status: 409 });
      }
      // Auto-dispatch burns a free-tier run — same gate as chat start.
      // CLI first-work enqueue (below) also burns a slot when the worker is online.
      const willEnqueueCli = isCliExecutor(validated.data.executor_uri)
        && validated.data.auto_dispatch !== false
        && resolveHireFirstWork({
          executorUri: validated.data.executor_uri,
          cloudDispatched: false,
          connectionHealth: health,
        }).action === "enqueue";
      let reservedSlot = false;
      if (shouldAutoDispatchHire(validated.data) || willEnqueueCli) {
        const reserved = await reserveMissionRun(sr, ws);
        if (!reserved.ok) {
          return Response.json({
            error: reserved.gate?.reason || "Free plan limit reached",
            usage: reserved.gate?.usage,
            upgrade: true,
          }, { status: 402 });
        }
        // Pro never bumps; free always does — release only if we may have burned a slot.
        reservedSlot = (reserved.workspace || ws).plan !== "pro";
      }
      const members = memberEmailsList(ws, email);
      const identity = await runtimeIdentity();
      // Recover crash orphans past the grace window before starting a new hire.
      await reconcileIncompleteHires(sr, ws, {
        appendStepFn: appendStep,
        identity,
      }).catch(() => null);
      const result = await executeHireTransaction(sr, {
        workspace: ws,
        ownerEmail: email,
        members,
        hire: validated.data,
        appendStepFn: appendStep,
        identity,
      });
      if (!result.ok) {
        if (reservedSlot || result.release_reservation) {
          await releaseMissionRun(sr, ws).catch(() => null);
        }
        if (result.in_progress) {
          return Response.json({
            error: result.error || "hire already in progress",
            in_progress: true,
            agent: result.agent || null,
          }, { status: 409 });
        }
        return Response.json({
          error: result.error || "hire failed",
          rolled_back: Boolean(result.rolled_back),
        }, { status: 500 });
      }

      // Server-side CLI first work — do not depend on the browser toast path.
      let machineMissionId = result.first_mission_id || null;
      let machineQueued = false;
      if (
        willEnqueueCli
        && result.agent?.id
        && !result.first_mission_id
        && validated.data.auto_dispatch !== false
      ) {
        const enqueued = await enqueueMachineMission(sr, {
          workspace: ws,
          ownerEmail: email,
          members,
          goal: validated.data.primary_mission_goal,
          title: `${result.agent.display_name}: ${String(validated.data.primary_mission_goal).slice(0, 80)}`,
          agentId: result.agent.id,
          environmentId: validated.data.environment_id || result.agent.environment_id || null,
          repo: validated.data.repo || result.agent.repo || null,
          path: validated.data.path || null,
          executor: validated.data.executor_uri,
          agentExecutorUri: validated.data.executor_uri,
          appendStep,
          identity,
          dedupeKey: validated.data.hire_request_id
            ? `hire-first:${validated.data.hire_request_id}`
            : `hire-first:${result.agent.id}`,
        });
        const createdFirst = enqueued.ok && enqueued.mission_id && !enqueued.deduped;
        if (enqueued.ok && enqueued.mission_id) {
          machineMissionId = enqueued.mission_id;
          machineQueued = true;
          await sr.entities.Agent.update(result.agent.id, {
            first_mission_id: enqueued.mission_id,
            recent: `Queued on machine · ${String(validated.data.primary_mission_goal).slice(0, 80)}`,
          }).catch(() => null);
        }
        if (reservedSlot && !createdFirst) {
          // Reservation was for machine work that never landed — give it back.
          await releaseMissionRun(sr, ws).catch(() => null);
          reservedSlot = false;
        }
      }

      if (result.release_reservation && reservedSlot && !machineQueued && !result.dispatched) {
        await releaseMissionRun(sr, ws).catch(() => null);
      }
      return Response.json({
        ok: true,
        agent: result.agent,
        charter_mission_id: result.charter_mission_id,
        first_mission_id: machineMissionId,
        dispatched: Boolean(result.dispatched || machineQueued),
        machine_queued: machineQueued,
        ...(result.idempotent ? { idempotent: true } : {}),
      });
    }

    /**
     * Start work on a linked machine — creates a claimable CLI mission.
     * Founder clicks Start in /os; `morning watch` on the linked machine claims
     * and runs. Does not require typing `morning run`.
     */
    if (action === "start_machine_mission") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:enqueue", ws)) return forbidden();
      if (normEmail(ws.owner_email) !== normEmail(email) && user.role !== "admin") {
        return Response.json({
          error: "only the workspace owner can start machine missions",
          blocked: {
            missing: "owner session",
            why: "Machine missions bind to the CLI token minted by the owner.",
            do: "Sign in as the workspace owner, or mint a CLI token in Settings.",
          },
        }, { status: 403 });
      }
      if (!ws.cli_token_hash) {
        return Response.json({
          error: "No linked machine — mint a CLI token and run morning link + morning watch",
          blocked: {
            missing: "CLI token / morning link",
            why: "There is no machine credential for this workspace.",
            do: "Settings → CLI → mint token → `morning link --token … --workspace …` → `morning watch`",
          },
        }, { status: 409 });
      }

      const goal = String(body.goal || "").trim();
      if (!goal) return Response.json({ error: "goal is required" }, { status: 400 });

      // `start_machine_mission` is the SECOND network boundary that takes
      // `done_when` off the wire — `report`'s enqueue/start is the first. It was
      // safe only because `enqueueMachineMission` quarantines anything it does not
      // recognise, i.e. it returned 200 and silently declined to honour the
      // caller's definition of done. A boundary that accepts a value it will not
      // use is not a gate; it is a 200 that lies. Gate it here, with the same
      // shared refusal, and do it BEFORE the billing reserve and any write so a
      // rejected request costs the workspace nothing.
      const doneWhenStartWs = doneWhenGate(body.done_when);
      if (doneWhenStartWs.error) return doneWhenStartWs.error;

      let agent = null;
      if (body.agent_id) {
        agent = await sr.entities.Agent.get(body.agent_id).catch(() => null);
        if (!agent || agent.workspace_id !== ws.id) {
          return Response.json({ error: "agent not found" }, { status: 404 });
        }
      }

      // Policy binds Runtime start — not a Memory regex. Tick already consults
      // applyPolicies before enqueue; this is the founder/OS Start path so a
      // click cannot walk around the same rule. Gate before billing reserve.
      const policyRows = sr.entities.Policy?.filter
        ? await sr.entities.Policy.filter({ workspace_id: ws.id }, "-created_date", 40).catch(() => [])
        : [];
      const ruled = applyPolicies(policyRows, {
        objective: {
          statement: goal,
          target: String(body.target || "").trim(),
          department_id: agent?.department_id || body.department_id || "",
        },
        repo: body.repo || agent?.repo || null,
      });
      if (ruled.hold) {
        return Response.json({
          error: ruled.question || "Held by your policy — the company is asking first",
          reason: "policy",
          policy_id: ruled.policy_id,
          blocked: {
            missing: "founder judgment",
            why: "A policy you wrote asks before this work starts.",
            do: "Answer in Needs You, or retire the policy.",
          },
        }, { status: 409 });
      }

      const reserved = await reserveMissionRun(sr, ws);
      if (!reserved.ok) {
        return Response.json({
          error: reserved.gate?.reason || "Free plan limit reached",
          usage: reserved.gate?.usage,
          upgrade: true,
          blocked: {
            missing: "billing capacity",
            why: reserved.gate?.reason || "Free plan limit reached",
            do: "Upgrade in Settings → Billing, or wait for the monthly reset.",
          },
        }, { status: 402 });
      }

      const members = memberEmailsList(ws, email);
      const identity = await runtimeIdentity();
      const resolvedExecutor = resolveMachineExecutor({
        bodyExecutor: body.executor || null,
        agentExecutorUri: agent?.executor_uri || null,
        workspaceDefault: WORKSPACE_DEFAULT_CLI_EXECUTOR,
      });
      const hireable = assertExecutorHireable(resolvedExecutor);
      if (!hireable.ok) {
        await releaseMissionRun(sr, ws).catch(() => null);
        return Response.json({
          error: hireable.error,
          blocked: hireable.blocked,
        }, { status: 400 });
      }
      const environmentId = body.environment_id || agent?.environment_id || null;
      if (environmentId) {
        const env = await sr.entities.Environment?.get(environmentId).catch(() => null);
        if (!env || env.workspace_id !== ws.id) {
          return Response.json({ error: "environment not found in this workspace" }, { status: 404 });
        }
      }

      const enqueued = await enqueueMachineMission(sr, {
        workspace: ws,
        ownerEmail: email,
        members,
        goal,
        title: body.title || (agent ? `${agent.display_name}: ${goal.slice(0, 80)}` : null),
        agentId: agent?.id || null,
        environmentId,
        repo: body.repo || agent?.repo || null,
        path: body.path || null,
        // The gated verifier NAME, never the caller's raw string.
        doneWhen: doneWhenStartWs.verifier,
        doneWhenPolicy: "refuse",
        executor: resolvedExecutor,
        agentExecutorUri: agent?.executor_uri || null,
        appendStep,
        identity,
      });
      if (!enqueued.ok) {
        await releaseMissionRun(sr, ws).catch(() => null);
        return Response.json({
          error: enqueued.error,
          blocked: {
            missing: "valid local route",
            why: enqueued.error,
            do: "Assign cli://claude-code or use the workspace default. Cursor stays Blocked until LIVE-PROVEN.",
          },
        }, { status: enqueued.status || 400 });
      }

      // Who delegated this, recorded where the rest of the mission's history
      // already lives: the signed, append-only ledger. A machine principal that
      // creates work leaves the same kind of evidence a human does, and the
      // signature means the runtime cannot quietly rewrite it later.
      if (machine) {
        await appendStep(sr, {
          mission_id: enqueued.mission_id,
          owner_email: email,
          workspace_member_emails: members,
          workspace_id: ws.id,
          acl_epoch: Number(ws.acl_epoch) || 0,
          kind: "note",
          title: `Delegated by service account ${machine.token.token_prefix || machine.token.id}`,
          detail: [
            "Actor: service_account (machine principal, not a browser session)",
            `Token: ${machine.token.token_prefix || machine.token.id}`,
            `Scopes: ${machine.scopes.join(", ")}`,
            `Token expires: ${machine.token.expires_at}`,
          ].join("\n"),
          payload: {
            actor: "service_account",
            service_token_id: machine.token.id,
            token_prefix: machine.token.token_prefix || null,
            scopes: machine.scopes,
            action: "start_machine_mission",
          },
        }, identity).catch(() => null);
      }

      if (agent?.id) {
        await sr.entities.Agent.update(agent.id, {
          first_mission_id: enqueued.mission_id,
          recent: `Queued on machine · ${goal.slice(0, 80)}`,
        }).catch(() => null);
      }

      const usage = usageForWorkspace(reserved.workspace || ws);
      return Response.json({
        ok: true,
        queued: true,
        mission_id: enqueued.mission_id,
        contract_id: enqueued.contract_id,
        agent_id: agent?.id || null,
        route: enqueued.route,
        ui: machineMissionUiState(enqueued.mission),
        plan: usage.plan,
        usage,
        environment_id: environmentId || null,
        next: "Keep the linked Execution Worker running — it will claim and execute.",
      });
    }

    if (action === "list_environments") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("workspace:read", ws)) return forbidden();
      if (!sr.entities.Environment?.filter) {
        return Response.json({ ok: true, environments: [] });
      }
      const rows = await sr.entities.Environment.filter({ workspace_id: ws.id }, "-last_seen_at", 40);
      return Response.json({
        ok: true,
        environments: (rows || []).map((e) => publicEnvironment(e)),
      });
    }

    if (action === "assign_agent_environment") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:enqueue", ws)) return forbidden();
      if (normEmail(ws.owner_email) !== email && user.role !== "admin") {
        return Response.json({ error: "only the workspace owner can assign environments" }, { status: 403 });
      }
      const agent = await sr.entities.Agent.get(body.agent_id).catch(() => null);
      if (!agent || agent.workspace_id !== ws.id) {
        return Response.json({ error: "agent not found" }, { status: 404 });
      }
      let environment_id = body.environment_id ? String(body.environment_id) : null;
      if (environment_id) {
        const env = await sr.entities.Environment.get(environment_id).catch(() => null);
        if (!env || env.workspace_id !== ws.id) {
          return Response.json({ error: "environment not found in this workspace" }, { status: 404 });
        }
      }
      const updated = await sr.entities.Agent.update(agent.id, { environment_id });
      return Response.json({ ok: true, agent: updated });
    }

    if (action === "mission_detail") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:read", ws)) return forbidden();
      const mission_id = body.mission_id;
      if (!mission_id) return Response.json({ error: "mission_id is required" }, { status: 400 });
      const mission = await sr.entities.Mission.get(mission_id).catch(() => null);
      if (!mission || mission.workspace_id !== ws.id || !canReadMission(mission, email, ws)) {
        return Response.json({ error: "mission not found" }, { status: 404 });
      }
      const steps = await sr.entities.Step.filter({ mission_id }, "seq", 200);
      const approvals = await sr.entities.Approval.filter({ mission_id }, "-created_date", 50);
      /* THE ATTEMPT SERIES, not the newest row. This used to be
       * `Verdict.filter(…, "-created_date", 1)` and `[verdict]` was handed to
       * `buildMissionControl`, so the detail card's `verdict_selection` reported
       * `rule=sole_verdict considered=1` about a mission that might have three
       * verdicts — a provenance field being honest about a set of one that the
       * query had made. One loader for all three call sites; `selectVerdicts`
       * decides which row stands, by the same rule as the dashboard. */
      const { verdicts, truncated_missions } = await loadVerdictsForMissions(sr, [mission_id]);
      const verdict = selectVerdicts(verdicts).get(mission_id)?.verdict ?? null;
      const contract = mission.contract_id
        ? await sr.entities.Contract.get(mission.contract_id).catch(() => null)
        : null;
      const card = buildMissionControl([mission], { [mission_id]: steps }, verdicts, approvals)[0];
      return Response.json({
        ok: true,
        mission: publicMission(mission),
        steps,
        approvals,
        verdict,
        contract,
        card,
        /* The card says how many verdicts were weighed; this says whether that
         * count is the whole series or the ceiling. A silent cap is what made
         * `considered` meaningless in the first place. */
        verdicts_loaded: verdicts.length,
        verdicts_truncated: truncated_missions.length > 0,
      });
    }

    /**
     * Machine `advance`: one in-tenant mission, or (machine only) a
     * workspace-scoped heartbeat with no mission_id.
     *
     * Not the unscoped cron tick. A machine token may only drive work that
     * already belongs to its tenant, and only with `mission:enqueue`. The call
     * is audited so a founder can see which principal advanced what;
     * cross-tenant ids refuse as "mission not found". A successful machine
     * call stamps last_outcome `ok` so the trail is not only requested/refused.
     */
    if (action === "advance") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:enqueue", ws)) return forbidden();
      const mission_id = body.mission_id ? String(body.mission_id).trim() : "";
      const advanced_at = new Date().toISOString();
      const auditBase = {
        action: "advance",
        principal: machine ? "service_account" : "session",
        actor: machine ? (machine.token?.id || "service_token") : email,
        workspace_id: ws.id,
        at: advanced_at,
      };

      if (!mission_id) {
        if (!machine) {
          return Response.json({ error: "mission_id is required" }, { status: 400 });
        }
        const hb = machineHeartbeatGate({
          workspace_id: ws.id,
          scopes: machine.scopes,
        });
        if (!hb.ok) {
          return Response.json(
            { error: hb.error, reason: hb.reason },
            { status: hb.status },
          );
        }
        const identity = await runtimeIdentity().catch(() => null);
        const beat = await runMachineHeartbeat(sr, ws, { identity });
        if (machine) {
          await sr.entities.ServiceAccountToken.update(machine.token.id, {
            last_outcome: "ok",
          }).catch(() => null);
        }
        return Response.json({
          ok: true,
          heartbeat: true,
          workspace_id: ws.id,
          audit: { ...auditBase, heartbeat: true },
          advanced: beat.advanced,
          super_agents: beat.super_agents,
        });
      }

      const mission = await sr.entities.Mission.get(mission_id).catch(() => null);
      const gate = machineAdvanceGate({
        workspace_id: ws.id,
        mission,
        scopes: machine ? machine.scopes : ["mission:enqueue"],
      });
      if (!gate.ok) {
        return Response.json(
          { error: gate.error, reason: gate.reason },
          { status: gate.status },
        );
      }
      // Humans still need the mutate ACL; machines already passed tenant+scope.
      if (!machine && !canMutateMission(mission, email, ws)) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      let advance_result = null;
      let advance_error = null;
      try {
        const res = await sr.functions.invoke("advance", internalArgs({ mission_id: gate.mission_id }));
        advance_result = res?.data ?? res ?? null;
      } catch (e) {
        advance_error = e?.message ?? String(e);
      }
      if (machine && !advance_error) {
        await sr.entities.ServiceAccountToken.update(machine.token.id, {
          last_outcome: "ok",
        }).catch(() => null);
      }
      return Response.json({
        ok: !advance_error,
        mission_id: gate.mission_id,
        workspace_id: ws.id,
        audit: {
          ...auditBase,
          mission_id: gate.mission_id,
        },
        result: advance_result,
        error: advance_error,
      }, { status: advance_error ? 502 : 200 });
    }

    if (action === "invite") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({ error: "only the workspace owner can invite" }, { status: 403 });
      }
      if (!iam("member:manage", ws)) return forbidden();
      const invitee = normEmail(body.email);
      if (!validEmail(invitee)) return Response.json({ error: "a valid email address is required" }, { status: 400 });
      try {
        const result = await inviteWorkspaceMember(sr, ws.id, invitee);
        // Team membership already admits signup; also write an explicit allowlist
        // row so auth-link can create the Base44 user before Workspace filter races.
        await grantSignupInvite(sr, invitee, email, {
          note: `workspace:${ws.id}`,
        }).catch(() => null);
        return Response.json({
          ok: true,
          workspace: result.workspace,
          already_member: result.already_member === true,
          agents_membership_updated: result.membership?.updated ?? 0,
        });
      } catch (e) {
        if (e?.message === "membership_invite_conflict") {
          return Response.json({ error: "could not update membership; retry" }, { status: 409 });
        }
        throw e;
      }
    }

    if (action === "remove_member") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({ error: "only the workspace owner can remove members" }, { status: 403 });
      }
      if (!iam("member:manage", ws)) return forbidden();
      const target = normEmail(body.email);
      if (!target) {
        return Response.json({ error: "email required" }, { status: 400 });
      }
      if (target === email || target === normEmail(ws.owner_email)) {
        return Response.json({ error: "cannot remove the workspace owner" }, { status: 400 });
      }
      try {
        const result = await removeWorkspaceMember(sr, ws.id, target);
        // Live membership + acl_epoch bump refuse mutate on the next check that
        // loads Workspace. Denormalized row ACLs still heal eventually under
        // Base44 LWW — do not label this as immediate revoke.
        return Response.json({
          ok: true,
          workspace: result.workspace,
          already_absent: result.already_absent === true,
          agents_membership_updated: result.membership?.updated ?? 0,
          revoke: "eventual — denormalized row ACLs heal on the next load (Base44 LWW)",
        });
      } catch (e) {
        if (e?.message === "cannot_remove_owner") {
          return Response.json({ error: "cannot remove the workspace owner" }, { status: 400 });
        }
        if (e?.message === "membership_remove_conflict") {
          return Response.json({ error: "could not update membership; retry" }, { status: 409 });
        }
        throw e;
      }
    }

    /**
     * Assign a tenant IAM role (docs/ENTERPRISE-IAM-MODEL.md §2/§4.2).
     *
     * Owner is not assignable — ownership transfer is a separate, unimplemented
     * flow. `agent` / `service_account` are machine principals and never handed
     * to a human. A role change bumps acl_epoch, which invalidates every
     * principal minted before it; denormalized reads still heal eventually
     * (Base44 LWW), so this is not an immediate-revoke guarantee.
     */
    if (action === "assign_role") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws) return Response.json({ error: "workspace not found" }, { status: 404 });
      if (!iam("role:assign", ws)) return forbidden();

      const target = normEmail(body.email);
      if (!validEmail(target)) {
        return Response.json({ error: "a valid email address is required" }, { status: 400 });
      }
      if (target === normEmail(ws.owner_email)) {
        return Response.json({ error: "the workspace owner's role cannot be reassigned" }, { status: 400 });
      }
      if (!isMember(ws, target)) {
        return Response.json({ error: "invite the member before assigning a role" }, { status: 404 });
      }
      const requested = body.role === null ? null : normalizeRole(body.role);
      if (body.role != null && (!requested || !ASSIGNABLE_ROLES.includes(requested))) {
        return Response.json({
          error: `role must be one of: ${ASSIGNABLE_ROLES.join(", ")}`,
        }, { status: 400 });
      }

      const existing = Array.isArray(ws.role_assignments) ? ws.role_assignments : [];
      const kept = existing.filter((r) => r && normEmail(r.email) !== target);
      const role_assignments = requested
        ? [...kept, {
          email: target,
          role: requested,
          assigned_by: email,
          assigned_at: new Date().toISOString(),
        }]
        : kept;

      const updated = await sr.entities.Workspace.update(ws.id, {
        role_assignments,
        acl_epoch: (Number(ws.acl_epoch) || 0) + 1,
      });
      return Response.json({
        ok: true,
        workspace: publicWorkspace(updated),
        email: target,
        role: resolveWorkspaceRole(updated, target),
        acl_epoch: Number(updated.acl_epoch) || 0,
        revoke: "eventual — denormalized row ACLs heal on the next load (Base44 LWW)",
      });
    }

    if (action === "create_cli_token") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({ error: "only the workspace owner can mint a CLI token" }, { status: 403 });
      }
      if (!iam("integration:rotate_secrets", ws)) return forbidden();
      const token = mintCliToken();
      const digest = await hashCliToken(token);
      const updated = await sr.entities.Workspace.update(ws.id, {
        cli_token_hash: digest,
        cli_token_prefix: `${token.slice(0, 12)}…`,
      });
      // Raw token returned once. The hash is what we keep; a lost token is
      // revoked by minting again.
      return Response.json({
        ok: true,
        token,
        workspace_id: updated.id,
        hint: "morning link --token … --workspace …  (store this; it will not be shown again)",
      });
    }

    if (action === "create_device_pair") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({ error: "only the workspace owner can pair a machine" }, { status: 403 });
      }
      if (!iam("integration:rotate_secrets", ws)) return forbidden();
      if (devicePairIsActive(ws) && body.replace !== true) {
        return Response.json({
          error: "a device pair is already pending",
          pair_id: ws.device_pair_id || null,
          expires_at: ws.device_pair_expires_at || null,
          replace: false,
          do: "Wait for this Mac to finish pairing, or retry with replace: true",
        }, { status: 409 });
      }
      const pair_id = mintPairId();
      const exchange_token = mintExchangeToken();
      const secret_hash = await hashExchangeToken(exchange_token);
      const expires_at = new Date(Date.now() + DEVICE_PAIR_TTL_MS).toISOString();
      await sr.entities.Workspace.update(ws.id, {
        device_pair_id: pair_id,
        device_pair_secret_hash: secret_hash,
        device_pair_expires_at: expires_at,
        device_pair_status: "pending",
      });
      const api_base = String(body.api_base || "").trim()
        || "https://sessiontwin-ai.base44.app/api/functions";
      return Response.json({
        ok: true,
        pair_id,
        exchange_token,
        workspace_id: ws.id,
        expires_at,
        companion_port: COMPANION_DEFAULT_PORT,
        api_base,
        companion_cmd: "morning companion",
        hint: "Keep morning companion running, then Connect Mac in the browser — no token paste.",
      });
    }

    if (action === "revoke_cli_token") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({ error: "only the workspace owner can revoke the CLI token" }, { status: 403 });
      }
      if (!iam("integration:rotate_secrets", ws)) return forbidden();
      const updated = await sr.entities.Workspace.update(ws.id, {
        cli_token_hash: null,
        cli_token_prefix: null,
      });
      return Response.json({ ok: true, workspace: publicWorkspace(updated) });
    }

    /**
     * Mint a service-account token for a Super Agent.
     *
     * Human-only three times over, which is the point:
     *   1. `create_service_token` is NOT on `MACHINE_ALLOWED_ACTIONS`, so a
     *      machine principal is refused before dispatch ever reaches here;
     *   2. the owner check below needs a workspace-owner session;
     *   3. `integration:rotate_secrets` is `N` for `service_account` in §3, and
     *      no scope lifts an `N`.
     * A token therefore cannot mint another token, and cannot widen itself.
     */
    if (action === "create_service_token") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({
          error: "only the workspace owner can mint a service-account token",
        }, { status: 403 });
      }
      if (!iam("integration:rotate_secrets", ws)) return forbidden();

      const scopes = resolveRequestedScopes(body.scopes);
      if (!scopes.ok) {
        return Response.json({
          error: scopes.error,
          grantable_scopes: SERVICE_TOKEN_GRANTABLE_SCOPES,
          default_scopes: SUPER_AGENT_DEFAULT_SCOPES,
        }, { status: 400 });
      }
      const ttl = resolveTtlHours(body.ttl_hours);
      if (!ttl.ok) return Response.json({ error: ttl.error }, { status: 400 });

      const token = mintServiceToken();
      const row = await sr.entities.ServiceAccountToken.create({
        workspace_id: ws.id,
        name: String(body.name || "super-agent").trim().slice(0, 80),
        token_hash: await hashServiceToken(token),
        token_prefix: serviceTokenPrefix(token),
        scopes: scopes.scopes,
        status: "active",
        expires_at: expiryFrom(ttl.hours),
        created_by: email,
        use_count: 0,
      });

      // Returned once, from this local variable. Only the digest was stored, so
      // there is no path — service role included — that can produce it again.
      return Response.json({
        ok: true,
        token,
        service_token: publicServiceToken(row),
        expires_at: row.expires_at,
        ttl_hours: ttl.hours,
        allowed_actions: MACHINE_ALLOWED_ACTIONS,
        hint: `Authorization: Bearer ${serviceTokenPrefix(token)} — store this; it will not be shown again. Expires in ${ttl.hours}h (default ${DEFAULT_TTL_HOURS}h, max ${MAX_TTL_HOURS}h).`,
      });
    }

    if (action === "list_service_tokens") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("audit:read", ws)) return forbidden();
      // Read one past the cap. This list is the ONLY way to find a token id to
      // revoke, so a page that silently stops at 50 is a page that hides live
      // credentials from the person trying to kill them. Say when it is short.
      const probe = await sr.entities.ServiceAccountToken
        .filter({ workspace_id: ws.id }, "-created_date", SERVICE_TOKEN_LIST_CAP + 1)
        .catch(() => []);
      const rows = (probe || []).slice(0, SERVICE_TOKEN_LIST_CAP);
      const now = new Date();
      return Response.json({
        ok: true,
        // publicServiceToken never carries the hash or the secret.
        service_tokens: rows.map((r) => publicServiceToken(r, now)),
        truncated: (probe || []).length > SERVICE_TOKEN_LIST_CAP,
        list_cap: SERVICE_TOKEN_LIST_CAP,
        grantable_scopes: SERVICE_TOKEN_GRANTABLE_SCOPES,
        allowed_actions: MACHINE_ALLOWED_ACTIONS,
      });
    }

    /**
     * Revoke. Immediate for every new call: the status/timestamp are checked on
     * resolve, AND the stored digest is dropped so the lookup that finds the row
     * can no longer match. Two independent reasons the next call fails.
     */
    if (action === "revoke_service_token") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({
          error: "only the workspace owner can revoke a service-account token",
        }, { status: 403 });
      }
      if (!iam("integration:rotate_secrets", ws)) return forbidden();
      const row = await sr.entities.ServiceAccountToken.get(body.token_id).catch(() => null);
      // Cross-tenant revoke is a 404, not a 403 — an owner of workspace B must
      // not be able to probe which token ids exist in workspace A.
      if (!row || String(row.workspace_id) !== String(ws.id)) {
        return Response.json({ error: "service token not found" }, { status: 404 });
      }
      const updated = await sr.entities.ServiceAccountToken.update(row.id, {
        status: "revoked",
        revoked_at: new Date().toISOString(),
        revoked_by: email,
        token_hash: null,
      });
      return Response.json({ ok: true, service_token: publicServiceToken(updated) });
    }

    if (action === "connect_github") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({ error: "only the workspace owner can connect GitHub" }, { status: 403 });
      }
      if (!iam("integration:connect", ws)) return forbidden();
      if (!githubPatHarnessAllowed()) {
        return Response.json({
          error: "GitHub PAT connect is harness-only",
          hint: "Use Connect with GitHub (OAuth). Operators: set ALLOW_GITHUB_PAT=1 only for automated harnesses.",
        }, { status: 403 });
      }
      const token = String(body.token || "").trim();
      if (!token) {
        return Response.json({
          error: "GitHub personal access token is required",
          hint: "Prefer Connect with GitHub (OAuth). PAT remains for harness/dev only.",
        }, { status: 400 });
      }

      const members = memberEmailsList(ws, email);
      const conn = await saveGitHubConnection(sr, {
        workspace: ws,
        ownerEmail: email,
        members,
        token,
        authType: "pat",
      });

      return Response.json({
        ok: true,
        connection: publicConnection(conn),
        hint: "Token stored encrypted. Register repos with register_repo.",
      });
    }

    if (action === "list_connections") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("workspace:read", ws)) return forbidden();
      const rows = await sr.entities.GitConnection.filter(
        { workspace_id: ws.id, status: "active" },
        "-created_date",
        20,
      );
      return Response.json({ ok: true, connections: rows.map(publicConnection) });
    }

    if (action === "revoke_connection") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({ error: "only the workspace owner can revoke connections" }, { status: 403 });
      }
      if (!iam("integration:connect", ws)) return forbidden();
      const connection_id = body.connection_id;
      if (!connection_id) return Response.json({ error: "connection_id is required" }, { status: 400 });
      const conn = await loadWorkspaceGitConnection(sr, ws.id, connection_id);
      if (!conn) return Response.json({ error: "connection not found" }, { status: 404 });
      await sr.entities.GitConnection.update(conn.id, { status: "revoked" });
      const repos = await sr.entities.Repository.filter(
        { workspace_id: ws.id, connection_id: conn.id, status: "active" },
        "-created_date",
        100,
      );
      for (const r of repos) {
        await sr.entities.Repository.update(r.id, { status: "removed" });
      }
      return Response.json({ ok: true });
    }

    if (action === "register_repo") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("integration:use", ws)) return forbidden();
      const full_name = normalizeFullName(body.full_name || body.repo);
      if (!full_name) return Response.json({ error: "full_name owner/name is required" }, { status: 400 });

      let connection_id = body.connection_id;
      if (!connection_id) {
        const [active] = await sr.entities.GitConnection.filter(
          { workspace_id: ws.id, status: "active" },
          "-created_date",
          1,
        );
        if (!active) {
          return Response.json({ error: "connect GitHub first (connect_github)" }, { status: 400 });
        }
        connection_id = active.id;
      }

      const conn = await loadWorkspaceGitConnection(sr, ws.id, connection_id);
      if (!conn) return Response.json({ error: "connection not found" }, { status: 404 });

      const { token: pat } = await decryptAndUpgradeGitToken(
        sr.entities.GitConnection,
        conn,
        gitConnectionTokenContext(conn),
      );
      const meta = await githubRepoMeta(pat, full_name);
      const members = memberEmailsList(ws, email);

      // Observe stack facts from the workspace PAT. Failures stay unknown —
      // registration must succeed even when contents cannot be read.
      let observation = null;
      try {
        observation = await observeRepository(pat, meta.full_name, meta);
      } catch {
        observation = null;
      }
      const understanding = observation
        ? {
          observed_at: new Date().toISOString(),
          facts: observation.facts,
          code_context: codeContextFromObservation(observation, meta.full_name),
        }
        : {
          observed_at: new Date().toISOString(),
          facts: [
            { key: "full_name", value: meta.full_name, provenance: "observed", source: "github.repos" },
            { key: "default_branch", value: meta.default_branch, provenance: "observed", source: "github.repos" },
            { key: "language", value: "unknown", provenance: "unknown", source: null },
          ],
          code_context: {
            digest: "repo-observed",
            lines: [
              `- Repository — ${meta.full_name}`,
              `- Default branch — ${meta.default_branch}`,
              `- Language — unknown`,
            ],
            shown: 3,
            truncated: 0,
            node_count: 3,
          },
        };
      const observedPatch = {
        default_branch: meta.default_branch,
        is_private: typeof meta.private === "boolean" ? meta.private : null,
        language: observation?.language || null,
        package_manager: observation?.package_manager || null,
        framework: observation?.framework || null,
        has_tests: observation?.has_tests ?? null,
        understanding,
        ...(body.local_hint ? { local_hint: String(body.local_hint).slice(0, 120) } : {}),
      };

      const [existing] = await sr.entities.Repository.filter(
        { workspace_id: ws.id, full_name: meta.full_name },
        "-created_date",
        1,
      );
      const already = Boolean(existing && existing.status === "active");
      const row = already
        ? await sr.entities.Repository.update(existing.id, {
          connection_id: conn.id,
          ...observedPatch,
        })
        : await sr.entities.Repository.create({
          workspace_id: ws.id,
          connection_id: conn.id,
          full_name: meta.full_name,
          owner_email: email,
          member_emails: members,
          status: "active",
          ...observedPatch,
        });

      /* Connecting a repo now actually connects it. This is the only call site
       * of the hook installer, and it is here — not behind a second button —
       * because a founder's one action should do the whole job.
       *
       * It never throws the registration away: a repo that could not get a hook
       * is still a registered repo, and the honest thing is to register it and
       * say plainly that no events will arrive. `ensureRepoWebhook` fails closed
       * on an absent scope, so a connection made before webhook permission
       * existed reports `reconsent_required` rather than silently appearing able
       * to install. */
      const webhook = await ensureRepoWebhook(sr, {
        workspace: ws,
        connection: conn,
        token: pat,
        repository: row,
        now: new Date(),
      }).catch((e) => ({
        state: "failed",
        installed: false,
        hook_id: null,
        reason: `webhook install could not run: ${e?.message || String(e)}`,
      }));

      // Re-read so the response carries the stamped webhook fields rather than
      // the pre-install snapshot. A failure to re-read is not a reason to lie:
      // fall back to the row we have, whose webhook block then reads "unknown".
      const fresh = await sr.entities.Repository.get(row.id).catch(() => null);
      return Response.json({
        ok: true,
        repository: publicRepository(fresh || row),
        webhook,
        ...(already ? { already_registered: true } : {}),
      });
    }

    /**
     * Ask GitHub whether the hook is still there, and record the answer with
     * the time it was taken. Deliberately explicit rather than folded into a
     * read path: a health page that silently calls GitHub on every render is a
     * health page that reports a rate limit as a missing hook.
     */
    if (action === "check_repo_webhook") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("integration:use", ws)) return forbidden();

      const full_name = normalizeFullName(body.full_name || body.repo);
      if (!full_name) return Response.json({ error: "full_name owner/name is required" }, { status: 400 });
      const [repo] = await sr.entities.Repository.filter(
        { workspace_id: ws.id, full_name, status: "active" },
        "-created_date",
        1,
      );
      if (!repo) return Response.json({ error: "repository not registered" }, { status: 404 });

      const conn = await loadWorkspaceGitConnection(sr, ws.id, repo.connection_id);
      if (!conn) {
        return Response.json({
          ok: true,
          full_name,
          check: {
            checked: false,
            present: "unknown",
            checked_at: null,
            reason: "the GitHub connection this repo was registered under is gone — we cannot ask.",
          },
        });
      }
      const { token: checkPat } = await decryptAndUpgradeGitToken(
        sr.entities.GitConnection,
        conn,
        gitConnectionTokenContext(conn),
      );
      const check = await checkRepoWebhook(sr, {
        connection: conn,
        token: checkPat,
        repository: repo,
        now: new Date(),
      });
      return Response.json({ ok: true, full_name, check });
    }

    /**
     * Re-measure the hooks whose recorded answer has gone stale.
     *
     * The counterpart to `check_repo_webhook`, and the reason presence can now
     * become fresh at all: without a caller, `hook_present_on_github` read
     * `unknown` forever and the newest evidence a repo ever had was the stamp
     * written at install time.
     *
     * Still not on the health read path — that would report a rate limit as a
     * missing hook. This is a separate action so it can be put on a cadence
     * (the tick, a cron, an operator) rather than on a render, and it is bounded
     * in what it may spend so one sweep cannot rate-limit the founder's own
     * missions. `sweepRepoWebhooks` writes `no` only for an absence GitHub
     * corroborated; refused and unreachable leave the last measurement alone.
     *
     * THE SCAN SAYS WHETHER IT SAW EVERYTHING. This read was
     * `Repository.filter(…, 100)` with nothing observing whether a 101st row
     * existed, so `scanTruncated` went unpassed, defaulted to `null`, and
     * `complete` came back `null` on every sweep this action has ever run —
     * honest, and permanently uninformative, which is a bound nobody can see.
     * One extra row is the whole cost of knowing: read the cap plus one, sweep
     * the cap, and tell `sweepRepoWebhooks` which of the two happened. The
     * estate-wide cron in `sweepDueRepoWebhooks` already reads this way; this is
     * the same sentence in the per-workspace caller.
     *
     * The cap stays 100 and is NOT `WEBHOOK_SWEEP_SCAN_CAP` (200). That one
     * bounds a scan across every workspace on the clock; this one bounds one
     * founder's own estate on their own request. Borrowing it would make the two
     * numbers move together for no reason they share.
     */
    if (action === "sweep_repo_webhooks") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("integration:use", ws)) return forbidden();

      const scanCap = 100;
      const scanned = await sr.entities.Repository.filter(
        { workspace_id: ws.id, status: "active" },
        "-created_date",
        scanCap + 1,
      );
      const scanTruncated = scanned.length > scanCap;
      const repos = scanTruncated ? scanned.slice(0, scanCap) : scanned;

      // One decrypt per connection, not per repo — a sweep of twenty repos on
      // one connection must not become twenty decrypts.
      const credentials = new Map();
      const sweep = await sweepRepoWebhooks(sr, {
        repositories: repos,
        budget: Number(body.budget) > 0 ? Math.min(25, Number(body.budget)) : undefined,
        now: new Date(),
        scanTruncated,
        async resolveConnection(repo) {
          const key = String(repo?.connection_id || "");
          if (credentials.has(key)) return credentials.get(key);
          let resolved = null;
          try {
            const conn = await loadWorkspaceGitConnection(sr, ws.id, repo.connection_id);
            if (conn) {
              const { token } = await decryptAndUpgradeGitToken(
                sr.entities.GitConnection,
                conn,
                gitConnectionTokenContext(conn),
              );
              resolved = { connection: conn, token };
            }
          } catch {
            resolved = null;
          }
          credentials.set(key, resolved);
          return resolved;
        },
      });
      return Response.json({ ok: true, sweep });
    }

    if (action === "list_repos") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("workspace:read", ws)) return forbidden();
      const rows = await sr.entities.Repository.filter(
        { workspace_id: ws.id, status: "active" },
        "-created_date",
        100,
      );
      return Response.json({ ok: true, repositories: rows.map(publicRepository) });
    }

    if (action === "list_github_repos") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("integration:use", ws)) return forbidden();
      const [active] = await sr.entities.GitConnection.filter(
        { workspace_id: ws.id, status: "active" },
        "-created_date",
        1,
      );
      if (!active) {
        return Response.json({ error: "connect GitHub first", repos: [] }, { status: 400 });
      }
      const conn = await loadWorkspaceGitConnection(sr, ws.id, active.id);
      if (!conn) return Response.json({ error: "connection not found" }, { status: 404 });
      const { token: pat } = await decryptAndUpgradeGitToken(
        sr.entities.GitConnection,
        conn,
        gitConnectionTokenContext(conn),
      );
      const repos = await githubListUserRepos(pat, {
        perPage: 50,
        maxPages: Number(body.max_pages) > 0 ? Number(body.max_pages) : 2,
      });
      const registered = await sr.entities.Repository.filter(
        { workspace_id: ws.id, status: "active" },
        "-created_date",
        100,
      );
      const registeredSet = new Set(
        (registered || []).map((r) => String(r.full_name || "").toLowerCase()),
      );
      return Response.json({
        ok: true,
        repos: repos.map((r) => ({
          ...r,
          registered: registeredSet.has(r.full_name),
        })),
        github_login: conn.github_login || null,
      });
    }

    if (action === "remove_repo") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({ error: "only the workspace owner can remove repos" }, { status: 403 });
      }
      if (!iam("integration:connect", ws)) return forbidden();
      const repository_id = body.repository_id;
      if (!repository_id) return Response.json({ error: "repository_id is required" }, { status: 400 });
      const row = await sr.entities.Repository.get(repository_id).catch(() => null);
      if (!row || row.workspace_id !== ws.id) {
        return Response.json({ error: "repository not found" }, { status: 404 });
      }
      await sr.entities.Repository.update(row.id, { status: "removed" });
      return Response.json({ ok: true });
    }

    if (action === "resolve_repo") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("workspace:read", ws)) return forbidden();
      const full_name = normalizeFullName(body.full_name || body.repo);
      if (!full_name) return Response.json({ error: "full_name owner/name is required" }, { status: 400 });
      const [row] = await sr.entities.Repository.filter(
        { workspace_id: ws.id, full_name, status: "active" },
        "-created_date",
        1,
      );
      return Response.json({
        ok: true,
        registered: Boolean(row),
        repository: row ? publicRepository(row) : null,
      });
    }

    if (action === "route_mission") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("integration:use", ws)) return forbidden();
      const goal = String(body.goal || "").trim();
      if (!goal) return Response.json({ error: "goal is required" }, { status: 400 });
      const route = await buildMissionRoute(sr, {
        goal,
        workspace_id: ws.id,
        repo: body.repo,
        path: body.path,
        executor: body.executor,
        repository_id: body.repository_id,
        fleet: body.fleet,
        max_streams: body.max_streams,
      });
      if (!route.ok) {
        return Response.json({ error: route.error || "route rejected" }, { status: 403 });
      }
      return Response.json({ ok: true, route });
    }

    if (action === "connect_gmail") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({ error: "only the workspace owner can connect Gmail" }, { status: 403 });
      }
      if (!iam("integration:connect", ws)) return forbidden();
      const refreshToken = String(body.refresh_token || body.token || "").trim();
      if (!refreshToken) {
        return Response.json({ error: "Gmail OAuth refresh token is required" }, { status: 400 });
      }

      const members = memberEmailsList(ws, email);
      const conn = await saveGmailConnection(sr, {
        workspace: ws,
        ownerEmail: email,
        members,
        refreshToken,
      });

      return Response.json({
        ok: true,
        connection: publicMailConnection(conn),
        hint: "Gmail connected. Email Agent will read this inbox on founder instruct.",
      });
    }

    if (action === "list_mail_connections") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("workspace:read", ws)) return forbidden();
      const rows = await sr.entities.MailConnection.filter(
        { workspace_id: ws.id, status: "active" },
        "-created_date",
        10,
      );
      return Response.json({ ok: true, connections: rows.map(publicMailConnection) });
    }

    if (action === "revoke_mail_connection") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({ error: "only the workspace owner can revoke mail connections" }, { status: 403 });
      }
      if (!iam("integration:connect", ws)) return forbidden();
      const connection_id = body.connection_id;
      if (!connection_id) return Response.json({ error: "connection_id is required" }, { status: 400 });
      const conn = await sr.entities.MailConnection.get(connection_id).catch(() => null);
      if (!conn || conn.workspace_id !== ws.id || conn.status !== "active") {
        return Response.json({ error: "connection not found" }, { status: 404 });
      }
      await sr.entities.MailConnection.update(conn.id, { status: "revoked" });
      return Response.json({ ok: true });
    }

    if (action === "list_inbox") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("integration:use", ws)) return forbidden();
      const rows = await sr.entities.MailConnection.filter(
        { workspace_id: ws.id, status: "active" },
        "-created_date",
        1,
      );
      const mail = rows[0];
      if (!mail) {
        return Response.json({ error: "Gmail not connected for this workspace" }, { status: 404 });
      }
      const { token: refresh } = await decryptAndUpgradeGitToken(
        sr.entities.MailConnection,
        mail,
        mailConnectionTokenContext(mail),
      );
      const access = await gmailAccessTokenFromRefresh(refresh);
      const q = String(body.query || "").trim() || buildEmailQueryFromInstruction(body.instruction || "");
      const inbox = await gmailListMessages(access, {
        q,
        maxResults: Math.min(20, Number(body.max_results) || 10),
      });
      return Response.json({
        ok: true,
        gmail_address: mail.gmail_address,
        query: inbox.query,
        messages: inbox.messages,
      });
    }

    if (action === "list_cases") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("case:read", ws)) return forbidden();
      if (!sr.entities.CustomerCase?.filter) {
        return Response.json({ ok: true, department: buildCustomerOpsDepartment([], []) });
      }
      const cases = await sr.entities.CustomerCase.filter({ workspace_id: ws.id }, "-last_message_at", 60);
      const messages = await sr.entities.CaseMessage.filter({ workspace_id: ws.id }, "-created_date", 200).catch(() => []);
      return Response.json({ ok: true, department: buildCustomerOpsDepartment(cases, messages) });
    }

    if (action === "ingest_case_message") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("case:reply", ws)) return forbidden();
      if (!sr.entities.CustomerCase?.create) {
        return Response.json({ error: "CustomerCase entity not deployed" }, { status: 503 });
      }
      const customerEmail = normEmail(body.customer_email);
      if (!customerEmail) return Response.json({ error: "customer_email is required" }, { status: 400 });
      const bodyText = String(body.body || "").trim();
      if (!bodyText) return Response.json({ error: "message body is required" }, { status: 400 });

      const result = await ingestCaseMessage(sr, {
        workspace: ws,
        ownerEmail: email,
        members: memberEmailsList(ws, email),
        customerEmail,
        customerName: body.customer_name,
        customerCompany: body.customer_company,
        channel: body.channel || "email",
        subject: body.subject,
        body: bodyText,
        authorName: body.author_name,
        authorEmail: body.author_email || customerEmail,
        kind: body.kind || "inbound",
        existingCaseId: body.case_id || null,
        externalId: body.external_id || null,
      });
      return Response.json({
        ok: true,
        case: result.case,
        message: result.message,
        analysis: result.analysis,
        escalated: result.escalated,
        skipped: Boolean(result.skipped),
      });
    }

    if (action === "sync_gmail_cases") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("case:reply", ws)) return forbidden();
      if (!sr.entities.CustomerCase?.create) {
        return Response.json({ error: "CustomerCase entity not deployed" }, { status: 503 });
      }
      const rows = await sr.entities.MailConnection.filter(
        { workspace_id: ws.id, status: "active" },
        "-created_date",
        1,
      );
      const mail = rows[0];
      if (!mail) {
        return Response.json({ error: "Gmail not connected for this workspace" }, { status: 404 });
      }
      const { token: refresh } = await decryptAndUpgradeGitToken(
        sr.entities.MailConnection,
        mail,
        mailConnectionTokenContext(mail),
      );
      const access = await gmailAccessTokenFromRefresh(refresh);
      const q = String(body.query || "").trim() || "newer_than:14d";
      /* EVERY page, not the first twenty.
       *
       * This used to be one `messages.list` call sliced to 20, with
       * `nextPageToken` dropped on the floor — and because the next sync re-ran
       * the same `newer_than:14d` query, message 21 was never fetched by this
       * sync or by any sync after it. The drain follows the token to the end and
       * reports `truncated` when the bound (not the page size) stopped it. */
      const inbox = await gmailListAllMessages(access, {
        q,
        maxPages: MAILBOX_PAGE_CAP,
        maxMessages: Math.max(1, Number(body.max_results) || MAILBOX_MESSAGE_CAP),
      });
      const sync = await syncChannelMessagesToCases(sr, {
        workspace: ws,
        ownerEmail: email,
        members: memberEmailsList(ws, email),
        messages: inbox.messages,
        channel: "email",
      });
      const cases = await sr.entities.CustomerCase.filter({ workspace_id: ws.id }, "-last_message_at", 60);
      const messages = await sr.entities.CaseMessage.filter({ workspace_id: ws.id }, "-created_date", 200).catch(() => []);
      return Response.json({
        ok: true,
        gmail_address: mail.gmail_address,
        query: inbox.query,
        fetched: inbox.messages.length,
        pages: inbox.pages,
        truncated: Boolean(inbox.truncated),
        next_page_token: inbox.truncated ? inbox.next_page_token : null,
        ...sync,
        department: buildCustomerOpsDepartment(cases, messages),
      });
    }

    if (action === "spawn_case_mission") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("case:spawn_mission", ws)) return forbidden();
      const caseId = body.case_id;
      if (!caseId) return Response.json({ error: "case_id is required" }, { status: 400 });
      const customerCase = await sr.entities.CustomerCase.get(caseId).catch(() => null);
      if (!customerCase || customerCase.workspace_id !== ws.id) {
        return Response.json({ error: "case not found" }, { status: 404 });
      }
      const reserved = await reserveMissionRun(sr, ws);
      if (!reserved.ok) {
        return Response.json({
          error: reserved.gate?.reason || reserved.error || "Free plan limit reached",
          usage: reserved.gate?.usage,
          upgrade: true,
        }, { status: reserved.status || 402 });
      }
      const identity = await runtimeIdentity();
      let result;
      try {
        result = await spawnEngineeringMissionFromCase(sr, {
          workspace: reserved.workspace || ws,
          ownerEmail: email,
          members: memberEmailsList(ws, email),
          customerCase,
          appendStepFn: appendStep,
          identity,
        });
      } catch (e) {
        await releaseMissionRun(sr, reserved.workspace || ws).catch(() => {});
        return Response.json({ error: e?.message || String(e) }, { status: 400 });
      }
      if (result.already_linked) {
        await releaseMissionRun(sr, reserved.workspace || ws).catch(() => {});
      }
      /* Exhausted attempts escalate to a person — no mission row, and not
       * "already linked". Lying here would hide that engineering gave up. */
      if (result.attempts_exhausted) {
        await releaseMissionRun(sr, reserved.workspace || ws).catch(() => {});
        return Response.json({
          ok: true,
          mission: null,
          case_id: result.case.id,
          linked_mission_ids: result.case.linked_mission_ids || [],
          already_linked: false,
          attempts_exhausted: true,
          failed_attempts: result.failed_attempts || null,
          reason: result.reason || null,
        });
      }
      /* The Objective branch of the ONE dedupe key: the Customer Operations
       * Super Agent already owns this case, so no mission was created and there
       * is none to report. Saying so is the point — the alternative is the
       * second dispatcher, and two real Claude Code sessions on one bug. */
      if (!result.mission) {
        return Response.json({
          ok: true,
          mission: null,
          case_id: result.case.id,
          linked_mission_ids: result.case.linked_mission_ids || [],
          already_linked: true,
          dispatched_via: result.dispatched_via || "objective",
          objective_id: result.objective_id || null,
          objective_status: result.objective_status || null,
          reason: result.reason || null,
        });
      }
      return Response.json({
        ok: true,
        mission: {
          id: result.mission.id,
          goal: result.mission.goal,
          status: result.mission.status,
          kind: result.mission.kind || null,
          source: result.mission.source || null,
          executor: result.mission.executor || null,
        },
        case_id: result.case.id,
        linked_mission_ids: result.case.linked_mission_ids,
        already_linked: result.already_linked,
        dispatched_via: result.dispatched_via || null,
      });
    }

    /**
     * APPROVE — a person reading one specific body and saying yes to it.
     *
     * This mints nothing that can be reused. The token commits to a SHA-256 of
     * the exact text the user approved, so editing the reply afterwards voids it (see
     * `shared/case-reply.js`). It also does not send: approving and sending are
     * two round trips on purpose, because a single call that did both would make
     * the caller the approver and put us back where §21 says never to be.
     *
     * A machine principal cannot reach here at all — `MACHINE_ALLOWED_ACTIONS`
     * is an allowlist of three actions and this is not one of them, so the
     * refusal happens before dispatch and requires nothing of this handler.
     */
    if (action === "approve_case_reply") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("case:reply", ws)) return forbidden();
      const caseId = body.case_id;
      if (!caseId) return Response.json({ error: "case_id is required" }, { status: 400 });
      const customerCase = await sr.entities.CustomerCase?.get(caseId).catch(() => null);
      if (!customerCase || customerCase.workspace_id !== ws.id) {
        return Response.json({ error: "case not found" }, { status: 404 });
      }
      const replyBody = normalizeReplyBody(body.body);
      if (!replyBody) return Response.json({ error: "reply body is required" }, { status: 400 });

      const approved = await signReplyApproval({
        workspaceId: ws.id,
        caseId: customerCase.id,
        body: replyBody,
        approvedBy: email,
      });
      return Response.json({
        ok: true,
        approval: approved.token,
        // Echoed so a client can prove to itself that the text it is holding is
        // the text that was approved, without re-deriving the rule.
        body_sha256: approved.payload.bh,
        approved_by: approved.payload.by,
        expires_in_sec: APPROVAL_TTL_SEC,
        sent: false,
        hint: "Approved this exact text. Editing it voids the approval.",
      });
    }

    /**
     * SEND — and record that it sent.
     *
     * Everything that could make this wrong is checked before the transport is
     * touched: the approval must be for this workspace, this case, this person,
     * and byte-for-byte this body; the connection must actually hold the send
     * scope; and a retry of an already-sent approval returns the original row
     * rather than writing a second one or mailing a second copy.
     */
    if (action === "send_case_reply") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("case:reply", ws)) return forbidden();
      if (!sr.entities.CaseMessage?.create) {
        return Response.json({ error: "CaseMessage entity not deployed" }, { status: 503 });
      }
      const caseId = body.case_id;
      if (!caseId) return Response.json({ error: "case_id is required" }, { status: 400 });
      const approval = String(body.approval || "").trim();
      if (!approval) {
        return Response.json({
          error: "a reply cannot be sent without an approval",
          hint: "Call approve_case_reply with the exact text first.",
        }, { status: 400 });
      }
      const customerCase = await sr.entities.CustomerCase.get(caseId).catch(() => null);
      if (!customerCase || customerCase.workspace_id !== ws.id) {
        return Response.json({ error: "case not found" }, { status: 404 });
      }

      const mailRows = await sr.entities.MailConnection.filter(
        { workspace_id: ws.id, provider: "gmail", status: "active" },
        "-created_date",
        1,
      );
      const mail = mailRows[0];
      if (!mail) {
        return Response.json({ error: "Gmail not connected for this workspace" }, { status: 404 });
      }
      /* Said BEFORE a token is minted or a row is written: a readonly
       * connection is not a failed send, it is a connection that may not send,
       * and the two must never look alike on the case. */
      if (sendCapabilityOf(mail) !== "granted") {
        return Response.json({
          error: sendCapabilityReason(mail),
          send_capability: sendCapabilityOf(mail),
          reconsent_required: true,
          sent: false,
        }, { status: 409 });
      }

      const { token: refresh } = await decryptAndUpgradeGitToken(
        sr.entities.MailConnection,
        mail,
        mailConnectionTokenContext(mail),
      );
      const access = await gmailAccessTokenFromRefresh(refresh);

      let result;
      try {
        result = await sendApprovedCaseReply(sr, {
          workspace: ws,
          customerCase,
          connection: mail,
          accessToken: access,
          body: body.body,
          approval,
          senderEmail: email,
          ownerEmail: email,
          members: memberEmailsList(ws, email),
        });
      } catch (e) {
        // A refused approval — wrong body, wrong person, expired, wrong type.
        // Nothing was sent and nothing was written.
        return Response.json({ error: e?.message || String(e), sent: false }, { status: 403 });
      }

      if (!result.ok) {
        return Response.json({
          error: result.error,
          sent: false,
          in_doubt: Boolean(result.in_doubt),
          send_failed: Boolean(result.send_failed),
          // The durable trace. A failed send is on the case, not only in a toast.
          message: result.message || null,
          hint: result.send_failed
            ? "This attempt is recorded on the case as failed — the customer has not been answered."
            : undefined,
        }, { status: result.send_failed ? 502 : 409 });
      }

      const cases = await sr.entities.CustomerCase.filter({ workspace_id: ws.id }, "-last_message_at", 60);
      const messages = await sr.entities.CaseMessage.filter({ workspace_id: ws.id }, "-created_date", 200).catch(() => []);
      return Response.json({
        ok: true,
        sent: true,
        already_sent: Boolean(result.already_sent),
        message: result.message,
        gmail_message_id: result.gmail_message_id || null,
        department: buildCustomerOpsDepartment(cases, messages),
        hint: result.already_sent
          ? "Already sent — this approval was not mailed again."
          : "Reply sent. The case records that it left this system.",
      });
    }

    /**
     * The only door out of an open case — and a PERSON has to walk through it.
     *
     * Nothing could close a case before this existed. The single writer of a
     * closed status was the duplicate merge, so `stats.resolved` and the
     * "Resolved" tile were structurally pinned at zero: a customer whose problem
     * was fixed and answered stayed open forever, and the department's own
     * numbers said it had never resolved anything.
     *
     * It does NOT send the reply, and that stayed true when sending was built.
     * `send_case_reply` is a separate action a person invokes with an approval
     * of one specific body; closing is the founder asserting the customer was
     * answered, whether the user answered from here or from their own mailbox. Closing
     * has never been and must not become a way to send — approving a CASE is
     * not approving a TEXT. The closer's address is recorded on the row, so no
     * machine can ever be the author of a resolution.
     */
    if (action === "close_case") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("case:reply", ws)) return forbidden();
      if (!sr.entities.CustomerCase?.update) {
        return Response.json({ error: "CustomerCase entity not deployed" }, { status: 503 });
      }
      const caseId = body.case_id;
      if (!caseId) return Response.json({ error: "case_id is required" }, { status: 400 });
      const customerCase = await sr.entities.CustomerCase.get(caseId).catch(() => null);
      // Fail closed on tenancy: a forged case_id must never reach another
      // workspace's row, and "not found" is what a foreign case looks like.
      if (!customerCase || customerCase.workspace_id !== ws.id) {
        return Response.json({ error: "case not found" }, { status: 404 });
      }
      const closed = await closeCase(sr, {
        workspace: ws,
        customerCase,
        closedBy: email,
        ownerEmail: email,
        members: memberEmailsList(ws, email),
        note: body.note || "",
        status: body.status === "closed" ? "closed" : "resolved",
      });
      if (!closed.ok) return Response.json({ error: closed.error }, { status: 400 });
      const cases = await sr.entities.CustomerCase.filter({ workspace_id: ws.id }, "-last_message_at", 60);
      const messages = await sr.entities.CaseMessage.filter({ workspace_id: ws.id }, "-created_date", 200).catch(() => []);
      return Response.json({
        ok: true,
        case: closed.case,
        closed_by: closed.case.closed_by,
        sent: false,
        hint: "The case is resolved because you say you answered the customer. "
          + "Closing emails nothing — a reply is sent only by approving its exact text.",
        department: buildCustomerOpsDepartment(cases, messages),
      });
    }

    if (action === "connection_health") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("workspace:read", ws)) return forbidden();
      const health = await buildConnectionHealth(sr, ws);
      const isOwner = normEmail(ws.owner_email) === email;
      if (!isOwner) {
        health.checks = health.checks.filter((c) => !c.operator_only);
        delete health.operator;
      }
      return Response.json({ ok: true, ...health });
    }

    // Engineering observability — not for founder Brief. Owner/admin only.
    if (action === "ops_snapshot") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      const isOwner = normEmail(ws.owner_email) === email;
      if (!isOwner && user.role !== "admin") {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      if (!iam("audit:read", ws)) return forbidden();
      const [missions, environments, verdicts, approvals] = await Promise.all([
        sr.entities.Mission.filter({ workspace_id: ws.id }, "-created_date", 200),
        sr.entities.Environment?.filter
          ? sr.entities.Environment.filter({ workspace_id: ws.id }, "-last_seen_at", 50).catch(() => [])
          : Promise.resolve([]),
        sr.entities.Verdict.filter({ owner_email: ws.owner_email }, "-created_date", 200).catch(() => []),
        sr.entities.Approval.filter({ owner_email: ws.owner_email }, "-created_date", 200).catch(() => []),
      ]);
      const missionIds = new Set(missions.map((m) => m.id));
      const snap = buildOpsSnapshot({
        missions,
        environments,
        verdicts: (verdicts || []).filter((v) => missionIds.has(v.mission_id)),
        approvals: (approvals || []).filter((a) => missionIds.has(a.mission_id)),
      });
      return Response.json({ ok: true, ops: snap });
    }

    return Response.json({ error: "unknown action" }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
