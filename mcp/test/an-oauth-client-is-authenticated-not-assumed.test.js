/**
 * AN OAUTH CLIENT IS AUTHENTICATED, NOT ASSUMED.
 *
 * `mcp.sessiontwin.ai` is a 1,522-line OAuth 2.1 authorization server in front
 * of 19 tools that read the founder's Gmail, drive the secretary chain and
 * ANSWER APPROVALS. `docs/open/DECISIONS-2026-09-06.md` #9 records that it had
 * never been audited. Three things this file found and now holds, all of them
 * in `src/oauth/handlers.js`, all measured by driving the real Express app:
 *
 *   1 · A `client_secret` was minted, returned, stored — and never read.
 *       `handleRegister` issues one for `token_endpoint_auth_method:
 *       "client_secret_post"` and `authorizationServerMetadata()` advertises
 *       that method, so a client could believe it held a second factor.
 *       `handleToken` authenticated on `client_id` alone, and a `client_id`
 *       travels in a browser URL bar.
 *
 *   2 · A refresh token was redeemable by ANY client. The refresh grant has no
 *       PKCE — RFC 6749 §6 has none — so the client binding is the whole of
 *       what stands between a leaked refresh token and a session. Registration
 *       is open (RFC 7591), so "another registered client" is one POST away.
 *
 *   3 · `pendingAuth` grew without a bound from the internet. One entry per
 *       `GET /oauth/authorize`, deleted only on a SUCCESSFUL sign-in — a closed
 *       tab or a crawler left one behind for the life of the process, on a
 *       256MB machine.
 *
 * And one promise that was in the metadata and not in the endpoint:
 * `client_id_metadata_document_supported: true` with no code path that could
 * accept a URL as a client_id. That matters here beyond tidiness, because the
 * store is three in-memory `Map`s against `fly.toml`'s `auto_stop_machines =
 * "stop"` / `min_machines_running = 0`: every dynamic registration dies at
 * scale-to-zero, and the published document is the one client identity that
 * survives, because it is derived rather than stored.
 *
 * WHAT THIS FILE DID NOT TOUCH when it was written: the sign-in form then
 * authenticated against `https://base44.app`, the plane the product left on
 * 2026-08-22. That door was rebuilt on Supabase Auth on 2026-09-24 and is held
 * by `the-door-signs-in-through-supabase.test.js`. Codes planted here now
 * name a server-side grant seeded from the fake Supabase Auth in
 * `fake-supabase-auth.js`, because the refresh leg refreshes the upstream
 * session too and must have a real (fake) one to refresh.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { startFakeSupabase, withSupabaseEnv } from "./fake-supabase-auth.js";
import { oauthStore } from "../src/oauth/store.js";
import { sha256Base64Url } from "../src/oauth/crypto.js";
import {
  PENDING_AUTH_MAX,
  pendingAuthSize,
  publishedClientId,
  resolveClient,
} from "../src/oauth/handlers.js";

const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "pkce-verifier-for-this-file-0123456789";
const CHALLENGE = sha256Base64Url(VERIFIER);

async function withServer(fn) {
  const fake = await startFakeSupabase();
  try {
    await withSupabaseEnv(fake, () => new Promise((resolve, reject) => {
      const prevUrl = process.env.MCP_PUBLIC_URL;
      process.env.MCP_PUBLIC_URL = "http://127.0.0.1:8787";
      process.env.OAUTH_JWT_SECRET = "test-secret";
      const server = createApp({ oauth: true }).listen(0, async () => {
        const base = `http://127.0.0.1:${server.address().port}`;
        try {
          await fn(base, fake);
          resolve();
        } catch (err) {
          reject(err);
        } finally {
          server.close();
          if (prevUrl === undefined) delete process.env.MCP_PUBLIC_URL;
          else process.env.MCP_PUBLIC_URL = prevUrl;
        }
      });
    }));
  } finally {
    await fake.close();
  }
}

async function register(base, method) {
  const res = await fetch(`${base}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: `test-${method}`,
      redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: method,
    }),
  });
  assert.equal(res.status, 201);
  return res.json();
}

let planted = 0;

/** Plant a live authorization code for `client`, the way a finished sign-in would. */
function plantCode(client, code, fake) {
  const upstream = fake.issueSession();
  planted += 1;
  const grant_id = `grant-${planted}`;
  oauthStore.saveGrant({
    grant_id,
    email: "founder@sessiontwin.ai",
    workspace_id: "ws_1",
    upstream_access_token: upstream.access_token,
    upstream_refresh_token: upstream.refresh_token,
    upstream_expires_at: Date.now() + 3_600_000,
    expires_at: Date.now() + 3_600_000,
  });
  oauthStore.saveCode({
    code,
    client_id: client.client_id,
    redirect_uri: CLAUDE_CALLBACK,
    code_challenge: CHALLENGE,
    email: "founder@sessiontwin.ai",
    grant_id,
    workspace_id: "ws_1",
    scope: "sessiontwin.read sessiontwin.write offline_access",
    expires_at: Date.now() + 600_000,
  });
}

