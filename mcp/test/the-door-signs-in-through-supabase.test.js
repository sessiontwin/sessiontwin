/**
 * THE DOOR SIGNS IN THROUGH SUPABASE AUTH, AND NEVER ASKS FOR A PASSWORD.
 *
 * Audit 2026-09-17 S5: `mcp.sessiontwin.ai` rendered its own email + password
 * form, posted the password to Base44 through `@base44/sdk`
 * (`src/oauth/handlers.js:1`), kept the Base44 session in an in-memory store,
 * and put that session into the issued JWT as the cleartext claim `b44`. The
 * product left Base44 on 2026-08-21. Rebuilt 2026-09-24; this file holds the
 * rebuild against a FAKE Supabase Auth (`fake-supabase-auth.js`) that
 * enforces PKCE the way GoTrue does:
 *
 *   1. no page this door serves carries a password field, and the authorize
 *      endpoint hands the browser to Supabase Auth;
 *   2. the full PKCE round trip — Claude's pair AND this server's own pair
 *      with Supabase — ends in an MCP token that works;
 *   3. that token carries no upstream credential, in any claim;
 *   4. the Base44 path is refused by name: the password post, and a token the
 *      old door minted;
 *   5. what the in-memory store loses is said to the client by name
 *      (`grant_not_found`, `refresh_token_not_found`), never a silent success;
 *   6. a founder who came through the door never inherits the credential of
 *      whoever runs the server (STWIN_TOKEN, STWIN_ACCESS_TOKEN, cloud.json).
 *
 * WHAT THE TOKEN CANNOT DO YET, and this file asserts it rather than hiding it:
 * on the Supabase plane every tool call is the CLI-token shape, and this
 * server does not send a signed-in founder's session there. A door-issued
 * token therefore reaches the tools and is refused there by name,
 * `founder_session_not_routed`. Routing it is a decision about what Claude may
 * do as the founder (answering approvals among it), and is not made here.
 *
 * WHAT THIS FILE CANNOT SAY: whether the HOSTED Supabase project has the
 * provider enabled and `…/oauth/callback` in its redirect allowlist. Both live
 * in the dashboard, not in this repository, and nothing here reaches it —
 * NOT_MEASURED.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createApp } from "../src/app.js";
import { oauthStore } from "../src/oauth/store.js";
import { sha256Base64Url, verifyAccessToken } from "../src/oauth/crypto.js";
import { pendingAuthSize } from "../src/oauth/handlers.js";
import { resolveBearer } from "../src/oauth/middleware.js";
import { startFakeSupabase, withSupabaseEnv, passConsent } from "./fake-supabase-auth.js";
import { runWithAuth } from "../src/auth-context.js";
import { loadConfig, DEFAULT_API_BASE } from "../src/config.js";
import { SessionTwinClient } from "../src/client.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "claude-side-pkce-verifier-0123456789-abcdefghij";
const CHALLENGE = sha256Base64Url(VERIFIER);
const SECRET = "door-test-secret";

async function withDoor(fn, fakeOpts = {}, { configured = true } = {}) {
  const fake = await startFakeSupabase(fakeOpts);
  const prev = { url: process.env.MCP_PUBLIC_URL, secret: process.env.OAUTH_JWT_SECRET };
  process.env.OAUTH_JWT_SECRET = SECRET;
  const run = async () => {
    const server = createApp({ oauth: true });
    const listener = await new Promise((r) => { const l = server.listen(0, () => r(l)); });
    const base = `http://127.0.0.1:${listener.address().port}`;
    // The callback URL Supabase is told to return to must be this listener.
    process.env.MCP_PUBLIC_URL = base;
    try {
      await fn({ base, fake });
    } finally {
      await new Promise((r) => listener.close(() => r()));
    }
  };
  try {
    if (configured) await withSupabaseEnv(fake, run);
    else await run();
  } finally {
    await fake.close();
    if (prev.url === undefined) delete process.env.MCP_PUBLIC_URL; else process.env.MCP_PUBLIC_URL = prev.url;
    if (prev.secret === undefined) delete process.env.OAUTH_JWT_SECRET; else process.env.OAUTH_JWT_SECRET = prev.secret;
  }
}

async function register(base) {
  const res = await fetch(`${base}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "door-test", redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: "none" }),
  });
  assert.equal(res.status, 201);
  return res.json();
}

function authorizeUrl(base, clientId, state = "st-1") {
  return `${base}/oauth/authorize?client_id=${encodeURIComponent(clientId)}`
    + `&redirect_uri=${encodeURIComponent(CLAUDE_CALLBACK)}`
    + `&code_challenge=${CHALLENGE}&code_challenge_method=S256&state=${state}`;
}

/** Walk the browser's path by hand: MCP authorize → Supabase → MCP callback. Returns each hop. */
async function signIn(base, clientId) {
  const authorize = await fetch(authorizeUrl(base, clientId), { redirect: "manual" });
  const toSupabase = authorize.headers.get("location");
  const supabase = toSupabase ? await fetch(toSupabase, { redirect: "manual" }) : null;
  const toCallback = supabase?.headers.get("location") || null;
  // SEC-13: the callback shows the consent page; their Approve is what mints the code.
  const callback = toCallback ? await passConsent(await fetch(toCallback, { redirect: "manual" })) : null;
  return { authorize, toSupabase, supabase, toCallback, callback };
}

