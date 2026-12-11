/**
 * THE DOOR HOLDS WHAT ITS REBUILD CLAIMS — the claims no other suite graded.
 *
 * `the-door-signs-in-through-supabase.test.js` holds the round trip. This file
 * holds seven claims of the 2026-09-24 rebuild that nothing there would have
 * turned red if they were broken, each named by the one line it rests on:
 *
 *   1. an OAuth principal inherits NONE of the operator's credentials — not
 *      the workspace (`STWIN_WORKSPACE_ID`, cloud.json) and not the session
 *      (`STWIN_ACCESS_TOKEN`), only the CLI token was held before;
 *   2. the authorization-code leg refuses a code whose grant is gone, by name;
 *   3. the grant map is bounded (`GRANT_MAX`) and an expired grant is not held;
 *   4. the refresh leg keeps the ROTATED upstream refresh token, so a second
 *      refresh works against a Supabase whose refresh tokens are single-use;
 *   5. the plane's `workspace ensure` call carries the project anon key as
 *      `apikey` beside the user's JWT (the hosted gateway refuses without it);
 *   6. Supabase being unreachable is named `supabase_unreachable`, not folded
 *      into "Supabase refused you";
 *   7. the default Auth host is the same project as the tools' plane, and the
 *      `WWW-Authenticate` reason is a legal RFC 6750 quoted-string.
 *   8. on an explicit base44 base, a door-issued Supabase JWT is never handed
 *      to the Base44 SDK, and never leaves this process for base44.app;
 *   9. a callback whose ticket is past its fifteen minutes mints no code;
 *  10. a Supabase session with no email, and an `ensure` with no workspace id,
 *      are each refused by name and mint no code;
 *  11. the retired-password refusal says only what the door does.
 *
 * Everything runs against `fake-supabase-auth.js`. Real Supabase is
 * NOT_MEASURED from here.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { oauthStore, OAuthStore, GRANT_MAX } from "../src/oauth/store.js";
import { sha256Base64Url, verifyAccessToken } from "../src/oauth/crypto.js";
import { resolveBearer } from "../src/oauth/middleware.js";
import { wwwAuthenticateHeader } from "../src/oauth/metadata.js";
import { runWithAuth } from "../src/auth-context.js";
import { loadConfig, supabaseAuthConfig, DEFAULT_API_BASE } from "../src/config.js";
import { SessionTwinClient } from "../src/client.js";
import { DOOR_REFUSALS } from "../src/oauth/handlers.js";
import { startFakeSupabase, withSupabaseEnv, FAKE_ANON, passConsent } from "./fake-supabase-auth.js";

const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "holds-what-it-claims-verifier-0123456789-abcdef";
const CHALLENGE = sha256Base64Url(VERIFIER);
const SECRET = "holds-what-it-claims-secret";

async function withDoor(fn, fakeOpts = {}) {
  const fake = await startFakeSupabase(fakeOpts);
  const prev = { url: process.env.MCP_PUBLIC_URL, secret: process.env.OAUTH_JWT_SECRET };
  process.env.OAUTH_JWT_SECRET = SECRET;
  try {
    await withSupabaseEnv(fake, async () => {
      const listener = await new Promise((r) => { const l = createApp({ oauth: true }).listen(0, () => r(l)); });
      const base = `http://127.0.0.1:${listener.address().port}`;
      process.env.MCP_PUBLIC_URL = base;
      try {
        await fn({ base, fake });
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

async function register(base) {
  const res = await fetch(`${base}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "holds", redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: "none" }),
  });
  assert.equal(res.status, 201);
  return res.json();
}

function authorizeUrl(base, clientId) {
  return `${base}/oauth/authorize?client_id=${encodeURIComponent(clientId)}`
    + `&redirect_uri=${encodeURIComponent(CLAUDE_CALLBACK)}`
    + `&code_challenge=${CHALLENGE}&code_challenge_method=S256&state=s`;
}

/** MCP authorize → Supabase → the callback URL Supabase sends the browser to (not yet followed). */
async function toCallback(base, clientId) {
  const authorize = await fetch(authorizeUrl(base, clientId), { redirect: "manual" });
  assert.equal(authorize.status, 302);
  const supabase = await fetch(authorize.headers.get("location"), { redirect: "manual" });
  assert.equal(supabase.status, 302);
  return supabase.headers.get("location");
}

