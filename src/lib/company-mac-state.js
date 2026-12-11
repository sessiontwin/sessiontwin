/**
 * Founder-facing Mac state — derived from connection_health.
 * One language for Settings, /os, Connections, and onboarding.
 * Needs You is judgment-only (buildJudgmentQueue). Never from cli_token_prefix.
 *
 * Base44 cutover step 2 (2026-08-30): `environmentPresence` now comes from
 * the first-class `./execution-environment.js` copy landed this step, not
 * `base44/shared/execution-environment.js`.
 */

import { environmentPresence } from "./execution-environment.js";

function workspaceOf(health) {
  if (!health) return null;
  if (health.workspace && typeof health.workspace === "object") return health.workspace;
  if ("cli_linked" in health || "worker_online" in health) return health;
  return null;
}

export function claudeAdvertised(health) {
  const w = workspaceOf(health);
  if (w?.claude_code_connected) return true;
  const tools = health?.machine_tools;
  if (Array.isArray(tools)) {
    return tools.some((t) => t && t.id === "claude-code" && t.connected);
  }
  return false;
}

export function repoBound(health) {
  const w = workspaceOf(health);
  return Number(w?.repos_registered || 0) > 0;
}

/**
 * Repos an online worker can actually claim — from connection_health.
 * `null` means the plane never answered (old payload). An empty array means
 * it answered and the worker is watching nothing.
 */
export function watchedReposOf(health) {
  const w = workspaceOf(health);
  if (!w || !Array.isArray(w.watched_repos)) return null;
  return w.watched_repos.map((r) => String(r || "").trim()).filter(Boolean);
}

export function watchingLine(health) {
  const repos = watchedReposOf(health);
  if (repos === null) return null;
  if (!repos.length) return "Watching no repo.";
  return `Watching ${repos.join(", ")}.`;
}

function workClaimableOf(health) {
  const w = workspaceOf(health);
  if (!w || !("work_claimable" in w)) return undefined;
  return w.work_claimable;
}

function unclaimableDetail(health) {
  const w = workspaceOf(health);
  const failures = Array.isArray(w?.blocking_failures) ? w.blocking_failures : [];
  const hit = failures.find((f) => f && f.id === "worker_online_with_unclaimable_work");
  if (hit?.message) return String(hit.message);
  const line = watchingLine(health);
  return line
    ? `${line.replace(/\.$/, "")} — queued work waits on another repo.`
    : "Worker online but watching no repo — queued work waits on another repo.";
}

/**
 * Supabase cannot mint create_cli_token. Hide the button that 500s.
 * Base44 (and unset/dev) may mint.
 */
export function canMintCliToken(platform) {
  return String(platform || "").toLowerCase() !== "supabase";
}

/**
 * IS THIS MACHINE ON SHIFT — asked of the one derivation, not of a field.
 *
 * This read `environment.status`, and no producer sends it. `public.environments`
 * has no such column, and both `workspace{action:"os"}` and `list_environments`
 * select `id, machine_fingerprint, label, tools, last_seen_at`. So it always
 * answered `{online:false, stale:false}` and Connections told the founder them
 * Mac was offline — with a Reconnect button — while the same payload carried
 * `worker_online: true` and Settings said Operational for that Mac in the same
 * second. True for every workspace that has ever connected a machine.
 *
 * `environmentPresence` derives online / stale / offline from `last_seen_at`,
 * which IS selected, and is what `publicEnvironment` stamps as `status` further
 * downstream — so asking it answers for the raw row AND for a stamped one.
 */
function fromEnvironment(environment, nowMs) {
  if (!environment) return null;
  const status = environmentPresence(
    environment,
    Number.isFinite(nowMs) ? nowMs : Date.now(),
  ).status;
  if (status === "online") return { online: true, stale: false };
  if (status === "stale") return { online: false, stale: true };
  return { online: false, stale: false };
}

/**
 * @returns {{
 *   id: "unknown"|"not_connected"|"operational"|"degraded"|"paused",
 *   label: string,
 *   detail: string,
 *   pill: "ok"|"warn",
 * }}
 */
