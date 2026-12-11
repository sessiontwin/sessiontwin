/**
 * A TOKEN THIS SERVER DID NOT SIGN IS NOT A TOKEN.
 *
 * The tenant boundary on `/mcp` is one call: `verifyAccessToken`
 * (`src/oauth/crypto.js`) runs `jose.jwtVerify` against `OAUTH_JWT_SECRET`, and
 * `resolveBearer` (`src/oauth/middleware.js`) then reads the workspace OFF THE
 * TOKEN'S PAYLOAD (`payload.workspace_id || grant.workspace_id`). So the
 * signature is the only thing standing between a caller and any workspace the user
 * cares to write into a claim. Until this file nothing graded it: replacing
 * `jwtVerify` with `decodeJwt` changed the result of no existing MCP test
 * (measured 2026-10-10 in a scratch copy of `mcp/`).
 *
 * Three forgeries, each holding the `gid` of a REAL grant held in the store, so
 * the grant lookup that follows the signature check would succeed and only the
 * signature can refuse them:
 *
 *   1. the honest claims, signed with a secret that is not this server's;
 *   2. the honest claims under `alg: none`, with no signature at all;
 *   3. an honest, server-signed token whose payload segment is re-encoded to
 *      carry ANOTHER workspace_id, the original signature left in place.
 *
 * Each must resolve to exactly `{ ok: false, status: 401 }`, and the first is
 * also sent over HTTP to `POST /mcp`, which must answer 401.
 *
 * The control first: the same claims, signed with the server's own secret,
 * DO resolve — so a refusal below is the forgery being refused, not the grant
 * being missing.
 *
 * WHAT THIS FILE DOES NOT SAY: that a token signed with the real secret and
 * carrying a foreign workspace_id is refused. It is not — `middleware.js`
 * prefers the payload's workspace to the grant's — and nothing in this
 * process can mint one without the secret. That is a residual, not a guard.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { oauthStore } from "../src/oauth/store.js";
import { signAccessToken } from "../src/oauth/crypto.js";
import { resolveBearer } from "../src/oauth/middleware.js";

const SECRET = "the-servers-own-signing-secret";
const NOT_THE_SECRET = "a-secret-this-server-never-held";
const GRANT_ID = "grant-forgery-target";
const HOME_WS = "ws_home_of_the_grant";
const OTHER_WS = "ws_somebody_elses_company";
const CLAIMS = { sub: "founder@sessiontwin.ai", workspace_id: HOME_WS, gid: GRANT_ID, scope: "sessiontwin.read sessiontwin.write" };

const prev = {};
function setEnv(key, value) {
  if (!(key in prev)) prev[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function req(token) {
  return { headers: { authorization: `Bearer ${token}` } };
}

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

before(() => {
  setEnv("OAUTH_JWT_SECRET", SECRET);
  setEnv("NODE_ENV", undefined);
  oauthStore.saveGrant({
    grant_id: GRANT_ID,
    email: CLAIMS.sub,
    workspace_id: HOME_WS,
    upstream_access_token: "upstream-access-of-the-real-grant",
    upstream_refresh_token: "upstream-refresh-of-the-real-grant",
    upstream_expires_at: Date.now() + 3_600_000,
    expires_at: Date.now() + 3_600_000,
  });
});

after(() => {
  oauthStore.dropGrant(GRANT_ID);
  for (const [k, v] of Object.entries(prev)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("the control: a token this server signed resolves through its grant", () => {
  test("the honest token resolves to the grant's workspace and session", async () => {
    const honest = await signAccessToken(CLAIMS, SECRET, 3600);
    const r = await resolveBearer(req(honest));
    assert.equal(r.ok, true, "the honest token was refused, so no refusal below proves anything");
    assert.equal(r.ctx.workspaceId, HOME_WS);
    assert.equal(r.ctx.accessToken, "upstream-access-of-the-real-grant");
  });
});

describe("a forgery that names a real grant is refused by the signature, 401", () => {
  test("1. the same claims signed with a different secret", async () => {
    const forged = await signAccessToken(CLAIMS, NOT_THE_SECRET, 3600);
    const r = await resolveBearer(req(forged));
    assert.deepEqual(r, { ok: false, status: 401 },
      "a token signed with a secret this server never held resolved to a context");
  });

  test("2. the same claims under alg:none, with no signature", async () => {
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64url({ alg: "none", typ: "JWT" })}.${b64url({ ...CLAIMS, iat: now, exp: now + 3600 })}.`;
    const r = await resolveBearer(req(unsigned));
    assert.deepEqual(r, { ok: false, status: 401 },
      "an unsigned alg:none token resolved to a context");
  });

  test("3. a server-signed token whose payload is re-encoded to carry another workspace_id", async () => {
    const honest = await signAccessToken(CLAIMS, SECRET, 3600);
    const [header, payload, signature] = honest.split(".");
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    assert.equal(claims.workspace_id, HOME_WS);
    const tampered = `${header}.${b64url({ ...claims, workspace_id: OTHER_WS })}.${signature}`;
    assert.notEqual(tampered, honest);
    const r = await resolveBearer(req(tampered));
    assert.deepEqual(r, { ok: false, status: 401 },
      `a token re-encoded to name ${OTHER_WS} resolved — with the payload preferred, that is another tenant's context`);
  });
});

describe("over HTTP, the forgery never reaches the MCP transport", () => {
  test("POST /mcp with a token signed by another secret answers 401", async () => {
    setEnv("MCP_PUBLIC_URL", "http://127.0.0.1:8787");
    const app = createApp({ oauth: true });
    const listener = await new Promise((r) => { const l = app.listen(0, "127.0.0.1", () => r(l)); });
    const base = `http://127.0.0.1:${listener.address().port}`;
    try {
      const forged = await signAccessToken(CLAIMS, NOT_THE_SECRET, 3600);
      const res = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Origin: "https://claude.ai",
          Authorization: `Bearer ${forged}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "forger", version: "0" } },
        }),
      });
      const body = await res.text();
      assert.equal(res.status, 401, `a forged token reached /mcp: ${res.status} ${body.slice(0, 200)}`);
      assert.match(res.headers.get("www-authenticate") || "", /Bearer/);
    } finally {
      await new Promise((r) => listener.close(() => r()));
    }
  });
});