function tokenRequest(base, params) {
  return fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
}

async function mcpCode(base, client) {
  // SEC-13: the callback shows the consent page; their Approve is what mints the code.
  const cb = await passConsent(await fetch(await toCallback(base, client.client_id), { redirect: "manual" }));
  assert.equal(cb.status, 302, "the honest callback must hand a code back to Claude");
  return new URL(cb.headers.get("location")).searchParams.get("code");
}

function codeGrant(base, client, code) {
  return tokenRequest(base, {
    grant_type: "authorization_code", code, redirect_uri: CLAUDE_CALLBACK,
    client_id: client.client_id, code_verifier: VERIFIER,
  });
}

function withEnv(values, fn) {
  const saved = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  };
  try {
    const out = fn();
    if (out && typeof out.then === "function") return out.finally(restore);
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

describe("1. an OAuth principal inherits none of the operator's credentials", () => {
  test("no workspace and no session from the server's environment or cloud.json", async () => {
    await withEnv({
      STWIN_TOKEN: "stwin_operator",
      STWIN_ACCESS_TOKEN: "the-operators-session",
      STWIN_WORKSPACE_ID: "ws_operator",
      STWIN_API_BASE: undefined,
    }, async () => {
      // A grant that somehow holds no workspace and no session must stay empty,
      // not be filled in with the operator's.
      const cfg = await runWithAuth(
        { principal: "oauth", accessToken: null, workspaceId: null, cliToken: null, sub: "f@x.y" },
        async () => loadConfig({ cloud: { token: "stwin_cloud", workspace_id: "ws_cloud" } }),
      );
      assert.equal(cfg.cliToken, null);
      assert.equal(cfg.workspaceId, null, "an OAuth principal inherited the operator's workspace");
      assert.equal(cfg.accessToken, null, "an OAuth principal inherited the operator's STWIN_ACCESS_TOKEN");

      // CONTROL: the operator's own run — stdio, or `--http --no-oauth`, where
      // mcpAuthMiddleware leaves the store unset — has NO context, and reads the
      // environment. (Rewritten at the merge with main: this control used an
      // empty context without `principal` as "the operator". Main's
      // a-tenant-may-not-borrow-the-operator.test.js makes ANY context carry
      // only its own credentials, so that shape is no longer the operator; the
      // operator is the context-less path, and that is what is asserted.)
      const op = loadConfig({ cloud: null });
      assert.equal(op.workspaceId, "ws_operator");
      assert.equal(op.accessToken, "the-operators-session");
    });
  });

  test("a door-issued bearer resolves to a context marked as an OAuth principal", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const res = await codeGrant(base, client, await mcpCode(base, client));
      assert.equal(res.status, 200);
      const { access_token } = await res.json();
      const auth = await resolveBearer({ headers: { authorization: `Bearer ${access_token}` } });
      assert.equal(auth.ok, true);
      assert.equal(auth.ctx.principal, "oauth", "without the mark, loadConfig treats the founder as the operator");
    });
  });
});

describe("2. the authorization-code leg refuses a lost grant by name", () => {
  test("a code whose grant is gone mints no token and says grant_not_found", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const code = await mcpCode(base, client);
      for (const id of [...oauthStore.grants.keys()]) oauthStore.dropGrant(id); // a restart between callback and token
      const res = await codeGrant(base, client, code);
      assert.equal(res.status, 400, "a code over a lost grant was exchanged for a token");
      const body = await res.json();
      assert.equal(body.error, "invalid_grant");
      assert.match(body.error_description, /^grant_not_found:/);
      assert.equal(body.access_token, undefined);
    });
  });
});

