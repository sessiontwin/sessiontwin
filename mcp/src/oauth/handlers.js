import { extraRedirectUris, oauthConfig, publicUrl, supabaseAuthConfig } from "../config.js";
import { oauthStore } from "./store.js";
import { oauthClientMetadataDocument } from "./metadata.js";
import {
  clientSecretFor, pkceValid, randomId, sealRefreshToken, secretEquals, sha256Base64Url, signAccessToken, signClientId,
  unsealRefreshToken, verifyClientId,
} from "./crypto.js";
import { ensureWorkspace, exchangePkceCode } from "./supabase-auth.js";
import { refreshGrantUpstream, UPSTREAM_SKEW_MS } from "./upstream.js";

/**
 * THE DOOR SIGNS IN THROUGH SUPABASE AUTH, AND NEVER COLLECTS A PASSWORD.
 *
 * Until 2026-09-24 `GET /oauth/authorize` rendered this server's own email +
 * password form, `POST /oauth/login` posted the password to Base44 through
 * `@base44/sdk`, and the Base44 session rode inside the issued JWT in cleartext
 * as the claim `b44`. Three defects in one door (audit 2026-09-17 S5): a
 * third-party-looking page asking for a password, a plane the product left on
 * 2026-08-21, and an upstream credential readable by anyone holding the MCP
 * token.
 *
 * Now:
 *
 *   GET  /oauth/authorize   validates the MCP client exactly as before, then
 *                           302s to Supabase Auth's own authorize endpoint
 *                           with a PKCE challenge whose verifier never leaves
 *                           this process. No form, no password field.
 *   GET  /oauth/callback    Supabase returns `code`; it is exchanged with that
 *                           verifier for a Supabase session, the plane's
 *                           `workspace` `ensure` is called with the user's own
 *                           JWT (the plane applies invite-only admission, not
 *                           this server), the session is held server-side
 *                           with the pending authorization, and the client and
 *                           redirect host are shown to them on a consent page
 *                           (SEC-13). No grant and no code yet.
 *   POST /oauth/consent     their Approve, bound to that consent (one-time, CSRF
 *                           token, cookie, same origin): the session is stored
 *                           under an opaque grant id and the MCP code goes back
 *                           to the client. Deny sends `access_denied` there.
 *   POST /oauth/token       issues a JWT carrying `gid` — never the upstream
 *                           token. The refresh leg refreshes the Supabase
 *                           session too, so the grant does not outlive it.
 *   POST /oauth/login       the Base44 password post. REFUSED by name,
 *                           `base44_login_retired`, 410, and its body is never
 *                           read.
 */

const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

/** The path Supabase Auth returns to. The hosted project's redirect allowlist must admit it. */
export const SUPABASE_CALLBACK_PATH = "/oauth/callback";

/**
 * Every refusal this door can emit, by name. The key is the machine-readable
 * reason; the value is what the founder is told. Nothing here claims a
 * capability the server does not have.
 */
export const DOOR_REFUSALS = Object.freeze({
  supabase_auth_not_configured:
    "Sign-in is not configured on this server: Supabase Auth needs a project anon key and a sign-in provider, and this server has none set.",
  authorization_session_lost:
    "This sign-in is not known to this server. It expired (after 15 minutes), was already used, or was lost when the server restarted. Start again from Claude.",
  supabase_sign_in_refused:
    "Supabase Auth did not complete the sign-in.",
  supabase_unreachable:
    "Supabase Auth could not be reached, so the sign-in was not completed.",
  workspace_refused:
    "You signed in, but the SessionTwin plane did not return a company for this account.",
  consent_not_bound:
    "This approval did not come from the consent page this server showed you, in this browser. Nothing was authorised. Start again from Claude.",
  base44_login_retired:
    "This server no longer accepts a password. The Base44 sign-in it used is retired. Start again from Claude, and this server will send you to Supabase Auth to sign in with your provider account.",
});

/**
 * The grant a token names is not held here. Shared by the token endpoint and
 * `middleware.js`'s `resolveBearer`, so the client hears one name for one
 * condition whichever door it knocked on.
 */
export const GRANT_NOT_FOUND =
  "grant_not_found: the sign-in this token belongs to is not held by this server — it expired, was evicted, or was lost when the server restarted. Sign in again.";

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

/**
 * A refusal page. It names the reason in text a person can read AND as a
 * `data-reason` a test (or a support ticket) can match, and it carries no form.
 */
