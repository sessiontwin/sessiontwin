/**
 * Gmail OAuth v3 — start consent redirect and complete callback.
 *
 * start    → signed state JWT + Google authorization URL
 * callback → verify state, exchange code, persist MailConnection
 */
import { createClientFromRequest } from "npm:@base44/sdk";
import { saveGmailConnection, publicMailConnection } from "./shared/gmail-connect.js";
import {
  resolveSiteOrigin,
  gmailRedirectUri,
  signGmailOAuthState,
  verifyGmailOAuthState,
  buildGmailAuthUrl,
  exchangeGmailAuthCode,
  googleOAuthConfigured,
  googleClientId,
} from "./shared/gmail-oauth.js";

function normEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function memberEmailsList(workspace, userEmail) {
  const members = new Set(workspace.member_emails || []);
  members.add(userEmail);
  if (workspace.owner_email) members.add(workspace.owner_email);
  return [...members];
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user?.email) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const email = normEmail(user.email);
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "").trim();
    const sr = base44.asServiceRole;

    if (action === "start") {
      if (!googleOAuthConfigured()) {
        return Response.json({
          error: "Gmail OAuth is not configured",
          hint: "Operator: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, and register redirect URI /gmail/callback",
        }, { status: 503 });
      }

      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({ error: "only the workspace owner can connect Gmail" }, { status: 403 });
      }

      const origin = resolveSiteOrigin(body);
      const state = await signGmailOAuthState({
        workspaceId: ws.id,
        email,
        origin,
      });
      const redirectUri = gmailRedirectUri(origin);
      const auth_url = buildGmailAuthUrl({
        clientId: googleClientId(),
        redirectUri,
        state,
      });

      return Response.json({ ok: true, auth_url, redirect_uri: redirectUri });
    }

    if (action === "callback") {
      const code = String(body.code || "").trim();
      const state = String(body.state || "").trim();
      if (!code || !state) {
        return Response.json({ error: "code and state are required" }, { status: 400 });
      }

      const payload = await verifyGmailOAuthState(state, { email });
      const ws = await sr.entities.Workspace.get(payload.ws).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }

      const redirectUri = gmailRedirectUri(payload.origin);
      const tokens = await exchangeGmailAuthCode(code, redirectUri);
      const refreshToken = String(tokens.refresh_token || "").trim();
      if (!refreshToken) {
        return Response.json({
          error: "Google did not return a refresh token",
          hint: "Revoke SessionTwin in your Google Account → Security → Third-party access, then connect again.",
        }, { status: 400 });
      }

      const members = memberEmailsList(ws, email);
      const conn = await saveGmailConnection(sr, {
        workspace: ws,
        ownerEmail: email,
        members,
        refreshToken,
        // What Google GRANTED. The consent screen can hand back fewer scopes
        // than were asked for, so this is read from the response rather than
        // assumed from the request.
        grantedScopes: tokens.scope,
      });

      const pub = publicMailConnection(conn);
      return Response.json({
        ok: true,
        connection: pub,
        hint: pub.send_capability === "granted"
          ? "Gmail connected. Email Agent will read this inbox, and can send replies you approve."
          : `Gmail connected for reading. ${pub.send_capability_reason}`,
      });
    }

    return Response.json({ error: "unknown action" }, { status: 400 });
  } catch (e) {
    return Response.json({ error: e?.message || String(e) }, { status: 500 });
  }
});