function tokenRequest(base, params) {
  return fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
}

test("a confidential client's secret is required, and it is the whole difference", async () => {
  await withServer(async (base, fake) => {
    const client = await register(base, "client_secret_post");
    assert.ok(client.client_secret, "registration must still issue the secret it advertises");

    plantCode(client, "code-no-secret", fake);
    const without = await tokenRequest(base, {
      grant_type: "authorization_code",
      code: "code-no-secret",
      redirect_uri: CLAUDE_CALLBACK,
      client_id: client.client_id,
      code_verifier: VERIFIER,
    });
    assert.equal(without.status, 401, "a client_id alone authenticated a confidential client");
    assert.equal((await without.json()).error, "invalid_client");

    plantCode(client, "code-wrong-secret", fake);
    const wrong = await tokenRequest(base, {
      grant_type: "authorization_code",
      code: "code-wrong-secret",
      redirect_uri: CLAUDE_CALLBACK,
      client_id: client.client_id,
      code_verifier: VERIFIER,
      client_secret: "not-the-secret",
    });
    assert.equal(wrong.status, 401);

    plantCode(client, "code-right-secret", fake);
    const right = await tokenRequest(base, {
      grant_type: "authorization_code",
      code: "code-right-secret",
      redirect_uri: CLAUDE_CALLBACK,
      client_id: client.client_id,
      code_verifier: VERIFIER,
      client_secret: client.client_secret,
    });
    assert.equal(right.status, 200, "the honest exchange must still work");
    const tokens = await right.json();
    assert.ok(tokens.access_token && tokens.refresh_token);
  });
});

test("a public client is not asked for a secret it was never given", async () => {
  await withServer(async (base, fake) => {
    const client = await register(base, "none");
    assert.equal(client.client_secret, undefined);
    plantCode(client, "code-public", fake);
    const res = await tokenRequest(base, {
      grant_type: "authorization_code",
      code: "code-public",
      redirect_uri: CLAUDE_CALLBACK,
      client_id: client.client_id,
      code_verifier: VERIFIER,
    });
    assert.equal(res.status, 200);
  });
});

test("PKCE still decides the code leg, secret or no secret", async () => {
  await withServer(async (base, fake) => {
    const client = await register(base, "none");
    plantCode(client, "code-bad-pkce", fake);
    const res = await tokenRequest(base, {
      grant_type: "authorization_code",
      code: "code-bad-pkce",
      redirect_uri: CLAUDE_CALLBACK,
      client_id: client.client_id,
      code_verifier: "wrong-verifier",
    });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error_description || "", /PKCE/);
  });
});

test("a refresh token belongs to the client it was issued to", async () => {
  await withServer(async (base, fake) => {
    const mine = await register(base, "none");
    const theirs = await register(base, "none");
    plantCode(mine, "code-for-refresh", fake);
    const first = await tokenRequest(base, {
      grant_type: "authorization_code",
      code: "code-for-refresh",
      redirect_uri: CLAUDE_CALLBACK,
      client_id: mine.client_id,
      code_verifier: VERIFIER,
    });
    assert.equal(first.status, 200);
    const { refresh_token } = await first.json();

    // The leak: another registered client presents it. Registration is open,
    // so "another registered client" costs one POST.
    const stolen = await tokenRequest(base, {
      grant_type: "refresh_token",
      refresh_token,
      client_id: theirs.client_id,
    });
    assert.equal(stolen.status, 400, "a refresh token was redeemable by any client");
    assert.match((await stolen.json()).error_description || "", /not issued to this client/);

    // And the owner still cannot use it either — it was consumed by the
    // attempt above, which is single-use behaving correctly.
    const replay = await tokenRequest(base, {
      grant_type: "refresh_token",
      refresh_token,
      client_id: mine.client_id,
    });
    assert.equal(replay.status, 400);
  });
});

