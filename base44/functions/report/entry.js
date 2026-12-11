/**
 * CLI report ingest — local overnight runs (morning/stwin) → cloud Mission Control.
 *
 * Auth: Bearer `stwin_…` CLI token (preferred) OR Base44 session.
 * Writes are owner/token-bound — teammates can read via RLS, not forge evidence.
 */
import { createClientFromRequest } from "npm:@base44/sdk";
import { ensureIdentityRegistered } from "./shared/identity.js";
import { appendStep } from "./shared/steps.js";
import { reserveMissionRun, releaseMissionRun, usageForWorkspace } from "./shared/billing.js";
import {
  isWorkspaceMember,
  can,
  sessionPrincipal,
  serviceAccountPrincipal,
} from "./shared/access.js";
import { hashCliToken, CLI_TOKEN_PREFIX } from "./shared/cli-token.js";
import { buildMissionRoute, missionFieldsFromRoute } from "./shared/mission-router.js";
import { enqueueMachineMission } from "./shared/enqueue-machine-mission.js";
import { assertExecutorHireable } from "./shared/hire-agent.js";
import { flushDeferredCliFirstWork } from "./shared/deferred-cli-first-work.js";
import { validateSessionLearnings } from "./shared/session-learnings.js";
import { resolveMachineToolStatus } from "./shared/machine-tools.js";
import {
  doneWhenGate,
  doneWhenCheckDescription,
  doneWhenForWorker,
} from "./shared/done-when-vocabulary.js";
import { createControlStore, SOFT_CAS_SETTLE_MS } from "./shared/control-store.js";
import {
  isClaimableByMachine,
  claimTokenMatchesStored,
  digestClaimToken,
  isMachineQueueMission,
  leaseIsActive,
  mintClaimToken,
  doneWhenFromContract,
  repoMatchesMission,
  machineMissionUiState,
  expectedLeasePreimage,
  leasePreimageMatches,
  MACHINE_CLAIM_TTL_MS,
  MACHINE_QUEUE_KIND,
} from "./shared/machine-claim.js";
import {
  upsertEnvironmentFromWorker,
  environmentClaimAllowed,
  executorClaimAllowed,
  WORKSPACE_DEFAULT_CLI_EXECUTOR,
  resolveMachineExecutor,
  verdictExecutorIsIndependent,
} from "./shared/execution-environment.js";
import {
  readCloseHead,
  completedCloseBindingError,
  ledgerBindingResult,
  stripClientBinding,
} from "./shared/ledger-binding.js";

function normEmail(email) {
  return String(email || "").trim().toLowerCase();
}

const STEP_KINDS = new Set([
  "think", "plan", "read", "edit", "test", "command", "verify", "approval", "note", "refuse",
]);

/**
 * G-4 — the boundary refusal.
 *
 * `body.done_when` is a string an authenticated caller chose. It used to be
 * copied into a Contract check description, handed back on claim, and spawned
 * through a shell on the founder's laptop. `morning/lib/done-when.js` closed the
 * last hop; this closes the first, so the string is never stored, never shown,
 * never delivered, and no Mission or Contract exists to carry it.
 *
 * Called before `reserveMissionRun`, so a refusal costs the workspace nothing —
 * there is no plan slot to give back and no row to sweep.
 *
 * @returns {{verifier: string|null} | {error: Response}}
 */
// `doneWhenGate` now lives beside the vocabulary it enforces — `workspace` is a
// second boundary that takes done_when off the wire, and two hand-written 400
// bodies drift. Imported above.

const CLOSE_STATUSES = new Set(["completed", "refused", "failed"]);
const TERMINAL = new Set(["completed", "refused", "failed"]);

const DEFAULT_CHECK = {
  id: "local-done",
  description: "Local runtime reported a verified outcome",
  kind: "artifact_exists",
  spec: { name: "local_verdict" },
};

function memberEmails(workspace, userEmail) {
  const members = new Set(workspace.member_emails || []);
  members.add(userEmail);
  if (workspace.owner_email) members.add(workspace.owner_email);
  return [...members];
}

/** Writes (step/close): mission owner, or the workspace CLI token for that workspace. */
function canWriteCliMission(mission, auth) {
  if (!mission || mission.source !== "cli") return false;
  if (auth.role === "admin") return true;
  if (auth.mode === "cli_token") {
    return Boolean(auth.workspace?.id && mission.workspace_id === auth.workspace.id);
  }
  return normEmail(mission.owner_email) === normEmail(auth.email);
}

/**
 * Machine-queue missions require the active claim token on step/close so a
 * second linked machine cannot forge evidence while another holds the lease.
 * Stored lease_holder is a digest; body.claim_token is the raw secret.
 */
async function requireClaimTokenForQueue(mission, body, auth) {
  if (!isMachineQueueMission(mission)) return null;
  if (auth.mode !== "cli_token") {
    return Response.json({
      error: "machine_queue missions must be written by the linked CLI token",
    }, { status: 403 });
  }
  const token = String(body.claim_token || "").slice(0, 120);
  if (!token || !(await claimTokenMatchesStored(mission.lease_holder, token))) {
    return Response.json({
      error: "claim_token required — this mission is leased to another machine",
    }, { status: 403 });
  }
  if (!leaseIsActive(mission) && !TERMINAL.has(mission.status)) {
    return Response.json({
      error: "claim lease expired — reclaim before writing",
    }, { status: 409 });
  }
  return null;
}

/**
 * IAM principal for this request (docs/ENTERPRISE-IAM-MODEL.md §2).
 *
 * A verified `stwin_…` token is a **service account**, not the owner: it never
 * inherits Owner rights, and the human-only rows of §3 (invite, role change,
 * billing) are `N` for it — no scope can lift an `N`. A browser session is a
 * human whose role is derived from the live Workspace row.
 */
function iamPrincipal(auth, workspace) {
  if (auth.mode === "cli_token") return serviceAccountPrincipal(workspace);
  return sessionPrincipal({ email: auth.email }, workspace);
}

/** Platform Base44 admin stays outside the tenant matrix (§2 note). */
function iamAllows(auth, permission, workspace, context = {}) {
  if (auth.role === "admin") return true;
  return can(iamPrincipal(auth, workspace), permission, { workspace, ...context });
}

/**
 * IAM gate for a CLI mission write. The workspace row is loaded live so a role
 * change or a removal that bumped acl_epoch is enforced on this very call.
 * `claim_verified` is true because the caller already proved either the lease
 * claim token (machine_queue) or the workspace-bound CLI token.
 */
async function iamGateForCliWrite(sr, mission, auth, permission) {
  if (auth.role === "admin") return true;
  const workspace = auth.workspace?.id === mission.workspace_id
    ? auth.workspace
    : (mission.workspace_id
      ? await sr.entities.Workspace.get(mission.workspace_id).catch(() => null)
      : null);
  // Unscoped legacy CLI missions have no tenant to resolve a role against —
  // canWriteCliMission above stays their only gate.
  if (!workspace) return !mission.workspace_id;
  return iamAllows(auth, permission, workspace, { resource: mission, claim_verified: true });
}

