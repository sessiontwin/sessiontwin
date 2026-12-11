/**
 * GitHub OAuth — authorization URL, signed state, code exchange.
 * Same security shape as gmail-oauth.js (state JWT, origin fail-closed).
 */

import { encryptionSecret } from "./git-token.js";
import { githubWhoami } from "./git-github.js";
import { resolveSiteOrigin, siteOrigin } from "./gmail-oauth.js";

/**
 * Read user identity + private/public repos (register + observe), and install
 * the repository webhook (`admin:repo_hook`) so connecting a repo actually
 * connects it rather than producing a repo that looks connected and receives
 * nothing.
 *
 * Adding a scope here does NOT grant it to connections that already exist.
 * Those consented to `read:user repo` and to nothing else, and what they were
 * granted is recorded per connection — see `hookCapabilityOf` below.
 */
export const GITHUB_HOOK_SCOPE = "admin:repo_hook";
export const GITHUB_SCOPES = Object.freeze(["read:user", "repo", GITHUB_HOOK_SCOPE]);
const GITHUB_SCOPE = GITHUB_SCOPES.join(" ");
const GITHUB_AUTH = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN = "https://github.com/login/oauth/access_token";
const STATE_TTL_SEC = 600;

function envGet(k) {
  try { if (typeof Deno !== "undefined" && Deno.env?.get) return Deno.env.get(k); } catch {}
  if (typeof process !== "undefined" && process.env) return process.env[k];
  return undefined;
}

function envConfigured(k) {
  return Boolean(String(envGet(k) || "").trim());
}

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

export { resolveSiteOrigin, siteOrigin };

export function githubRedirectUri(origin) {
  return `${String(origin || siteOrigin()).replace(/\/$/, "")}/github/callback`;
}

export function githubOAuthConfigured() {
  return envConfigured("GITHUB_CLIENT_ID") && envConfigured("GITHUB_CLIENT_SECRET");
}

/**
 * PAT paste is harness / local-dev only — never the founder product path.
 * Production refuses connect_github unless ALLOW_GITHUB_PAT=1.
 * Founder reconnect is always OAuth (`buildGitHubAuthUrl`) — never PAT paste.
 */
export function githubPatHarnessAllowed() {
  if (envGet("ALLOW_GITHUB_PAT") === "1") return true;
  const nodeEnv = String(envGet("NODE_ENV") || "").toLowerCase();
  return nodeEnv === "test" || nodeEnv === "development";
}

export function githubClientId() {
  const id = String(envGet("GITHUB_CLIENT_ID") || "").trim();
  if (!id) throw new Error("Operator must set GITHUB_CLIENT_ID for GitHub OAuth");
  return id;
}

export function githubClientSecret() {
  const secret = String(envGet("GITHUB_CLIENT_SECRET") || "").trim();
  if (!secret) throw new Error("Operator must set GITHUB_CLIENT_SECRET for GitHub OAuth");
  return secret;
}

/** @param {{ workspaceId: string, email: string, origin: string }} opts */
export async function signGitHubOAuthState({ workspaceId, email, origin }) {
  return signJwt({
    ws: workspaceId,
    email: normEmail(email),
    origin: String(origin || siteOrigin()).replace(/\/$/, ""),
    exp: Math.floor(Date.now() / 1000) + STATE_TTL_SEC,
    nonce: randomHex(16),
    provider: "github",
  });
}

/** @param {string} state @param {{ email: string }} opts */
export async function verifyGitHubOAuthState(state, { email }) {
  const payload = await verifyJwt(state);
  if (!payload?.ws || !payload?.email) throw new Error("Invalid OAuth state payload");
  if (Number(payload.exp) < Math.floor(Date.now() / 1000)) throw new Error("OAuth state expired");
  if (normEmail(payload.email) !== normEmail(email)) throw new Error("OAuth state email mismatch");
  return payload;
}

/** @param {{ clientId: string, redirectUri: string, state: string }} opts */
export function buildGitHubAuthUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: GITHUB_SCOPE,
    state,
  });
  return `${GITHUB_AUTH}?${params.toString()}`;
}

/* ── what THIS connection was actually granted ─────────────────────────────── */

/**
 * The scopes GitHub says it granted, as a list.
 *
 * GitHub is inconsistent about the separator — the token exchange returns
 * `"repo,read:user"` and the `X-OAuth-Scopes` response header returns
 * `"repo, read:user"` — so split on either. What matters is that this parses
 * the GRANT, never the request: asking for three scopes and being granted two
 * is a normal outcome of the consent screen, not an error.
 */
