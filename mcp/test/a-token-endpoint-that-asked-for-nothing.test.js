/**
 * THREE HOLES IN THE TOKEN ENDPOINT, EACH ONE A CHECK THAT WAS NOT THERE.
 *
 * (a) The loopback redirect allow-list ended with
 *         return u.pathname === "/callback" || u.pathname.startsWith("/callback");
 *     so `http://localhost:1/callbackevil` registered and then received the
 *     authorization code. RFC 8252 lets a loopback redirect vary in PORT only —
 *     the path is fixed. The `startsWith` made the exact match in front of it
 *     decoration: no input could reach it and be refused.
 *
 * (b) The refresh grant never read `client_id`. `consumeRefresh(token)` returned
 *     the row and the row's own `client_id` was copied into the new tokens, so a
 *     refresh token leaked from one client — a logged redirect, a shared machine,
 *     a second app registered by the same person — minted a fresh access token
 *     for whoever presented it. The authorization_code grant had checked this
 *     since the day it was written; the refresh grant simply did not ask.
 *
 * (c) A client registering `token_endpoint_auth_method: "client_secret_post"` is
 *     issued a `client_secret` (handleRegister) and that method is advertised in
 *     the authorization server metadata — and NEITHER grant ever verified it.
 *     The secret was issued, transmitted, stored, and never once compared, on a
 *     server that told the world it authenticated clients that way.
 *
 * The comparison is `secretEquals` from ./crypto.js — hashed, then
 * `timingSafeEqual` — because `===` on a secret leaks its prefix by timing and
 * this file already had the right tool sitting in it.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";

import { createApp } from "../src/app.js";
import { oauthStore } from "../src/oauth/store.js";
import { randomId, sha256Base64Url } from "../src/oauth/crypto.js";
import { startFakeSupabase, FAKE_ANON } from "./fake-supabase-auth.js";

const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

let server;
let base;
let savedPublicUrl;

/* THE UPSTREAM THE REFRESH LEG TALKS TO. Since the door signs in through
 * Supabase (2026-09-24) a code or refresh row names a `grant_id`, the Supabase
 * session lives in that grant, and every refresh refreshes it against Supabase
 * Auth before issuing. The rows below were written when a row carried the
 * upstream token itself (`access_token: "b44-access-token"`); they now plant a
 * grant holding a session the fake Supabase really issued, so each refresh
 * reaches a real (fake) Supabase refresh. Only the SETUP changed — every
 * assertion below tests what it tested before.
 *
 * `reuseIntervalMs: 10_000` is hosted GoTrue's default reuse interval, and it
 * is load-bearing for (f): with a strictly single-use fake, the SECOND
 * concurrent request is refused by the fake's upstream refresh, so (f) stayed
 * green with this server's spend moved back after `await issueTokens` —
 * measured at the merge, 3 of 3 runs. Real Supabase accepts the reused token
 * inside the window, so this server's own spend ordering is the only thing
 * that can refuse the second request, and that is what (f) now grades. */
let fake;
const SUPABASE_KEYS = ["MCP_SUPABASE_URL", "MCP_SUPABASE_ANON_KEY", "MCP_SUPABASE_PROVIDER"];
const savedSupabase = {};

/** A grant as `handleSupabaseCallback` writes it, holding a live fake-Supabase session. */
function plantGrant() {
  const s = fake.issueSession();
  const grant_id = randomId(24);
  oauthStore.saveGrant({
    grant_id,
    email: "reviewer@sessiontwin.ai",
    workspace_id: "ws_reviewer",
    upstream_access_token: s.access_token,
    upstream_refresh_token: s.refresh_token,
    upstream_expires_at: Date.now() + 3600_000,
    expires_at: Date.now() + 600_000,
  });
  return grant_id;
}

