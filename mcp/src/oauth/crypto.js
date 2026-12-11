import {
  createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual,
} from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { publicUrl } from "../config.js";

export function randomId(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

export function sha256Base64Url(input) {
  return createHash("sha256").update(input).digest("base64url");
}

/** @param {string} verifier @param {string} challenge */
export function pkceValid(verifier, challenge) {
  if (!verifier || !challenge) return false;
  const computed = sha256Base64Url(verifier);
  try {
    return timingSafeEqual(Buffer.from(computed), Buffer.from(challenge));
  } catch {
    return false;
  }
}

/**
 * @param {object} payload
 * @param {string} secret
 * @param {number} ttlSec
 */
/**
 * Constant-time equality for two secrets of any length.
 *
 * Hashed first, so the comparison is always over 32 bytes and the LENGTH of the
 * configured secret does not leak through `timingSafeEqual`'s own length check.
 */
export function secretEquals(a, b) {
  const left = String(a || "");
  const right = String(b || "");
  if (!left || !right) return false;
  return timingSafeEqual(
    createHash("sha256").update(left).digest(),
    createHash("sha256").update(right).digest(),
  );
}

/**
 * THE ACCESS TOKEN NAMES WHO MINTED IT AND FOR WHAT (SEC-38, 2026-11-15).
 *
 * `iss` is this server (`publicUrl()`, the `issuer` in
 * `/.well-known/oauth-authorization-server`) and `aud` is the protected
 * resource (`${publicUrl()}/mcp`, the `resource` in
 * `/.well-known/oauth-protected-resource`). Verification pins HS256, the
 * issuer and the audience, so a token signed with OAUTH_JWT_SECRET by anything
 * else — another deployment sharing the secret, another algorithm, another
 * token type — is not an MCP bearer here.
 *
 * TOKENS MINTED BEFORE THIS CHANGE carry neither claim and are refused (401).
 * That is deliberate and costs nothing new: the grant store is in process
 * memory, so the deploy that ships this already ends every grant, and every
 * such token was already `grant_not_found`. The client refreshes; the sealed
 * refresh token is unaffected and the token it is exchanged for carries both.
 */
export const ACCESS_TOKEN_ALG = "HS256";

function accessTokenBinding(opts = {}) {
  return {
    issuer: opts.issuer ?? publicUrl(),
    audience: opts.audience ?? `${publicUrl()}/mcp`,
  };
}

/**
 * @param {object} payload @param {string} secret @param {number} ttlSec
 * @param {{ issuer?: string, audience?: string }} [opts] default: this server and its /mcp resource
 */
export async function signAccessToken(payload, secret, ttlSec, opts) {
  const key = new TextEncoder().encode(secret);
  const { issuer, audience } = accessTokenBinding(opts);
  return new SignJWT(payload)
    .setProtectedHeader({ alg: ACCESS_TOKEN_ALG })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(`${ttlSec}s`)
    .sign(key);
}

/**
 * @param {string} token @param {string} secret
 * @param {{ issuer?: string, audience?: string }} [opts] default: this server and its /mcp resource
 */
export async function verifyAccessToken(token, secret, opts) {
  const key = new TextEncoder().encode(secret);
  const { issuer, audience } = accessTokenBinding(opts);
  if (!issuer || !audience) throw new Error("access token verification needs an issuer and an audience");
  const { payload } = await jwtVerify(token, key, {
    algorithms: [ACCESS_TOKEN_ALG],
    issuer,
    audience,
  });
  return payload;
}

/**
 * A STATELESS CLIENT ID (DCR). The registration itself — name, redirect URIs,
 * auth method — is the client_id, HMAC-signed with a key derived from
 * OAUTH_JWT_SECRET. Nothing is stored, so a restart, a deploy or a second
 * machine with the same secret still knows the client, and a registration
 * flood has nothing to fill or evict. Rotating OAUTH_JWT_SECRET forgets every
 * client. Not a JWT, and a different key, so neither token passes as the other.
 */
const CLIENT_ID_PREFIX = "stc1.";
const CLIENT_ID_MAX = 4096;

function clientKey(secret) {
  return createHmac("sha256", String(secret)).update("sessiontwin oauth client_id v1").digest();
}

/** @param {object} meta @param {string} secret */
export function signClientId(meta, secret) {
  const body = Buffer.from(JSON.stringify(meta)).toString("base64url");
  const mac = createHmac("sha256", clientKey(secret)).update(CLIENT_ID_PREFIX + body).digest("base64url");
  return `${CLIENT_ID_PREFIX}${body}.${mac}`;
}

/** The signed metadata, or null for anything this secret did not sign. @param {string} id @param {string} secret */
export function verifyClientId(id, secret) {
  if (typeof id !== "string" || id.length > CLIENT_ID_MAX || !id.startsWith(CLIENT_ID_PREFIX)) return null;
  const parts = id.slice(CLIENT_ID_PREFIX.length).split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const expected = createHmac("sha256", clientKey(secret)).update(CLIENT_ID_PREFIX + parts[0]).digest("base64url");
  if (!secretEquals(expected, parts[1])) return null;
  try {
    const meta = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    return meta && typeof meta === "object" ? meta : null;
  } catch {
    return null;
  }
}

/** The client_secret of a stateless `client_secret_post` client: derived, never stored. */
export function clientSecretFor(clientId, secret) {
  return createHmac("sha256", clientKey(secret)).update(`secret.${clientId}`).digest("base64url");
}

/**
 * A SEALED REFRESH TOKEN. The MCP refresh token is no longer a random handle
 * into a process-memory Map that a restart empties: it is the grant itself,
 * encrypted, so a restarted process holding the same OAUTH_JWT_SECRET can
 * rebuild the grant from the token the client presents.
 *
 *   key   HKDF-SHA256(OAUTH_JWT_SECRET, salt, info = SEAL_INFO), 32 bytes. Its
 *         own label: the JWT key is the raw secret and the client_id key is
 *         HMAC(secret, "...client_id v1"), so no key opens another's tokens.
 *   seal  AES-256-GCM, a random 96-bit IV per token, and AAD naming the token
 *         type and THIS issuer, so a blob from another issuer (or another kind
 *         of token sealed later under this key) does not open here.
 *   wire  "str1." + base64url(iv | ciphertext | tag)
 *
 * The plaintext holds the user's Supabase refresh token. It is ENCRYPTED, not
 * signed-only: the `b44` lesson (store.js) is that a signed token is readable.
 * Never log a sealed token or what it opens to.
 */
const SEAL_PREFIX = "str1.";
const SEAL_INFO = "sessiontwin oauth refresh_token seal v1";
const SEAL_SALT = "sessiontwin oauth hkdf salt v1";
const SEAL_MAX = 4096;

function sealKey(secret) {
  return Buffer.from(hkdfSync("sha256", String(secret), SEAL_SALT, SEAL_INFO, 32));
}

function sealAad(issuer) {
  return Buffer.from(`sessiontwin refresh_token v1|${String(issuer)}`);
}

/** @param {object} claims @param {string} secret @param {string} issuer */
export function sealRefreshToken(claims, secret, issuer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealKey(secret), iv);
  cipher.setAAD(sealAad(issuer));
  const ct = Buffer.concat([cipher.update(JSON.stringify(claims), "utf8"), cipher.final()]);
  return SEAL_PREFIX + Buffer.concat([iv, ct, cipher.getAuthTag()]).toString("base64url");
}

/**
 * The claims, or null for anything this secret and issuer did not seal:
 * tampered, truncated, foreign, or not a sealed token at all. Expiry is the
 * caller's to check (`exp`, seconds).
 * @param {string} token @param {string} secret @param {string} issuer
 */
export function unsealRefreshToken(token, secret, issuer) {
  if (typeof token !== "string" || token.length > SEAL_MAX || !token.startsWith(SEAL_PREFIX)) return null;
  const raw = Buffer.from(token.slice(SEAL_PREFIX.length), "base64url");
  if (raw.length < 12 + 16 + 2) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", sealKey(secret), raw.subarray(0, 12));
    decipher.setAAD(sealAad(issuer));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const pt = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]);
    const claims = JSON.parse(pt.toString("utf8"));
    return claims && typeof claims === "object" && claims.v === 1 ? claims : null;
  } catch {
    return null;
  }
}