function tokenRequest(base, params) {
  return fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
}

async function fullSignIn(base) {
  const client = await register(base);
  const hops = await signIn(base, client.client_id);
  const back = new URL(hops.callback.headers.get("location"));
  const res = await tokenRequest(base, {
    grant_type: "authorization_code",
    code: back.searchParams.get("code"),
    redirect_uri: CLAUDE_CALLBACK,
    client_id: client.client_id,
    code_verifier: VERIFIER,
  });
  assert.equal(res.status, 200, "the honest round trip must end in tokens");
  return { client, hops, back, tokens: await res.json() };
}

function decodeJwtParts(jwt) {
  return jwt.split(".").slice(0, 2).map((p) => Buffer.from(p, "base64url").toString("utf8")).join("\n");
}

describe("1. no password is ever collected by this server", () => {
  test("authorize redirects to Supabase Auth and serves no form, no password field", async () => {
    await withDoor(async ({ base, fake }) => {
      const client = await register(base);
      const res = await fetch(authorizeUrl(base, client.client_id), { redirect: "manual" });
      assert.equal(res.status, 302, "the authorize endpoint rendered a page instead of handing off to Supabase Auth");
      const body = await res.text();
      assert.doesNotMatch(body, /password/i);
      assert.doesNotMatch(body, /<form/i);

      const to = new URL(res.headers.get("location"));
      assert.equal(`${to.origin}${to.pathname}`, `${fake.url}/auth/v1/authorize`);
      assert.equal(to.searchParams.get("provider"), "google");
      assert.equal(to.searchParams.get("code_challenge_method"), "s256");
      assert.ok(to.searchParams.get("code_challenge"));
      assert.notEqual(to.searchParams.get("code_challenge"), CHALLENGE,
        "Claude's challenge was forwarded upstream — the Supabase leg must be bound to THIS server's own verifier");
      const back = new URL(to.searchParams.get("redirect_to"));
      assert.equal(`${back.origin}${back.pathname}`, `${base}/oauth/callback`);
      assert.ok(back.searchParams.get("ticket"));
    });
  });

  test("the handler source neither imports @base44/sdk nor renders a password input", () => {
    const src = readFileSync(join(HERE, "..", "src", "oauth", "handlers.js"), "utf8");
    assert.doesNotMatch(src, /from\s+["']@base44\/sdk["']/);
    assert.doesNotMatch(src, /type=["']password["']/);
    assert.doesNotMatch(src, /loginViaEmailPassword/);
  });

  test("an unconfigured server refuses by name, says what to set, and holds no ticket", async () => {
    const keys = ["MCP_SUPABASE_ANON_KEY", "MCP_SUPABASE_PROVIDER"];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    for (const k of keys) delete process.env[k];
    try {
      await withDoor(async ({ base }) => {
        const client = await register(base);
        const before = pendingAuthSize();
        const res = await fetch(authorizeUrl(base, client.client_id), { redirect: "manual" });
        assert.equal(res.status, 503);
        assert.equal(res.headers.get("x-sessiontwin-refusal"), "supabase_auth_not_configured");
        const body = await res.text();
        assert.match(body, /MCP_SUPABASE_ANON_KEY/);
        assert.match(body, /MCP_SUPABASE_PROVIDER/);
        assert.doesNotMatch(body, /password/i);
        assert.equal(pendingAuthSize(), before, "a server that cannot finish a sign-in held state for one");
      }, {}, { configured: false });
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });
});

describe("2. the PKCE round trip, both legs", () => {
  test("Supabase code → server verifier → Supabase session → MCP code → Claude verifier → MCP token", async () => {
    await withDoor(async ({ base, fake }) => {
      const { hops, back, tokens } = await fullSignIn(base);
      assert.equal(hops.supabase.status, 302);
      assert.equal(hops.callback.status, 302);
      assert.equal(`${back.origin}${back.pathname}`, CLAUDE_CALLBACK);
      assert.equal(back.searchParams.get("state"), "st-1", "the client's state must come back untouched");
      // RFC 9207: the code redirect names the issuer, and the metadata says so.
      assert.equal(back.searchParams.get("iss"), base, "the code redirect carries no RFC 9207 iss");
      const meta = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
      assert.equal(meta.issuer, back.searchParams.get("iss"));
      assert.equal(meta.authorization_response_iss_parameter_supported, true);
      assert.equal(tokens.token_type, "Bearer");
      assert.ok(tokens.refresh_token);

      // The server's own leg: the verifier it sent hashes to the challenge it gave Supabase.
      const authorizeCall = fake.calls.find((c) => c.path === "/auth/v1/authorize");
      const exchange = fake.calls.find((c) => c.path === "/auth/v1/token" && c.query.grant_type === "pkce");
      assert.ok(exchange, "no PKCE exchange reached Supabase");
      assert.equal(sha256Base64Url(exchange.body.code_verifier), authorizeCall.query.code_challenge);
      assert.notEqual(exchange.body.code_verifier, VERIFIER, "Claude's verifier must never reach Supabase");

      // The plane's ensure was called with the USER's JWT, so the plane — not this server — admits them.
      const ensure = fake.calls.find((c) => c.path === "/functions/v1/workspace");
      assert.equal(ensure.body.action, "ensure");
      assert.match(String(ensure.headers.authorization), /^Bearer sb-access-/);

      // Nothing that left this server carried a password.
      for (const c of fake.calls) assert.doesNotMatch(c.raw + JSON.stringify(c.query), /password/i);

      const payload = await verifyAccessToken(tokens.access_token, SECRET);
      assert.equal(payload.sub, "founder@sessiontwin.ai");
      assert.equal(payload.workspace_id, "ws_fake");
    });
  });

  test("a wrong Claude verifier is refused after an honest Supabase leg", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const hops = await signIn(base, client.client_id);
      const code = new URL(hops.callback.headers.get("location")).searchParams.get("code");
      const res = await tokenRequest(base, {
        grant_type: "authorization_code", code, redirect_uri: CLAUDE_CALLBACK,
        client_id: client.client_id, code_verifier: "not-the-verifier",
      });
      assert.equal(res.status, 400);
      assert.match((await res.json()).error_description, /PKCE/);
    });
  });

  test("a replayed callback is refused by name and mints no second code", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const hops = await signIn(base, client.client_id);
      assert.equal(hops.callback.status, 302);
      const again = await fetch(hops.toCallback, { redirect: "manual" });
      assert.equal(again.status, 400);
      assert.equal(again.headers.get("x-sessiontwin-refusal"), "authorization_session_lost");
      assert.equal(again.headers.get("location"), null);
    });
  });

  test("a Supabase error on the way back is named, not swallowed", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const res = await fetch(authorizeUrl(base, client.client_id), { redirect: "manual" });
      const back = new URL(new URL(res.headers.get("location")).searchParams.get("redirect_to"));
      back.searchParams.set("error", "access_denied");
      back.searchParams.set("error_description", "User <b>cancelled</b>");
      const cb = await fetch(back, { redirect: "manual" });
      assert.equal(cb.status, 401);
      assert.equal(cb.headers.get("x-sessiontwin-refusal"), "supabase_sign_in_refused");
      const html = await cb.text();
      assert.match(html, /User &lt;b&gt;cancelled&lt;\/b&gt;/, "an upstream message reached the page unescaped");
    });
  });

  test("the plane's invite-only refusal reaches the founder by name, and no code is issued", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const hops = await signIn(base, client.client_id);
      assert.equal(hops.callback.status, 403);
      assert.equal(hops.callback.headers.get("x-sessiontwin-refusal"), "workspace_refused");
      assert.match(await hops.callback.text(), /invite-only/);
      assert.equal(hops.callback.headers.get("location"), null);
    }, { refuseEmail: "founder@sessiontwin.ai" });
  });
});

