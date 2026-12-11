/**
 * Gmail OAuth v3 — authorization URL, signed state, code exchange.
 * Uses Web Crypto (Deno + Node test runner + browser).
 */

import { encryptionSecret } from "./git-token.js";

export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

/**
 * The scope that lets this deployment put a message in a customer's inbox.
 *
 * It was deliberately absent until 2026-08-11. Reading a mailbox and writing to
 * the world are different powers, and the second one was not taken until there
 * was a human gate in front of it — see `shared/case-reply.js`, which is the
 * only thing in this repository that may reach `messages/send`.
 */
export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";

/** What a NEW consent asks for. Existing grants are whatever they were. */
export const GMAIL_SCOPES = Object.freeze([GMAIL_READONLY_SCOPE, GMAIL_SEND_SCOPE]);

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const STATE_TTL_SEC = 600;

function envGet(k) {
  try { if (typeof Deno !== "undefined" && Deno.env?.get) return Deno.env.get(k); } catch {}
  if (typeof process !== "undefined" && process.env) return process.env[k];
  return undefined;
}

function envConfigured(k) {
  return Boolean(String(envGet(k) || "").trim());
}

/**
 * The secret that signs the Gmail OAuth **state** JWT.
 *
 * SECURITY (fixed 2026-08-10). This used to end `|| "dev-only-git-token-key"` —
 * unconditionally, with no environment check — while `git-token.js`, resolving the
 * very same secret, fails closed unless NODE_ENV is test/development or
 * ALLOW_DEV_GIT_TOKEN_KEY=1. Two policies for one secret, and the weaker one
 * guarded OAuth state.
 *
 * State is what ties a Google callback back to the workspace that started it. With
 * a publicly known signing key an attacker mints their own state, so a callback can
 * be pointed at a workspace that never asked for it — account-linking forgery from a
 * default value, on any production deploy that simply forgot to set the env var.
 * Base44's Deno runtime frequently omits NODE_ENV=production, which is exactly why
 * the shared resolver keys off an explicit dev opt-in rather than absence of one.
 *
 * Now delegated rather than duplicated: one resolver, one policy, and it throws.
 */
function oauthSecret() {
  return encryptionSecret();
}

function normEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function b64url(bytesOrStr) {
  const bytes = typeof bytesOrStr === "string"
    ? new TextEncoder().encode(bytesOrStr)
    : bytesOrStr;
  let b64;
  if (typeof Buffer !== "undefined") b64 = Buffer.from(bytes).toString("base64");
  else {
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    b64 = btoa(s);
  }
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDec(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function signJwt(payload) {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  const data = `${header}.${body}`;
  const key = await hmacKey(oauthSecret());
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return `${data}.${b64url(new Uint8Array(sig))}`;
}

async function verifyJwt(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("Invalid OAuth state");
  const [header, body, sig] = parts;
  const data = `${header}.${body}`;
  const key = await hmacKey(oauthSecret());
  const ok = await crypto.subtle.verify(
    "HMAC",
    key,
    b64urlDec(sig),
    new TextEncoder().encode(data),
  );
  if (!ok) throw new Error("Invalid OAuth state signature");
  return JSON.parse(new TextDecoder().decode(b64urlDec(body)));
}

function randomHex(bytes) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function siteOrigin() {
  return envGet("SITE_URL") || "https://sessiontwin.ai";
}

function isLocalDevOrigin(origin) {
  try {
    const u = new URL(String(origin || "").trim());
    return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

/**
 * Is THIS DEPLOYMENT a local dev one? Server configuration only — see the note in
 * `functions/auth-link/entry.js`. SITE_URL cannot be influenced by a request.
 */
function isLocalDevDeployment() {
  return isLocalDevOrigin(siteOrigin());
}

/**
 * OAuth redirects must land on the origin that requested them (localhost dev).
 *
 * SECURITY (fixed 2026-08-09, same class as the auth-link magic-link bug): the
 * caller's `origin` is honoured ONLY on a dev deployment. Previously any request
 * could set `origin: "http://localhost…"` and steer the OAuth redirect URI, which on
 * a production deployment means the redirect target — and therefore the authorization
 * code — is chosen by the caller rather than by the server.
 */
export function resolveSiteOrigin(body) {
  if (!isLocalDevDeployment()) return siteOrigin();
  const raw = String(body?.origin || "").trim();
  if (raw && isLocalDevOrigin(raw)) return raw.replace(/\/$/, "");
  return siteOrigin();
}

export function gmailRedirectUri(origin) {
  return `${String(origin || siteOrigin()).replace(/\/$/, "")}/gmail/callback`;
}

export function googleOAuthConfigured() {
  return envConfigured("GOOGLE_CLIENT_ID") && envConfigured("GOOGLE_CLIENT_SECRET");
}

export function googleClientId() {
  const id = String(envGet("GOOGLE_CLIENT_ID") || "").trim();
  if (!id) throw new Error("Operator must set GOOGLE_CLIENT_ID for Gmail OAuth");
  return id;
}

export function googleClientSecret() {
  const secret = String(envGet("GOOGLE_CLIENT_SECRET") || "").trim();
  if (!secret) throw new Error("Operator must set GOOGLE_CLIENT_SECRET for Gmail OAuth");
  return secret;
}

/** @param {{ workspaceId: string, email: string, origin: string }} opts */
export async function signGmailOAuthState({ workspaceId, email, origin }) {
  return signJwt({
    ws: workspaceId,
    email: normEmail(email),
    origin: String(origin || siteOrigin()).replace(/\/$/, ""),
    exp: Math.floor(Date.now() / 1000) + STATE_TTL_SEC,
    nonce: randomHex(16),
  });
}

/** @param {string} state @param {{ email: string }} opts */
export async function verifyGmailOAuthState(state, { email }) {
  const payload = await verifyJwt(state);
  if (!payload?.ws || !payload?.email) throw new Error("Invalid OAuth state payload");
  if (Number(payload.exp) < Math.floor(Date.now() / 1000)) throw new Error("OAuth state expired");
  if (normEmail(payload.email) !== normEmail(email)) throw new Error("OAuth state email mismatch");
  return payload;
}

/** @param {{ clientId: string, redirectUri: string, state: string }} opts */
export function buildGmailAuthUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    state,
  });
  return `${GOOGLE_AUTH}?${params.toString()}`;
}

/* ── what THIS connection was actually granted ─────────────────────────────── */

/**
 * The scopes Google says it granted, as a list.
 *
 * Google returns them space-separated in the token response, and the set it
 * returns is the set that exists — asking for two and being granted one is a
 * normal outcome of the consent screen, not an error.
 */
export function parseGrantedScopes(raw) {
  if (Array.isArray(raw)) return raw.map((s) => String(s || "").trim()).filter(Boolean);
  return String(raw || "").split(/\s+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Two states, and the difference between them is the whole point of this file.
 *
 * `granted`             this connection re-consented and carries gmail.send.
 * `reconsent_required`  it does not, INCLUDING the case where we simply do not
 *                       know — a connection stored before this field existed
 *                       was granted `gmail.readonly` and nothing else.
 *
 * Neither value says anything about whether a send was ever attempted. That is
 * a property of a message (`send_state` on the CaseMessage row), not of the
 * connection, and conflating the two is how "we never tried" becomes "it works".
 */
export const SEND_CAPABILITY = Object.freeze({
  GRANTED: "granted",
  RECONSENT_REQUIRED: "reconsent_required",
});

export function grantedScopesCanSend(scopes) {
  return parseGrantedScopes(scopes).includes(GMAIL_SEND_SCOPE);
}

/**
 * FAIL CLOSED. A missing `granted_scopes` is not permission; it is the absence
 * of evidence, and the only connections missing it are the ones consented under
 * the read-only scope. Defaulting that to "can send" would mean an existing
 * connection silently gained the power to write to customers on deploy day.
 */
export function sendCapabilityOf(conn) {
  return grantedScopesCanSend(conn?.granted_scopes)
    ? SEND_CAPABILITY.GRANTED
    : SEND_CAPABILITY.RECONSENT_REQUIRED;
}

/** Why it cannot send, in words a founder can act on. Null when it can. */
export function sendCapabilityReason(conn) {
  if (sendCapabilityOf(conn) === SEND_CAPABILITY.GRANTED) return null;
  const known = parseGrantedScopes(conn?.granted_scopes);
  if (!known.length) {
    return "This Gmail connection was authorized for reading only, before sending existed. "
      + "Reconnect Gmail to grant send access — nothing can be emailed until you do.";
  }
  return "This Gmail connection was not granted the send scope. "
    + "Reconnect Gmail and accept the send permission on Google's consent screen.";
}

/** @param {string} code @param {string} redirectUri */
export async function exchangeGmailAuthCode(code, redirectUri) {
  const authCode = String(code || "").trim();
  if (!authCode) throw new Error("Authorization code is required");

  const res = await fetch(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: authCode,
      client_id: googleClientId(),
      client_secret: googleClientSecret(),
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error_description || data.error || "Gmail code exchange failed");
  }
  return data;
}