function sendRefusal(res, status, reason, detail) {
  res.status(status);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("X-SessionTwin-Refusal", reason);
  const message = DOOR_REFUSALS[reason] || reason;
  res.end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SessionTwin — sign-in refused</title>
<style>body{font-family:system-ui,sans-serif;max-width:420px;margin:48px auto;padding:0 16px;color:#181a20}p{color:#555;font-size:.95rem;line-height:1.45}code{font-size:.85rem}</style>
</head><body>
<h1>Sign-in refused</h1>
<p data-reason="${escapeHtml(reason)}">${escapeHtml(message)}</p>
${detail ? `<p>${escapeHtml(detail)}</p>` : ""}
<p><code>${escapeHtml(reason)}</code></p>
</body></html>`);
}

/**
 * THE CLIENT THIS SERVER PUBLISHES ABOUT ITSELF.
 *
 * `/oauth-client-metadata.json` serves the document, and a client_id equal to
 * its URL resolves here. It is NOT advertised: `authorizationServerMetadata()`
 * says `client_id_metadata_document_supported: false` since 2026-11-08,
 * because Claude picks CIMD when it reads true and this server fetches no
 * client_id URL, so Claude's authorize was refused. This path serves only a
 * client that already knows the published id.
 *
 * It matters more than tidiness here because the store is three in-memory
 * `Map`s and `fly.toml` runs `auto_stop_machines = "stop"` with
 * `min_machines_running = 0`: every dynamic registration dies at scale-to-zero
 * and a connected client comes back to `invalid_client` with nowhere to go.
 * The published document survives a restart because it is derived rather
 * than stored; since 2026-11-08 so does every DCR client (`signClientId`).
 *
 * NOTHING IS FETCHED. Only THIS server's own published URL resolves; any other
 * URL is refused. Dereferencing an arbitrary client_id URL would make the
 * authorization endpoint an outbound fetch driven by an unauthenticated
 * request, and the document it came back with would decide its own redirect
 * allowlist.
 */
export function publishedClientId() {
  return `${publicUrl()}/oauth-client-metadata.json`;
}

/**
 * The registered client, or the published one, or null. Never a fetch.
 * @param {string} clientId
 */
export function resolveClient(clientId) {
  const stored = oauthStore.getClient(clientId);
  if (stored) return stored;
  if (clientId && clientId === publishedClientId()) {
    const doc = oauthClientMetadataDocument();
    return {
      client_id: doc.client_id,
      client_name: doc.client_name,
      redirect_uris: doc.redirect_uris,
      /* PUBLIC, and it has to be: a client identified by a URL anyone can read
       * holds no secret, so it is bound by PKCE and the redirect allowlist
       * alone — the same two things that bind every `none` client this server
       * registers dynamically today. */
      token_endpoint_auth_method: "none",
      created_at: 0,
      published: true,
    };
  }
  /* A DCR client: its signed id IS its registration (see `signClientId`). */
  const secret = oauthConfig().jwtSecret;
  const meta = verifyClientId(clientId, secret);
  if (meta && Array.isArray(meta.r) && AUTH_METHODS.includes(meta.m)) {
    return {
      client_id: clientId,
      client_name: meta.n,
      redirect_uris: meta.r,
      token_endpoint_auth_method: meta.m,
      client_secret: meta.m === "client_secret_post" ? clientSecretFor(clientId, secret) : undefined,
      created_at: Number(meta.iat || 0) * 1000,
    };
  }
  return null;
}

/**
 * THE SIZE OF ONE REGISTRATION (audit F104). `CLIENT_MAX` bounds how many
 * clients are held; these bound what one of them may carry, or a single 100 kb
 * body per slot still fills the machine. The Claude callback is 41 characters
 * and a loopback callback is under 40.
 */
export const CLIENT_NAME_MAX = 200;
export const REDIRECT_URIS_MAX = 5;
const REDIRECT_URI_MAX = 256;
const AUTH_METHODS = ["none", "client_secret_post"];

/** An http loopback redirect (RFC 8252 §7.3): any port, any path; no userinfo, no fragment. */
function isLoopbackRedirect(u) {
  return u.protocol === "http:"
    && (u.hostname === "localhost" || u.hostname === "127.0.0.1")
    && !u.username && !u.password && !u.hash;
}

/**
 * EXACT URIs, PLUS LOOPBACK. The default exact list is the one Claude callback
 * the findings source; any other platform's callback is an operator decision,
 * set in `MCP_REDIRECT_URIS` (exact, https only — see `extraRedirectUris`).
 * Loopback http on 127.0.0.1 or localhost is admitted on any port and any path
 * (RFC 8252 §7.3): the code lands on the user's own machine.
 */
function redirectAllowed(uri) {
  if (!uri || typeof uri !== "string" || uri.length > REDIRECT_URI_MAX) return false;
  if (uri === CLAUDE_CALLBACK || extraRedirectUris().includes(uri)) return true;
  try {
    return isLoopbackRedirect(new URL(uri));
  } catch {
    return false;
  }
}

/**
 * Does a requested redirect match one the client registered? Exact, except
 * that a loopback redirect may differ in PORT only (RFC 8252 §7.3: the client
 * picks a free port at request time).
 */
function redirectMatches(registered, uri) {
  if (registered.includes(uri)) return true;
  let u;
  try { u = new URL(uri); } catch { return false; }
  if (!isLoopbackRedirect(u)) return false;
  return registered.some((r) => {
    try {
      const v = new URL(r);
      return isLoopbackRedirect(v) && v.hostname === u.hostname
        && v.pathname === u.pathname && v.search === u.search;
    } catch {
      return false;
    }
  });
}

function parseFormBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  return {};
}

/** RFC 7591 dynamic client registration */
export function handleRegister(req, res) {
  const body = req.body || {};
  const redirect_uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  const client_name = body.client_name || "MCP Client";
  const method = body.token_endpoint_auth_method || "none";
  if (typeof client_name !== "string" || client_name.length > CLIENT_NAME_MAX
    || redirect_uris.length > REDIRECT_URIS_MAX || !AUTH_METHODS.includes(method)) {
    res.status(400).json({ error: "invalid_client_metadata" });
    return;
  }
  if (!redirect_uris.length || !redirect_uris.every(redirectAllowed)) {
    res.status(400).json({ error: "invalid_redirect_uri" });
    return;
  }
  /* STATELESS (findings 2026-11-08: clients were lost on every restart, and
   * 1000 registrations evicted every honest one). Nothing is written to the
   * store; the signed id carries the registration. */
  const secret = oauthConfig().jwtSecret;
  const created_at = Date.now();
  const client_id = signClientId(
    { n: client_name, r: redirect_uris, m: method, iat: Math.floor(created_at / 1000), j: randomId(9) },
    secret,
  );
  const client = {
    client_id,
    client_name,
    redirect_uris,
    token_endpoint_auth_method: method,
    client_secret: method === "client_secret_post" ? clientSecretFor(client_id, secret) : undefined,
    created_at,
  };
  res.status(201).json({
    client_id: client.client_id,
    client_name: client.client_name,
    redirect_uris: client.redirect_uris,
    token_endpoint_auth_method: client.token_endpoint_auth_method,
    ...(client.client_secret ? { client_secret: client.client_secret } : {}),
    client_id_issued_at: Math.floor(client.created_at / 1000),
  });
}

/**
 * Pending OAuth params keyed by ticket.
 *
 * BOUNDED, AND IT WAS NOT. An entry was written on every `GET /oauth/authorize`
 * and deleted only on a SUCCESSFUL sign-in. A closed tab, a refused sign-in, a
 * crawler — each left one behind for the life of the process, and dynamic
 * client registration is open, so one registration plus a loop over
 * `/oauth/authorize` grew this map without limit from the internet. The
 * machine this runs on has 256MB.
 *
 * Expired tickets are swept on every write, and at the cap the OLDEST live
 * ticket is evicted rather than the newest refused. THE COST, SAID OUT LOUD: a
 * flood can evict an honest in-flight ticket, and that founder sees
 * `authorization_session_lost` and starts again from Claude.
 * Refusing new tickets instead would let the same flood lock everyone out for
 * the full fifteen minutes, which is worse, and growing without a bound takes
 * the server down for everyone, which is worse still.
 */
const pendingAuth = new Map();
export const PENDING_AUTH_MAX = 500;

function sweepPendingAuth(now = Date.now()) {
  for (const [ticket, row] of pendingAuth) {
    if (now > row.expires_at) pendingAuth.delete(ticket);
  }
  while (pendingAuth.size >= PENDING_AUTH_MAX) {
    // Map iterates in insertion order, so the first key is the oldest.
    const oldest = pendingAuth.keys().next();
    if (oldest.done) break;
    pendingAuth.delete(oldest.value);
  }
}

/** Test seam: the number of tickets currently held. */
export function pendingAuthSize() {
  return pendingAuth.size;
}

export function handleAuthorizeGet(req, res) {
  const q = req.query || {};
  const client_id = String(q.client_id || "");
  const redirect_uri = String(q.redirect_uri || "");
  const state = String(q.state || "");
  const code_challenge = String(q.code_challenge || "");
  const code_challenge_method = String(q.code_challenge_method || "S256");
  const scope = String(q.scope || "sessiontwin.read sessiontwin.write offline_access");

  const client = resolveClient(client_id);
  if (!client || !redirectAllowed(redirect_uri) || !redirectMatches(client.redirect_uris, redirect_uri)) {
    res.status(400).send("Invalid client or redirect_uri");
    return;
  }
  if (code_challenge_method !== "S256" || !code_challenge) {
    res.status(400).send("PKCE S256 required");
    return;
  }

  /* Refused BEFORE a ticket is written: an unconfigured server cannot finish a
   * sign-in, so it must not hold state for one. */
  const supa = supabaseAuthConfig();
  if (supa.missing.length) {
    sendRefusal(res, 503, "supabase_auth_not_configured", `Unset on this server: ${supa.missing.join(", ")}.`);
    return;
  }

  /* TWO PKCE PAIRS, NOT ONE. The client's challenge binds the MCP code to the
   * MCP client (checked at /oauth/token). This server's own verifier binds the
   * Supabase code to THIS server: it is generated here, kept in the ticket,
   * and only its S256 hash goes to Supabase — so a Supabase code intercepted
   * on its way back is useless to anyone but this process. */
  const upstream_verifier = randomId(48);

  sweepPendingAuth();
  const ticket = randomId(16);
  pendingAuth.set(ticket, {
    client_id,
    redirect_uri,
    state,
    code_challenge,
    scope,
    upstream_verifier,
    expires_at: Date.now() + 15 * 60 * 1000,
  });

  const back = new URL(`${publicUrl()}${SUPABASE_CALLBACK_PATH}`);
  back.searchParams.set("ticket", ticket);
  const to = new URL(`${supa.url}/auth/v1/authorize`);
  to.searchParams.set("provider", supa.provider);
  to.searchParams.set("redirect_to", back.toString());
  to.searchParams.set("code_challenge", sha256Base64Url(upstream_verifier));
  to.searchParams.set("code_challenge_method", "s256");
  res.redirect(302, to.toString());
}

/**
 * Supabase Auth returns here with `?ticket=…&code=…` (or `error=…`).
 * @param {import("express").Request} req @param {import("express").Response} res
 */
export async function handleSupabaseCallback(req, res) {
  const q = req.query || {};
  const ticket = String(q.ticket || "");
  const pending = pendingAuth.get(ticket);
  /* Single use, whatever happens next: a ticket that reached the callback is
   * spent, so a replayed callback URL cannot mint a second code. */
  pendingAuth.delete(ticket);
  if (!pending || Date.now() > pending.expires_at) {
    sendRefusal(res, 400, "authorization_session_lost");
    return;
  }

  const upstreamError = String(q.error_description || q.error || "");
  const authCode = String(q.code || "");
  if (upstreamError || !authCode) {
    sendRefusal(res, 401, "supabase_sign_in_refused", upstreamError || "Supabase Auth returned no code.");
    return;
  }

  const supa = supabaseAuthConfig();
  if (supa.missing.length) {
    sendRefusal(res, 503, "supabase_auth_not_configured", `Unset on this server: ${supa.missing.join(", ")}.`);
    return;
  }

  let session;
  let workspace_id;
  try {
    session = await exchangePkceCode(supa, authCode, pending.upstream_verifier);
    workspace_id = await ensureWorkspace(supa, session.access_token);
  } catch (err) {
    const reason = DOOR_REFUSALS[err?.reason] ? err.reason : "supabase_sign_in_refused";
    sendRefusal(res, reason === "workspace_refused" ? 403 : 401, reason, err?.message);
    return;
  }

  /* SEC-13: NO CODE YET. Until 2026-11-15 the code was minted here, the moment
   * their Supabase sign-in completed, and the user never saw which client or which
   * redirect host the user was authorising. Now the user is shown both, and the code is
   * minted only by `handleConsentPost` on their Approve. The Supabase session is
   * held in the consent record, not yet as a grant, so a Deny (or a consent
   * that is never answered) leaves no grant behind. */
  renderConsent(res, pending, session, workspace_id);
}

/**
 * THE CONSENT STEP (SEC-13).
 *
 * After sign-in the browser is shown a server-side page naming the client and
 * the redirect host, with Approve and Deny. The POST that answers it must be
 * bound to THIS pending authorization, four ways at once:
 *
 *   one-time      the record is deleted on the first POST that names it,
 *                 whatever that POST says or whether it passes
 *   short-lived   CONSENT_TTL_MS, five minutes
 *   CSRF token    a random value in the form, compared in constant time
 *   their browser   a random value in an HttpOnly, SameSite=Strict cookie set
 *                 on the consent page, scoped to /oauth/consent and named
 *                 for this consent; only its hash is held here. A forged POST
 *                 from another site carries neither.
 *   same-origin   Origin (or, failing that, Referer) must be this server's
 *                 origin; a POST that sends neither is refused.
 *
 * The page cannot be framed (CSP frame-ancestors 'none', X-Frame-Options), so
 * the Approve button cannot be clickjacked.
 */
const pendingConsent = new Map();
export const CONSENT_TTL_MS = 5 * 60 * 1000;
export const PENDING_CONSENT_MAX = 500;
export const CONSENT_PATH = "/oauth/consent";

function sweepPendingConsent(now = Date.now()) {
  for (const [id, row] of pendingConsent) {
    if (now > row.expires_at) pendingConsent.delete(id);
  }
  while (pendingConsent.size >= PENDING_CONSENT_MAX) {
    const oldest = pendingConsent.keys().next();
    if (oldest.done) break;
    pendingConsent.delete(oldest.value);
  }
}

/** Test seam: the number of consents currently awaiting an answer. */
export function pendingConsentSize() {
  return pendingConsent.size;
}

function consentCookieName(consentId) {
  return `stwin_consent_${consentId}`;
}

function readCookie(req, name) {
  const header = String(req.headers?.cookie || "");
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}

/** What the user is shown as the client: its registered name, or that it has none. */
export function consentClientLabel(client, clientId) {
  const name = client && typeof client.client_name === "string" ? client.client_name.trim() : "";
  return name || `unregistered client ${clientId}`;
}

function setConsentPageHeaders(res) {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader("Referrer-Policy", "same-origin");
}

function renderConsent(res, pending, session, workspace_id) {
  sweepPendingConsent();
  const consent_id = randomId(16);
  const csrf = randomId(32);
  const binding = randomId(32);
  pendingConsent.set(consent_id, {
    pending,
    session,
    workspace_id,
    csrf,
    binding_hash: sha256Base64Url(binding),
    expires_at: Date.now() + CONSENT_TTL_MS,
  });

  const client = resolveClient(pending.client_id);
  const label = consentClientLabel(client, pending.client_id);
  const redirectHost = new URL(pending.redirect_uri).host;
  const secure = publicUrl().startsWith("https:") ? "; Secure" : "";
  res.setHeader("Set-Cookie",
    `${consentCookieName(consent_id)}=${binding}; Path=${CONSENT_PATH}; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(CONSENT_TTL_MS / 1000)}${secure}`);
  setConsentPageHeaders(res);
  res.setHeader("X-SessionTwin-Consent", "required");
  res.status(200);
  res.end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SessionTwin — authorise access</title>
<style>body{font-family:system-ui,sans-serif;max-width:460px;margin:48px auto;padding:0 16px;color:#181a20}p{color:#444;font-size:.95rem;line-height:1.45}code{font-size:.85rem;word-break:break-all}.row{display:flex;gap:12px;margin-top:24px}button{font:inherit;padding:10px 18px;border-radius:6px;border:1px solid #888;background:#fff;cursor:pointer}button[value=approve]{background:#181a20;color:#fff;border-color:#181a20}</style>
</head><body>
<h1>Authorise access to SessionTwin?</h1>
<p>Signed in as <strong data-field="email">${escapeHtml(session.email)}</strong>.</p>
<p>The client <strong data-field="client">${escapeHtml(label)}</strong> is asking to act on your SessionTwin workspace (<code>${escapeHtml(pending.scope)}</code>).</p>
<p>If you approve, access is sent to <strong data-field="redirect-host">${escapeHtml(redirectHost)}</strong>.</p>
<p>The client's name is what it registered itself as; this server has not verified it. Approve only if you started this from a client you trust and that host is the one you expect.</p>
<form method="post" action="${CONSENT_PATH}">
<input type="hidden" name="consent_id" value="${escapeHtml(consent_id)}">
<input type="hidden" name="csrf_token" value="${escapeHtml(csrf)}">
<div class="row"><button type="submit" name="decision" value="approve">Approve</button>
<button type="submit" name="decision" value="deny">Deny</button></div>
</form>
</body></html>`);
}

