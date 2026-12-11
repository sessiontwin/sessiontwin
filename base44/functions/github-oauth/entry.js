/**
 * GitHub OAuth — start consent redirect and complete callback.
 *
 * start    → signed state JWT + GitHub authorization URL
 * callback → verify state, exchange code, persist GitConnection (auth_type: oauth)
 */
import { createClientFromRequest } from "npm:@base44/sdk";
import { saveGitHubConnection, publicGitConnection } from "./shared/git-connect.js";
import {
  resolveSiteOrigin,
  githubRedirectUri,
  signGitHubOAuthState,
  verifyGitHubOAuthState,
  buildGitHubAuthUrl,
  exchangeGitHubAuthCode,
  githubOAuthConfigured,
  githubClientId,
  HOOK_CAPABILITY,
} from "./shared/github-oauth.js";

function normEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function memberEmailsList(workspace, userEmail) {
  const members = new Set(workspace.member_emails || []);
  members.add(userEmail);
  if (workspace.owner_email) members.add(workspace.owner_email);
  return [...members];
}

const publicConnection = publicGitConnection;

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
      if (!githubOAuthConfigured()) {
        return Response.json({
          error: "GitHub OAuth is not configured",
          hint: "Operator: set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET, and register redirect URI /github/callback",
        }, { status: 503 });
      }

      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({ error: "only the workspace owner can connect GitHub" }, { status: 403 });
      }

      const origin = resolveSiteOrigin(body);
      const state = await signGitHubOAuthState({
        workspaceId: ws.id,
        email,
        origin,
      });
      const redirectUri = githubRedirectUri(origin);
      const auth_url = buildGitHubAuthUrl({
        clientId: githubClientId(),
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

      const payload = await verifyGitHubOAuthState(state, { email });
      const ws = await sr.entities.Workspace.get(payload.ws).catch(() => null);
      if (!ws || normEmail(ws.owner_email) !== email) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }

      const redirectUri = githubRedirectUri(payload.origin);
      const tokens = await exchangeGitHubAuthCode(code, redirectUri);
      const accessToken = String(tokens.access_token || "").trim();

      const members = memberEmailsList(ws, email);
      const conn = await saveGitHubConnection(sr, {
        workspace: ws,
        ownerEmail: email,
        members,
        token: accessToken,
        authType: "oauth",
        // What GitHub GRANTED, from the exchange response — never the scope
        // string we asked for. A consent screen where the founder declines the
        // webhook permission must produce a connection that knows it cannot
        // install one.
        grantedScopes: tokens.scope,
      });

      const pub = publicConnection(conn);
      return Response.json({
        ok: true,
        connection: pub,
        hint: pub.hook_capability === HOOK_CAPABILITY.GRANTED
          ? "GitHub connected. Register a repository — the webhook is installed for you."
          : `GitHub connected for reading. ${pub.hook_capability_reason}`,
      });
    }

    return Response.json({ error: "unknown action" }, { status: 400 });
  } catch (e) {
    return Response.json({ error: e?.message || String(e) }, { status: 500 });
  }
});
