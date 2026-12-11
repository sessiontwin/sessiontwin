import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { oauthStore } from "../src/oauth/store.js";
import { pkceValid, sha256Base64Url, verifyAccessToken } from "../src/oauth/crypto.js";
import {
  authorizationServerMetadata,
  protectedResourceMetadata,
} from "../src/oauth/metadata.js";
import { resolveBearer } from "../src/oauth/middleware.js";

function withServer(fn, opts = { oauth: true }) {
  return new Promise((resolve, reject) => {
    const prevUrl = process.env.MCP_PUBLIC_URL;
    process.env.MCP_PUBLIC_URL = "http://127.0.0.1:8787";
    process.env.OAUTH_JWT_SECRET = "test-secret";

    const app = createApp(opts);
    const server = app.listen(0, async () => {
      const port = server.address().port;
      const base = `http://127.0.0.1:${port}`;
      try {
        await fn(base);
        resolve();
      } catch (err) {
        reject(err);
      } finally {
        server.close();
        if (prevUrl === undefined) delete process.env.MCP_PUBLIC_URL;
        else process.env.MCP_PUBLIC_URL = prevUrl;
      }
    });
  });
}

test("PKCE S256 verification", () => {
  const verifier = "test-verifier-12345";
  const challenge = sha256Base64Url(verifier);
  assert.equal(pkceValid(verifier, challenge), true);
  assert.equal(pkceValid("wrong", challenge), false);
});

test("OAuth metadata documents", () => {
  process.env.MCP_PUBLIC_URL = "https://mcp.sessiontwin.ai";
  const pr = protectedResourceMetadata();
  assert.equal(pr.resource, "https://mcp.sessiontwin.ai/mcp");
  assert.ok(pr.authorization_servers.includes("https://mcp.sessiontwin.ai"));

  const as = authorizationServerMetadata();
  assert.equal(as.token_endpoint, "https://mcp.sessiontwin.ai/oauth/token");
  assert.ok(as.code_challenge_methods_supported.includes("S256"));
});

test("DCR and authorization_code token exchange", async () => {
  await withServer(async (base) => {
    const reg = await fetch(`${base}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "test",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        token_endpoint_auth_method: "none",
      }),
    });
    assert.equal(reg.status, 201);
    const client = await reg.json();
    assert.ok(client.client_id);

    const verifier = "pkce-verifier-for-test";
    const challenge = sha256Base64Url(verifier);
    const code = "test-auth-code";
    oauthStore.saveGrant({
      grant_id: "grant-reviewer",
      email: "reviewer@sessiontwin.ai",
      workspace_id: "ws_reviewer",
      upstream_access_token: "upstream-access-token",
      upstream_refresh_token: "upstream-refresh-token",
      upstream_expires_at: Date.now() + 3_600_000,
      expires_at: Date.now() + 3_600_000,
    });
    oauthStore.saveCode({
      code,
      client_id: client.client_id,
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      code_challenge: challenge,
      email: "reviewer@sessiontwin.ai",
      grant_id: "grant-reviewer",
      workspace_id: "ws_reviewer",
      scope: "sessiontwin.read sessiontwin.write offline_access",
      expires_at: Date.now() + 600_000,
    });

    const tokenRes = await fetch(`${base}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: "https://claude.ai/api/mcp/auth_callback",
        client_id: client.client_id,
        code_verifier: verifier,
      }),
    });
    assert.equal(tokenRes.status, 200);
    const tokens = await tokenRes.json();
    assert.equal(tokens.token_type, "Bearer");
    assert.ok(tokens.access_token);
    assert.ok(tokens.refresh_token);

    const payload = await verifyAccessToken(tokens.access_token, "test-secret");
    assert.equal(payload.sub, "reviewer@sessiontwin.ai");
    assert.equal(payload.workspace_id, "ws_reviewer");
    assert.equal(payload.gid, "grant-reviewer");
    assert.equal(payload.b44, undefined, "the upstream session must not be a claim");
    assert.doesNotMatch(JSON.stringify(payload), /upstream-access-token|upstream-refresh-token/);
  });
});

test("MCP requires Bearer when OAuth enabled", async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://claude.ai",
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "initialize", id: 1, params: {} }),
    });
    assert.equal(res.status, 401);
    assert.match(res.headers.get("www-authenticate") || "", /oauth-protected-resource/);
  });
});

/* RE-ANCHORED 2026-09-24. This signed `{ b44: "tok" }` and asserted the
 * middleware handed "tok" to the tools as the session — i.e. it held the
 * upstream credential riding in cleartext claims, which is the defect the door
 * rebuild removed. The capability it guarded (an OAuth JWT resolves to a
 * workspace and an upstream session) is kept, now through the grant id; the
 * old token shape is asserted REFUSED by name, not merely unasserted. */
test("resolveBearer resolves an OAuth JWT through its grant, never through a claim", async () => {
  process.env.OAUTH_JWT_SECRET = "test-secret";
  const { signAccessToken } = await import("../src/oauth/crypto.js");
  oauthStore.saveGrant({
    grant_id: "grant-ws1",
    email: "u@test.com",
    workspace_id: "ws1",
    upstream_access_token: "tok",
    upstream_refresh_token: "rtok",
    upstream_expires_at: Date.now() + 3_600_000,
    expires_at: Date.now() + 3_600_000,
  });
  const jwt = await signAccessToken(
    { sub: "u@test.com", workspace_id: "ws1", gid: "grant-ws1", scope: "sessiontwin.read" },
    "test-secret",
    3600
  );
  const auth = await resolveBearer({ headers: { authorization: `Bearer ${jwt}` } });
  assert.equal(auth.ok, true);
  assert.equal(auth.ctx?.workspaceId, "ws1");
  assert.equal(auth.ctx?.accessToken, "tok");

  const legacy = await signAccessToken(
    { sub: "u@test.com", workspace_id: "ws1", b44: "tok", scope: "sessiontwin.read" },
    "test-secret",
    3600
  );
  const refused = await resolveBearer({ headers: { authorization: `Bearer ${legacy}` } });
  assert.equal(refused.ok, false, "a token minted by the Base44 door still resolved");
  assert.equal(refused.reason, "base44_token_retired");
  assert.equal(refused.ctx, undefined);
});
