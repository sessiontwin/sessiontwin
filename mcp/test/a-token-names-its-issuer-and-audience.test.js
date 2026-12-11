/**
 * SEC-38 (audit 2026-11-13): AN ACCESS TOKEN NAMES ITS ISSUER AND AUDIENCE,
 * AND IS VERIFIED UNDER ONE ALGORITHM.
 *
 * Until 2026-11-15 `signAccessToken` minted HS256 with no `iss` and no `aud`,
 * and `verifyAccessToken` called `jwtVerify(token, key)` with no options: any
 * HMAC algorithm jose would accept under the key passed, and no check that the
 * token was minted by THIS issuer FOR this resource. Anything else that signs
 * with OAUTH_JWT_SECRET (another deployment sharing it, a future token type)
 * would have minted a working MCP bearer.
 *
 * Now the token carries `iss` = MCP_PUBLIC_URL and `aud` = the protected
 * resource (`${MCP_PUBLIC_URL}/mcp`, as `/.well-known/oauth-protected-resource`
 * advertises), and verification pins `algorithms: ["HS256"]`, the issuer and
 * the audience.
 *
 * THE DISTINGUISHING OBSERVABLE: `resolveBearer(...).ok` for a token that is
 * correctly signed with the right secret and names a live grant, but lacks
 * `iss`/`aud`, names another, or uses HS512. Before the fix it is `true`;
 * after, `false` with status 401. The CONTROL (an honest token) is `true` both
 * times, so a 401 here is not a grant the harness failed to hold.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { SignJWT, decodeJwt } from "jose";
import { oauthStore } from "../src/oauth/store.js";
import { signAccessToken } from "../src/oauth/crypto.js";
import { resolveBearer } from "../src/oauth/middleware.js";

const SECRET = "sec38-issuer-audience-secret";
const BASE = "https://mcp.sec38.example";
const EMAIL = "founder@sessiontwin.ai";
const WS = "ws_sec38";
const GID = "g-sec38";
const saved = {};

before(() => {
  for (const k of ["MCP_PUBLIC_URL", "OAUTH_JWT_SECRET", "STWIN_TOKEN"]) saved[k] = process.env[k];
  process.env.MCP_PUBLIC_URL = BASE;
  process.env.OAUTH_JWT_SECRET = SECRET;
  delete process.env.STWIN_TOKEN;
  oauthStore.saveGrant({
    grant_id: GID,
    email: EMAIL,
    workspace_id: WS,
    upstream_access_token: "sb-access-sec38",
    upstream_refresh_token: "sb-refresh-sec38",
    upstream_expires_at: Date.now() + 3600_000,
    expires_at: Date.now() + 86_400_000,
  });
});

after(() => {
  oauthStore.dropGrant(GID);
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const CLAIMS = { sub: EMAIL, workspace_id: WS, gid: GID, scope: "sessiontwin.read" };
const reqWith = (token) => ({ headers: { authorization: `Bearer ${token}` } });

function mint({ alg = "HS256", iss, aud } = {}) {
  let jwt = new SignJWT(CLAIMS).setProtectedHeader({ alg }).setIssuedAt().setExpirationTime("1h");
  if (iss !== undefined) jwt = jwt.setIssuer(iss);
  if (aud !== undefined) jwt = jwt.setAudience(aud);
  return jwt.sign(new TextEncoder().encode(SECRET));
}

describe("SEC-38: the access token is pinned to its algorithm, issuer and audience", () => {
  test("CONTROL: a token this server mints names its issuer and audience, and resolves", async () => {
    const token = await signAccessToken(CLAIMS, SECRET, 3600);
    const payload = decodeJwt(token);
    assert.equal(payload.iss, BASE, "the access token carries no iss");
    assert.equal(payload.aud, `${BASE}/mcp`, "the access token carries no aud");
    const auth = await resolveBearer(reqWith(token));
    assert.equal(auth.ok, true, `harness failure: an honest token was refused: ${JSON.stringify(auth)}`);
  });

  test("CONTROL: the same claims minted by hand with the right iss and aud resolve", async () => {
    const auth = await resolveBearer(reqWith(await mint({ iss: BASE, aud: `${BASE}/mcp` })));
    assert.equal(auth.ok, true, `harness failure: ${JSON.stringify(auth)}`);
  });

  for (const [name, opts] of [
    ["with no iss and no aud", {}],
    ["with no aud", { iss: BASE }],
    ["with no iss", { aud: `${BASE}/mcp` }],
    ["for another issuer", { iss: "https://other.example", aud: `${BASE}/mcp` }],
    ["for another audience", { iss: BASE, aud: "https://other.example/mcp" }],
    ["signed HS512 under the same secret", { alg: "HS512", iss: BASE, aud: `${BASE}/mcp` }],
  ]) {
    test(`a correctly signed token ${name} is refused`, async () => {
      const auth = await resolveBearer(reqWith(await mint(opts)));
      assert.equal(auth.ok, false, `a token ${name} was accepted as an MCP bearer`);
      assert.equal(auth.status, 401);
    });
  }
});