before(async () => {
  fake = await startFakeSupabase({ reuseIntervalMs: 10_000 });
  for (const k of SUPABASE_KEYS) savedSupabase[k] = process.env[k];
  process.env.MCP_SUPABASE_URL = fake.url;
  process.env.MCP_SUPABASE_ANON_KEY = FAKE_ANON;
  process.env.MCP_SUPABASE_PROVIDER = "google";
  savedPublicUrl = process.env.MCP_PUBLIC_URL;
  process.env.MCP_PUBLIC_URL = "http://127.0.0.1:8787";
  process.env.OAUTH_JWT_SECRET = "test-secret";
  const app = createApp({ oauth: true });
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server?.close();
  if (savedPublicUrl === undefined) delete process.env.MCP_PUBLIC_URL;
  else process.env.MCP_PUBLIC_URL = savedPublicUrl;
  for (const [k, v] of Object.entries(savedSupabase)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await fake?.close();
});

/* The body is read ONCE, here, and handed back with the status. Reading it
 * again in an assertion message is a TypeError that reports as a failure of the
 * thing under test — the harness lying about the product. */
async function post(path, init) {
  const res = await fetch(`${base}${path}`, { method: "POST", ...init });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON — `text` is what the assertion will print */
  }
  return { status: res.status, text, json };
}