test("the owner's own refresh works and rotates", async () => {
  await withServer(async (base, fake) => {
    const client = await register(base, "none");
    plantCode(client, "code-rotate", fake);
    const first = await tokenRequest(base, {
      grant_type: "authorization_code",
      code: "code-rotate",
      redirect_uri: CLAUDE_CALLBACK,
      client_id: client.client_id,
      code_verifier: VERIFIER,
    });
    const a = await first.json();
    const second = await tokenRequest(base, {
      grant_type: "refresh_token",
      refresh_token: a.refresh_token,
      client_id: client.client_id,
    });
    assert.equal(second.status, 200);
    const b = await second.json();
    assert.ok(b.refresh_token);
    assert.notEqual(b.refresh_token, a.refresh_token, "the refresh token must rotate");
  });
});

test("the pending-authorization map is bounded under a flood", async () => {
  await withServer(async (base, fake) => {
    const client = await register(base, "none");
    const before = pendingAuthSize();
    const url = (n) =>
      `${base}/oauth/authorize?client_id=${encodeURIComponent(client.client_id)}`
      + `&redirect_uri=${encodeURIComponent(CLAUDE_CALLBACK)}`
      + `&code_challenge=${CHALLENGE}&code_challenge_method=S256&state=s${n}`;

    // Ten past the cap. Every one of these is an unauthenticated GET.
    for (let i = 0; i < PENDING_AUTH_MAX + 10; i += 1) {
      const res = await fetch(url(i), { redirect: "manual" });
      assert.equal(res.status, 302, "an honest authorization must not be refused by the bound");
    }
    assert.ok(
      pendingAuthSize() <= PENDING_AUTH_MAX,
      `pendingAuth grew to ${pendingAuthSize()} from ${before} — the bound is not holding`,
    );
    assert.ok(pendingAuthSize() > 0, "the map must still hold live tickets, or nobody can sign in");
  });
});

test("the client identity this server publishes about itself resolves, and no other URL does", async () => {
  await withServer(async (base, fake) => {
    const id = publishedClientId();
    assert.equal(id, "http://127.0.0.1:8787/oauth-client-metadata.json");

    const resolved = resolveClient(id);
    assert.ok(resolved, "client_id_metadata_document_supported is advertised in the metadata");
    assert.equal(resolved.token_endpoint_auth_method, "none");
    assert.ok(resolved.redirect_uris.includes(CLAUDE_CALLBACK));

    // Nothing is fetched, so a URL this server did not publish is not a client.
    assert.equal(resolveClient("https://evil.example/oauth-client-metadata.json"), null);
    assert.equal(resolveClient("https://claude.ai/oauth-client-metadata.json"), null);
    assert.equal(resolveClient(""), null);

    // …and the authorize endpoint accepts it, which is the thing the metadata
    // promised and the endpoint could not do.
    const good = await fetch(
      `${base}/oauth/authorize?client_id=${encodeURIComponent(id)}`
      + `&redirect_uri=${encodeURIComponent(CLAUDE_CALLBACK)}`
      + `&code_challenge=${CHALLENGE}&code_challenge_method=S256`,
      { redirect: "manual" },
    );
    /* RE-ANCHORED 2026-09-24: an accepted client used to be shown this
     * server's own password form (`action="/oauth/login"`). It is now sent to
     * Supabase Auth; acceptance is the redirect, not a form. */
    assert.equal(good.status, 302);
    assert.ok(
      String(good.headers.get("location") || "").startsWith(`${fake.url}/auth/v1/authorize?`),
      "an accepted client is sent to Supabase Auth",
    );

    const bad = await fetch(
      `${base}/oauth/authorize?client_id=${encodeURIComponent("https://evil.example/oauth-client-metadata.json")}`
      + `&redirect_uri=${encodeURIComponent(CLAUDE_CALLBACK)}`
      + `&code_challenge=${CHALLENGE}&code_challenge_method=S256`,
      { redirect: "manual" },
    );
    assert.equal(bad.status, 400);
  });
});

test("an unregistered client_id is still refused at the token endpoint", async () => {
  await withServer(async (base, fake) => {
    const res = await tokenRequest(base, {
      grant_type: "authorization_code",
      code: "a-code-that-was-never-issued",
      redirect_uri: CLAUDE_CALLBACK,
      client_id: "made-up",
      code_verifier: VERIFIER,
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, "invalid_grant");
  });
});
