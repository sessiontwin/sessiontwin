/**
 * Persist a workspace Gmail connection — shared by workspace action and OAuth callback.
 */
import { encryptGitToken, mailConnectionTokenContext, tokenPrefix } from "./git-token.js";
import { validateGmailRefreshToken } from "./gmail.js";
import { parseGrantedScopes, sendCapabilityOf, sendCapabilityReason } from "./gmail-oauth.js";

/** Sanitize connection for API — never return ciphertext. */
export function publicMailConnection(conn) {
  if (!conn) return null;
  return {
    id: conn.id,
    workspace_id: conn.workspace_id,
    provider: conn.provider,
    auth_type: conn.auth_type,
    gmail_address: conn.gmail_address,
    token_prefix: conn.token_prefix,
    status: conn.status,
    created_date: conn.created_date,
    /* What this connection MAY do, separate from what it has done. A surface
     * that only knew "no reply was sent" could not tell a mailbox nobody has
     * written to from one this deployment is not permitted to write to. */
    granted_scopes: parseGrantedScopes(conn.granted_scopes),
    send_capability: sendCapabilityOf(conn),
    send_capability_reason: sendCapabilityReason(conn),
  };
}

/**
 * @param {object} sr service role client
 * `grantedScopes` is what GOOGLE said it granted, from the token response — not
 * what we asked for. Asking for two scopes and receiving one is a normal
 * outcome of the consent screen, and recording the request instead of the grant
 * is how a connection comes to claim a power it does not have. A caller with no
 * scope information (the paste-a-refresh-token path) records none, which reads
 * downstream as `reconsent_required`.
 *
 * @param {{ workspace: object, ownerEmail: string, members: string[], refreshToken: string, grantedScopes?: string|string[] }} opts
 */
export async function saveGmailConnection(sr, { workspace, ownerEmail, members, refreshToken, grantedScopes }) {
  const token = String(refreshToken || "").trim();
  if (!token) throw new Error("Gmail refresh token is required");

  const validated = await validateGmailRefreshToken(token);
  // Bound to this workspace's mail slot — the blob does not decrypt anywhere else.
  const enc = await encryptGitToken(token, mailConnectionTokenContext({ workspace_id: workspace?.id }));

  const existing = await sr.entities.MailConnection.filter(
    { workspace_id: workspace.id, provider: "gmail", status: "active" },
    "-created_date",
    5,
  );
  for (const old of existing) {
    await sr.entities.MailConnection.update(old.id, { status: "revoked" });
  }

  return sr.entities.MailConnection.create({
    workspace_id: workspace.id,
    owner_email: ownerEmail,
    member_emails: members,
    provider: "gmail",
    auth_type: "oauth_refresh",
    gmail_address: validated.gmail_address,
    token_ciphertext: enc.token_ciphertext,
    token_iv: enc.token_iv,
    token_prefix: tokenPrefix(token),
    granted_scopes: parseGrantedScopes(grantedScopes),
    status: "active",
  });
}
