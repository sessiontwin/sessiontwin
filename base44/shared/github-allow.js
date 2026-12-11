/**
 * Confused-deputy guard: platform GITHUB_TOKEN may only touch allowlisted repos
 * unless ALLOW_ANY_GITHUB_REPO=1 (harness / operator break-glass).
 *
 * Workspace registry: registered Repository rows also grant access for that workspace.
 */

import { normalizeFullName } from "./git-remote.js";

function envGet(k) {
  try { if (typeof Deno !== "undefined" && Deno.env?.get) return Deno.env.get(k); } catch {}
  if (typeof process !== "undefined" && process.env) return process.env[k];
  return undefined;
}

export function normalizeRepo(repo) {
  return normalizeFullName(repo) || String(repo || "").trim().toLowerCase();
}

export function isRepoAllowed(repo) {
  const name = normalizeRepo(repo);
  if (!name || !name.includes("/")) return false;
  if (envGet("ALLOW_ANY_GITHUB_REPO") === "1") return true;
  const raw = envGet("GITHUB_ALLOWED_REPOS") || "";
  const allow = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (allow.length === 0) return false;
  return allow.includes(name);
}

/**
 * Env allowlist OR workspace-registered repo.
 */
export async function isRepoAllowedForWorkspace(sr, workspaceId, repo) {
  const name = normalizeRepo(repo);
  if (!name || !name.includes("/")) return false;
  if (isRepoAllowed(name)) return true;
  if (!sr || !workspaceId) return false;
  const rows = await sr.entities.Repository.filter(
    { workspace_id: workspaceId, full_name: name, status: "active" },
    "-created_date",
    1,
  );
  return rows.length > 0;
}

/**
 * Active hub rows for owner/name across workspaces (webhook has no workspace id).
 */
export async function findActiveReposByFullName(sr, repo) {
  const name = normalizeRepo(repo);
  if (!name || !sr?.entities?.Repository?.filter) return [];
  return sr.entities.Repository.filter(
    { full_name: name, status: "active" },
    "-created_date",
    20,
  );
}

/** Env allowlist OR any active registry row for this repo. */
export async function isRepoAllowedForWebhook(sr, repo) {
  if (isRepoAllowed(repo)) return true;
  try {
    const rows = await findActiveReposByFullName(sr, repo);
    return rows.length > 0;
  } catch {
    return false;
  }
}

/**
 * Resolve registered repository row for a workspace + owner/name.
 */
export async function findRegisteredRepo(sr, workspaceId, repo) {
  const name = normalizeRepo(repo);
  if (!name || !workspaceId || !sr) return null;
  const [row] = await sr.entities.Repository.filter(
    { workspace_id: workspaceId, full_name: name, status: "active" },
    "-created_date",
    1,
  );
  return row || null;
}

export function repoDeniedMessage() {
  return "repository not registered — connect GitHub in Settings and register owner/name, or ask the operator to allowlist GITHUB_ALLOWED_REPOS.";
}
