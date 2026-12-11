/**
 * A SIGN-IN OUTLIVES THE PROCESS THAT MADE IT (2026-11-09).
 *
 * SUBMISSION.md listed it as FAIL: grants, codes and refresh tokens lived in
 * process memory, and `fly.toml` scales to zero, so every restart or deploy
 * signed every user out. The MCP refresh token is now the grant SEALED
 * (AES-256-GCM under an HKDF key from OAUTH_JWT_SECRET, AAD naming this
 * issuer). After a restart the refresh leg opens it, asks Supabase to refresh
 * the session from the sealed upstream refresh token, and holds a new grant.
 *
 * "Restart" here is the in-memory store emptied and a new app listening with
 * the same secret and MCP_PUBLIC_URL. A real second process is NOT exercised.
 *
 * Supabase is the fake GoTrue (test/fake-supabase-auth.js), reached through a
 * `fetch` routed so the project host's /auth/v1/* goes to it and
 * /functions/v1/* goes to a fake plane in this file. Nothing leaves 127.0.0.1.
 */
import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createApp } from "../src/app.js";
import { createSessionTwinMcpServer } from "../src/server.js";
import { runWithAuth } from "../src/auth-context.js";
import { resolveBearer } from "../src/oauth/middleware.js";
import { OAuthStore, oauthStore } from "../src/oauth/store.js";
import { sealRefreshToken, sha256Base64Url, verifyAccessToken } from "../src/oauth/crypto.js";
import { UPSTREAM_SKEW_MS } from "../src/oauth/upstream.js";
import { startFakeSupabase, FAKE_ANON, passConsent } from "./fake-supabase-auth.js";

const PROJECT_HOST = "exampleprojectref000.supabase.co";
const SECRET = "sign-in-outlives-the-process-secret";
const MEMBER = "member@example.com";
const WS = "ws_member";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "outlives-test-pkce-verifier-0123456789-abcdefghij";

const ENV_KEYS = [
  "OAUTH_JWT_SECRET", "MCP_PUBLIC_URL", "MCP_SUPABASE_URL", "MCP_SUPABASE_ANON_KEY", "MCP_SUPABASE_PROVIDER",
  "STWIN_API_BASE", "STWIN_TOKEN", "STWIN_ACCESS_TOKEN", "STWIN_WORKSPACE_ID",
];

let fake;
let realFetch;
let saved;
let listener;
let base;
/** MCP_PUBLIC_URL: the issuer. It stays put across a restart; the listening port need not. */
let issuer;
let planeCalls;

async function fakePlane(fn, init) {
  const headers = init?.headers || {};
  const bearer = String(headers.Authorization || headers.authorization || "").replace(/^Bearer\s+/i, "");
  const body = JSON.parse(String(init?.body || "{}"));
  planeCalls.push({ fn, bearer, body });
  const reply = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
  const who = await realFetch(`${fake.url}/auth/v1/user`, { headers: { Authorization: `Bearer ${bearer}`, apikey: FAKE_ANON } });
  if (!who.ok) return reply(401, { error: "Unauthorized — unsupported bearer" });
  if (fn === "workspace" && body.action === "ensure") return reply(200, { ok: true, workspace: { id: WS } });
  if (body.workspace_id && body.workspace_id !== WS) return reply(403, { error: "workspace_id does not match token" });
  return reply(200, { ok: true, workspace_id: WS, action: body.action ?? null });
}

async function listen() {
  listener = await new Promise((r) => { const l = createApp({ oauth: true }).listen(0, "127.0.0.1", () => r(l)); });
  base = `http://127.0.0.1:${listener.address().port}`;
}

async function stop() {
  if (listener) await new Promise((r) => listener.close(() => r()));
  listener = null;
}

/** The restart: every in-memory map empty, a new app, the same issuer and secret. */
async function restart() {
  await stop();
  Object.assign(oauthStore, new OAuthStore());
  await listen();
}

function upstreamRefreshCalls() {
  return fake.calls.filter((c) => c.path === "/auth/v1/token" && c.query.grant_type === "refresh_token").length;
}

before(async () => {
  fake = await startFakeSupabase({ email: MEMBER });
  realFetch = globalThis.fetch;
});

after(async () => { await fake.close(); });