/**
 * The employee this mission was given to, as the runtime needs to know them.
 *
 * Hiring created an Agent row carrying `role_title`, `department_id`,
 * `autonomy_level` and a `code_context` written at hire time. None of it ever
 * reached the machine: the claim handed back `agent_id` and nothing else, and
 * the worker stores that id without reading it — `morning/lib/watch.js` persists
 * it into local bookkeeping only. Grep `stwin/src` and `morning/lib` for
 * `role_title` or `autonomy_level` and there are no hits, so an employee's role,
 * department and standing context could not influence a single execution.
 *
 * That is what made "hire an AI employee" a record rather than a capability: an
 * unhired workspace could do everything a hired one could, minus a default repo.
 * This carries the identity to the point of work. It is additive — every
 * existing field of the claim response is untouched — so a worker that ignores
 * it behaves exactly as before.
 */
async function employeeForClaim(sr, agentId) {
  if (!agentId) return null;
  const agent = await sr.entities.Agent.get(agentId).catch(() => null);
  if (!agent) return null;
  return {
    id: agent.id,
    display_name: agent.display_name || null,
    role_title: agent.role_title || null,
    department_id: agent.department_id || null,
    autonomy_level: agent.autonomy_level || null,
    // Written by `buildHireCodeContext` at hire time and, until now, read only
    // by the UI. It is the one thing hiring learned about the repository.
    code_context: agent.code_context || null,
  };
}

async function validateAgentInWorkspace(sr, workspaceId, agentId) {
  if (!agentId) return { ok: true, agentId: null };
  const agent = await sr.entities.Agent.get(agentId).catch(() => null);
  if (!agent || agent.workspace_id !== workspaceId) {
    return { ok: false, error: "agent not found in this workspace" };
  }
  return { ok: true, agentId: agent.id };
}

function resolveCloseStatus(body) {
  if (body.status !== undefined && body.status !== null && body.status !== "") {
    const s = String(body.status);
    if (!CLOSE_STATUSES.has(s)) return { error: `status must be one of: ${[...CLOSE_STATUSES].join(", ")}` };
    return { status: s, passed: s === "completed" };
  }
  if (body.refused) return { status: "refused", passed: false };
  const passed = Boolean(body.passed);
  return { status: passed ? "completed" : "failed", passed };
}

async function resolveAuth(req, sr) {
  const base44 = createClientFromRequest(req);
  const header = req.headers.get("authorization") || "";
  const bearer = header.match(/^Bearer\s+(\S+)/i)?.[1];

  // Prefer Bearer so `morning` is never overridden by a leftover browser cookie.
  // Token is header-only — never accepted from the JSON body (access-log leakage).
  if (bearer && String(bearer).startsWith(CLI_TOKEN_PREFIX)) {
    const digest = await hashCliToken(bearer);
    const [ws] = await sr.entities.Workspace.filter({ cli_token_hash: digest }, "-created_date", 1);
    if (!ws) return { mode: "none" };
    return { mode: "cli_token", email: ws.owner_email, workspace: ws, base44 };
  }

  const user = await base44.auth.me().catch(() => null);
  if (user?.email) {
    return { mode: "session", email: user.email, role: user.role, base44 };
  }
  return { mode: "none" };
}