/** Is this POST from this server's own origin? Origin first, then Referer; neither is a refusal. */
function sameOrigin(req) {
  const own = new URL(publicUrl()).origin;
  const origin = req.headers?.origin;
  if (origin) return origin === own;
  const referer = req.headers?.referer;
  if (!referer) return false;
  try {
    return new URL(referer).origin === own;
  } catch {
    return false;
  }
}

/**
 * The answer to the consent page. Approve mints the grant and the code and
 * returns them to the client's redirect URI exactly as the callback used to;
 * Deny returns `error=access_denied` there (RFC 6749 §4.1.2.1). Anything that
 * is not bound to the pending consent is refused and mints nothing.
 * @param {import("express").Request} req @param {import("express").Response} res
 */
export function handleConsentPost(req, res) {
  const body = parseFormBody(req);
  const consent_id = String(body.consent_id || "");
  const row = consent_id ? pendingConsent.get(consent_id) : undefined;
  /* One-time, whatever happens next. */
  if (row) pendingConsent.delete(consent_id);
  if (!row || Date.now() > row.expires_at) {
    sendRefusal(res, 400, "authorization_session_lost");
    return;
  }
  const binding = readCookie(req, consentCookieName(consent_id));
  if (!sameOrigin(req)
    || !secretEquals(String(body.csrf_token || ""), row.csrf)
    || !binding || !secretEquals(sha256Base64Url(binding), row.binding_hash)) {
    sendRefusal(res, 403, "consent_not_bound");
    return;
  }
  /* The cookie has done its one job. */
  res.setHeader("Set-Cookie", `${consentCookieName(consent_id)}=; Path=${CONSENT_PATH}; HttpOnly; SameSite=Strict; Max-Age=0`);
  res.setHeader("Cache-Control", "no-store");

  const { pending, session, workspace_id } = row;
  const url = new URL(pending.redirect_uri);
  const decision = String(body.decision || "");
  if (decision !== "approve") {
    url.searchParams.set("error", "access_denied");
    url.searchParams.set("error_description", "The user denied the authorization request.");
    if (pending.state) url.searchParams.set("state", pending.state);
    url.searchParams.set("iss", publicUrl());
    res.redirect(302, url.toString());
    return;
  }

  const cfg = oauthConfig();
  const grant_id = randomId(24);
  oauthStore.saveGrant({
    grant_id,
    email: session.email,
    workspace_id,
    upstream_access_token: session.access_token,
    upstream_refresh_token: session.refresh_token,
    upstream_expires_at: session.expires_at,
    expires_at: Date.now() + cfg.refreshTtlSec * 1000,
  });

  const code = randomId(24);
  oauthStore.saveCode({
    code,
    client_id: pending.client_id,
    redirect_uri: pending.redirect_uri,
    code_challenge: pending.code_challenge,
    email: session.email,
    grant_id,
    workspace_id,
    scope: pending.scope,
    expires_at: Date.now() + cfg.codeTtlSec * 1000,
  });

  url.searchParams.set("code", code);
  if (pending.state) url.searchParams.set("state", pending.state);
  /* RFC 9207 issuer identification: the client checks this equals the
   * `issuer` it discovered, so a code from another AS cannot be mixed in. */
  url.searchParams.set("iss", publicUrl());
  res.redirect(302, url.toString());
}