beforeEach(async () => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.OAUTH_JWT_SECRET = SECRET;
  process.env.MCP_SUPABASE_URL = `https://${PROJECT_HOST}`;
  process.env.MCP_SUPABASE_ANON_KEY = FAKE_ANON;
  process.env.MCP_SUPABASE_PROVIDER = "google";
  delete process.env.STWIN_API_BASE;
  delete process.env.STWIN_TOKEN;
  delete process.env.STWIN_ACCESS_TOKEN;
  delete process.env.STWIN_WORKSPACE_ID;
  planeCalls = [];
  globalThis.fetch = async (input, init) => {
    const u = new URL(String(input));
    if (u.hostname === "127.0.0.1") return realFetch(input, init);
    if (u.host !== PROJECT_HOST) throw new Error(`no network in this file: ${u}`);
    if (u.pathname.startsWith("/auth/v1/")) return realFetch(`${fake.url}${u.pathname}${u.search}`, init);
    const m = u.pathname.match(/^\/functions\/v1\/([a-z_-]+)$/);
    if (m) return fakePlane(m[1], init);
    throw new Error(`no such path on the fake project: ${u.pathname}`);
  };
  await listen();
  issuer = base;
  process.env.MCP_PUBLIC_URL = issuer;
  Object.assign(oauthStore, new OAuthStore());
});

