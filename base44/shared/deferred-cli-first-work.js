/**
 * Deferred CLI first work — enqueue when the worker comes on shift after hire.
 *
 * Hire with auto_dispatch while the machine is offline cannot invent a queue
 * row. When `morning watch` heartbeats (`report` pending), flush ready CLI
 * hires that still have no first_mission_id — founder does not click Start.
 */
import { isCliExecutor, environmentPresence, ENV_ONLINE_MS } from "./execution-environment.js";
import { assertExecutorHireable } from "./hire-agent.js";
import { resolveHireFirstWork } from "./brain-judgment.js";
import { resolveMachineToolStatus } from "./machine-tools.js";

/**
 * @param {object|null|undefined} agent
 * @returns {boolean}
 */
export function agentNeedsDeferredCliFirstWork(agent) {
  if (!agent || agent.status === "archived" || agent.status === "paused") return false;
  if (agent.hire_phase && agent.hire_phase !== "ready") return false;
  if (agent.auto_dispatch === false) return false;
  if (!isCliExecutor(agent.executor_uri)) return false;
  if (agent.first_mission_id) return false;
  if (!String(agent.primary_mission_goal || "").trim()) return false;
  return true;
}

/**
 * @param {object} sr
 * @param {{
 *   workspace: object,
 *   ownerEmail?: string|null,
 *   members?: string[],
 *   environments?: object[],
 *   connectionHealth?: object|null,
 *   appendStepFn: Function,
 *   identity?: object|null,
 *   enqueueMachineMission: Function,
 *   reserveMissionRun?: Function|null,
 *   releaseMissionRun?: Function|null,
 *   limit?: number,
 *   nowMs?: number,
 * }} opts
 */
export async function flushDeferredCliFirstWork(sr, opts = {}) {
  const {
    workspace,
    ownerEmail = null,
    members = null,
    environments = null,
    connectionHealth = null,
    appendStepFn,
    identity = null,
    enqueueMachineMission: enqueueFn,
    reserveMissionRun: reserveFn = null,
    releaseMissionRun: releaseFn = null,
    limit = 3,
    nowMs = Date.now(),
  } = opts;

  if (!sr?.entities?.Agent || !workspace?.id || typeof enqueueFn !== "function") {
    return { ok: false, queued: [], error: "flush unavailable" };
  }

  const envs = environments
    || (sr.entities.Environment?.filter
      ? await sr.entities.Environment.filter({ workspace_id: workspace.id }, "-last_seen_at", 20).catch(() => [])
      : []);
  const machine_tools = connectionHealth?.machine_tools
    ?? resolveMachineToolStatus(envs || [], nowMs);
  const workerOnline = (envs || []).some(
    (e) => environmentPresence(e, nowMs).status === "online",
  );
  const health = connectionHealth || {
    workspace: {
      cli_linked: Boolean(workspace.cli_token_hash),
      worker_online: workerOnline,
    },
    machine_tools,
  };
  if (!health.workspace) {
    health.workspace = {
      cli_linked: Boolean(workspace.cli_token_hash),
      worker_online: workerOnline,
    };
  }
  if (!health.machine_tools) health.machine_tools = machine_tools;

  const gate = resolveHireFirstWork({
    executorUri: "cli://claude-code",
    connectionHealth: health,
  });
  if (gate.action !== "enqueue") {
    return { ok: true, queued: [], skipped: gate.reason };
  }

  const agents = await sr.entities.Agent.filter(
    { workspace_id: workspace.id, status: "active" },
    "-hired_at",
    40,
  ).catch(() => []);

  const candidates = (agents || []).filter(agentNeedsDeferredCliFirstWork);
  const queued = [];
  const memberList = members?.length
    ? members
    : [String(workspace.owner_email || ownerEmail || "").toLowerCase()].filter(Boolean);
  const owner = String(ownerEmail || workspace.owner_email || "").toLowerCase();

  for (const agent of candidates.slice(0, Math.max(1, limit))) {
    const toolGate = assertExecutorHireable(agent.executor_uri, {
      machine_tools: health.machine_tools || machine_tools,
    });
    if (!toolGate.ok) continue;

    let reservedSlot = false;
    if (typeof reserveFn === "function") {
      const reserved = await reserveFn(sr, workspace);
      if (!reserved.ok) break;
      reservedSlot = (reserved.workspace || workspace).plan !== "pro";
    }

    const goal = String(agent.primary_mission_goal).trim();
    const enqueued = await enqueueFn(sr, {
      workspace,
      ownerEmail: owner,
      members: memberList,
      goal,
      title: `${agent.display_name || "Hire"}: ${goal.slice(0, 80)}`,
      agentId: agent.id,
      environmentId: agent.environment_id || null,
      repo: agent.repo || null,
      path: agent.path || null,
      executor: agent.executor_uri,
      agentExecutorUri: agent.executor_uri,
      appendStep: appendStepFn,
      identity,
      dedupeKey: `hire-first-deferred:${agent.id}`,
    });

    const created = enqueued?.ok && enqueued.mission_id && !enqueued.deduped;
    if (enqueued?.ok && enqueued.mission_id) {
      await sr.entities.Agent.update(agent.id, {
        first_mission_id: enqueued.mission_id,
        recent: `Queued on machine · ${goal.slice(0, 80)}`,
      }).catch(() => null);
      queued.push({ agent_id: agent.id, mission_id: enqueued.mission_id });
    }
    if (reservedSlot && !created && typeof releaseFn === "function") {
      await releaseFn(sr, workspace).catch(() => null);
    }
  }

  return { ok: true, queued };
}

export { ENV_ONLINE_MS };