describe("3. the grant map is bounded, and an expired grant is not held", () => {
  const grant = (i, expires_at = Date.now() + 60_000) => ({
    grant_id: `g-${i}`, email: "a@b.c", workspace_id: "ws",
    upstream_access_token: `a-${i}`, upstream_refresh_token: `r-${i}`,
    upstream_expires_at: expires_at, expires_at,
  });

  test("past GRANT_MAX the oldest is evicted and the newest is held", () => {
    const store = new OAuthStore();
    for (let i = 0; i < GRANT_MAX + 5; i += 1) store.saveGrant(grant(i));
    assert.ok(store.grants.size <= GRANT_MAX, `grant map grew to ${store.grants.size}, past GRANT_MAX ${GRANT_MAX}`);
    assert.equal(store.getGrant("g-0"), null, "the oldest grant survived the bound");
    assert.ok(store.getGrant(`g-${GRANT_MAX + 4}`), "the newest grant was refused instead of the oldest evicted");
  });

  test("an expired grant resolves to nothing", () => {
    const store = new OAuthStore();
    store.saveGrant(grant("old", Date.now() - 1));
    assert.equal(store.getGrant("g-old"), null, "an expired grant still resolved to an upstream session");
    assert.equal(store.getGrant(""), null);
  });
});

describe("4. the refresh leg keeps the rotated upstream refresh token", () => {
  test("two refreshes in a row both succeed against single-use Supabase refresh tokens", async () => {
    await withDoor(async ({ base, fake }) => {
      const client = await register(base);
      const first = await (await codeGrant(base, client, await mcpCode(base, client))).json();
      const r1 = await tokenRequest(base, { grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: client.client_id });
      assert.equal(r1.status, 200);
      const second = await r1.json();
      const r2 = await tokenRequest(base, { grant_type: "refresh_token", refresh_token: second.refresh_token, client_id: client.client_id });
      const body2 = await r2.json();
      assert.equal(r2.status, 200, `the second refresh failed: ${body2.error_description}`);

      // Each upstream refresh sent a DIFFERENT upstream refresh token, with the anon key.
      const refreshes = fake.calls.filter((c) => c.path === "/auth/v1/token" && c.query.grant_type === "refresh_token");
      assert.equal(refreshes.length, 2);
      assert.notEqual(refreshes[0].body.refresh_token, refreshes[1].body.refresh_token);
      for (const c of refreshes) assert.equal(c.headers.apikey, FAKE_ANON);
    });
  });
});

describe("5. the plane's ensure carries the anon key beside the user's JWT", () => {
  test("apikey is the project anon key; Authorization is the user's own session, not the anon key", async () => {
    await withDoor(async ({ base, fake }) => {
      const client = await register(base);
      await mcpCode(base, client);
      const ensure = fake.calls.find((c) => c.path === "/functions/v1/workspace");
      assert.ok(ensure, "the plane's workspace ensure was never called");
      assert.equal(ensure.method, "POST");
      assert.equal(ensure.headers.apikey, FAKE_ANON, "the hosted gateway refuses a functions call without apikey");
      assert.match(String(ensure.headers.authorization), /^Bearer sb-access-/);
      assert.notEqual(ensure.headers.authorization, `Bearer ${FAKE_ANON}`);
    });
  });
});

