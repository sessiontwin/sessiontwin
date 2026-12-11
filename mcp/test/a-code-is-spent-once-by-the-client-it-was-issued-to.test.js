/**
 * A CODE IS SPENT ONCE, BY THE CLIENT IT WAS ISSUED TO, AT THE ADDRESS IT WAS
 * ISSUED FOR, BEFORE IT EXPIRES.
 *
 * `POST /oauth/token` (grant_type=authorization_code, `src/oauth/handlers.js`)
 * trades an MCP authorization code for an access token that resolves to a
 * founder's workspace and upstream Supabase session. Four lines decide whether
 * that trade is safe, and until this file no existing MCP test changed result
 * when any one of them was removed (measured 2026-10-10 in a scratch copy of
 * `mcp/`):
 *
 *   - `OAuthStore.consumeCode` deletes the code it reads   → a code is single use
 *   - `OAuthStore.consumeCode` checks `expires_at`         → a code dies after codeTtlSec
 *   - `handleToken` compares the code's `redirect_uri`     → RFC 6749 §4.1.3
 *   - `handleToken` compares the code's `client_id`        → another client cannot redeem it
 *
 * and one decides whether a code is ever sent somewhere it should not be:
 *
 *   - `handleAuthorizeGet` requires the redirect_uri to be one the client
 *     REGISTERED, not merely one the server's allowlist would accept.
 *
 * Every code here comes through the whole door — MCP authorize → the fake
 * Supabase Auth (`fake-supabase-auth.js`, PKCE enforced as GoTrue enforces it)
 * → MCP callback — so it is the code this server really issues, not a row
 * planted in the store. Every refusal carries the CORRECT PKCE verifier, so
 * PKCE cannot be the thing that refuses it; the guard named in each test is.
 *
 * Both clients below are public (`token_endpoint_auth_method: none`): client
 * authentication passes for both, which is exactly the case where the
 * client_id comparison is the only thing binding a code to its client.
 */
import { test, describe, mock } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { oauthConfig } from "../src/config.js";
import { sha256Base64Url } from "../src/oauth/crypto.js";
import { pendingAuthSize } from "../src/oauth/handlers.js";
import { startFakeSupabase, withSupabaseEnv, passConsent } from "./fake-supabase-auth.js";

const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const LOOPBACK_CALLBACK = "http://localhost:33418/callback";
const UNREGISTERED_CALLBACK = "http://127.0.0.1:40404/callback";
const VERIFIER = "code-binding-pkce-verifier-0123456789-abcdefghijk";
const CHALLENGE = sha256Base64Url(VERIFIER);

async function withDoor(fn) {
  const fake = await startFakeSupabase();
  const prev = { url: process.env.MCP_PUBLIC_URL, secret: process.env.OAUTH_JWT_SECRET };
  process.env.OAUTH_JWT_SECRET = "code-binding-test-secret";
  try {
    await withSupabaseEnv(fake, async () => {
      const server = createApp({ oauth: true });
      const listener = await new Promise((r) => { const l = server.listen(0, "127.0.0.1", () => r(l)); });
      const base = `http://127.0.0.1:${listener.address().port}`;
      process.env.MCP_PUBLIC_URL = base;
      try {
        await fn({ base });
      } finally {
        await new Promise((r) => listener.close(() => r()));
      }
    });
  } finally {
    await fake.close();
    if (prev.url === undefined) delete process.env.MCP_PUBLIC_URL; else process.env.MCP_PUBLIC_URL = prev.url;
    if (prev.secret === undefined) delete process.env.OAUTH_JWT_SECRET; else process.env.OAUTH_JWT_SECRET = prev.secret;
  }
}