/**
 * THE BASE44 PASSWORD POST, REFUSED. A tab left open on the old form, or a
 * client that learned this URL, gets a named 410. The body — which would hold
 * a password — is never read.
 * @param {import("express").Request} _req @param {import("express").Response} res
 */
export function handleAuthorizeLogin(_req, res) {
  sendRefusal(res, 410, "base44_login_retired");
}

/**
 * The MCP access token. Its claims are `sub` (email), `workspace_id`, `scope`
 * and `gid` — an opaque id for the grant held in `oauthStore`. The Supabase
 * session is NOT a claim, in cleartext or otherwise.
 *
 * `grant` is passed, not looked up: a replay can revoke the family (and drop
 * the grant) while the refresh leg awaits Supabase, and the token minted then
 * is refused by `saveRefresh` and dead on arrival, not a 500.
 *
 * The refresh token is the grant SEALED (crypto.js `sealRefreshToken`), so it
 * survives a restart (`refreshFromSealed`). It is also held in `oauthStore`
 * exactly as the random handle it replaces was, so within one process
 * rotation, single use and family revocation work unchanged.
 *
 * THE ACCESS TOKEN DIES BEFORE THE UPSTREAM SESSION. The sealed token carries
 * a snapshot of the Supabase refresh token. If a tool call renewed the
 * upstream session (`resolveBearer`) after that snapshot, the snapshot is
 * spent at Supabase and a restart could not use it. So the access token's
 * lifetime ends UPSTREAM_SKEW_MS before the upstream token's, and a client
 * that refreshes on expiry renews both here, with a fresh snapshot, before
 * the request path ever needs to.
 */