function register(body) {
  return post("/oauth/register", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function token(params) {
  return post("/oauth/token", {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
}

/** A client, and a stored code for it, ready to exchange. */
async function clientWithCode(authMethod) {
  const reg = await register({
    client_name: `test-${authMethod}`,
    redirect_uris: [CLAUDE_CALLBACK],
    token_endpoint_auth_method: authMethod,
  });
  assert.equal(reg.status, 201, reg.text);
  const client = reg.json;

  const verifier = `verifier-${Math.random()}`;
  const code = `code-${Math.random()}`;
  oauthStore.saveCode({
    code,
    client_id: client.client_id,
    redirect_uri: CLAUDE_CALLBACK,
    code_challenge: sha256Base64Url(verifier),
    email: "reviewer@sessiontwin.ai",
    grant_id: plantGrant(),
    workspace_id: "ws_reviewer",
    scope: "sessiontwin.read sessiontwin.write offline_access",
    expires_at: Date.now() + 600_000,
  });
  return { client, code, verifier };
}

function storeRefresh(clientId) {
  const refresh_token = `refresh-${Math.random()}`;
  oauthStore.saveRefresh({
    token: refresh_token,
    client_id: clientId,
    email: "reviewer@sessiontwin.ai",
    grant_id: plantGrant(),
    workspace_id: "ws_reviewer",
    scope: "sessiontwin.read sessiontwin.write offline_access",
    expires_at: Date.now() + 600_000,
  });
  return refresh_token;
}

describe("(a) a loopback redirect is the user's own machine, and nothing that looks like it", () => {
  /* 2026-11-08: loopback is admitted on ANY path as well as any port (RFC 8252
   * §7.3; VS Code uses `/`, Gemini CLI `/oauth/callback` — mcp-directories
   * findings). `/callbackevil` on loopback is no longer the hole: the code
   * lands on the user's machine whatever the path. The hole that remains
   * closed is a NON-loopback host dressed as one, and at /oauth/authorize the
   * path must still equal the one the client registered (only the port may
   * vary) — see a-redirect-is-exact-or-loopback.test.js. */
  it("refuses hosts that only look like loopback, userinfo, and fragments", async () => {
    for (const uri of [
      "http://localhost.evil.com/callback",
      "http://127.0.0.1.evil.com/callback",
      "http://evil.com/callback",
      "https://evil.com/callback",
      "http://localhost@evil.com/callback",
      "http://user@localhost:8123/callback",
      "http://localhost:8123/callback#frag",
      "http://[::2]:8123/callback",
    ]) {
      const res = await register({
        client_name: "evil",
        redirect_uris: [uri],
        token_endpoint_auth_method: "none",
      });
      assert.equal(res.status, 400, `${uri} was accepted`);
    }
  });

  // Rule 11 in the other direction: the check must still ADMIT what RFC 8252
  // says it must, or it is a wall, not a gate.
  it("still admits loopback /callback on any port, and the Claude callback", async () => {
    for (const uri of [
      "http://127.0.0.1:52341/callback",
      "http://localhost/callback",
      CLAUDE_CALLBACK,
    ]) {
      const res = await register({
        client_name: "good",
        redirect_uris: [uri],
        token_endpoint_auth_method: "none",
      });
      assert.equal(res.status, 201, `${uri} was refused`);
    }
  });
});

describe("(b) a refresh token belongs to one client", () => {
  it("refuses a refresh token presented by another client", async () => {
    const a = await register({
      client_name: "client-a",
      redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: "none",
    });
    const b = await register({
      client_name: "client-b",
      redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: "none",
    });
    const clientA = a.json;
    const clientB = b.json;

    const leaked = storeRefresh(clientA.client_id);
    const res = await token({
      grant_type: "refresh_token",
      refresh_token: leaked,
      client_id: clientB.client_id,
    });
    assert.equal(res.status, 400, res.text);
    assert.equal(res.json.error, "invalid_grant");
  });

  it("refuses a refresh with no client_id at all", async () => {
    const a = await register({
      client_name: "client-a",
      redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: "none",
    });
    const clientA = a.json;
    const res = await token({ grant_type: "refresh_token", refresh_token: storeRefresh(clientA.client_id) });
    assert.equal(res.status, 400, res.text);
  });

  it("still refreshes for the client the token was issued to", async () => {
    const a = await register({
      client_name: "client-a",
      redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: "none",
    });
    const clientA = a.json;
    const res = await token({
      grant_type: "refresh_token",
      refresh_token: storeRefresh(clientA.client_id),
      client_id: clientA.client_id,
    });
    assert.equal(res.status, 200, res.text);
    const tokens = res.json;
    assert.ok(tokens.access_token);
    assert.ok(tokens.refresh_token);
  });
});

describe("(c) a secret that is issued is a secret that is checked", () => {
  /* STATUS: 401 invalid_client. This row was written against 400; main
   * (an-oauth-client-is-authenticated-not-assumed.test.js, 2026-09-18) closed
   * the same hole independently and pinned 401, which RFC 6749 §5.2 allows for
   * a failed client authentication. The merge keeps main's status and every
   * refusal asserted here — the observable that matters is that the grant is
   * refused as `invalid_client`, not the choice between two 4xx codes. */
  it("issues a client_secret for client_secret_post", async () => {
    const { client } = await clientWithCode("client_secret_post");
    assert.ok(client.client_secret, "no secret issued — (c) cannot be tested");
  });

  it("refuses the code exchange with no client_secret", async () => {
    const { client, code, verifier } = await clientWithCode("client_secret_post");
    const res = await token({
      grant_type: "authorization_code",
      code,
      redirect_uri: CLAUDE_CALLBACK,
      client_id: client.client_id,
      code_verifier: verifier,
    });
    assert.equal(res.status, 401, res.text);
    assert.equal(res.json.error, "invalid_client");
  });

  it("refuses the code exchange with the wrong client_secret", async () => {
    const { client, code, verifier } = await clientWithCode("client_secret_post");
    const res = await token({
      grant_type: "authorization_code",
      code,
      redirect_uri: CLAUDE_CALLBACK,
      client_id: client.client_id,
      client_secret: `${client.client_secret}x`,
      code_verifier: verifier,
    });
    assert.equal(res.status, 401, res.text);
    assert.equal(res.json.error, "invalid_client");
  });

  it("refuses the refresh grant with no client_secret", async () => {
    const { client } = await clientWithCode("client_secret_post");
    const res = await token({
      grant_type: "refresh_token",
      refresh_token: storeRefresh(client.client_id),
      client_id: client.client_id,
    });
    assert.equal(res.status, 401, res.text);
    assert.equal(res.json.error, "invalid_client");
  });

  it("still serves the confidential client that presents its secret", async () => {
    const { client, code, verifier } = await clientWithCode("client_secret_post");
    const res = await token({
      grant_type: "authorization_code",
      code,
      redirect_uri: CLAUDE_CALLBACK,
      client_id: client.client_id,
      client_secret: client.client_secret,
      code_verifier: verifier,
    });
    assert.equal(res.status, 200, res.text);
    const tokens = res.json;

    const refreshed = await token({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: client.client_id,
      client_secret: client.client_secret,
    });
    assert.equal(refreshed.status, 200, refreshed.text);
  });

  // A public client has no secret to present and must not be asked for one —
  // this is how Claude itself connects (token_endpoint_auth_method: "none").
  it("still serves the public client with no secret", async () => {
    const { client, code, verifier } = await clientWithCode("none");
    assert.equal(client.client_secret, undefined);
    const res = await token({
      grant_type: "authorization_code",
      code,
      redirect_uri: CLAUDE_CALLBACK,
      client_id: client.client_id,
      code_verifier: verifier,
    });
    assert.equal(res.status, 200, res.text);
  });

  // PKCE is the other half of the door and must stay exactly as strict.
  it("still refuses a bad PKCE verifier from a confidential client", async () => {
    const { client, code } = await clientWithCode("client_secret_post");
    const res = await token({
      grant_type: "authorization_code",
      code,
      redirect_uri: CLAUDE_CALLBACK,
      client_id: client.client_id,
      client_secret: client.client_secret,
      code_verifier: "not-the-verifier",
    });
    assert.equal(res.status, 400, res.text);
    assert.match(res.json?.error_description || "", /PKCE/);
  });
});

describe("(d) a refused refresh does not destroy the credential it refused", () => {
  /**
   * `consumeRefresh` deletes the row before it returns, and the client_id and
   * client_secret checks added in (b) and (c) run after it. So ONE request with
   * a missing client_id — a client that has not been updated, a proxy that
   * drops the field, an attacker who knows the token — permanently destroyed a
   * valid refresh token and forced the user through a full re-authorization.
   * The hole was opened by the fix for (b), which is why this row exists.
   *
   * Found by review 2026-09-18. The distinguishing observable is the SECOND
   * request: both versions answer 400 to the first.
   */
  it("a refresh refused for a missing client_id is still usable by its owner", async () => {
    const r = await register({
      client_name: "owner",
      redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: "none",
    });
    const client = r.json;
    const refresh_token = storeRefresh(client.client_id);

    const refused = await token({ grant_type: "refresh_token", refresh_token });
    assert.equal(refused.status, 400, refused.text);
    assert.equal(refused.json.error, "invalid_grant");

    const ok = await token({
      grant_type: "refresh_token",
      refresh_token,
      client_id: client.client_id,
    });
    assert.equal(ok.status, 200,
      `the refused request spent the token it refused: ${ok.text}`);
    assert.ok(ok.json.access_token, "a surviving refresh must still mint");
  });

  it("a refresh refused for a missing client_secret is still usable by its owner", async () => {
    /* The same property on the other refusal. The merge of main's
     * authenticateClient with this branch's peek-then-spend put the secret
     * check between the two; this row fails if it ever moves after the spend. */
    const { client } = await clientWithCode("client_secret_post");
    const refresh_token = storeRefresh(client.client_id);

    const refused = await token({ grant_type: "refresh_token", refresh_token, client_id: client.client_id });
    assert.equal(refused.status, 401, refused.text);
    assert.equal(refused.json.error, "invalid_client");

    const ok = await token({
      grant_type: "refresh_token",
      refresh_token,
      client_id: client.client_id,
      client_secret: client.client_secret,
    });
    assert.equal(ok.status, 200, `the refused request spent the token it refused: ${ok.text}`);
    assert.ok(ok.json.access_token, "a surviving refresh must still mint");
  });

  it("…and a successful refresh still spends it — single use is not traded away", async () => {
    /* The control. Without it, never consuming at all would pass the row
     * above, and a refresh token would become a permanent credential. */
    const r = await register({
      client_name: "owner2",
      redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: "none",
    });
    const client = r.json;
    const refresh_token = storeRefresh(client.client_id);

    const first = await token({ grant_type: "refresh_token", refresh_token, client_id: client.client_id });
    assert.equal(first.status, 200, first.text);

    const replay = await token({ grant_type: "refresh_token", refresh_token, client_id: client.client_id });
    assert.equal(replay.status, 400, `a spent refresh token was accepted twice: ${replay.text}`);
    assert.equal(replay.json.error, "invalid_grant");
  });
});

describe("(e) a refresh that could not be issued is not a refresh that was spent", () => {
  /**
   * Fixing (d) moved `consumeRefresh` after the client checks — and left it
   * BEFORE the `await issueTokens(row)` that can throw. `issueTokens` calls
   * `oauthConfig()`, which raises when OAUTH_JWT_SECRET is absent in
   * production, so the row was deleted, `rotateRefresh` never ran, and the
   * user's refresh token was destroyed with nothing issued in its place: the
   * exact failure (d) was written to prevent, surviving on the error path.
   * Found by review 2026-09-18.
   *
   * The distinguishing observable is again the SECOND request — the first fails
   * either way.
   */
  it("a server that cannot mint leaves the token where it was", async () => {
    const r = await register({
      client_name: "unminted",
      redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: "none",
    });
    const client = r.json;
    const refresh_token = storeRefresh(client.client_id);

    const priorEnv = process.env.NODE_ENV;
    const priorSecret = process.env.OAUTH_JWT_SECRET;
    process.env.NODE_ENV = "production";
    delete process.env.OAUTH_JWT_SECRET;
    let broke;
    try {
      broke = await token({ grant_type: "refresh_token", refresh_token, client_id: client.client_id });
    } finally {
      if (priorEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = priorEnv;
      if (priorSecret !== undefined) process.env.OAUTH_JWT_SECRET = priorSecret;
    }
    assert.notEqual(broke.status, 200, `the premise failed — the server minted without a secret: ${broke.text}`);

    const retry = await token({ grant_type: "refresh_token", refresh_token, client_id: client.client_id });
    assert.equal(
      retry.status,
      200,
      `a server-side failure destroyed the user's refresh token: ${retry.text}`,
    );
    assert.ok(retry.json.access_token);
  });
});

describe("(f) two requests presenting one refresh token do not both win", () => {
  /**
   * The ordering in (e) — issue, then spend — closed the error path and opened
   * a worse hole. `signAccessToken` goes through jose to `crypto.subtle.sign`,
   * which really yields the event loop, so a second request reached the store
   * while the first was still awaiting and BOTH spent the same row. Measured
   * with two concurrent POSTs: 200 and 200. That defeats single use and with it
   * the rotation theft-detection this grant exists to provide — a stolen token
   * could be used alongside the real client instead of racing it.
   *
   * Sequential replay (the row in (d)) cannot see this: it is the CONCURRENT
   * pair that tells the two orderings apart, which is why it has its own row.
   *
   * THE INTERLEAVING IS FORCED, NOT HOPED FOR. Until 2026-09-24 this row fired
   * two POSTs through Promise.all and relied on HMAC signing yielding long
   * enough for the second request to reach `peekRefresh` while the first was
   * still awaiting. On a fast machine it usually did not: with consume moved
   * back after `await issueTokens(row)` this row went red 4 of 8 runs, so the
   * guard was mostly vacuous. Now every `crypto.subtle.sign` is held until the
   * store has been asked about this token TWICE — both requests have read and
   * decided — so the unsafe ordering always has both requests past the read
   * before either spends. The hold is released by a timeout too, so correct
   * code whose second request never peeks cannot hang the suite.
   */
  async function withBothRequestsPastTheRead(refresh_token, run) {
    const subtle = globalThis.crypto.subtle;
    const hadOwnSign = Object.prototype.hasOwnProperty.call(subtle, "sign");
    const ownSign = subtle.sign;
    const realSign = subtle.sign.bind(subtle);
    let release;
    const bothPeeked = new Promise((resolve) => {
      release = resolve;
    });
    const timer = setTimeout(release, 2_000);
    let peeks = 0;
    oauthStore.peekRefresh = function (t) {
      const out = Object.getPrototypeOf(this).peekRefresh.call(this, t);
      if (t === refresh_token && ++peeks >= 2) release();
      return out;
    };
    subtle.sign = async (...args) => {
      await bothPeeked;
      return realSign(...args);
    };
    try {
      return { result: await run(), peeks };
    } finally {
      clearTimeout(timer);
      delete oauthStore.peekRefresh;
      if (hadOwnSign) subtle.sign = ownSign;
      else delete subtle.sign;
    }
  }

  it("one gets tokens, the other is refused", async () => {
    const r = await register({
      client_name: "racer",
      redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: "none",
    });
    const client = r.json;
    const refresh_token = storeRefresh(client.client_id);

    const { result: [a, b], peeks } = await withBothRequestsPastTheRead(refresh_token, () =>
      Promise.all([
        token({ grant_type: "refresh_token", refresh_token, client_id: client.client_id }),
        token({ grant_type: "refresh_token", refresh_token, client_id: client.client_id }),
      ]),
    );

    /* The premise: both requests really reached the read. Without it the pair
     * ran one after the other and this row would pass for any ordering. */
    assert.equal(peeks, 2, `the race was not staged — the store was read ${peeks} time(s), not twice`);
    const ok = [a, b].filter((x) => x.status === 200);
    const refused = [a, b].filter((x) => x.status === 400);
    assert.equal(ok.length, 1, `both concurrent requests spent the same refresh token: ${a.status} ${b.status}`);
    assert.equal(refused.length, 1);
    assert.equal(refused[0].json.error, "invalid_grant");
    assert.ok(ok[0].json.access_token);
  });
});

describe("(g) a replayed refresh token revokes the chain it was rotated into", () => {
  /**
   * Single use was enforced and called theft detection; it detected nothing.
   * The store kept only a token → row Map: a spent token was deleted, so a
   * REPLAYED token looked exactly like an unknown one, and nothing revoked what
   * it had been rotated into. Measured before this fix: the thief redeems a
   * stolen T with the owner's own (public) client_id and gets T2 — 200; the real
   * client replays T — 400; the thief's T2 — 200, and every rotation after it,
   * for the whole 30-day refreshTtlSec. OAuth 2.0 Security BCP §4.14.2: when a
   * rotated refresh token is presented again, the server cannot tell which of
   * the two holders is legitimate, so it revokes the whole family.
   *
   * The distinguishing observable is the THIRD request — the thief's T2 after
   * the replay. The first two answer 200 / 400 with or without detection.
   */
  async function grantFamily(name) {
    const r = await register({
      client_name: name,
      redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: "none",
    });
    assert.equal(r.status, 201, r.text);
    const client = r.json;
    let grant_id;
    const verifier = `verifier-${Math.random()}`;
    const code = `code-${Math.random()}`;
    oauthStore.saveCode({
      code,
      client_id: client.client_id,
      redirect_uri: CLAUDE_CALLBACK,
      code_challenge: sha256Base64Url(verifier),
      email: "reviewer@sessiontwin.ai",
      grant_id: (grant_id = plantGrant()),
      workspace_id: "ws_reviewer",
      scope: "sessiontwin.read sessiontwin.write offline_access",
      expires_at: Date.now() + 600_000,
    });
    const first = await token({
      grant_type: "authorization_code",
      code,
      redirect_uri: CLAUDE_CALLBACK,
      client_id: client.client_id,
      code_verifier: verifier,
    });
    assert.equal(first.status, 200, first.text);
    return { client, refresh_token: first.json.refresh_token, grant_id };
  }

  const refresh = (client, refresh_token) =>
    token({ grant_type: "refresh_token", refresh_token, client_id: client.client_id });

  it("the thief's rotated token dies the moment the stolen one is replayed", async () => {
    const { client, refresh_token: T } = await grantFamily("victim");

    const thief = await refresh(client, T);
    assert.equal(thief.status, 200, thief.text);
    const T2 = thief.json.refresh_token;

    const owner = await refresh(client, T);
    assert.equal(owner.status, 400, owner.text);
    assert.equal(owner.json.error, "invalid_grant");

    const after = await refresh(client, T2);
    assert.equal(after.status, 400,
      `a replayed refresh token revoked nothing — the thief's rotation still works: ${after.text}`);
    assert.equal(after.json.error, "invalid_grant");
  });

  it("the family is carried through every rotation, not only the first", async () => {
    const { client, refresh_token: T } = await grantFamily("victim-deep");
    let live = T;
    for (let i = 0; i < 3; i++) {
      const next = await refresh(client, live);
      assert.equal(next.status, 200, next.text);
      live = next.json.refresh_token;
    }
    assert.equal((await refresh(client, T)).status, 400);
    const after = await refresh(client, live);
    assert.equal(after.status, 400,
      `a replay of the family's first token left its fourth rotation alive: ${after.text}`);
  });

  it("the replay also drops the grant, so the family's access tokens and upstream session die with it", async () => {
    /* Revoking the refresh rows alone left the grant in the store: an access
     * token already minted from the family kept resolving for up to
     * accessTtlSec, and the founder's Supabase session stayed in memory until
     * the grant expired. The bystander is the control — a drop of every grant
     * would pass the first assertion. */
    const victim = await grantFamily("victim-grant");
    const bystander = await grantFamily("bystander-grant");
    const thief = await refresh(victim.client, victim.refresh_token);
    assert.equal(thief.status, 200, thief.text);
    assert.ok(oauthStore.getGrant(victim.grant_id), "the grant should be live before the replay");

    assert.equal((await refresh(victim.client, victim.refresh_token)).status, 400);
    assert.equal(oauthStore.getGrant(victim.grant_id), null,
      "a detected replay left the family's grant — and its upstream session — in the store");
    assert.ok(oauthStore.getGrant(bystander.grant_id), "revocation reached a grant outside the family");
  });

  it("a replay that races the winning request still revokes what the winner was issued", async () => {
    /* The winner spends T synchronously and then awaits the signer; the loser
     * sees T spent and revokes the family BEFORE the winner's new token is
     * stored. A revocation that only deleted live rows would miss it. */
    const { client, refresh_token: T } = await grantFamily("victim-race");
    const [a, b] = await Promise.all([refresh(client, T), refresh(client, T)]);
    const won = [a, b].find((x) => x.status === 200);
    assert.ok(won, `neither concurrent request was served: ${a.status} ${b.status}`);
    const after = await refresh(client, won.json.refresh_token);
    assert.equal(after.status, 400,
      `the token minted alongside a detected replay survived it: ${after.text}`);
  });

  it("…and revocation stops at the family: another grant of the same client is untouched", async () => {
    /* The control. Without it, clearing every refresh token of the client —
     * or the whole store — would pass the rows above. */
    const victim = await grantFamily("victim-scope");
    const other = await grantFamily("bystander");
    const sibling = await (async () => {
      const verifier = `verifier-${Math.random()}`;
      const code = `code-${Math.random()}`;
      oauthStore.saveCode({
        code,
        client_id: victim.client.client_id,
        redirect_uri: CLAUDE_CALLBACK,
        code_challenge: sha256Base64Url(verifier),
        email: "reviewer@sessiontwin.ai",
        grant_id: plantGrant(),
        workspace_id: "ws_reviewer",
        scope: "sessiontwin.read sessiontwin.write offline_access",
        expires_at: Date.now() + 600_000,
      });
      const res = await token({
        grant_type: "authorization_code",
        code,
        redirect_uri: CLAUDE_CALLBACK,
        client_id: victim.client.client_id,
        code_verifier: verifier,
      });
      assert.equal(res.status, 200, res.text);
      return res.json.refresh_token;
    })();

    assert.equal((await refresh(victim.client, victim.refresh_token)).status, 200);
    assert.equal((await refresh(victim.client, victim.refresh_token)).status, 400);

    const same = await refresh(victim.client, sibling);
    assert.equal(same.status, 200, `a replay in one family revoked another grant of the same client: ${same.text}`);
    const elsewhere = await refresh(other.client, other.refresh_token);
    assert.equal(elsewhere.status, 200, `a replay in one family revoked another client's token: ${elsewhere.text}`);
  });
});