Deno.serve(async (req) => {
  try {
    const base44Probe = createClientFromRequest(req);
    const sr = base44Probe.asServiceRole;
    // Control-plane writes on the claim hot path go through ControlStore so the
    // soft-CAS contract lives in one place (and swaps with the adapter).
    const controlStore = createControlStore(sr, { settleMs: SOFT_CAS_SETTLE_MS });
    const body = await req.json().catch(() => ({}));
    const action = body.action || "start";

    const auth = await resolveAuth(req, sr);
    if (auth.mode === "none") {
      return Response.json({ error: "Unauthorized — sign in or pass a CLI token (morning link)" }, { status: 401 });
    }

    if (action === "status") {
      let workspace = auth.workspace ?? null;
      const workspace_id = body.workspace_id || workspace?.id;
      if (!workspace && workspace_id) {
        workspace = await sr.entities.Workspace.get(workspace_id).catch(() => null);
      }
      if (!workspace || !isWorkspaceMember(workspace, auth.email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iamAllows(auth, "workspace:read", workspace)) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      const usage = usageForWorkspace(workspace);
      return Response.json({
        ok: true,
        plan: usage.plan,
        usage,
        workspace_id: workspace.id,
        linked: auth.mode === "cli_token",
      });
    }

    const identity = await ensureIdentityRegistered(sr);

    async function resolveWorkspaceForWrite() {
      let workspace = auth.workspace ?? null;
      const workspace_id = body.workspace_id || workspace?.id;
      if (!workspace && workspace_id) {
        workspace = await sr.entities.Workspace.get(workspace_id).catch(() => null);
      }
      if (!workspace || !isWorkspaceMember(workspace, auth.email)) {
        return { error: Response.json({ error: "workspace not found" }, { status: 404 }) };
      }
      if (
        auth.mode === "session"
        && normEmail(workspace.owner_email) !== normEmail(auth.email)
        && auth.role !== "admin"
      ) {
        return {
          error: Response.json({ error: "only the workspace owner can start CLI missions" }, { status: 403 }),
        };
      }
      // IAM §3 "Enqueue / start machine mission".
      if (!iamAllows(auth, "mission:enqueue", workspace)) {
        return { error: Response.json({ error: "forbidden" }, { status: 403 }) };
      }
      return { workspace };
    }

    /**
     * Enqueue for a linked machine — does NOT mean work has started.
     * morning watch claims + runs; founder must not type `morning run`.
     */
    if (action === "enqueue") {
      const goal = String(body.goal || "").trim();
      if (!goal) return Response.json({ error: "goal is required" }, { status: 400 });
      // Before the workspace lookup, the billing reservation and every write:
      // a done_when this workspace's machines cannot run is refused here, and
      // the queue never learns the string existed.
      const doneWhenEnq = doneWhenGate(body.done_when);
      if (doneWhenEnq.error) return doneWhenEnq.error;
      const resolved = await resolveWorkspaceForWrite();
      if (resolved.error) return resolved.error;
      const { workspace } = resolved;

      const reserved = await reserveMissionRun(sr, workspace);
      if (!reserved.ok) {
        return Response.json({
          error: reserved.gate?.reason || "Free plan limit reached",
          usage: reserved.gate?.usage,
          upgrade: true,
        }, { status: 402 });
      }

      const members = memberEmails(workspace, auth.email);
      const agentCheck = await validateAgentInWorkspace(sr, workspace.id, body.agent_id || null);
      if (!agentCheck.ok) {
        await releaseMissionRun(sr, reserved.workspace || workspace).catch(() => {});
        return Response.json({ error: agentCheck.error }, { status: 404 });
      }
      const reportExecutor = resolveMachineExecutor({
        bodyExecutor: body.executor || null,
        workspaceDefault: WORKSPACE_DEFAULT_CLI_EXECUTOR,
      });
      const reportHireable = assertExecutorHireable(reportExecutor);
      if (!reportHireable.ok) {
        await releaseMissionRun(sr, reserved.workspace || workspace).catch(() => {});
        return Response.json({
          error: reportHireable.error,
          blocked: reportHireable.blocked,
        }, { status: 400 });
      }
      const enqueued = await enqueueMachineMission(sr, {
        workspace: reserved.workspace || workspace,
        ownerEmail: auth.email,
        members,
        goal,
        title: body.title,
        agentId: agentCheck.agentId,
        environmentId: body.environment_id || null,
        repo: body.repo || null,
        path: body.path || null,
        // The verifier name the gate resolved to — not the caller's spelling.
        doneWhen: doneWhenEnq.verifier,
        // Belt and braces: the gate above already refused, so "refuse" here can
        // only fire if the two ever disagree, and then it fires before any write.
        doneWhenPolicy: "refuse",
        executor: reportExecutor,
        appendStep,
        identity,
      });
      if (!enqueued.ok) {
        await releaseMissionRun(sr, reserved.workspace || workspace).catch(() => {});
        return Response.json({
          error: enqueued.error,
          route: enqueued.route,
          ...(enqueued.accepted ? { accepted: enqueued.accepted } : {}),
          ...(enqueued.blocked ? { blocked: enqueued.blocked } : {}),
        }, { status: enqueued.status || 400 });
      }
      const usage = usageForWorkspace(reserved.workspace || workspace);
      return Response.json({
        ok: true,
        queued: true,
        mission_id: enqueued.mission_id,
        contract_id: enqueued.contract_id,
        workspace_id: workspace.id,
        route: enqueued.route,
        ui: enqueued.ui,
        plan: usage.plan,
        usage,
      });
    }

    /** List claimable machine_queue missions for this workspace token. */
    if (action === "pending") {
      if (auth.mode !== "cli_token" || !auth.workspace?.id) {
        return Response.json({ error: "pending requires a linked CLI token" }, { status: 403 });
      }
      const workspace = auth.workspace;
      // IAM §3 "Claim lease (machine_queue)" — humans are N here, machines Y*.
      if (!iamAllows(auth, "mission:claim_lease", workspace, { claim_verified: true })) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      const machineRepo = body.repo ? String(body.repo) : null;
      const machineId = body.machine_id ? String(body.machine_id).slice(0, 160) : null;
      const workerTools = Array.isArray(body.tools) ? body.tools.map(String) : null;
      let environmentId = body.environment_id ? String(body.environment_id) : null;

      if (machineId) {
        const up = await upsertEnvironmentFromWorker(sr, {
          workspace,
          members: memberEmails(workspace, auth.email),
          machineFingerprint: machineId,
          label: body.machine_label || null,
          tools: workerTools,
        });
        if (up.ok && up.environment?.id) environmentId = up.environment.id;
      }

      /* Worker is on shift — flush CLI hires that waited while offline.
       * Runs before pending list so this same poll can claim what we just queued. */
      let deferredQueued = [];
      try {
        const envs = sr.entities.Environment?.filter
          ? await sr.entities.Environment.filter({ workspace_id: workspace.id }, "-last_seen_at", 20).catch(() => [])
          : [];
        const flush = await flushDeferredCliFirstWork(sr, {
          workspace,
          ownerEmail: workspace.owner_email,
          members: memberEmails(workspace, auth.email),
          environments: envs,
          connectionHealth: {
            workspace: {
              cli_linked: Boolean(workspace.cli_token_hash),
              worker_online: true,
            },
            machine_tools: resolveMachineToolStatus(envs || []),
          },
          appendStepFn: appendStep,
          identity: await ensureIdentityRegistered(sr).catch(() => null),
          enqueueMachineMission,
          reserveMissionRun,
          releaseMissionRun,
          limit: 2,
        });
        deferredQueued = flush.queued || [];
      } catch {
        deferredQueued = [];
      }

      const rows = await sr.entities.Mission.filter(
        { workspace_id: workspace.id, source: "cli", status: "running" },
        "-created_date",
        50,
      );
      const nowMs = Date.now();
      const queue = (rows || []).filter((m) => isClaimableByMachine(m, nowMs));
      const matched = queue.filter((m) => {
        if (!repoMatchesMission(m.repo, machineRepo)) return false;
        // Unpinned missions: any worker. Pinned: only matching environment.
        if (m.environment_id && environmentId && String(m.environment_id) !== String(environmentId)) {
          return false;
        }
        if (m.environment_id && !environmentId) return false;
        /* The SAME predicate the claim uses, not a weaker one.
         *
         * This used to read `workerTools?.length && !executorClaimAllowed(…)`,
         * so a worker that sent no tools was advertised every CLI mission and
         * then refused at claim — the two ends of one seam disagreeing about
         * what "tools" means. Advertising work that cannot be claimed is how a
         * queue grows a permanent backlog nobody can explain. */
        if (!executorClaimAllowed(m, workerTools).ok) return false;
        return true;
      });
      const mismatched = queue.filter((m) => !repoMatchesMission(m.repo, machineRepo));
      const missions = matched.map((m) => ({
        mission_id: m.id,
        goal: m.goal,
        title: m.title,
        repo: m.repo || null,
        agent_id: m.agent_id || null,
        environment_id: m.environment_id || null,
        executor: m.executor || null,
        kind: m.kind || null,
        ui: machineMissionUiState(m, nowMs),
        created_date: m.created_date,
      }));
      return Response.json({
        ok: true,
        workspace_id: workspace.id,
        environment_id: environmentId || null,
        count: missions.length,
        missions,
        deferred_first_work: deferredQueued,
        claim_ttl_ms: MACHINE_CLAIM_TTL_MS,
        repo_mismatched_count: mismatched.length,
        repo_mismatched: mismatched.slice(0, 5).map((m) => ({
          mission_id: m.id,
          mission_repo: m.repo || null,
          machine_repo: machineRepo,
        })),
      });
    }

    /**
     * Claim one queued machine_queue mission.
     * Server always mints claim_token on first claim; client token only for reclaim.
     */
    if (action === "claim") {
      if (auth.mode !== "cli_token" || !auth.workspace?.id) {
        return Response.json({ error: "claim requires a linked CLI token" }, { status: 403 });
      }
      const workspace = auth.workspace;
      if (!iamAllows(auth, "mission:claim_lease", workspace, { claim_verified: true })) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      const machineRepo = body.repo ? String(body.repo) : null;
      const clientToken = body.claim_token ? String(body.claim_token).slice(0, 120) : "";
      const machineId = body.machine_id ? String(body.machine_id).slice(0, 160) : null;
      const workerTools = Array.isArray(body.tools) ? body.tools.map(String) : null;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      let environmentId = body.environment_id ? String(body.environment_id) : null;
      if (machineId) {
        const up = await upsertEnvironmentFromWorker(sr, {
          workspace,
          members: memberEmails(workspace, auth.email),
          machineFingerprint: machineId,
          label: body.machine_label || null,
          tools: workerTools,
        });
        if (up.ok && up.environment?.id) environmentId = up.environment.id;
      }

      let mission = null;
      if (body.mission_id) {
        mission = await sr.entities.Mission.get(body.mission_id).catch(() => null);
        if (!mission || mission.source !== "cli" || mission.workspace_id !== workspace.id) {
          return Response.json({ error: "CLI mission not found" }, { status: 404 });
        }
        if (!isMachineQueueMission(mission)) {
          return Response.json({
            error: "mission is not a machine_queue job — local worker owns non-queue CLI missions",
          }, { status: 409 });
        }
      } else {
        const rows = await sr.entities.Mission.filter(
          { workspace_id: workspace.id, source: "cli", status: "running" },
          "created_date",
          50,
        );
        mission = (rows || []).find((m) => (
          isClaimableByMachine(m, nowMs)
          && repoMatchesMission(m.repo, machineRepo)
          && environmentClaimAllowed(m, environmentId).ok
          && executorClaimAllowed(m, workerTools).ok
        )) || null;
        if (!mission) {
          return Response.json({ ok: true, empty: true, mission_id: null });
        }
      }

      // Reclaim / heartbeat FIRST — holder need not re-send machine_id/tools every tick.
      // Digest-only match (plaintext lease_holder is no longer a valid claim secret).
      if (clientToken && await claimTokenMatchesStored(mission.lease_holder, clientToken)) {
        const holderDigest = await digestClaimToken(clientToken);
        const expectedHb = expectedLeasePreimage(mission);
        // Heartbeat renews an existing lease — same soft-CAS contract as claim:
        // the preimage must still name us, and the settle re-read must too.
        const renewed = await controlStore.cas(
          "Mission",
          mission.id,
          expectedHb,
          {
            leased_at: nowIso,
            lease_holder: holderDigest,
            summary: "Claimed — linked machine heartbeat",
          },
          {
            guard: (row) => row.lease_holder === holderDigest,
            guardError: "another machine holds this lease",
          },
        );
        if (!renewed.ok) {
          return Response.json({ error: "lost claim race" }, { status: 409 });
        }
        const [contract] = await sr.entities.Contract.filter({ mission_id: mission.id }, "-created_date", 1);
        // Re-checked on the way out, not only on the way in: rows enqueued before
        // the boundary closed still carry free-form text, and a heartbeat is a
        // delivery like any other.
        const heldDoneWhen = doneWhenForWorker(doneWhenFromContract(contract));
        return Response.json({
          ok: true,
          already_claimed: true,
          mission_id: mission.id,
          claim_token: clientToken,
          goal: mission.goal,
          repo: mission.repo || null,
          path: mission.path || null,
          agent_id: mission.agent_id || null,
          employee: await employeeForClaim(sr, mission.agent_id || null),
          environment_id: environmentId || mission.environment_id || null,
          executor: mission.executor || null,
          done_when: heldDoneWhen.done_when,
          ...(heldDoneWhen.done_when_rejected
            ? { done_when_rejected: heldDoneWhen.done_when_rejected }
            : {}),
          ui: machineMissionUiState({ ...mission, lease_holder: holderDigest, leased_at: nowIso }, nowMs),
        });
      }

      if (!isClaimableByMachine(mission, nowMs)) {
        if (leaseIsActive(mission, nowMs)) {
          // Never leak lease_holder — that enables token fixation attacks.
          return Response.json({
            error: "mission already claimed by another machine",
            claimed: true,
          }, { status: 409 });
        }
        return Response.json({ error: "mission is not claimable", status: mission.status }, { status: 409 });
      }

      const envGate = environmentClaimAllowed(mission, environmentId);
      if (!envGate.ok) {
        return Response.json({ error: envGate.error }, { status: 409 });
      }
      const toolGate = executorClaimAllowed(mission, workerTools);
      if (!toolGate.ok) {
        return Response.json({ error: toolGate.error }, { status: 409 });
      }
      if (!repoMatchesMission(mission.repo, machineRepo)) {
        return Response.json({
          error: "repo mismatch — this machine cannot claim that mission",
          mission_repo: mission.repo,
          machine_repo: machineRepo,
        }, { status: 409 });
      }

      const expected = expectedLeasePreimage(mission);
      const claimToken = mintClaimToken(body.machine_id || "machine");
      const holderDigest = await digestClaimToken(claimToken);
      // Do not auto-pin environment_id from the claimer — pin comes from Hire/Assign/Start only.
      // Auto-pin would block failover after release / stale worker.
      // Persist digest only — Mission RLS lets members read rows; raw token must not be there.
      //
      // ControlStore soft-CAS: fresh read → lease preimage + claimable guard →
      // write → settle re-read. Still LWW underneath (see OPEN_RACES
      // `dual-claim-late-write`), so the loser is caught here when it can be and
      // by requireClaimTokenForQueue on its first write when it cannot.
      const claimRes = await controlStore.cas(
        "Mission",
        mission.id,
        expected,
        {
          leased_at: nowIso,
          lease_holder: holderDigest,
          summary: "Claimed — linked machine starting local runtime",
        },
        {
          guard: (row) => isClaimableByMachine(row, Date.now()),
          guardError: "mission stopped being claimable before the write",
        },
      );
      if (!claimRes.ok) {
        return Response.json({ error: "lost claim race" }, { status: 409 });
      }
      const claimed = claimRes.value;

      const [contract] = await sr.entities.Contract.filter({ mission_id: mission.id }, "-created_date", 1);
      // Legacy rows carry command text under the executable prefix. Refuse it
      // here rather than relying on the machine to refuse it after delivery —
      // and say so in the ledger, so a mission that did not get the definition
      // of done it was enqueued with cannot later read as though it had.
      const claimDoneWhen = doneWhenForWorker(doneWhenFromContract(contract));

      await appendStep(sr, {
        mission_id: mission.id,
        owner_email: mission.owner_email,
        workspace_member_emails: mission.workspace_member_emails,
        kind: "note",
        title: "Machine claimed — local runtime starting",
        detail: [
          `Claim · TTL ${MACHINE_CLAIM_TTL_MS / 1000}s · kind ${MACHINE_QUEUE_KIND}`,
          claimDoneWhen.done_when_rejected
            ? `done_when withheld — ${claimDoneWhen.done_when_rejected.why}. The machine will use its own default verifier.`
            : null,
        ].filter(Boolean).join("\n"),
        payload: {
          source: "cli",
          machine_claim: true,
          machine_repo: machineRepo,
          environment_id: environmentId || null,
          executor: mission.executor || null,
          done_when: claimDoneWhen.done_when,
          done_when_rejected: claimDoneWhen.done_when_rejected,
        },
      }, identity);

      return Response.json({
        ok: true,
        mission_id: mission.id,
        claim_token: claimToken,
        goal: mission.goal,
        repo: mission.repo || null,
        path: mission.path || null,
        agent_id: mission.agent_id || null,
        employee: await employeeForClaim(sr, mission.agent_id || null),
        environment_id: environmentId || claimed.environment_id || null,
        executor: mission.executor || null,
        done_when: claimDoneWhen.done_when,
        ...(claimDoneWhen.done_when_rejected
          ? { done_when_rejected: claimDoneWhen.done_when_rejected }
          : {}),
        ui: { state: "starting", label: "Starting" },
      });
    }

    /** Release a claim after local abort (doctor/license/init failure). */
    if (action === "release") {
      if (auth.mode !== "cli_token" || !auth.workspace?.id) {
        return Response.json({ error: "release requires a linked CLI token" }, { status: 403 });
      }
      const mission_id = body.mission_id;
      const claimToken = String(body.claim_token || "").slice(0, 120);
      if (!mission_id || !claimToken) {
        return Response.json({ error: "mission_id and claim_token are required" }, { status: 400 });
      }
      const mission = await sr.entities.Mission.get(mission_id).catch(() => null);
      if (!mission || mission.source !== "cli" || mission.workspace_id !== auth.workspace.id) {
        return Response.json({ error: "CLI mission not found" }, { status: 404 });
      }
      if (!(await claimTokenMatchesStored(mission.lease_holder, claimToken))) {
        return Response.json({ error: "claim_token does not hold this lease" }, { status: 403 });
      }
      // IAM §3 "Abort / release foreign lease" — a machine may release its own.
      // The resource is required: `own` is proved against the mission, and the
      // claim token verified above is what makes the claim verified.
      if (!iamAllows(auth, "mission:abort_lease", auth.workspace, {
        resource: mission,
        claim_verified: true,
      })) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      if (TERMINAL.has(mission.status)) {
        return Response.json({ ok: true, already_closed: true, status: mission.status });
      }
      const expected = expectedLeasePreimage(mission);
      // Soft-CAS without platform conditionals: re-read immediately before nulling.
      // Do NOT sleep between check and write — that widens the dual-writer wipe window.
      const fresh = await sr.entities.Mission.get(mission.id).catch(() => null);
      if (
        !fresh
        || !leasePreimageMatches(fresh, expected)
        || !(await claimTokenMatchesStored(fresh.lease_holder, claimToken))
      ) {
        return Response.json({ error: "lost release race" }, { status: 409 });
      }
      const lastCheck = await sr.entities.Mission.get(mission.id).catch(() => null);
      if (
        !lastCheck
        || !leasePreimageMatches(lastCheck, expected)
        || !(await claimTokenMatchesStored(lastCheck.lease_holder, claimToken))
      ) {
        return Response.json({ error: "lost release race" }, { status: 409 });
      }
      await sr.entities.Mission.update(mission.id, {
        lease_holder: null,
        leased_at: null,
        summary: String(body.reason || "Released — machine aborted before execution").slice(0, 400),
      });
      const after = await sr.entities.Mission.get(mission.id).catch(() => null);
      // If another machine claimed after our null-write, leave them alone.
      if (after?.lease_holder) {
        return Response.json({
          ok: true,
          released: false,
          superseded: true,
          mission_id: mission.id,
        });
      }
      await appendStep(sr, {
        mission_id: mission.id,
        owner_email: mission.owner_email,
        workspace_member_emails: mission.workspace_member_emails,
        kind: "note",
        title: "Machine released claim",
        detail: String(body.reason || "aborted before local execution").slice(0, 2000),
        payload: { source: "cli", machine_release: true },
      }, identity);
      return Response.json({
        ok: true,
        mission_id: mission.id,
        released: true,
        ui: { state: "ready", label: "Ready" },
      });
    }

    if (action === "start") {
      const goal = String(body.goal || "").trim();
      if (!goal) return Response.json({ error: "goal is required" }, { status: 400 });

      // Same gate as `enqueue`, and for the same reason rather than for symmetry:
      // a `start` mission also gets a Contract, and a Contract is what a claiming
      // machine reads its done_when back out of. A lease bound at creation makes
      // that unlikely today; "unlikely" is not the property this is protecting.
      const doneWhenStart = doneWhenGate(body.done_when);
      if (doneWhenStart.error) return doneWhenStart.error;

      const resolved = await resolveWorkspaceForWrite();
      if (resolved.error) return resolved.error;
      const { workspace } = resolved;

      const reserved = await reserveMissionRun(sr, workspace);
      if (!reserved.ok) {
        return Response.json({
          error: reserved.gate?.reason || "Free plan limit reached",
          usage: reserved.gate?.usage,
          upgrade: true,
        }, { status: 402 });
      }

      try {
      const members = memberEmails(workspace, auth.email);
      const startExecutor = resolveMachineExecutor({
        bodyExecutor: body.executor || null,
        workspaceDefault: WORKSPACE_DEFAULT_CLI_EXECUTOR,
      });
      const startHireable = assertExecutorHireable(startExecutor);
      if (!startHireable.ok) {
        await releaseMissionRun(sr, reserved.workspace || workspace).catch(() => null);
        return Response.json({
          error: startHireable.error,
          blocked: startHireable.blocked,
        }, { status: 400 });
      }
      const route = await buildMissionRoute(sr, {
        goal,
        workspace_id: workspace.id,
        repo: body.repo,
        executor: startExecutor,
        fleet: Boolean(body.fleet),
        max_streams: body.max_streams,
      });

      /* THE THIRD COPY OF THE SAME MISTAKE, and the one on the machine door.
       *
       * `start` does not go through `enqueueMachineMission` — a machine that is
       * ALREADY running reports the mission it is running, so there is nothing
       * to enqueue — which means the funnel's repo check does not cover it. It
       * called the allowlist and then spread `missionFieldsFromRoute(route)`
       * onto the row without ever reading the verdict, so a CLI token could
       * register any repository string it liked against its own workspace.
       *
       * Found by the guard written for the funnel: the end-to-end check said
       * "preview refuses, start allows" and was still red after the funnel was
       * fixed, because this is a different path. That is the whole reason the
       * guard is at the boundary and not only at the unit.
       *
       * 403 and the router's own sentence, matching `route_mission` exactly.
       */
      if (route.ok !== true || route.repo_allowed === false) {
        await releaseMissionRun(sr, reserved.workspace || workspace).catch(() => {});
        return Response.json({
          error: route.error || "route rejected",
          repo_allowed: route.repo_allowed === true,
        }, { status: 403 });
      }

      const mission = await sr.entities.Mission.create({
        goal,
        title: String(body.title || goal).trim().slice(0, 120),
        status: "running",
        owner_email: auth.email,
        workspace_id: workspace.id,
        workspace_member_emails: members,
        ...missionFieldsFromRoute(route),
        cursor: 0,
        attempts: 0,
        // Machine already running — bind lease so watch does not steal it.
        leased_at: new Date().toISOString(),
        // Digest of a server-minted token — never store raw claim secrets on Mission.
        lease_holder: await digestClaimToken(mintClaimToken("local-start")),
        ...(body.agent_id ? { agent_id: String(body.agent_id) } : {}),
      });

      // Client-supplied checks are ignored — the local runtime is the bar; the
      // cloud contract only records that a local outcome was reported.
      const contract = await sr.entities.Contract.create({
        mission_id: mission.id,
        owner_email: auth.email,
        workspace_member_emails: members,
        checks: [{
          ...DEFAULT_CHECK,
          // Verifier name, never the caller's string — see doneWhenGate.
          description: doneWhenCheckDescription(body.done_when, DEFAULT_CHECK.description).description,
        }],
        budget: { max_attempts: 8, max_steps: 200 },
        frozen_at: new Date().toISOString(),
      });
      await sr.entities.Mission.update(mission.id, { contract_id: contract.id });

      await appendStep(sr, {
        mission_id: mission.id,
        owner_email: auth.email,
        workspace_member_emails: members,
        kind: "plan",
        title: "CLI run started — work runs on your machine",
        detail: [
          `Executor: ${route.executor}`,
          `Verifier: ${route.verifier}`,
          route.repo ? `Repo: ${route.repo}` : null,
          doneWhenStart.verifier ? `Done when: ${doneWhenStart.verifier}` : null,
          body.fleet ? "Mode: parallel fleet" : null,
          "Models bill to your Anthropic/Cursor account. SessionTwin records evidence.",
        ].filter(Boolean).join("\n"),
        payload: {
          source: route.source,
          route,
          local_head: body.local_head ?? null,
          ...(body.fleet ? { fleet: true } : {}),
        },
      }, identity);

      const usage = usageForWorkspace(reserved.workspace || workspace);
      return Response.json({
        ok: true,
        mission_id: mission.id,
        contract_id: contract.id,
        workspace_id: workspace.id,
        route,
        plan: usage.plan,
        usage,
      });
      } catch (e) {
        await releaseMissionRun(sr, reserved.workspace || workspace).catch(() => {});
        throw e;
      }
    }

    /**
     * SESSION LEARNINGS — typed intelligence from a finished session.
     *
     * The one new door in the observation edge, and it is deliberately the most
     * boring kind of endpoint: it accepts a bounded list of `{kind, statement}`,
     * validates it against a rule the client cannot influence, and writes
     * `Belief` rows. It reads no transcript because none is sent.
     *
     * IT IS SCOPED TO A MISSION, not to a workspace, and that is what makes it
     * safe. Every field that decides where the belief lands — workspace, owner,
     * members, objective, repo — is read from the Mission row on THIS side.
     * A caller can propose what was learned; it cannot propose whose company
     * learned it.
     *
     * Never fails the mission. A closed mission that produced good work and a
     * failed extraction is a success with a note, so every refusal below is a
     * 200 with `stored: 0` and a reason, except the ones that mean the caller
     * had no business here at all.
     */
    if (action === "learnings") {
      const mission_id = body.mission_id;
      if (!mission_id) return Response.json({ error: "mission_id is required" }, { status: 400 });
      const mission = await sr.entities.Mission.get(mission_id).catch(() => null);
      if (!mission || mission.source !== "cli") {
        return Response.json({ error: "CLI mission not found" }, { status: 404 });
      }
      if (!canWriteCliMission(mission, auth)) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      const claimGateLearn = await requireClaimTokenForQueue(mission, body, auth);
      if (claimGateLearn) return claimGateLearn;
      if (!(await iamGateForCliWrite(sr, mission, auth, "mission:answer"))) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }

      /* The entity may not be deployed in every environment. The Brain already
       * degrades to "no beliefs" rather than 500 when that is so
       * (`os-snapshot.js`), and this door does the same: the mission closed,
       * and a missing table is not the founder's problem to see as an error. */
      if (!sr.entities.Belief?.create) {
        return Response.json({ ok: true, stored: 0, rejected: [], reason: "Belief entity is not deployed" });
      }

      /* WHICH OUTCOME THIS SESSION WAS SERVING, resolved rather than accepted.
       *
       * `Mission` carries no `objective_id` — the link runs the other way, from
       * `Plan.mission_ids`, because a plan is revised and a mission is not. So
       * it is read here the way `workspace/entry.js` and `os-snapshot.js`
       * already read plans: filter by workspace, match in memory, cap the read.
       *
       * It matters beyond tidiness. `rankBeliefs` treats "this belief came out
       * of this objective" as its strongest relevance signal, so a belief that
       * loses its objective here is a belief that will not reach the next
       * worker on the same outcome — the exact thing this edge exists to do.
       * Degrades to null: an unlinked belief is still true, just less findable. */
      let learnedObjectiveId = null;
      if (mission.workspace_id && sr.entities.Plan?.filter) {
        const plans = await sr.entities.Plan
          .filter({ workspace_id: mission.workspace_id }, "-created_date", 60)
          .catch(() => []);
        const owning = (plans || []).find((pl) =>
          Array.isArray(pl?.mission_ids) && pl.mission_ids.includes(mission.id));
        learnedObjectiveId = owning?.objective_id || null;
      }

      /* Provenance is READ, never accepted. `tool` is the one field taken from
       * the caller, because only the machine knows which agent ran — and it is
       * sanitised into a URI shape by `sessionRecordedBy`, not used raw. */
      const { rows, rejected } = validateSessionLearnings(body.learnings, {
        workspace_id: mission.workspace_id,
        owner_email: mission.owner_email,
        workspace_member_emails: mission.workspace_member_emails || [],
        acl_epoch: mission.acl_epoch ?? null,
        mission_id: mission.id,
        objective_id: learnedObjectiveId,
        repo: mission.repo || null,
        tool: body.tool || mission.executor || null,
        session_id: body.session_id || null,
        digest: body.digest || null,
      });

      const stored = [];
      for (const row of rows) {
        const created = await sr.entities.Belief.create(row).catch(() => null);
        if (created) stored.push(created.id);
      }

      /* One ledger step, so the founder can see that the company learned
       * something from this mission on the same timeline as the work itself.
       * The STATEMENTS are not repeated into the step — they are rows now, and
       * a second copy in a step detail is the drift this architecture keeps
       * refusing elsewhere. */
      if (stored.length) {
        await appendStep(sr, {
          mission_id: mission.id,
          owner_email: mission.owner_email,
          workspace_member_emails: mission.workspace_member_emails || [],
          kind: "note",
          title: `Learned ${stored.length} thing${stored.length === 1 ? "" : "s"} from this session`,
          detail: "Recorded as asserted Beliefs — unverified, and marked as such wherever they are read.",
          payload: { belief_ids: stored, source: "session", tool: body.tool || null },
        }).catch(() => {});
      }

      return Response.json({
        ok: true,
        stored: stored.length,
        belief_ids: stored,
        rejected,
        reason: stored.length ? "stored as asserted beliefs" : "nothing stored",
      });
    }

    if (action === "step" || action === "steps") {
      const mission_id = body.mission_id;
      if (!mission_id) return Response.json({ error: "mission_id is required" }, { status: 400 });
      const mission = await sr.entities.Mission.get(mission_id).catch(() => null);
      if (!mission || mission.source !== "cli") {
        return Response.json({ error: "CLI mission not found" }, { status: 404 });
      }
      if (!canWriteCliMission(mission, auth)) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      const claimGate = await requireClaimTokenForQueue(mission, body, auth);
      if (claimGate) return claimGate;
      // IAM §3 "Answer / verify / close". The two gates above are what makes the
      // claim verified: a machine_queue write proved the lease token, a plain CLI
      // write proved the workspace-bound token. An auditor session gets N here.
      if (!(await iamGateForCliWrite(sr, mission, auth, "mission:answer"))) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      if (TERMINAL.has(mission.status)) {
        return Response.json({ error: "mission already closed", status: mission.status }, { status: 409 });
      }

      const items = action === "steps"
        ? (Array.isArray(body.steps) ? body.steps : [])
        : [body];
      if (!items.length) return Response.json({ error: "no steps" }, { status: 400 });

      const written = [];
      for (const item of items.slice(0, 50)) {
        const kind = STEP_KINDS.has(item.kind) ? item.kind : "note";
        const step = await appendStep(sr, {
          mission_id,
          owner_email: mission.owner_email,
          workspace_member_emails: mission.workspace_member_emails,
          kind,
          title: String(item.title || kind).slice(0, 300),
          detail: item.detail ? String(item.detail).slice(0, 20000) : "",
          payload: {
            ...(item.payload && typeof item.payload === "object" ? item.payload : {}),
            source: "cli",
            local_event: item.local_event || null,
            ...(item.payload?.stream_key ? { stream_key: item.payload.stream_key } : {}),
          },
        }, identity);
        written.push({ id: step.id, seq: step.seq, kind: step.kind });
      }

      // Heartbeat: successful evidence write renews the lease for machine_queue.
      // Re-check holder after writes — another machine must not have stolen the lease.
      if (isMachineQueueMission(mission) && body.claim_token) {
        const tok = String(body.claim_token).slice(0, 120);
        const fresh = await sr.entities.Mission.get(mission_id).catch(() => null);
        if (
          !fresh
          || TERMINAL.has(fresh.status)
          || !(await claimTokenMatchesStored(fresh.lease_holder, tok))
          || !leaseIsActive(fresh)
        ) {
          return Response.json({
            error: "claim lease lost during step write — reclaim before continuing",
            written,
          }, { status: 409 });
        }
        const dig = await digestClaimToken(tok);
        await sr.entities.Mission.update(mission_id, {
          leased_at: new Date().toISOString(),
          lease_holder: dig,
        });
        const after = await sr.entities.Mission.get(mission_id).catch(() => null);
        if (!after || after.lease_holder !== dig) {
          return Response.json({
            error: "lost lease renew race",
            written,
          }, { status: 409 });
        }
      }
      return Response.json({ ok: true, written });
    }

    if (action === "close") {
      const mission_id = body.mission_id;
      if (!mission_id) return Response.json({ error: "mission_id is required" }, { status: 400 });
      const mission = await sr.entities.Mission.get(mission_id).catch(() => null);
      if (!mission || mission.source !== "cli") {
        return Response.json({ error: "CLI mission not found" }, { status: 404 });
      }
      if (!canWriteCliMission(mission, auth)) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      const claimGateClose = await requireClaimTokenForQueue(mission, body, auth);
      if (claimGateClose) return claimGateClose;
      if (!(await iamGateForCliWrite(sr, mission, auth, "mission:answer"))) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }

      // ONE read of the head for this request — the repair path below and the
      // ordinary close below that both cite this, so a mission cannot be shown a
      // bound verdict on one path and an unbound one on the other.
      const headRead = readCloseHead(body);

      // Idempotent: retries from morning after a network blip must not mint a
      // second Verdict or rewrite the ledger. If terminal without a Verdict
      // (crash between status write and Verdict.create), repair once.
      if (TERMINAL.has(mission.status)) {
        let [existing] = await sr.entities.Verdict.filter({ mission_id }, "-created_date", 1);
        let repaired = false;
        if (!existing && auth.mode === "cli_token") {
          const members = mission.workspace_member_emails || [];
          const passed = body.passed !== false && body.refused !== true && body.status !== "failed";
          const status = mission.status;
          const summary = String(body.summary || mission.summary || "").slice(0, 4000) || "Repaired missing verdict after terminal close";
          const closeExecutor = String(body.executor || mission.executor || "").trim() || null;
          existing = await sr.entities.Verdict.create({
            mission_id,
            owner_email: mission.owner_email,
            workspace_member_emails: members,
            passed: status === "completed" ? true : passed,
            verifier: "cli://local",
            executor: closeExecutor,
            attempt: (mission.attempts ?? 0) + 1,
            // A repaired verdict is bound by exactly the same rule as a fresh
            // one. It is not refused — the mission is already terminal, so
            // refusing here would leave a closed mission with no verdict at all
            // — but it never claims a binding it does not have.
            results: [
              ledgerBindingResult(headRead),
              { id: "local-done", passed: status === "completed", detail: summary.slice(0, 500) },
            ],
          });
          await appendStep(sr, {
            mission_id,
            owner_email: mission.owner_email,
            workspace_member_emails: members,
            kind: status === "completed" ? "verify" : "refuse",
            title: headRead.state === "bound"
              ? "Repaired — verdict minted after terminal-without-verdict"
              : "Repaired — verdict minted after terminal-without-verdict · UNBOUND: no ledger head",
            detail: summary,
            payload: {
              verdict_id: existing.id,
              repaired: true,
              source: "cli",
              verifier: "cli://local",
              ledger_binding: headRead.state,
              local_head: headRead.head,
            },
          }, identity);
          repaired = true;
        }
        return Response.json({
          ok: true,
          mission_id,
          status: mission.status,
          verdict_id: existing?.id ?? null,
          already_closed: true,
          repaired,
          ledger_binding: headRead.state,
        });
      }

      // Re-validate claim immediately before mutating terminal state (soft-CAS).
      let closeExpected = null;
      let closeTok = null;
      if (isMachineQueueMission(mission)) {
        closeTok = String(body.claim_token || "").slice(0, 120);
        const freshClose = await sr.entities.Mission.get(mission_id).catch(() => null);
        if (
          !freshClose
          || TERMINAL.has(freshClose.status)
          || !(await claimTokenMatchesStored(freshClose.lease_holder, closeTok))
          || !leaseIsActive(freshClose)
        ) {
          if (freshClose && TERMINAL.has(freshClose.status)) {
            const [existing] = await sr.entities.Verdict.filter({ mission_id }, "-created_date", 1);
            return Response.json({
              ok: true,
              mission_id,
              status: freshClose.status,
              verdict_id: existing?.id || null,
              already_closed: true,
            });
          }
          return Response.json({
            error: "claim lease lost before close — reclaim or wait for TTL",
          }, { status: 409 });
        }
        closeExpected = expectedLeasePreimage(freshClose);
        await new Promise((r) => setTimeout(r, 35));
        const settledClose = await sr.entities.Mission.get(mission_id).catch(() => null);
        if (
          !settledClose
          || TERMINAL.has(settledClose.status)
          || !leasePreimageMatches(settledClose, closeExpected)
          || !(await claimTokenMatchesStored(settledClose.lease_holder, closeTok))
          || !leaseIsActive(settledClose)
        ) {
          if (settledClose && TERMINAL.has(settledClose.status)) {
            const [existing] = await sr.entities.Verdict.filter({ mission_id }, "-created_date", 1);
            return Response.json({
              ok: true,
              mission_id,
              status: settledClose.status,
              verdict_id: existing?.id || null,
              already_closed: true,
            });
          }
          return Response.json({
            error: "claim lease lost before close — reclaim or wait for TTL",
          }, { status: 409 });
        }
      }

      const resolved = resolveCloseStatus(body);
      if (resolved.error) return Response.json({ error: resolved.error }, { status: 400 });
      const { status, passed } = resolved;

      // machine_queue completed requires a non-empty runtime evidence snapshot.
      const snap = body.runtime_snapshot;
      if (
        isMachineQueueMission(mission)
        && status === "completed"
        && !(snap && typeof snap === "object" && (snap.schema || snap.passed !== undefined || snap.status))
      ) {
        return Response.json({
          error: "runtime_snapshot required to complete a machine_queue mission",
        }, { status: 400 });
      }
      // Refuse completed when the snapshot itself reports failure — body.passed alone is not enough.
      if (
        isMachineQueueMission(mission)
        && status === "completed"
        && snap
        && typeof snap === "object"
        && snap.passed === false
      ) {
        return Response.json({
          error: "runtime_snapshot.passed is false — cannot close machine_queue as completed",
        }, { status: 400 });
      }

      // ── the ledger binding, refused loudly ─────────────────────────────
      //
      // `headRead` was taken once, above, before anything terminal was written.
      // Both refusals below are additions; neither replaces or relaxes a check
      // above them. The policy lives in `shared/ledger-binding.js` so a node
      // test can mutate it; this call is the only connection. If this call
      // disappears, a machine_queue `{passed:true}` with no chain is verified
      // again.
      const bindingErr = completedCloseBindingError({
        status,
        machineQueue: isMachineQueueMission(mission),
        headRead,
      });
      if (bindingErr) {
        return Response.json({
          error: bindingErr.error,
          ledger_binding: bindingErr.ledger_binding,
        }, { status: 400 });
      }

      const summary = String(body.summary || "").slice(0, 4000)
        || (passed
          ? "CLI run completed — verified on your machine."
          : "CLI run stopped without meeting its contract.");

      const members = mission.workspace_member_emails || [];
      const closeExecutor = String(body.executor || mission.executor || "").trim() || null;

      /* EXECUTOR != VERIFIER, ENFORCED WHERE THE VERDICT IS ACTUALLY MINTED.
       *
       * `Verdict.json` states this as the invariant that makes a verdict
       * evidence rather than a self-report, and `shared/verify.js` enforced it
       * for the cloud path only. This path hardcodes `verifier: "cli://local"`
       * a few lines below and took `executor` straight from the request body,
       * so `{"executor":"cli://local"}` on a close produced a stored verdict
       * whose executor and verifier were the same party — rendered by the OS as
       * independently verified. One field, and the product's central claim.
       *
       * Refused BEFORE the terminal-first status commit below, so a close that
       * cannot produce an honest verdict does not first move the mission to a
       * terminal state and then fail to justify it. */
      const independent = verdictExecutorIsIndependent(closeExecutor);
      if (!independent.ok) {
        return Response.json({ error: independent.error, blocked: independent.blocked }, { status: 400 });
      }

      // Terminal-first soft-CAS: commit status before minting Verdict so a lost
      // lease race cannot leave another machine's claim with our Verdict.
      if (isMachineQueueMission(mission) && closeExpected && closeTok) {
        const preTerminal = await sr.entities.Mission.get(mission_id).catch(() => null);
        if (
          !preTerminal
          || !leasePreimageMatches(preTerminal, closeExpected)
          || !(await claimTokenMatchesStored(preTerminal.lease_holder, closeTok))
          || TERMINAL.has(preTerminal.status)
        ) {
          return Response.json({
            error: "claim lease lost before close — reclaim or wait for TTL",
          }, { status: 409 });
        }
      }

      await sr.entities.Mission.update(mission_id, {
        status,
        summary,
        closed_at: new Date().toISOString(),
        // Terminal close must drop the claim lease — otherwise OS can show Working forever.
        lease_holder: null,
        leased_at: null,
      });

      if (isMachineQueueMission(mission)) {
        await new Promise((r) => setTimeout(r, 35));
        const afterClose = await sr.entities.Mission.get(mission_id).catch(() => null);
        if (!afterClose || afterClose.status !== status || !TERMINAL.has(afterClose.status)) {
          return Response.json({
            error: "lost close race — terminal status not durable",
          }, { status: 409 });
        }
      }

      // Runtime truth from stwin report --json — stored as a signed step, not prose.
      if (body.runtime_snapshot && typeof body.runtime_snapshot === "object") {
        const snapRow = body.runtime_snapshot;
        await appendStep(sr, {
          mission_id,
          owner_email: mission.owner_email,
          workspace_member_emails: members,
          kind: "note",
          title: "Runtime snapshot — stwin report v1",
          detail: String(snapRow.summary || summary).slice(0, 20000),
          payload: {
            source: "cli",
            runtime_snapshot: snapRow,
            schema: snapRow.schema || "stwin.report.v1",
            // The head the snapshot itself carries, hoisted so a reader of this
            // row does not have to know where inside the blob it lives. Written
            // from the one `headRead`, never re-derived.
            ledger_binding: headRead.state,
            local_head: headRead.head,
          },
        }, identity);
      }

      const clientResults = Array.isArray(body.results) && body.results.length
        ? stripClientBinding(body.results).slice(0, 20).map((r) => ({
            id: String(r.id || "local-done").slice(0, 64),
            passed: Boolean(r.passed),
            detail: r.detail ? String(r.detail).slice(0, 500) : undefined,
          }))
        : [{ id: "local-done", passed, detail: summary.slice(0, 500) }];

      const verdict = await sr.entities.Verdict.create({
        mission_id,
        owner_email: mission.owner_email,
        workspace_member_emails: members,
        passed,
        verifier: "cli://local",
        executor: closeExecutor,
        attempt: (mission.attempts ?? 0) + 1,
        // The binding leads, and it is the server's row: it is what tells an
        // auditor whether the `passed` beside it stands on a chain or on a
        // sentence. An UNBOUND verdict is a real verdict with a named gap in
        // its evidence — never the same row as a bound one.
        results: [ledgerBindingResult(headRead), ...clientResults].slice(0, 21),
      });

      const bound = headRead.state === "bound";
      await appendStep(sr, {
        mission_id,
        owner_email: mission.owner_email,
        workspace_member_emails: members,
        kind: passed ? "verify" : "refuse",
        title: passed
          ? (bound
            ? "Verified — local runtime reported pass, bound to its ledger"
            : "OPEN — local runtime reported pass · UNBOUND: this close cites no ledger head")
          : "Stopped — local runtime reported failure",
        detail: bound
          ? summary
          : `${summary}\n\nUNBOUND — ${headRead.reason || "no local ledger head"}.`
            + " This verdict is the reporting machine's word. Nothing here ties it to a"
            + " hash-chained ledger, so it cannot be re-read against that machine later.",
        payload: {
          verdict_id: verdict.id,
          passed,
          source: "cli",
          verifier: "cli://local",
          ledger_binding: headRead.state,
          local_head: headRead.head,
        },
      }, identity);

      return Response.json({
        ok: true,
        mission_id,
        status,
        verdict_id: verdict.id,
        // The client is told which of the three states its own close landed in,
        // so an UNBOUND completion is visible at the machine that produced it
        // and not only to whoever reads the row months later.
        ledger_binding: headRead.state,
      });
    }

    return Response.json({ error: "unknown action" }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
