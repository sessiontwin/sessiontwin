/**
 * Mission routing — single manifest for CLI, cloud, MCP, and connectors.
 * SessionTwin routes and verifies; executors (Claude/Cursor/worker) run elsewhere.
 */
import {
  findRegisteredRepo,
  isRepoAllowedForWorkspace,
  normalizeRepo,
} from "./github-allow.js";

export const EXECUTORS = {
  CLOUD_WORKER: "agent://worker",
  CLAUDE_CODE: "cli://claude-code",
  CURSOR: "cli://cursor",
  MORNING_FLEET: "cli://morning-fleet",
};

/** @param {string|null|undefined} executor */
export function resolveSource(executor) {
  const e = String(executor || "");
  if (e.startsWith("cli://")) return "cli";
  if (e.startsWith("agent://")) return "cloud";
  return "cloud";
}

/**
 * @param {{ source: string, executor: string, repo?: string|null, path?: string|null }} ctx
 */
export function resolveVerifier(ctx) {
  if (ctx.source === "cli") return "cli://local";
  if (ctx.repo && ctx.path) return "ci://github";
  return "fn://verify";
}

/**
 * @param {object} sr service role client
 * @param {object} input
 */
export async function buildMissionRoute(sr, input) {
  const goal = String(input.goal || "").trim();
  const workspace_id = input.workspace_id;
  const path = input.path ? String(input.path) : null;
  const fleet = Boolean(input.fleet);
  const executor = fleet
    ? EXECUTORS.MORNING_FLEET
    : String(input.executor || EXECUTORS.CLOUD_WORKER);

  let repoName = input.repo ? normalizeRepo(input.repo) : null;
  let registeredRepo = null;

  if (input.repository_id && sr?.entities?.Repository) {
    const row = await sr.entities.Repository.get(input.repository_id).catch(() => null);
    if (row?.status === "active" && row.workspace_id === workspace_id) {
      registeredRepo = row;
      repoName = row.full_name;
    }
  } else if (repoName && sr && workspace_id) {
    registeredRepo = await findRegisteredRepo(sr, workspace_id, repoName);
  }

  const source = resolveSource(executor);
  const wantsCloudRepo = source === "cloud" && Boolean(repoName);
  const verifier = resolveVerifier({ source, executor, repo: repoName, path });

  /** @type {Record<string, unknown>} */
  const manifest = {
    ok: true,
    goal,
    workspace_id,
    source,
    executor,
    verifier,
    platform: executor.includes("://") ? executor.split("://")[1] : executor,
    run_where: source === "cli" ? "local" : "cloud",
    billing: source === "cli" ? "byok" : "workspace",
    repo: repoName,
    repository_id: registeredRepo?.id || null,
    path,
    fleet,
    repo_registered: Boolean(registeredRepo),
    ...(fleet && input.max_streams ? { max_streams: input.max_streams } : {}),
  };

  if (wantsCloudRepo && !path) {
    manifest.ok = false;
    manifest.error = "path is required for cloud repo missions";
    manifest.repo_allowed = false;
    return manifest;
  }

  if (repoName && (path || source === "cli") && sr && workspace_id) {
    const allowed = await isRepoAllowedForWorkspace(sr, workspace_id, repoName);
    manifest.repo_allowed = allowed;
    if (!allowed) {
      manifest.ok = false;
      manifest.error = "repository not registered for this workspace";
    }
  } else {
    manifest.repo_allowed = true;
  }

  return manifest;
}

/** Mission.create fields from a route manifest. */
export function missionFieldsFromRoute(manifest) {
  return {
    source: manifest.source,
    executor: manifest.executor,
    verifier: manifest.verifier,
    ...(manifest.repo ? { repo: manifest.repo } : {}),
    ...(manifest.repository_id ? { repository_id: manifest.repository_id } : {}),
    ...(manifest.path ? { path: manifest.path } : {}),
    ...(manifest.fleet ? { fleet_role: "parent", max_streams: manifest.max_streams ?? 4 } : {}),
  };
}