async function issueTokens(record, grant) {
  const cfg = oauthConfig();
  const now = Date.now();
  const upstreamLeft = Math.floor((Number(grant.upstream_expires_at) - UPSTREAM_SKEW_MS - now) / 1000);
  const ttl = Number.isFinite(upstreamLeft) ? Math.max(60, Math.min(cfg.accessTtlSec, upstreamLeft)) : cfg.accessTtlSec;
  const access_token = await signAccessToken(
    {
      sub: record.email,
      workspace_id: record.workspace_id,
      gid: record.grant_id,
      scope: record.scope,
    },
    cfg.jwtSecret,
    ttl
  );
  // An authorization code starts a family; a refresh row carries its own on.
  const family_id = record.family_id || randomId(16);
  const exp = Math.floor((now + cfg.refreshTtlSec * 1000) / 1000);
  const refresh_token = sealRefreshToken({
    v: 1,
    fid: family_id,
    sub: record.email,
    workspace_id: record.workspace_id,
    client_id: record.client_id,
    scope: record.scope,
    upstream_refresh_token: grant.upstream_refresh_token,
    iat: Math.floor(now / 1000),
    exp,
  }, cfg.jwtSecret, publicUrl());
  oauthStore.saveRefresh({
    token: refresh_token,
    family_id,
    client_id: record.client_id,
    email: record.email,
    grant_id: record.grant_id,
    workspace_id: record.workspace_id,
    scope: record.scope,
    expires_at: exp * 1000,
  });
  return {
    access_token,
    token_type: "Bearer",
    expires_in: ttl,
    refresh_token,
    scope: record.scope,
  };
}

