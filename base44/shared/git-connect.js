/**
 * Persist a workspace GitHub connection — shared by PAT paste and OAuth callback.
 * Token encrypted at rest; prior active connections revoked.
 */
import { githubWhoami } from "./git-github.js";
import {
  encryptGitToken,
  gitConnectionTokenContext,
  tokenPrefix,
} from "./git-token.js";
import {
  hookCapabilityOf,
  hookCapabilityReason,
  parseGitHubGrantedScopes,
} from "./github-oauth.js";

/** Sanitize a GitConnection for API — never return ciphertext. */
export function publicGitConnection(conn) {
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
    /* What this connection MAY do, separate from what it has done. A surface
     * that only knew "no events arrived" could not tell a quiet repository from
     * one this deployment was never permitted to wire up. */
    granted_scopes: parseGitHubGrantedScopes(conn.granted_scopes),
    hook_capability: hookCapabilityOf(conn),
    hook_capability_reason: hookCapabilityReason(conn),
  };
}

/**
 * @param {object} sr
 * @param {{
 *   workspace: object,
 *   ownerEmail: string,
 *   members: string[],
 *   token: string,
 *   authType?: "pat"|"oauth",
 *   grantedScopes?: string|string[],
 * }} opts
 *
 * `grantedScopes` is what GITHUB said it granted — `scope` from the token
 * exchange on the OAuth path. When the caller has none, we still do not guess:
 * `githubWhoami` reads the `X-OAuth-Scopes` response header, which classic PATs
 * carry and fine-grained PATs do not. A credential that tells us nothing
 * records nothing, and nothing reads downstream as `reconsent_required`.
 */
export async function saveGitHubConnection(sr, {
  workspace,
  ownerEmail,
  members,
  token,
  authType = "pat",
  grantedScopes,
}) {
  const access = String(token || "").trim();
  if (!access) throw new Error("GitHub token is required");

  const who = await githubWhoami(access);
  const granted = grantedScopes === undefined || grantedScopes === null
    ? parseGitHubGrantedScopes(who.scopes)
    : parseGitHubGrantedScopes(grantedScopes);
  const enc = await encryptGitToken(
    access,
    gitConnectionTokenContext({ workspace_id: workspace.id }),
  );

  const existing = await sr.entities.GitConnection.filter(
    { workspace_id: workspace.id, provider: "github", status: "active" },
    "-created_date",
    5,
  );
  for (const old of existing || []) {
    await sr.entities.GitConnection.update(old.id, { status: "revoked" });
  }

  return sr.entities.GitConnection.create({
    workspace_id: workspace.id,
    owner_email: ownerEmail,
    member_emails: members,
    provider: "github",
    auth_type: authType === "oauth" ? "oauth" : "pat",
    github_login: who.login,
    token_ciphertext: enc.token_ciphertext,
    token_iv: enc.token_iv,
    token_prefix: tokenPrefix(access),
    granted_scopes: granted,
    status: "active",
  });
}
