import { oauthConfig, publicUrl, loadMorningCloudConfig, supabaseAuthConfig } from "../config.js";
import { authContext } from "../auth-context.js";
import { secretEquals, verifyAccessToken } from "./crypto.js";
import { wwwAuthenticateHeader } from "./metadata.js";
import { oauthStore } from "./store.js";
import { GRANT_NOT_FOUND } from "./handlers.js";
import { refreshGrantUpstream, upstreamExpired } from "./upstream.js";

/** The grant this token names was issued to someone else, or for another workspace. */
export const GRANT_MISMATCH =
  "grant_mismatch: this token does not match the sign-in it names. Sign in again.";
/** Their Supabase session expired and Supabase refused to renew it. */
export const UPSTREAM_SESSION_ENDED =
  "upstream_refresh_failed: your SessionTwin sign-in has ended and could not be renewed. Sign in again.";

/** A token minted by the retired Base44 door. Named, so its holder is not left guessing. */
export const BASE44_TOKEN_RETIRED =
  "base44_token_retired: this token was issued by the retired Base44 sign-in and carries a Base44 session this server no longer honours. Sign in again.";

const DEFAULT_ORIGINS = [
  "https://claude.ai",
  "https://www.claude.ai",
  "http://localhost",
  "http://127.0.0.1",
];

function allowedOrigins() {
  const extra = (process.env.MCP_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return new Set([...DEFAULT_ORIGINS, ...extra]);
}

/** @param {import("express").Request} req */
export function validateOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    const base = `${u.protocol}//${u.hostname}`;
    return allowedOrigins().has(origin) || allowedOrigins().has(base);
  } catch {
    return false;
  }
}

/**
 * Resolve Bearer token to SessionTwin auth context.
 * @param {import("express").Request} req
 * @param {{ requireAuth?: boolean }} opts
 */
export async function resolveBearer(req, opts = {}) {
  const { requireAuth = true } = opts;
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    if (requireAuth) return { ok: false, status: 401 };
    return { ok: true, ctx: null };
  }

  const token = match[1].trim();

  /* A PREFIX IS NOT A CREDENTIAL.
   *
   * This accepted ANY bearer beginning with the six characters `stwin_`, with
   * no signature, no lookup, no upstream call and no expiry — and then handed
   * the caller the SERVER's own credentials, reading `STWIN_ACCESS_TOKEN` and
   * `STWIN_WORKSPACE_ID` out of the operator's environment. `loadConfig` puts
   * that access token into `SessionTwinClient`'s session, so a stranger sending
   * `Authorization: Bearer stwin_x` was acting AS THE OPERATOR: reading them
   * connected inbox, instructing the secretary chain, and answering the
   * human-in-the-loop approvals this product exists to protect. The whole
   * authorization server around it — dynamic registration, required PKCE, the
   * exact-match redirect allowlist, the signed JWT, all of which are correct —
   * was decoration, on the one door a stranger reaches from the internet.
   *
   * The path itself is legitimate: an operator running this locally passes them
   * own CLI token instead of completing an OAuth dance. What was missing is the
   * only thing that makes it a credential — that it must MATCH. It is compared
   * against the configured `STWIN_TOKEN` in constant time, and with none
   * configured there is nothing to match, so there is no pass-through.
   *
   * The server's environment is attached only after that match, because at that
   * point the caller has proved the user is the operator whose environment it is. */
  if (token.startsWith("stwin_")) {
    const configured = process.env.STWIN_TOKEN || "";
    if (!secretEquals(token, configured)) return { ok: false, status: 401 };
    /* THE OPERATOR'S OWN FALLBACKS TRAVEL WITH THEIR CONTEXT.
     *
     * `loadConfig` stopped falling back to the server's environment whenever a
     * context exists — that is the confused-deputy fix, and it must stay. But
     * this branch IS the operator, proved by a constant-time match against the
     * server's own STWIN_TOKEN, and the comment above already says them
     * environment is attached for exactly that reason. It attached the env and
     * not `~/.morning/cloud.json`, so after that change them `--http` run lost
     * the workspace id the documented local setup keeps there. Found by review
     * 2026-09-18.
     *
     * Read here rather than in `loadConfig` on purpose: the fallback is a fact
     * about WHO is calling, and this is the only place that knows. An OAuth
     * caller two branches down still gets nothing. */
    /* Read only when it is the answer. `loadMorningCloudConfig` is an
     * existsSync + readFileSync + JSON.parse, and this branch touched no
     * filesystem before; doing it on every operator request to produce a value
     * the environment usually already has is work for nothing. */
    const workspaceId =
      process.env.STWIN_WORKSPACE_ID || loadMorningCloudConfig()?.workspace_id || null;
    return {
      ok: true,
      ctx: {
        cliToken: token,
        accessToken: process.env.STWIN_ACCESS_TOKEN || null,
        workspaceId,
        sub: "operator:cli",
      },
    };
  }

  let payload;
  try {
    payload = await verifyAccessToken(token, oauthConfig().jwtSecret);
  } catch {
    return { ok: false, status: 401 };
  }

  /* THE UPSTREAM SESSION IS LOOKED UP, NOT READ OFF THE TOKEN. Until
   * 2026-09-24 this returned `payload.b44` — the Base44 session, in cleartext,
   * inside a signed-not-encrypted JWT. A token that still carries that claim
   * was minted by the retired door and is refused by name; a current token
   * carries only `gid`, and the Supabase session is fetched from the grant
   * held in this process. A grant that is not held — restart, eviction,
   * expiry — is a named 401, never a context with an empty session. */
  if (Object.prototype.hasOwnProperty.call(payload, "b44")) {
    return { ok: false, status: 401, reason: "base44_token_retired", error_description: BASE44_TOKEN_RETIRED };
  }
  const grant = oauthStore.getGrant(String(payload.gid || ""));
  if (!grant) {
    return { ok: false, status: 401, reason: "grant_not_found", error_description: GRANT_NOT_FOUND };
  }
  /* THE GRANT IS THEIRS, OR IT IS NOT USED. A token this server signed always
   * names its own grant; a mismatch here means the store and the token
   * disagree, and their request must never carry another grant's session. */
  if (String(grant.email || "") !== String(payload.sub || "")
    || (payload.workspace_id && String(grant.workspace_id || "") !== String(payload.workspace_id))) {
    return { ok: false, status: 401, reason: "grant_mismatch", error_description: GRANT_MISMATCH };
  }
  /* THEIR OWN SESSION, CURRENT. Refreshed from this grant's refresh token when
   * it has expired (src/oauth/upstream.js). Supabase refusing is the end of them
   * sign-in: the grant is dropped and the user signs in again. Supabase unreachable,
   * or this server missing its Supabase config, says nothing about their session:
   * a 503, and the grant is kept. */
  if (upstreamExpired(grant)) {
    const supa = supabaseAuthConfig();
    if (supa.missing.length) {
      return {
        ok: false,
        status: 503,
        reason: "supabase_auth_not_configured",
        error_description: "supabase_auth_not_configured: this server cannot renew your sign-in right now — try again later.",
      };
    }
    try {
      await refreshGrantUpstream(grant, supa);
    } catch (err) {
      if (err?.reason === "supabase_unreachable") {
        return {
          ok: false,
          status: 503,
          reason: "supabase_unreachable",
          error_description: "supabase_unreachable: your sign-in could not be renewed just now — try again.",
        };
      }
      oauthStore.dropGrant(grant.grant_id);
      return { ok: false, status: 401, reason: "upstream_refresh_failed", error_description: UPSTREAM_SESSION_ENDED };
    }
  }
  return {
    ok: true,
    ctx: {
      accessToken: grant.upstream_access_token,
      workspaceId: String(payload.workspace_id || grant.workspace_id || ""),
      cliToken: null,
      sub: String(payload.sub || ""),
      /* Read by `loadConfig`: an OAuth principal never inherits the server's
       * own STWIN_TOKEN / STWIN_ACCESS_TOKEN / cloud.json credentials. */
      principal: "oauth",
    },
  };
}