const REFRESH_NOT_FOUND = {
  error: "invalid_grant",
  error_description: "refresh_token_not_found: never issued, already used, expired, or sealed by another server — sign in again",
};

/**
 * THE REFRESH LEG AFTER A RESTART (2026-11-09). The presented token is not in
 * this process's memory and was not spent here, so it is opened instead:
 *
 *   - anything that does not open under this secret and issuer (tampered,
 *     foreign, another secret), or is past its `exp`: refresh_token_not_found;
 *   - a token of a family this process already knows: it is not the live one
 *     and not a spend recorded here, so it was rotated out before the restart
 *     (only the newest is held by the honest client) or minted into a revoked
 *     family. Either way a second holder exists: the family is revoked;
 *   - bound to its client_id, and that client authenticated, as in memory;
 *   - SPENT before any await (`markSpent`), so a second presentation, during
 *     or after this request, is a replay and revokes the family;
 *   - then Supabase is asked to refresh the session from the sealed upstream
 *     refresh token. Supabase rotates its refresh tokens and detects reuse, so
 *     a sealed snapshot it has already rotated is refused THERE, and that
 *     refusal ends the sign-in here: no grant, family revoked;
 *   - only then is a new grant held, under a NEW grant id (an access token
 *     minted before the restart is not revived), and a new pair issued.
 *
 * The sealed token and what it opens to are never logged or echoed.
 */
async function refreshFromSealed(res, refresh_token, client_id, client_secret) {
  const claims = unsealRefreshToken(refresh_token, oauthConfig().jwtSecret, publicUrl());
  const expMs = Number(claims?.exp) * 1000;
  if (!claims || !(expMs > Date.now()) || typeof claims.fid !== "string" || !claims.fid
    || typeof claims.upstream_refresh_token !== "string" || !claims.upstream_refresh_token) {
    res.status(400).json(REFRESH_NOT_FOUND);
    return;
  }
  const fid = claims.fid;
  if (oauthStore.knowsFamily(fid)) {
    oauthStore.revokeFamily(fid);
    res.status(400).json(REFRESH_NOT_FOUND);
    return;
  }
  if (claims.client_id !== client_id) {
    /* The same exception as the in-memory leg: a registered OTHER client
     * presenting it spends it. */
    if (client_id && resolveClient(client_id)) oauthStore.markSpent(refresh_token, fid, expMs);
    res.status(400).json({ error: "invalid_grant", error_description: "this refresh token was not issued to this client" });
    return;
  }
  const auth = authenticateClient(resolveClient(claims.client_id), client_secret);
  if (!auth.ok) {
    res.status(401).json({ error: auth.error, error_description: auth.error_description });
    return;
  }
  const supa = supabaseAuthConfig();
  if (supa.missing.length) {
    res.status(503).json({
      error: "temporarily_unavailable",
      error_description: `supabase_auth_not_configured: unset on this server: ${supa.missing.join(", ")}`,
    });
    return;
  }
  /* The new grant's id is the family's from here, so a replay that revokes
   * the family at ANY later await (Supabase, or the signer inside
   * `issueTokens`) drops this grant too: no access token minted here survives. */
  const grant_id = randomId(24);
  oauthStore.markSpent(refresh_token, fid, expMs, grant_id);

  const grant = {
    grant_id,
    email: String(claims.sub || ""),
    workspace_id: String(claims.workspace_id || ""),
    upstream_access_token: "",
    upstream_refresh_token: claims.upstream_refresh_token,
    upstream_expires_at: 0,
    expires_at: Date.now() + oauthConfig().refreshTtlSec * 1000,
  };
  try {
    await refreshGrantUpstream(grant, supa);
  } catch (err) {
    if (err?.reason === "supabase_unreachable") {
      // The server failed, not the token: leave it presentable again.
      oauthStore.forgetFamily(fid);
      res.status(503).json({
        error: "temporarily_unavailable",
        error_description: `supabase_unreachable: ${err.message} — try again`,
      });
      return;
    }
    oauthStore.revokeFamily(fid);
    res.status(400).json({
      error: "invalid_grant",
      error_description: `upstream_refresh_failed: ${err?.message || err} — sign in again`,
    });
    return;
  }
  /* A replay revoked the family while Supabase was answering: no survivor. */
  if (oauthStore.familyRevoked(fid)) {
    res.status(400).json(REFRESH_NOT_FOUND);
    return;
  }
  oauthStore.saveGrant(grant);
  res.json(await issueTokens({
    email: grant.email,
    workspace_id: grant.workspace_id,
    scope: String(claims.scope || ""),
    client_id: claims.client_id,
    grant_id: grant.grant_id,
    family_id: fid,
  }, grant));
}