describe("6. an unreachable Supabase is named for what it is", () => {
  test("the callback answers supabase_unreachable and issues no code", async () => {
    await withDoor(async ({ base, fake }) => {
      const client = await register(base);
      const cbUrl = await toCallback(base, client.client_id);
      await fake.close(); // Supabase goes away between the provider hop and the exchange
      const cb = await fetch(cbUrl, { redirect: "manual" });
      assert.equal(cb.status, 401);
      assert.equal(cb.headers.get("x-sessiontwin-refusal"), "supabase_unreachable",
        "an outage was reported to the founder as Supabase refusing them");
      assert.equal(cb.headers.get("location"), null);
      assert.match(await cb.text(), /could not be reached/);
    });
  });

  /* Added at the merge with main's (e) "a refresh that could not be issued is
   * not a refresh that was spent": an outage, or a server with no Supabase
   * config, says nothing about the founder's session. Before the merge fix
   * both fell into the upstream-refusal branch, dropped the grant and left the
   * refresh token spent — a server-side failure destroying the credential. */
  test("a refresh during an outage is named, and destroys neither the refresh token nor the grant", async () => {
    await withDoor(async ({ base, fake }) => {
      const client = await register(base);
      const tokens = await (await codeGrant(base, client, await mcpCode(base, client))).json();
      const gid = oauthStore.peekRefresh(tokens.refresh_token)?.grant_id;
      assert.ok(gid && oauthStore.getGrant(gid), "premise: a live refresh row naming a held grant");

      await fake.close();
      const res = await tokenRequest(base, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
      assert.equal(res.status, 503);
      const body = await res.json();
      assert.equal(body.error, "temporarily_unavailable");
      assert.match(body.error_description, /^supabase_unreachable:/);
      assert.ok(oauthStore.peekRefresh(tokens.refresh_token), "an outage spent the founder's refresh token");
      assert.ok(oauthStore.getGrant(gid), "an outage dropped the founder's grant");

      await withEnv({ MCP_SUPABASE_ANON_KEY: undefined }, async () => {
        const unconfigured = await tokenRequest(base, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
        assert.equal(unconfigured.status, 503);
        assert.match((await unconfigured.json()).error_description, /^supabase_auth_not_configured:.*MCP_SUPABASE_ANON_KEY/);
      });
      assert.ok(oauthStore.peekRefresh(tokens.refresh_token), "an unconfigured server spent the founder's refresh token");
      assert.ok(oauthStore.getGrant(gid), "an unconfigured server dropped the founder's grant");
    });
  });
});

describe("7. the door and the tools name one plane; the challenge header is legal", () => {
  test("with no MCP_SUPABASE_URL the Auth host is the tools' project, and missing lists exactly what is unset", () => {
    withEnv({ MCP_SUPABASE_URL: undefined, MCP_SUPABASE_ANON_KEY: "k", MCP_SUPABASE_PROVIDER: " GitHub " }, () => {
      const cfg = supabaseAuthConfig();
      assert.equal(cfg.functionsBase, DEFAULT_API_BASE, "the door would sign founders into a different project than the tools call");
      assert.equal(cfg.provider, "github");
      assert.deepEqual(cfg.missing, []);
    });
    withEnv({ MCP_SUPABASE_URL: "https://x.example/", MCP_SUPABASE_ANON_KEY: "k", MCP_SUPABASE_PROVIDER: undefined }, () => {
      const cfg = supabaseAuthConfig();
      assert.equal(cfg.url, "https://x.example");
      assert.deepEqual(cfg.missing, ["MCP_SUPABASE_PROVIDER"]);
    });
  });

  test("WWW-Authenticate carries the reason as printable ASCII with no quote or backslash", () => {
    const h = wwwAuthenticateHeader('grant_not_found: gone — "sign in" again \\ now');
    const m = h.match(/error_description="([^"]*)"$/);
    assert.ok(m, `the error_description is not one closed quoted-string: ${h}`);
    assert.match(m[1], /^[\x20-\x7e]*$/);
    assert.doesNotMatch(m[1], /\\/);
    assert.match(m[1], /^grant_not_found:/);
    assert.match(wwwAuthenticateHeader(), /error_description="OAuth required"$/);
  });
});

const BASE44_BASE = "https://sessiontwin-ai.base44.app/api/functions";

describe("8. a door-issued Supabase JWT is never sent to Base44", () => {
  test("loadConfig marks the OAuth principal, whatever base the operator set", async () => {
    await withEnv({ STWIN_API_BASE: BASE44_BASE, STWIN_ACCESS_TOKEN: undefined, STWIN_TOKEN: undefined }, async () => {
      const cfg = await runWithAuth(
        { principal: "oauth", accessToken: "sb-access-founder", workspaceId: "ws_f", cliToken: null, sub: "f@x.y" },
        async () => loadConfig({ cloud: null }),
      );
      assert.equal(cfg.plane, "base44");
      assert.equal(cfg.principal, "oauth");
      // CONTROL: the operator's own context is not marked.
      const op = await runWithAuth({}, async () => loadConfig({ cloud: null }));
      assert.equal(op.principal, "operator");
    });
  });

  test("on an explicit base44 base the SDK is not configured for them, and every tool path refuses before any request", async () => {
    let fetched = 0;
    const prev = globalThis.fetch;
    globalThis.fetch = async () => { fetched += 1; return { ok: true, status: 200, json: async () => ({}) }; };
    try {
      const api = new SessionTwinClient({
        cliToken: null, accessToken: "sb-access-founder", workspaceId: "ws_f", apiBase: BASE44_BASE, principal: "oauth",
      });
      assert.equal(api.plane, "base44");
      assert.equal(api.sessionConfigured, false, "the founder's Supabase JWT would be handed to @base44/sdk as its token");
      assert.equal(api.session(), null, "session() built a Base44 client around a Supabase JWT");
      await assert.rejects(() => api.workspace("missions"), (err) => {
        assert.equal(err.reason, "supabase_session_not_sent_to_base44");
        return true;
      });
      await assert.rejects(() => api.report("status"), (err) => {
        assert.equal(err.reason, "founder_session_not_routed");
        return true;
      });
      assert.equal(fetched, 0, "a request left this process carrying the founder's session");
      assert.equal(api._session, null);

      // CONTROL: the operator's own STWIN_ACCESS_TOKEN still configures the legacy path.
      const op = new SessionTwinClient({ cliToken: null, accessToken: "tok", workspaceId: "ws_1", apiBase: BASE44_BASE, principal: "operator" });
      assert.equal(op.sessionConfigured, true);
    } finally {
      globalThis.fetch = prev;
    }
  });
});

describe("9. an expired ticket mints no code", () => {
  test("a callback that arrives after the fifteen minutes is authorization_session_lost, and Supabase is not called", async () => {
    await withDoor(async ({ base, fake }) => {
      const client = await register(base);
      const cbUrl = await toCallback(base, client.client_id);
      const before = fake.calls.length;
      const realNow = Date.now;
      const skew = 16 * 60 * 1000;
      Date.now = () => realNow() + skew;
      let cb;
      try {
        cb = await fetch(cbUrl, { redirect: "manual" });
      } finally {
        Date.now = realNow;
      }
      assert.equal(cb.status, 400);
      assert.equal(cb.headers.get("x-sessiontwin-refusal"), "authorization_session_lost");
      assert.equal(cb.headers.get("location"), null, "an expired ticket handed a code back to Claude");
      assert.equal(fake.calls.length, before, "an expired ticket still exchanged the Supabase code");
    });
  });

  test("CONTROL: the same callback inside the fifteen minutes succeeds", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const cb = await passConsent(await fetch(await toCallback(base, client.client_id), { redirect: "manual" }));
      assert.equal(cb.status, 302);
    });
  });
});