/**
 * @param {import("express").Response} res
 * @param {{ reason?: string, error_description?: string }} [auth] the refused resolution, when it named why
 */
export function sendUnauthorized(res, auth = {}) {
  res.setHeader("WWW-Authenticate", wwwAuthenticateHeader(auth.error_description));
  res.status(401).json({
    error: "unauthorized",
    ...(auth.reason ? { reason: auth.reason, error_description: auth.error_description } : {}),
  });
}

/** @param {string | undefined} address */
function isLoopback(address) {
  const a = String(address || "");
  return a === "::1" || a.startsWith("127.") || a.startsWith("::ffff:127.");
}

/**
 * Express middleware for /mcp when OAuth is enabled.
 * @param {{ requireAuth?: boolean }} opts
 */
export function mcpAuthMiddleware(opts = {}) {
  return async (req, res, next) => {
    if (!validateOrigin(req)) {
      res.status(403).json({ error: "origin_not_allowed" });
      return;
    }
    const auth = await resolveBearer(req, opts);
    if (!auth.ok && auth.status === 503) {
      res.status(503).json({ error: "temporarily_unavailable", reason: auth.reason, error_description: auth.error_description });
      return;
    }
    if (!auth.ok) {
      sendUnauthorized(res, auth);
      return;
    }
    /* AN ANONYMOUS CALLER IS THE OPERATOR, SO THE USER MUST BE ON THIS MACHINE
     * (audit F176). With no context `loadConfig` falls back to the server's
     * own STWIN_TOKEN, workspace and cloud.json. `startHttpServer` binds
     * loopback for this path; this refuses it again here, by the socket's
     * address, so a listener bound wider by anyone else is not them either. A
     * `Host: localhost` header proves nothing — the caller writes it. */
    if (!auth.ctx && !isLoopback(req.socket?.remoteAddress)) {
      sendUnauthorized(res, {
        reason: "loopback_only",
        error_description: "loopback_only: an unauthenticated request is served only from this machine. Present a bearer token.",
      });
      return;
    }
    /* `auth.ctx || {}` published an EMPTY context for the unauthenticated
     * `--no-oauth` path, and `loadConfig` decides on the PRESENCE of a context:
     * an empty object reads there as "a caller who brought no credentials" and
     * would have refused the operator their own env and cloud.json on the one
     * path that exists for them. An unauthenticated request leaves the store
     * unset instead, exactly as the stdio transport does. */
    authContext.run(auth.ctx || null, () => next());
  };
}