/**
 * A REGISTERED SECRET THAT IS NEVER CHECKED IS NOT A CREDENTIAL.
 *
 * `handleRegister` mints a `client_secret` whenever a client registers with
 * `token_endpoint_auth_method: "client_secret_post"`, and
 * `authorizationServerMetadata()` advertises that method as supported — and
 * `handleToken` never read it. The secret was returned to the client, stored
 * beside it, and ignored, so a confidential client was authenticated by its
 * `client_id` alone, which travels in a browser URL bar.
 *
 * On the authorization-code leg PKCE still bound the exchange. On the REFRESH
 * leg there is no PKCE at all — RFC 6749 §6 has none — so for a confidential
 * client the secret is the whole of its authentication, and it was decoration.
 *
 * Constant-time, via `secretEquals`, which hashes first so the configured
 * secret's LENGTH does not leak through the comparison.
 *
 * @returns {{ ok: true } | { ok: false, error: string, error_description: string }}
 */
function authenticateClient(client, presented) {
  if (!client) {
    // The client is gone (a scale-to-zero wiped the store). Its codes and
    // refresh tokens went with it, so this is reachable only with a forged id.
    return { ok: false, error: "invalid_client", error_description: "unknown client_id" };
  }
  if (client.token_endpoint_auth_method !== "client_secret_post") return { ok: true };
  if (!client.client_secret) {
    return {
      ok: false,
      error: "invalid_client",
      error_description: "this client registered for client_secret_post and holds no secret",
    };
  }
  if (!secretEquals(presented, client.client_secret)) {
    return { ok: false, error: "invalid_client", error_description: "client authentication failed" };
  }
  return { ok: true };
}