afterEach(async () => {
  await stop();
  globalThis.fetch = realFetch;
  Object.assign(oauthStore, new OAuthStore());
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

async function register() {
  const res = await fetch(`${base}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "outlives", redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: "none" }),
  });
  assert.equal(res.status, 201);
  return res.json();
}

function tokenRequest(params) {
  return fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
}

/** The whole browser path, then the code exchange. */
async function signIn() {
  const client = await register();
  const authorize = await fetch(`${base}/oauth/authorize?client_id=${encodeURIComponent(client.client_id)}`
    + `&redirect_uri=${encodeURIComponent(CLAUDE_CALLBACK)}&code_challenge=${sha256Base64Url(VERIFIER)}`
    + "&code_challenge_method=S256&state=s", { redirect: "manual" });
  assert.equal(authorize.status, 302);
  const supa = await fetch(authorize.headers.get("location"), { redirect: "manual" });
  // SEC-13: the callback shows the consent page; their Approve is what mints the code.
  const cb = await passConsent(await fetch(supa.headers.get("location"), { redirect: "manual" }));
  assert.equal(cb.status, 302, `callback refused: ${cb.headers.get("x-sessiontwin-refusal")}`);
  const code = new URL(cb.headers.get("location")).searchParams.get("code");
  const res = await tokenRequest({
    grant_type: "authorization_code", code, redirect_uri: CLAUDE_CALLBACK, client_id: client.client_id, code_verifier: VERIFIER,
  });
  assert.equal(res.status, 200);
  return { client, tokens: await res.json() };
}

async function refresh(refresh_token, client_id) {
  const res = await tokenRequest({ grant_type: "refresh_token", refresh_token, client_id });
  return { status: res.status, body: await res.json() };
}

async function toolCall(accessToken) {
  const auth = await resolveBearer({ headers: { authorization: `Bearer ${accessToken}` } });
  assert.equal(auth.ok, true, `the door refused the token: ${JSON.stringify(auth)}`);
  return runWithAuth(auth.ctx, async () => {
    const server = createSessionTwinMcpServer();
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "outlives-test", version: "0.0.0" });
    await Promise.all([server.connect(st), client.connect(ct)]);
    try {
      return await client.callTool({ name: "sessiontwin_get_brief", arguments: {} });
    } finally {
      await client.close();
      await server.close();
    }
  });
}

/** The current upstream refresh token of the grant an access token names. */
async function upstreamRefreshOf(accessToken) {
  const { gid } = await verifyAccessToken(accessToken, SECRET);
  return oauthStore.getGrant(gid).upstream_refresh_token;
}

describe("1. a restart keeps their signed in", () => {
  it("restart, then refresh: new tokens, a new grant, and a tool call that reaches the plane as them", async () => {
    const { client, tokens } = await signIn();
    const before = await verifyAccessToken(tokens.access_token, SECRET);

    await restart();

    // Their old access token names a grant this process never held: 401, and the user refreshes.
    const stale = await resolveBearer({ headers: { authorization: `Bearer ${tokens.access_token}` } });
    assert.equal(stale.reason, "grant_not_found");

    const calls = upstreamRefreshCalls();
    const r = await refresh(tokens.refresh_token, client.client_id);
    assert.equal(r.status, 200, `refresh after restart refused: ${JSON.stringify(r.body)}`);
    assert.equal(upstreamRefreshCalls() - calls, 1, "the Supabase session was not refreshed from the sealed token");
    assert.notEqual(r.body.refresh_token, tokens.refresh_token);

    const after = await verifyAccessToken(r.body.access_token, SECRET);
    assert.equal(after.sub, MEMBER);
    assert.equal(after.workspace_id, WS);
    assert.notEqual(after.gid, before.gid, "the pre-restart grant id was revived");

    const result = await toolCall(r.body.access_token);
    assert.equal(result.isError, undefined, `refused: ${result.content?.[0]?.text}`);
    assert.equal(planeCalls.at(-1).fn, "workspace");
    assert.equal(planeCalls.at(-1).bearer, oauthStore.getGrant(after.gid).upstream_access_token);
    assert.equal(planeCalls.at(-1).body.workspace_id, WS);

    // …and the new refresh token works in this process, the ordinary way.
    const again = await refresh(r.body.refresh_token, client.client_id);
    assert.equal(again.status, 200);
  });

  it("two restarts in a row: the token issued after the first carries them through the second", async () => {
    const { client, tokens } = await signIn();
    await restart();
    const one = await refresh(tokens.refresh_token, client.client_id);
    assert.equal(one.status, 200);
    await restart();
    const two = await refresh(one.body.refresh_token, client.client_id);
    assert.equal(two.status, 200, JSON.stringify(two.body));
  });
});

describe("2. only a token this server sealed, for this client, in time", () => {
  it("a tampered sealed token is refused, and Supabase is not asked", async () => {
    const { client, tokens } = await signIn();
    await restart();
    const t = tokens.refresh_token;
    const i = Math.floor(t.length / 2);
    const tampered = t.slice(0, i) + (t[i] === "A" ? "B" : "A") + t.slice(i + 1);
    const calls = upstreamRefreshCalls();
    const r = await refresh(tampered, client.client_id);
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "invalid_grant");
    assert.match(r.body.error_description, /^refresh_token_not_found:/);
    assert.equal(upstreamRefreshCalls(), calls);
  });

  it("a token sealed under another secret is refused", async () => {
    const { tokens } = await signIn();
    process.env.OAUTH_JWT_SECRET = "another-servers-secret";
    await restart();
    // The client_id is signed with the old secret too; present the right one for the new secret's view.
    const r = await refresh(tokens.refresh_token, "any");
    assert.equal(r.status, 400);
    assert.match(r.body.error_description, /^refresh_token_not_found:/);
  });

  it("a token sealed under another secret is refused even when everything else in it is right", async () => {
    const { client } = await signIn();
    await restart();
    const s = fake.issueSession(MEMBER);
    const foreign = sealRefreshToken({
      v: 1, fid: "fam-foreign", sub: MEMBER, workspace_id: WS, client_id: client.client_id, scope: "x",
      upstream_refresh_token: s.refresh_token, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
    }, "another-servers-secret", issuer);
    const r = await refresh(foreign, client.client_id);
    assert.equal(r.status, 400);
    assert.match(r.body.error_description, /^refresh_token_not_found:/);
  });

  it("a token sealed for another issuer is refused", async () => {
    const { client } = await signIn();
    await restart();
    const s = fake.issueSession(MEMBER);
    const foreign = sealRefreshToken({
      v: 1, fid: "fam-issuer", sub: MEMBER, workspace_id: WS, client_id: client.client_id, scope: "x",
      upstream_refresh_token: s.refresh_token, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
    }, SECRET, "https://another-issuer.example");
    const r = await refresh(foreign, client.client_id);
    assert.equal(r.status, 400);
    assert.match(r.body.error_description, /^refresh_token_not_found:/);
  });

  it("an expired sealed token is refused, even though Supabase would still refresh what it holds", async () => {
    const { client } = await signIn();
    await restart();
    const s = fake.issueSession(MEMBER);
    const expired = sealRefreshToken({
      v: 1, fid: "fam-expired", sub: MEMBER, workspace_id: WS, client_id: client.client_id, scope: "x",
      upstream_refresh_token: s.refresh_token, iat: Math.floor(Date.now() / 1000) - 7200, exp: Math.floor(Date.now() / 1000) - 1,
    }, SECRET, issuer);
    const calls = upstreamRefreshCalls();
    const r = await refresh(expired, client.client_id);
    assert.equal(r.status, 400);
    assert.match(r.body.error_description, /^refresh_token_not_found:/);
    assert.equal(upstreamRefreshCalls(), calls);
  });

  it("a sealed token presented by another client is refused, and spent", async () => {
    const { client, tokens } = await signIn();
    const other = await register();
    await restart();
    const calls = upstreamRefreshCalls();
    const r = await refresh(tokens.refresh_token, other.client_id);
    assert.equal(r.status, 400);
    assert.equal(r.body.error_description, "this refresh token was not issued to this client");
    assert.equal(upstreamRefreshCalls(), calls);
    const owner = await refresh(tokens.refresh_token, client.client_id);
    assert.equal(owner.status, 400, "a token another client presented was still redeemable");
  });
});

describe("3. a sealed token is single use, across the restart too", () => {
  /* GoTrue's reuse interval, set wide: within it Supabase answers a spent
   * refresh token with the session it was rotated into, so Supabase does NOT
   * stop a replay here and this server's own guards are what decide. */
  let strict;
  before(async () => {
    strict = fake;
    fake = await startFakeSupabase({ email: MEMBER, reuseIntervalMs: 60_000 });
  });
  after(async () => {
    await fake.close();
    fake = strict;
  });

  it("two concurrent presentations of one sealed token after a restart: no live token survives the race", async () => {
    const { client, tokens } = await signIn();
    await restart();
    const both = await Promise.all([
      refresh(tokens.refresh_token, client.client_id),
      refresh(tokens.refresh_token, client.client_id),
    ]);
    assert.ok(both.some((r) => r.status === 400), `both concurrent requests were served: ${both.map((r) => r.status)}`);
    /* The second presentation is a replay and revokes the family while the
     * first awaits Supabase; the first then refuses too (or, if it had already
     * minted, its token is dead). Either way no holder keeps a live token. */
    for (const r of both.filter((x) => x.status === 200)) {
      const next = await refresh(r.body.refresh_token, client.client_id);
      assert.equal(next.status, 400, "a token minted in a raced family survived");
    }
    assert.equal(oauthStore.grants.size, 0, "a grant survived the race");
  });

  it("the same sealed token presented twice after a restart: the second revokes what the first was issued", async () => {
    const { client, tokens } = await signIn();
    await restart();
    const first = await refresh(tokens.refresh_token, client.client_id);
    assert.equal(first.status, 200);
    const second = await refresh(tokens.refresh_token, client.client_id);
    assert.equal(second.status, 400);
    const winner = await refresh(first.body.refresh_token, client.client_id);
    assert.equal(winner.status, 400, "the family survived a replay of its spent sealed token");
    const { gid } = await verifyAccessToken(first.body.access_token, SECRET);
    assert.equal(oauthStore.getGrant(gid), null, "the grant survived the replay");
  });

  it("a token rotated out BEFORE the restart, presented after the family is back, revokes the family", async () => {
    const { client, tokens } = await signIn();
    const rotated = await refresh(tokens.refresh_token, client.client_id);
    assert.equal(rotated.status, 200);
    await restart();
    const back = await refresh(rotated.body.refresh_token, client.client_id);
    assert.equal(back.status, 200);
    const old = await refresh(tokens.refresh_token, client.client_id);
    assert.equal(old.status, 400);
    const after = await refresh(back.body.refresh_token, client.client_id);
    assert.equal(after.status, 400, "an older token of a live family was not treated as a second holder");
  });
  it("a sealed token of a family this process holds, not its live one, revokes the family even when Supabase would accept it", async () => {
    const { client, tokens } = await signIn();
    await restart();
    const back = await refresh(tokens.refresh_token, client.client_id);
    assert.equal(back.status, 200);
    const { family_id: fid } = oauthStore.refresh.get(back.body.refresh_token);
    // A second token of the same family, carrying an upstream session Supabase still honours.
    const s = fake.issueSession(MEMBER);
    const sibling = sealRefreshToken({
      v: 1, fid, sub: MEMBER, workspace_id: WS, client_id: client.client_id, scope: "x",
      upstream_refresh_token: s.refresh_token, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
    }, SECRET, issuer);
    const calls = upstreamRefreshCalls();
    const r = await refresh(sibling, client.client_id);
    assert.equal(r.status, 400, "a second token of a held family was served");
    assert.equal(upstreamRefreshCalls(), calls);
    const after = await refresh(back.body.refresh_token, client.client_id);
    assert.equal(after.status, 400, "the family survived a second holder");
  });
});

describe("4. Supabase decides whether the session lives", () => {
  it("a refused upstream refresh ends the sign-in: named, no grant held, and the token is dead", async () => {
    const { client, tokens } = await signIn();
    await restart();
    fake.revokeAll();
    const r = await refresh(tokens.refresh_token, client.client_id);
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "invalid_grant");
    assert.match(r.body.error_description, /^upstream_refresh_failed:/);
    assert.equal(oauthStore.grants.size, 0, "a grant was held for a session Supabase refused");
    const calls = upstreamRefreshCalls();
    const again = await refresh(tokens.refresh_token, client.client_id);
    assert.equal(again.status, 400);
    assert.equal(upstreamRefreshCalls(), calls, "a dead sealed token reached Supabase again");
  });

  it("a snapshot Supabase already rotated (a pre-restart refresh) is refused there, and the sign-in ends", async () => {
    const { client, tokens } = await signIn();
    // A pre-restart tool call renewed the upstream session: the sealed snapshot is now spent at Supabase.
    const { gid } = await verifyAccessToken(tokens.access_token, SECRET);
    const { refreshGrantUpstream } = await import("../src/oauth/upstream.js");
    const { supabaseAuthConfig } = await import("../src/config.js");
    await refreshGrantUpstream(oauthStore.getGrant(gid), supabaseAuthConfig());
    await restart();
    const r = await refresh(tokens.refresh_token, client.client_id);
    assert.equal(r.status, 400);
    assert.match(r.body.error_description, /^upstream_refresh_failed:/);
  });

  it("the access token expires before the upstream session it rides on, so a client refreshing on time renews both here", async () => {
    const { tokens } = await signIn();
    const { gid, exp } = await verifyAccessToken(tokens.access_token, SECRET);
    const upstreamAt = oauthStore.getGrant(gid).upstream_expires_at;
    assert.ok(exp * 1000 <= upstreamAt - UPSTREAM_SKEW_MS,
      "the access token outlives the upstream session's refresh point, so the request path renews it and the sealed snapshot goes stale");
    assert.ok(tokens.expires_in * 1000 <= upstreamAt - UPSTREAM_SKEW_MS - Date.now() + 2000);
  });
});

describe("5. the sealed token is not readable", () => {
  it("neither the Supabase refresh token nor the email appears in the token, raw or base64url-decoded", async () => {
    const { tokens } = await signIn();
    const upstream = await upstreamRefreshOf(tokens.access_token);
    assert.match(upstream, /^sb-refresh-/);
    const t = tokens.refresh_token;
    const decoded = Buffer.from(t.replace(/^[^.]*\./, ""), "base64url").toString("latin1");
    for (const hay of [t, decoded]) {
      assert.equal(hay.includes(upstream), false, "the Supabase refresh token is readable in the MCP refresh token");
      assert.doesNotMatch(hay, /sb-refresh-|member@example\.com|upstream_refresh_token/);
    }
  });
});

describe("6. a replay that lands while the restart path is signing", () => {
  /* Found by the verifier (2026-11-09): the new grant was held before
   * `issueTokens` awaited the signer, but the family did not name it, so a
   * replay revoking the family in that window dropped no grant and the 200
   * carried an access token that resolved for its whole lifetime. The
   * replay is simulated at the exact moment after `saveGrant`, doing what
   * handleToken does for a spent token: `revokeFamily(spentFamily(t))`. */
  it("leaves no grant and no access token that resolves", async () => {
    const { client, tokens } = await signIn();
    await restart();
    const orig = oauthStore.saveGrant.bind(oauthStore);
    oauthStore.saveGrant = (g, ...rest) => {
      const r = orig(g, ...rest);
      const fam = oauthStore.spentFamily(tokens.refresh_token);
      if (fam) oauthStore.revokeFamily(fam);
      return r;
    };
    let r;
    try {
      r = await refresh(tokens.refresh_token, client.client_id);
    } finally {
      oauthStore.saveGrant = orig;
    }
    if (r.status === 200) {
      const auth = await resolveBearer({ headers: { authorization: `Bearer ${r.body.access_token}` } });
      assert.equal(auth.ok, false, "an access token minted into a revoked family resolves");
      const next = await refresh(r.body.refresh_token, client.client_id);
      assert.equal(next.status, 400, "a refresh token minted into a revoked family survived");
    }
    assert.equal(oauthStore.grants.size, 0, "a grant survived the revocation");
  });

  it("a replay landing while Supabase answers: refused, and no grant is held", async () => {
    const { client, tokens } = await signIn();
    await restart();
    const routed = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const u = new URL(String(input));
      if (u.pathname === "/auth/v1/token" && u.searchParams.get("grant_type") === "refresh_token") {
        const fam = oauthStore.spentFamily(tokens.refresh_token);
        if (fam) oauthStore.revokeFamily(fam);
      }
      return routed(input, init);
    };
    let r;
    try {
      r = await refresh(tokens.refresh_token, client.client_id);
    } finally {
      globalThis.fetch = routed;
    }
    assert.equal(r.status, 400, "a refresh into a family revoked mid-flight was served");
    assert.equal(oauthStore.grants.size, 0, "a grant was held for a revoked family");
  });
});