async function register(base, redirect_uris, client_name) {
  const res = await fetch(`${base}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name, redirect_uris, token_endpoint_auth_method: "none" }),
  });
  assert.equal(res.status, 201);
  return res.json();
}

function authorizeUrl(base, clientId, redirectUri) {
  return `${base}/oauth/authorize?client_id=${encodeURIComponent(clientId)}`
    + `&redirect_uri=${encodeURIComponent(redirectUri)}`
    + `&code_challenge=${CHALLENGE}&code_challenge_method=S256&state=st`;
}

/** The browser's path, by hand: MCP authorize → Supabase → MCP callback → the client's redirect. Returns the code. */
async function issueCode(base, clientId, redirectUri = CLAUDE_CALLBACK) {
  const authorize = await fetch(authorizeUrl(base, clientId, redirectUri), { redirect: "manual" });
  assert.equal(authorize.status, 302, "the door did not hand off to Supabase Auth");
  const supabase = await fetch(authorize.headers.get("location"), { redirect: "manual" });
  assert.equal(supabase.status, 302);
  // SEC-13: the callback shows the consent page; their Approve is what mints the code.
  const callback = await passConsent(await fetch(supabase.headers.get("location"), { redirect: "manual" }));
  assert.equal(callback.status, 302, "the MCP callback did not issue a code");
  const back = new URL(callback.headers.get("location"));
  assert.equal(`${back.origin}${back.pathname}`, redirectUri);
  const code = back.searchParams.get("code");
  assert.ok(code);
  return code;
}

async function redeem(base, params) {
  const res = await fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code_verifier: VERIFIER, ...params }),
  });
  return { status: res.status, body: await res.json() };
}

function assertInvalidGrant(r, why) {
  assert.equal(r.status, 400, `${why}: answered ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
  assert.equal(r.body.error, "invalid_grant", why);
  assert.equal(r.body.access_token, undefined, `${why}: and an access token was issued`);
}

describe("POST /oauth/token: an authorization code is bound", () => {
  test("a second redemption of the same code is invalid_grant — the first one worked", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base, [CLAUDE_CALLBACK], "replay");
      const code = await issueCode(base, client.client_id);
      const params = { code, redirect_uri: CLAUDE_CALLBACK, client_id: client.client_id };

      const first = await redeem(base, params);
      assert.equal(first.status, 200, "the honest first redemption was refused, so the replay below proves nothing");
      assert.ok(first.body.access_token);

      const second = await redeem(base, params);
      assertInvalidGrant(second, "the same code was redeemed twice");
    });
  });

  test("a code past its expires_at is invalid_grant", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base, [CLAUDE_CALLBACK], "expiry");
      const code = await issueCode(base, client.client_id);
      const ttlMs = oauthConfig().codeTtlSec * 1000;
      assert.ok(ttlMs > 0);
      const realNow = Date.now.bind(Date);
      const skew = mock.method(Date, "now", () => realNow() + ttlMs + 60_000);
      let r;
      try {
        r = await redeem(base, { code, redirect_uri: CLAUDE_CALLBACK, client_id: client.client_id });
      } finally {
        skew.mock.restore();
      }
      assertInvalidGrant(r, `a code redeemed ${oauthConfig().codeTtlSec + 60}s after issue was honoured`);
    });
  });

  test("a redirect_uri other than the one the code was issued for is invalid_grant", async () => {
    await withDoor(async ({ base }) => {
      // BOTH addresses are this client's own registered ones: the only thing
      // wrong is that the code was issued for the other.
      const client = await register(base, [CLAUDE_CALLBACK, LOOPBACK_CALLBACK], "redirect-swap");
      const code = await issueCode(base, client.client_id, CLAUDE_CALLBACK);
      const r = await redeem(base, { code, redirect_uri: LOOPBACK_CALLBACK, client_id: client.client_id });
      assertInvalidGrant(r, "a code issued for one redirect_uri was redeemed at another");
    });
  });

  test("another registered client's client_id, with the correct verifier, is invalid_grant", async () => {
    await withDoor(async ({ base }) => {
      const owner = await register(base, [CLAUDE_CALLBACK], "owner");
      const other = await register(base, [CLAUDE_CALLBACK], "other");
      assert.notEqual(owner.client_id, other.client_id);
      const code = await issueCode(base, owner.client_id);
      const r = await redeem(base, { code, redirect_uri: CLAUDE_CALLBACK, client_id: other.client_id });
      assertInvalidGrant(r, "a code issued to one client was redeemed by another");
    });
  });
});

describe("GET /oauth/authorize: a code is only ever sent where the client registered", () => {
  test("a redirect_uri the client did not register is 400, though the allowlist would admit it", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base, [CLAUDE_CALLBACK], "authorize-redirect");
      // Control: the address IS admissible — another client may register it.
      await register(base, [UNREGISTERED_CALLBACK], "proves-the-address-is-allowlisted");

      const before = pendingAuthSize();
      const res = await fetch(authorizeUrl(base, client.client_id, UNREGISTERED_CALLBACK), { redirect: "manual" });
      const body = await res.text();
      assert.equal(res.status, 400,
        `authorize accepted a redirect_uri the client never registered: ${res.status} ${res.headers.get("location") || body.slice(0, 120)}`);
      assert.equal(res.headers.get("location"), null);
      assert.equal(pendingAuthSize(), before, "a refused authorize still held a sign-in ticket");
    });
  });
});