/** @param {import("express").Request} req @param {import("express").Response} res */
export async function handleToken(req, res) {
  const body = parseFormBody(req);
  const grant_type = String(body.grant_type || "");
  const client_secret = String(body.client_secret || "");

  if (grant_type === "authorization_code") {
    const code = String(body.code || "");
    const redirect_uri = String(body.redirect_uri || "");
    const client_id = String(body.client_id || "");
    const code_verifier = String(body.code_verifier || "");

    const row = oauthStore.consumeCode(code);
    if (!row || row.client_id !== client_id || row.redirect_uri !== redirect_uri) {
      res.status(400).json({ error: "invalid_grant" });
      return;
    }
    /* AFTER the code is consumed, on purpose: a code that reached this point
     * has been presented once and is spent either way, so a failed client
     * authentication cannot be used to keep a code alive for another try. */
    const auth = authenticateClient(resolveClient(row.client_id), client_secret);
    if (!auth.ok) {
      res.status(401).json({ error: auth.error, error_description: auth.error_description });
      return;
    }
    if (!pkceValid(code_verifier, row.code_challenge)) {
      res.status(400).json({ error: "invalid_grant", error_description: "PKCE verification failed" });
      return;
    }
    const codeGrant = oauthStore.getGrant(row.grant_id);
    if (!codeGrant) {
      res.status(400).json({ error: "invalid_grant", error_description: GRANT_NOT_FOUND });
      return;
    }
    res.json(await issueTokens(row, codeGrant));
    return;
  }

  if (grant_type === "refresh_token") {
    const refresh_token = String(body.refresh_token || "");
    const client_id = String(body.client_id || "");
    /* READ, DECIDE, THEN SPEND. `consumeRefresh` deletes the row before it
     * returns, and the checks below can refuse — so calling it first meant one
     * request with a missing client_id, a wrong client_secret, or a server that
     * could not mint permanently destroyed a valid refresh token and forced a
     * full re-authorization. A refused grant leaves the credential exactly as
     * it found it — with ONE deliberate exception, below. (audit 2026-09-18) */
    const row = oauthStore.peekRefresh(refresh_token);
    if (!row) {
      /* REUSE DETECTION. A token this store issued and has already spent is
       * being presented again. Rotation means exactly one party should hold a
       * given refresh token, so two parties now hold it and this server cannot
       * tell which one is the owner — the thief may have redeemed first. OAuth
       * 2.0 Security BCP §4.14.2: revoke the whole family, the live token it
       * was rotated into included, and let the real user re-authorize.
       * (mcp/test/a-token-endpoint-that-asked-for-nothing.test.js (g))
       *
       * NOT IN MEMORY AND NOT SPENT HERE: a token issued before a restart.
       * It is the grant sealed, so it is opened and the grant rebuilt
       * (`refreshFromSealed`), which refuses by name anything it cannot. */
      const family = oauthStore.spentFamily(refresh_token);
      if (family) {
        oauthStore.revokeFamily(family);
        res.status(400).json(REFRESH_NOT_FOUND);
        return;
      }
      await refreshFromSealed(res, refresh_token, client_id, client_secret);
      return;
    }
    /* THE REFRESH TOKEN IS BOUND TO THE CLIENT IT WAS ISSUED TO. RFC 6749
     * §6 requires it and this endpoint did not check it: any registered
     * client could redeem any refresh token it came across, and every
     * registered client is one open `POST /oauth/register` away. A missing
     * client_id fails this comparison, so "no client_id" is refused, not
     * waved through.
     *
     * THE EXCEPTION. When ANOTHER REGISTERED CLIENT presents the token, that
     * is not a stale client or a proxy that dropped a field — it is the token
     * in the wrong hands, and the token is spent, so a later presentation of it
     * by anyone is a replay and revokes its family (above). This branch is not
     * the theft detection: a public client's client_id is not a secret, so a
     * thief can present the OWNER's client_id and never reach it. The
     * detection is the spent-token memory in the store. A missing or unknown
     * client_id carries no such evidence and leaves the token for its owner
     * (mcp/test/a-token-endpoint-that-asked-for-nothing.test.js (d)); a
     * registered other client spends it
     * (mcp/test/an-oauth-client-is-authenticated-not-assumed.test.js). */
    if (row.client_id !== client_id) {
      if (client_id && resolveClient(client_id)) oauthStore.consumeRefresh(refresh_token);
      res.status(400).json({
        error: "invalid_grant",
        error_description: "this refresh token was not issued to this client",
      });
      return;
    }
    const auth = authenticateClient(resolveClient(row.client_id), client_secret);
    if (!auth.ok) {
      res.status(401).json({ error: auth.error, error_description: auth.error_description });
      return;
    }
    /* SPEND SYNCHRONOUSLY, BEFORE ANY AWAIT.
     *
     * `consumeRefresh` must run immediately after the synchronous checks above:
     * the upstream refresh and the signer below both yield the event loop, and
     * a second request reaching `peekRefresh` in that gap would spend the same
     * row — measured on main 2026-09-18 as 200 and 200 where the answer is 200
     * and 400. A token two requests can both spend is never seen spent, so it
     * is never seen replayed. */
    oauthStore.consumeRefresh(refresh_token);

    /* EVERYTHING AFTER THE SPEND IS INSIDE ONE RESTORING `try`.
     *
     * A server that cannot mint (`oauthConfig()` throws when it has no secret
     * in production — and it is read below for the grant's new expiry as well
     * as inside `issueTokens`) must leave the credential as it found it, so any
     * THROW after the spend restores the row. The merge of the Supabase door
     * with main's (e) first read `oauthConfig()` for the grant expiry OUTSIDE
     * this block, which put a throw between the spend and the restore and
     * turned (e) red. `saveRefresh` carries `row.family_id`; if a replay
     * revoked this family while an await was pending, the restore (and the
     * rotated save inside `issueTokens`) is refused, so no member of a
     * compromised family survives. */
    let tokens;
    try {
      /* THE UPSTREAM SESSION IS REFRESHED WITH THE MCP ONE. A Supabase access
       * token lives an hour (`jwt_expiry = 3600`); an MCP refresh that handed
       * out a new token over a dead upstream session would be a token that
       * authenticates here and fails at the plane. So the grant is refreshed
       * against Supabase first, and if Supabase REFUSES, the MCP refresh is
       * refused with the same name and the grant is dropped. The spent refresh
       * token is not restored on those two paths (grant missing, upstream
       * refused): its grant is gone, so it could only ever answer
       * `grant_not_found`. */
      const grant = oauthStore.getGrant(row.grant_id);
      if (!grant) {
        res.status(400).json({ error: "invalid_grant", error_description: GRANT_NOT_FOUND });
        return;
      }
      /* NOT A REFUSAL: this server has no Supabase config, or could not reach
       * Supabase. Neither says anything about the founder's session, so both
       * are server-side failures in the sense of (e): the grant is kept and the
       * spent row is restored, and the client is told to try again rather than
       * to sign in again. */
      const supa = supabaseAuthConfig();
      if (supa.missing.length) {
        oauthStore.saveRefresh(row);
        res.status(503).json({
          error: "temporarily_unavailable",
          error_description: `supabase_auth_not_configured: unset on this server: ${supa.missing.join(", ")}`,
        });
        return;
      }
      try {
        /* The same single-flight refresh the request path uses
         * (src/oauth/upstream.js), so a tool call renewing this grant at the
         * same moment does not present the same refresh token twice. */
        await refreshGrantUpstream(grant, supa);
      } catch (err) {
        if (err?.reason === "supabase_unreachable") {
          oauthStore.saveRefresh(row);
          res.status(503).json({
            error: "temporarily_unavailable",
            error_description: `supabase_unreachable: ${err.message} — try again`,
          });
          return;
        }
        oauthStore.dropGrant(grant.grant_id);
        res.status(400).json({
          error: "invalid_grant",
          error_description: `upstream_refresh_failed: ${err?.message || err} — sign in again`,
        });
        return;
      }
      grant.expires_at = Date.now() + oauthConfig().refreshTtlSec * 1000;

      tokens = await issueTokens(row, grant);
    } catch (err) {
      oauthStore.saveRefresh(row);
      throw err;
    }
    res.json(tokens);
    return;
  }

  res.status(400).json({ error: "unsupported_grant_type" });
}