describe("10. what Supabase or the plane leaves out is refused by name", () => {
  test("a Supabase session with no email is supabase_sign_in_refused, and the plane is never asked", async () => {
    await withDoor(async ({ base, fake }) => {
      const client = await register(base);
      const grantsBefore = oauthStore.grants.size;
      const cb = await fetch(await toCallback(base, client.client_id), { redirect: "manual" });
      assert.equal(cb.status, 401);
      assert.equal(cb.headers.get("x-sessiontwin-refusal"), "supabase_sign_in_refused");
      assert.match(await cb.text(), /no session with an email address/);
      assert.equal(cb.headers.get("location"), null);
      assert.equal(fake.calls.filter((c) => c.path === "/functions/v1/workspace").length, 0);
      assert.equal(oauthStore.grants.size, grantsBefore, "a grant was stored for a session with no email");
    }, { omitEmail: true });
  });

  test("an ensure that answers no workspace id is workspace_refused, and no code is issued", async () => {
    await withDoor(async ({ base, fake }) => {
      const client = await register(base);
      const cb = await fetch(await toCallback(base, client.client_id), { redirect: "manual" });
      assert.equal(cb.status, 403);
      assert.equal(cb.headers.get("x-sessiontwin-refusal"), "workspace_refused");
      assert.match(await cb.text(), /returned no workspace id/);
      assert.equal(cb.headers.get("location"), null);
      assert.equal(fake.calls.filter((c) => c.path === "/functions/v1/workspace").length, 1);
    }, { omitWorkspaceId: true });
  });
});

describe("11. the retired-password refusal claims nothing the door does not do", () => {
  test("it points at Supabase Auth, which is where /oauth/authorize redirects, and not at a SessionTwin login", async () => {
    const text = DOOR_REFUSALS.base44_login_retired;
    assert.doesNotMatch(text, /its own login|SessionTwin signs in/i,
      "the door does not sign in through the product's own login; it redirects to Supabase Auth");
    assert.match(text, /Supabase Auth/);
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const res = await fetch(authorizeUrl(base, client.client_id), { redirect: "manual" });
      assert.match(res.headers.get("location") || "", /\/auth\/v1\/authorize\?/);
    });
  });
});