describe("3. the MCP token carries no upstream credential", () => {
  test("neither the Supabase access token nor its refresh token appears anywhere in the JWT", async () => {
    await withDoor(async ({ base, fake }) => {
      const { tokens } = await fullSignIn(base);
      const issued = fake.calls.filter((c) => c.path === "/auth/v1/token").length;
      assert.ok(issued >= 1);
      const decoded = decodeJwtParts(tokens.access_token);
      assert.doesNotMatch(decoded, /sb-access-|sb-refresh-/, "an upstream token is readable from the MCP token");
      const payload = await verifyAccessToken(tokens.access_token, SECRET);
      assert.equal(payload.b44, undefined);
      assert.ok(payload.gid, "the token must name its grant");

      // …and it still WORKS: the middleware resolves the grant to the upstream session.
      const auth = await resolveBearer({ headers: { authorization: `Bearer ${tokens.access_token}` } });
      assert.equal(auth.ok, true);
      assert.match(auth.ctx.accessToken, /^sb-access-/);
      assert.equal(auth.ctx.workspaceId, "ws_fake");
      assert.equal(auth.ctx.cliToken, null);
    });
  });

  test("refresh rotates the Supabase session too, and the new MCP token resolves to the new one", async () => {
    await withDoor(async ({ base }) => {
      const { client, tokens } = await fullSignIn(base);
      const first = await resolveBearer({ headers: { authorization: `Bearer ${tokens.access_token}` } });
      const res = await tokenRequest(base, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
      assert.equal(res.status, 200);
      const next = await res.json();
      assert.notEqual(next.refresh_token, tokens.refresh_token);
      const second = await resolveBearer({ headers: { authorization: `Bearer ${next.access_token}` } });
      assert.equal(second.ok, true);
      assert.notEqual(second.ctx.accessToken, first.ctx.accessToken, "the upstream session was not refreshed");
      assert.doesNotMatch(decodeJwtParts(next.access_token), /sb-access-|sb-refresh-/);
    });
  });

  test("a refresh Supabase refuses is refused by the same name, and the grant is dropped", async () => {
    await withDoor(async ({ base, fake }) => {
      const { client, tokens } = await fullSignIn(base);
      fake.revokeAll();
      const res = await tokenRequest(base, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.equal(body.error, "invalid_grant");
      assert.match(body.error_description, /^upstream_refresh_failed:/);
      const after = await resolveBearer({ headers: { authorization: `Bearer ${tokens.access_token}` } });
      assert.equal(after.reason, "grant_not_found", "a grant Supabase refused kept working here");
    });
  });
});

describe("4. the Base44 path is refused by name", () => {
  test("the old password post answers 410 base44_login_retired and serves no form", async () => {
    await withDoor(async ({ base, fake }) => {
      const res = await fetch(`${base}/oauth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ticket: "t", email: "a@b.c", password: "hunter2" }),
        redirect: "manual",
      });
      assert.equal(res.status, 410);
      assert.equal(res.headers.get("x-sessiontwin-refusal"), "base44_login_retired");
      const html = await res.text();
      assert.doesNotMatch(html, /<form|type="password"|hunter2/);
      assert.equal(fake.calls.length, 0, "the refused password post reached an upstream");
    });
  });

  test("a token minted by the Base44 door is refused at /mcp with its name in the challenge", async () => {
    await withDoor(async ({ base }) => {
      const { signAccessToken } = await import("../src/oauth/crypto.js");
      const legacy = await signAccessToken({ sub: "a@b.c", workspace_id: "ws", b44: "base44-session", scope: "sessiontwin.read" }, SECRET, 3600);
      const res = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://claude.ai", Authorization: `Bearer ${legacy}` },
        body: JSON.stringify({ jsonrpc: "2.0", method: "initialize", id: 1, params: {} }),
      });
      assert.equal(res.status, 401);
      assert.match(res.headers.get("www-authenticate") || "", /base44_token_retired/);
      assert.equal((await res.json()).reason, "base44_token_retired");
    });
  });
});

describe("5. what the in-memory store loses is said to the client", () => {
  test("a token whose grant is gone is a named 401 at /mcp, not an empty session", async () => {
    await withDoor(async ({ base }) => {
      const { tokens } = await fullSignIn(base);
      const { gid } = await verifyAccessToken(tokens.access_token, SECRET);
      oauthStore.dropGrant(gid); // what a restart does to every grant
      const res = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://claude.ai", Authorization: `Bearer ${tokens.access_token}` },
        body: JSON.stringify({ jsonrpc: "2.0", method: "initialize", id: 1, params: {} }),
      });
      assert.equal(res.status, 401);
      assert.match(res.headers.get("www-authenticate") || "", /grant_not_found/);
      assert.match(res.headers.get("www-authenticate") || "", /resource_metadata=/);
      const body = await res.json();
      assert.equal(body.reason, "grant_not_found");
      assert.match(body.error_description, /restarted/);
    });
  });

  test("a refresh against a lost grant, or a lost refresh token, is refused by name", async () => {
    await withDoor(async ({ base }) => {
      const { client, tokens } = await fullSignIn(base);
      const { gid } = await verifyAccessToken(tokens.access_token, SECRET);
      oauthStore.dropGrant(gid);
      const lostGrant = await tokenRequest(base, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
      assert.equal(lostGrant.status, 400);
      assert.match((await lostGrant.json()).error_description, /^grant_not_found:/);

      const unknown = await tokenRequest(base, { grant_type: "refresh_token", refresh_token: "issued-before-a-restart", client_id: client.client_id });
      assert.equal(unknown.status, 400);
      assert.match((await unknown.json()).error_description, /^refresh_token_not_found:/);
    });
  });
});

describe("6. a founder who came through the door is not the operator", () => {
  test("an OAuth context never falls back to the server's own credentials", async () => {
    const keys = ["STWIN_TOKEN", "STWIN_ACCESS_TOKEN", "STWIN_WORKSPACE_ID", "STWIN_API_BASE"];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    process.env.STWIN_TOKEN = "stwin_the_operators_own_token";
    process.env.STWIN_ACCESS_TOKEN = "the-operators-session";
    process.env.STWIN_WORKSPACE_ID = "ws_operator";
    delete process.env.STWIN_API_BASE;
    try {
      const cfg = await runWithAuth(
        { principal: "oauth", accessToken: "sb-access-founder", workspaceId: "ws_founder", cliToken: null, sub: "f@x.y" },
        async () => loadConfig({ cloud: { token: "stwin_from_cloud_json", workspace_id: "ws_cloud" } }),
      );
      assert.equal(cfg.cliToken, null, "an OAuth principal inherited the operator's CLI token");
      assert.equal(cfg.accessToken, "sb-access-founder");
      assert.equal(cfg.workspaceId, "ws_founder");

      // CONTROL: the operator's own run (no auth context at all — stdio, or
      // `--http --no-oauth`) still reads the environment. (Rewritten at the
      // merge with main: this used `runWithAuth({})`, an empty context without
      // `principal`, as "the operator". Main's rule is that ANY context carries
      // only its own credentials, and mcpAuthMiddleware now publishes no context
      // on the unauthenticated path, so the operator is the context-less call.)
      const op = loadConfig({ cloud: null });
      assert.equal(op.cliToken, "stwin_the_operators_own_token");
      assert.equal(op.workspaceId, "ws_operator");
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });

  test("on the Supabase plane a door-issued session is refused at the tool by name, before any request", async () => {
    let fetched = 0;
    const prev = globalThis.fetch;
    globalThis.fetch = async () => { fetched += 1; return { ok: true, status: 200, json: async () => ({}) }; };
    try {
      const api = new SessionTwinClient({ cliToken: null, accessToken: "sb-access-founder", workspaceId: "ws_founder", apiBase: DEFAULT_API_BASE });
      await assert.rejects(() => api.workspace("missions"), (err) => {
        assert.equal(err.reason, "founder_session_not_routed");
        assert.match(err.message, /CLI token required/);
        assert.doesNotMatch(err.message, /base44/i);
        return true;
      });
      assert.equal(fetched, 0);
    } finally {
      globalThis.fetch = prev;
    }
  });
});