export function parseGitHubGrantedScopes(raw) {
  if (Array.isArray(raw)) return raw.map((s) => String(s || "").trim()).filter(Boolean);
  return String(raw || "").split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Two states, same shape as Gmail's `send_capability`, and for the same reason.
 *
 * `granted`             this connection re-consented and carries admin:repo_hook.
 * `reconsent_required`  it does not, INCLUDING the case where we simply do not
 *                       know — every connection stored before this field existed
 *                       was granted `read:user repo` and nothing else.
 *
 * Neither value says anything about whether a hook was ever installed. That is
 * a property of a Repository row (`webhook_install_state`), not of the
 * connection, and conflating "may install" with "did install" is exactly how a
 * gap becomes invisible.
 */
export const HOOK_CAPABILITY = Object.freeze({
  GRANTED: "granted",
  RECONSENT_REQUIRED: "reconsent_required",
});

export function grantedScopesCanInstallHook(scopes) {
  return parseGitHubGrantedScopes(scopes).includes(GITHUB_HOOK_SCOPE);
}

/**
 * FAIL CLOSED. A missing `granted_scopes` is not permission; it is the absence
 * of evidence, and the only connections missing it are the ones consented
 * before the hook scope was ever requested. Defaulting that to "can install"
 * would mean every existing connection silently appeared able to write webhook
 * configuration into the founder's repositories on deploy day — and worse, the
 * install would then be *attempted* and fail, leaving a product that believes
 * it wired something it did not.
 */
export function hookCapabilityOf(conn) {
  return grantedScopesCanInstallHook(conn?.granted_scopes)
    ? HOOK_CAPABILITY.GRANTED
    : HOOK_CAPABILITY.RECONSENT_REQUIRED;
}

/** Why it cannot install, in words a founder can act on. Null when it can. */
export function hookCapabilityReason(conn) {
  if (hookCapabilityOf(conn) === HOOK_CAPABILITY.GRANTED) return null;
  const known = parseGitHubGrantedScopes(conn?.granted_scopes);
  if (!known.length) {
    return "This GitHub connection was authorized before automatic webhook setup existed, "
      + "so we do not know that it may manage webhooks — and unknown is not permission. "
      + "Reconnect GitHub to grant webhook access; until then this repo receives no events.";
  }
  return `This GitHub connection was not granted ${GITHUB_HOOK_SCOPE}. `
    + "Reconnect GitHub and accept the webhook permission on GitHub's consent screen; "
    + "until then this repo receives no events.";
}

/* ── learning what a connection already has, instead of assuming ────────────── */

/**
 * The outcomes of asking GitHub what a credential carries. Each one is a
 * different sentence, and the difference is the whole point.
 *
 *   learned      GitHub named the scopes. Whatever it said is now recorded —
 *                including a shorter list than before.
 *   not_offered  GitHub answered, and said nothing about scopes. Fine-grained
 *                PATs send no `X-OAuth-Scopes` header at all. Silence is not a
 *                grant and not a revocation; nothing is written.
 *   unreachable  we could not ask. A rate limit, a 5xx, a 401 that blames the
 *                credential — none of which is evidence about permission.
 *                Nothing is written.
 *   not_possible no token, or no row to write to.
 */
export const SCOPE_LEARN_OUTCOME = Object.freeze({
  LEARNED: "learned",
  NOT_OFFERED: "not_offered",
  UNREACHABLE: "unreachable",
  NOT_POSSIBLE: "not_possible",
});

/**
 * Decide what to record, given what GitHub said. Pure — no network, no writes —
 * so the rule can be tested without a transport.
 *
 * The rule has exactly one asymmetry, and it is deliberate: GitHub's ANSWER is
 * authoritative in both directions, but GitHub's SILENCE is authoritative in
 * neither. A credential that reports `repo,read:user,admin:repo_hook` has the
 * hook scope — that is not an inference, it is GitHub's own statement about its
 * own token, and refusing to believe it would make `reconsent_required` a
 * population that can never shrink. A credential that reports nothing tells us
 * nothing, and unknown is still not permission.
 *
 * @param {object} conn the GitConnection row
 * @param {string|string[]|null|undefined} reported what GitHub said; `null`/
 *   `undefined` mean it said nothing (no `X-OAuth-Scopes` header)
 * @returns {{ outcome: string, granted_scopes: string[]|null, changed: boolean,
 *             gained_hook_scope: boolean, lost_hook_scope: boolean }}
 */
export function scopeLearningDecision(conn, reported) {
  const before = parseGitHubGrantedScopes(conn?.granted_scopes);
  const hadHook = before.includes(GITHUB_HOOK_SCOPE);

  if (reported === null || reported === undefined) {
    return {
      outcome: SCOPE_LEARN_OUTCOME.NOT_OFFERED,
      granted_scopes: null,
      changed: false,
      gained_hook_scope: false,
      lost_hook_scope: false,
    };
  }

  const after = parseGitHubGrantedScopes(reported);
  const hasHook = after.includes(GITHUB_HOOK_SCOPE);
  const changed = JSON.stringify([...before].sort()) !== JSON.stringify([...after].sort());
  return {
    outcome: SCOPE_LEARN_OUTCOME.LEARNED,
    granted_scopes: after,
    changed,
    gained_hook_scope: !hadHook && hasHook,
    lost_hook_scope: hadHook && !hasHook,
  };
}

/**
 * Ask GitHub what this connection's credential carries, and record the answer.
 *
 * ## Why this exists
 *
 * `granted_scopes` was written only at connect time, so the `reconsent_required`
 * population could never shrink without a founder action — and that included
 * connections whose credential ALREADY carries `admin:repo_hook`. A classic PAT
 * pasted with the box ticked was permanently reported as unable to install a
 * hook it was in fact allowed to install. That is fail-closed producing a false
 * negative forever, which is its own kind of dishonesty.
 *
 * The fix is not to relax the default. It is to stop guessing in either
 * direction and read GitHub's own answer: `githubWhoami` returns the
 * `X-OAuth-Scopes` response header, which is GitHub stating what the token can
 * do. Recording that is a measurement, exactly like the 201 that proves a hook
 * exists.
 *
 * ## What it will and will not fix
 *
 * It shrinks the population only where the credential genuinely already holds
 * the scope. An OAuth connection made before `admin:repo_hook` was requested
 * does NOT hold it, GitHub will say so, and that connection stays
 * `reconsent_required` — correctly. For those, the founder reconnecting is the
 * only honest answer and no code can substitute for it.
 *
 * Same read-path-migration shape as `decryptAndUpgradeGitToken`: a connection in
 * active use converts on first use, and a failure to persist never takes down
 * the read that prompted it.
 *
 * @param {{ update?: (id: string, patch: object) => Promise<any> }} entity e.g. sr.entities.GitConnection
 * @param {object} conn the GitConnection row (mutated in place on success, so a
 *   caller holding it sees the new capability without a re-read)
 * @param {string} token decrypted credential
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 */
export async function refreshGrantedScopes(entity, conn, token, opts = {}) {
  const access = String(token || "").trim();
  if (!access || !conn) {
    return {
      outcome: SCOPE_LEARN_OUTCOME.NOT_POSSIBLE,
      changed: false,
      persisted: false,
      capability: hookCapabilityOf(conn),
      reason: "no credential to ask with",
    };
  }

  let reported;
  try {
    const who = await githubWhoami(access, opts);
    reported = who?.scopes;
  } catch (e) {
    // A 401 here is famously ambiguous — this platform returns rate limits as a
    // 401 that blames the credential. Treating it as "scopes revoked" would turn
    // a transport failure into a permission verdict, so it writes nothing.
    return {
      outcome: SCOPE_LEARN_OUTCOME.UNREACHABLE,
      changed: false,
      persisted: false,
      capability: hookCapabilityOf(conn),
      reason: `could not ask GitHub what this credential carries: ${e?.message || String(e)}`,
    };
  }

  const decision = scopeLearningDecision(conn, reported);
  if (decision.outcome !== SCOPE_LEARN_OUTCOME.LEARNED) {
    return {
      ...decision,
      persisted: false,
      capability: hookCapabilityOf(conn),
      reason: "GitHub did not say which scopes this credential carries — no "
        + "X-OAuth-Scopes header, which is what a fine-grained PAT does. Unknown "
        + "is not permission, so nothing was recorded.",
    };
  }

  let persisted = false;
  if (decision.changed && conn.id && typeof entity?.update === "function") {
    try {
      await entity.update(conn.id, { granted_scopes: decision.granted_scopes });
      persisted = true;
    } catch {
      persisted = false;
    }
  }
  // Keep the caller's in-memory row consistent with what GitHub just said, even
  // when the write failed: the capability it acts on this request should be the
  // measured one, not the stale one.
  conn.granted_scopes = decision.granted_scopes;

  return { ...decision, persisted, capability: hookCapabilityOf(conn), reason: null };
}

/** @param {string} code @param {string} redirectUri */
export async function exchangeGitHubAuthCode(code, redirectUri) {
  const authCode = String(code || "").trim();
  if (!authCode) throw new Error("Authorization code is required");

  const res = await fetch(GITHUB_TOKEN, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      client_id: githubClientId(),
      client_secret: githubClientSecret(),
      code: authCode,
      redirect_uri: redirectUri,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    throw new Error(data.error_description || data.error || "GitHub code exchange failed");
  }
  const access = String(data.access_token || "").trim();
  if (!access) throw new Error("GitHub did not return an access token");
  return data;
}