export function companyMacState(health, environment = null, nowMs = Date.now()) {
  const w = workspaceOf(health);
  if (!w) {
    return {
      id: "unknown",
      label: "Unknown",
      detail: "This machine has not been measured.",
      pill: "warn",
    };
  }
  if (!w.cli_linked) {
    return {
      id: "not_connected",
      label: "Not connected",
      detail: "This machine is not connected yet.",
      pill: "warn",
    };
  }

  const env = fromEnvironment(environment, nowMs);
  const online = env ? env.online : Boolean(w.worker_online);
  const stale = env ? env.stale : Boolean(w.worker_stale);
  const claude = claudeAdvertised(health);
  const repo = repoBound(health);

  if (online && claude && repo) {
    const watched = watchedReposOf(health);
    if (watched === null) {
      return {
        id: "degraded",
        label: "Degraded",
        detail: "Which repo this worker sits on has not been measured.",
        pill: "warn",
      };
    }
    const claimable = workClaimableOf(health);
    if (claimable === false) {
      return {
        id: "degraded",
        label: "Degraded",
        detail: unclaimableDetail(health),
        pill: "warn",
      };
    }
    if (watched.length === 0) {
      return {
        id: "degraded",
        label: "Degraded",
        detail: "Worker online but watching no repo.",
        pill: "warn",
      };
    }
    const watching = `Watching ${watched.join(", ")}.`;
    return {
      id: "operational",
      label: "Operational",
      detail: claimable === true
        ? `This machine is online. ${watching} Work can start.`
        : `This machine is online. ${watching}`,
      pill: "ok",
    };
  }
  if (online && !claude) {
    return {
      id: "degraded",
      label: "Degraded",
      detail: "Claude is not available on this machine.",
      pill: "warn",
    };
  }
  if (online && !repo) {
    return {
      id: "degraded",
      label: "Degraded",
      detail: "No repository is bound yet.",
      pill: "warn",
    };
  }
  if (stale) {
    return {
      id: "degraded",
      label: "Degraded",
      detail: "Connection is weak.",
      pill: "warn",
    };
  }
  return {
    id: "paused",
    label: "Paused",
    detail: "Work paused — this machine is offline.",
    pill: "warn",
  };
}

/**
 * The two rows at the top of the connect door, told apart.
 *
 * They read "Companion — Running · folder ready — ONLINE" directly above
 * "This Mac — Work paused — this Mac is offline — PAUSED", which is one Mac
 * called online and offline at once. Both were true: they measure different
 * things. The companion is the local helper app answering on 127.0.0.1; "This
 * Mac" is `companyMacState` — whether a worker on this Mac is on shift for the
 * company (the plane's heartbeat). So the rows say which thing they measure,
 * and the paused state says what it means rather than "offline".
 *
 * No state is invented: every branch is a rename of one `companyMacState`
 * already returned, or of the companion probe's own `ok`.
 *
 * @param {{ok?:boolean, repo?:string}|null} companion the local probe result
 * @param {{id:string,label:string,detail:string,pill:string}} mac companyMacState()
 */
export function connectDoorRows(companion, mac) {
  const helperOk = Boolean(companion?.ok);
  const paused = mac?.id === "paused";
  return {
    helper: {
      title: "Helper app",
      detail: helperOk
        ? `Running on this machine · ${companion.repo || "folder ready"}`
        : "Not detected on this machine yet",
      label: helperOk ? "Running" : "Waiting",
      ok: helperOk,
    },
    worker: {
      title: "Worker on this machine",
      detail: paused
        ? (helperOk
          ? "Not on shift — the helper app is running, but no worker on this machine is taking the company's work."
          : "Not on shift — no worker on this machine is taking the company's work.")
        : String(mac?.detail || ""),
      label: paused ? "Not on shift" : String(mac?.label || "Unknown"),
      ok: mac?.pill === "ok",
    },
  };
}

/**
 * Connections row shape — same labels as companyMacState.
 * A dead watch is never Connected / Linked.
 */
export function executionWorkerStatus(workspace = {}, environment = null, nowMs = Date.now()) {
  const state = companyMacState({ workspace }, environment, nowMs);
  return {
    connected: state.id === "operational",
    stale: state.id === "degraded",
    statusLabel: state.label,
    detail: state.detail,
  };
}

export function isEngineeringClaudeEmployee(agent) {
  if (!agent) return false;
  const dept = String(agent.department_id || agent.department || "").toLowerCase();
  if (dept !== "engineering") return false;
  const exec = String(agent.executor_uri || agent.executor || agent.bound_executor || "");
  if (!exec.includes("claude-code")) return false;
  return agent.hire_phase === "ready" || !agent.hire_phase;
}

export function agentsFromSnapshot(snapshot) {
  if (!snapshot) return [];
  if (Array.isArray(snapshot.agents)) return snapshot.agents;
  if (Array.isArray(snapshot.team)) return snapshot.team;
  if (Array.isArray(snapshot.team?.agents)) return snapshot.team.agents;
  return [];
}
