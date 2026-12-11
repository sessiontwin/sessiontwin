import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { getAuthContext } from "./auth-context.js";

/* The Base44 app identity. Used by ONE thing only: `client.js`'s session path
 * for an operator who sets an explicit base44 STWIN_API_BASE. The OAuth door
 * (`oauth/handlers.js`) stopped exchanging anything against Base44 on
 * 2026-09-24 and signs in through Supabase Auth — see `supabaseAuthConfig`.
 * It is NOT the default plane — see DEFAULT_API_BASE. */
export const APP_ID = "6a67eb677d268c9b2fc9b23e";
export const API_HOST = "https://base44.app";
export const AUTH_HOST = "https://app.base44.com";

/**
 * DEFAULT API BASE — THE LIVE PLANE, NOT THE ONE THE PRODUCT LEFT.
 *
 * Measured 2026-09-17 on HEAD 4835e35: this said
 * "https://sessiontwin-ai.base44.app/api/functions". The product moved to
 * Supabase on 2026-08-21; the SPA (`src/lib/supabase-os-client.js`) posts to
 * `${VITE_SUPABASE_URL}/functions/v1/<name>` and `morning/lib/cloud.js` pinned
 * the hosted project's functions base as ITS default for
 * exactly the reason written in its header: a fresh machine with no explicit
 * base "linked" to a graveyard and printed success. This server had the same
 * defect for four weeks longer — every operator without STWIN_API_BASE or a
 * `morning link`-written cloud.json was politely querying a plane where
 * nothing lives.
 *
 * WHICH PROJECT IS CONFIGURATION (2026-10-24). This used to fall back to the
 * hosted product's own project ref, written here; this repository is now
 * released as open source, and a stranger's server must not default to
 * somebody else's plane. The ref comes from STWIN_SUPABASE_REF (or morning's
 * MORNING_SUPABASE_REF — the same env name family, so the two cannot drift
 * apart without someone changing both on purpose). With neither set there is
 * NO default: DEFAULT_API_BASE is "", and a call with no STWIN_API_BASE and no
 * `morning link` base is refused by name (`plane_not_configured`, client.js)
 * before any request is built. The hosted server sets STWIN_SUPABASE_REF in
 * its own environment. `the-default-plane-is-not-a-corpse.test.js` fails if
 * this ever names base44 again, or names a project nobody configured.
 */
export const SUPABASE_PROJECT_REF = String(
  process.env.STWIN_SUPABASE_REF || process.env.MORNING_SUPABASE_REF || "",
).trim().toLowerCase();

export const DEFAULT_API_BASE = /^[a-z0-9]{20}$/.test(SUPABASE_PROJECT_REF)
  ? `https://${SUPABASE_PROJECT_REF}.supabase.co/functions/v1`
  : "";

/**
 * The office this server sends people to (Needs You, the Daily Brief, /docs):
 * the origin of STWIN_OFFICE_URL, or null.
 *
 * There is no built-in office (2026-10-24). The prompts used to hard-code the
 * hosted product's own address, so a self-hosted MCP told its founder to
 * answer their approvals in somebody else's office. With it unset the prompts
 * name the page by its path and say the address is not configured, and
 * /docs answers 404 office_url_not_configured instead of redirecting. The
 * hosted server sets STWIN_OFFICE_URL in its own environment.
 */
export function officeOrigin(env = process.env) {
  const raw = String(env.STWIN_OFFICE_URL ?? "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * Which plane an API base names. The request SHAPE differs by plane:
 *
 *   supabase — `POST ${base}/<function>` with `Authorization: Bearer <cli
 *              token>` and a JSON body carrying `action`. Every edge function
 *              on that plane (`supabase/functions/*`) resolves a CLI token
 *              through `_shared/auth.ts` as the workspace's machine principal.
 *   base44   — `report/*` was the same shape at `${base}/<function>`; the
 *              dashboard functions went through `@base44/sdk` with a Base44
 *              user access token. That SDK hardcodes `serverUrl: API_HOST`
 *              and IGNORES the base entirely, which is how a Supabase base
 *              could be configured and the session calls still go to base44.
 *   unknown  — anything else (a dev tunnel, a test URL). Treated like
 *              supabase for routing: the plain HTTP shape, never the SDK.
 */
export function planeOf(apiBase) {
  let u;
  try {
    u = new URL(String(apiBase || ""));
  } catch {
    return "unknown";
  }
  const host = u.hostname.toLowerCase();
  const path = u.pathname.replace(/\/$/, "");
  if (host.endsWith(".supabase.co") && path.endsWith("/functions/v1")) return "supabase";
  if ((host === "base44.app" || host.endsWith(".base44.app")) && path === "/api/functions") return "base44";
  return "unknown";
}

/* Resolved on every read, never fixed at module load. `homedir()` honours
 * $HOME, which is how morning's own `cloudPaths()` (morning/lib/cloud.js)
 * finds this same file — so a process, or a test, that points HOME somewhere
 * else reads the cloud.json that lives there. A module-load constant pinned
 * the operator's real ~/.morning/cloud.json into every import, and the only
 * row guarding the operator's cloud.json fallback could then either skip on
 * their machine or write a fake token into their home.
 *
 * MORNING_HOME moves morning's whole state directory (morning/lib/paths.js
 * `morningHome`), so it moves where this server reads the link too — a link
 * written there and read from ~/.morning is no link. morning refuses a
 * relative MORNING_HOME rather than guess what it is relative to; so does
 * this, by reading no link at all (null). */
export function morningStateDir(env = process.env) {
  const explicit = String(env.MORNING_HOME ?? "");
  if (explicit !== "") return isAbsolute(explicit) ? resolve(explicit) : null;
  return join(homedir(), ".morning");
}

export function morningCloudFile() {
  const dir = morningStateDir();
  return dir ? join(dir, "cloud.json") : null;
}

/**
 * WHERE `morning link` PUTS THE TOKEN — read the way morning reads it.
 *
 * morning's `saveCloudConfig` never writes the token into cloud.json
 * (`writeMeta` strips it): it goes to the login Keychain (service
 * `sessiontwin.morning.cli`, account = workspace id) or, under the file store,
 * to `<state dir>/cli.token.<workspace id>` (morning/lib/credential-store.js).
 * Until 2026-10-08 this server read only cloud.json's `token`, so a machine
 * linked exactly as the README says resolved no CLI token at all.
 *
 * Mirrored, not imported: morning is a sibling repository, not a dependency of
 * this package. `test/morning-link-reaches-the-mcp.test.js` calls morning's own
 * `saveCloudConfig` and then this reader, so the two cannot drift apart while
 * both are on disk.
 */
export const MORNING_CREDENTIAL_SERVICE = "sessiontwin.morning.cli";
const KEYCHAIN_TIMEOUT_MS = 2000;

function realOrSelf(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(String(p || ""));
  }
}

/* morning's `isolatedHome`: the login Keychain ignores HOME, so a process
 * whose HOME is not the account's own (a test, a rehearsal) must not read it. */
function isolatedHome(env) {
  let passwdHome;
  try {
    passwdHome = userInfo().homedir;
  } catch {
    return true;
  }
  if (!passwdHome || realOrSelf(homedir()) !== realOrSelf(passwdHome)) return true;
  const mh = String(env.MORNING_HOME ?? "");
  if (mh !== "" && isAbsolute(mh)) {
    const real = realOrSelf(mh);
    const roots = [realOrSelf(tmpdir()), "/tmp", "/private/tmp", "/var/folders", "/private/var/folders", "/var/tmp", "/private/var/tmp"];
    if (roots.some((r) => real === r || real.startsWith(r.endsWith(sep) ? r : r + sep))) return true;
  }
  return false;
}

/** morning's `credentialStoreMode`: MORNING_CREDENTIAL_STORE=file|keychain wins. */
export function morningCredentialStoreMode(env = process.env) {
  const forced = String(env.MORNING_CREDENTIAL_STORE || "").toLowerCase();
  if (forced === "file" || forced === "keychain") return forced;
  if (process.platform !== "darwin") return "file";
  return isolatedHome(env) ? "file" : "keychain";
}

function readSecretFile(p) {
  try {
    return existsSync(p) ? readFileSync(p, "utf8").trim() || null : null;
  } catch {
    return null;
  }
}

/* morning's `securityBinary` (SEC-31 residual): the system binary, never the
 * first `security` on PATH, for a process running as the account itself; an
 * isolated home (a test) still resolves it through PATH, the seam a fake uses. */
export const SYSTEM_SECURITY = "/usr/bin/security";
export function securityBinary(env = process.env) {
  return isolatedHome(env) ? "security" : SYSTEM_SECURITY;
}

function keychainGet(account, env = process.env) {
  /* Bounded: `security` can wait forever on an authorization dialog. A
   * timeout is a miss, and the file store is tried next, as morning does. */
  const r = spawnSync(securityBinary(env), ["find-generic-password", "-s", MORNING_CREDENTIAL_SERVICE, "-a", account, "-w"], {
    encoding: "utf8",
    timeout: KEYCHAIN_TIMEOUT_MS,
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (r.status !== 0) return null;
  return String(r.stdout || "").trim() || null;
}

/** morning's `loadCliToken`, read-only: it never migrates or deletes a file. */
export function loadMorningCliToken(workspaceId, env = process.env) {
  const dir = morningStateDir(env);
  if (!dir) return null;
  const account = String(workspaceId || "default");
  const id = account.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) || "default";
  const fromFile = () => readSecretFile(join(dir, `cli.token.${id}`)) || readSecretFile(join(dir, "cli.token"));
  if (morningCredentialStoreMode(env) === "keychain") return keychainGet(account, env) || fromFile();
  return fromFile();
}

/**
 * The CLI token a morning link holds, or null — refusing what morning refuses
 * (`loadCloudConfig` / `resolveActiveToken`): a revoked link, a locally expired
 * credential (unless MORNING_TOKEN_TTL_MS is 0/false), a workspace that does
 * not match `expected_workspace_id`. cloud.json's own `token` is the legacy
 * shape morning migrates out on its next read; it is still honoured first.
 */
export function morningLinkedToken(cloud, env = process.env, nowMs = Date.now()) {
  if (!cloud || typeof cloud !== "object") return null;
  if (cloud.revoked_at) return null;
  if (cloud.expected_workspace_id && cloud.workspace_id && cloud.expected_workspace_id !== cloud.workspace_id) return null;
  const ttlRaw = env.MORNING_TOKEN_TTL_MS;
  const expiryApplies = !(ttlRaw === "0" || ttlRaw === "false");
  if (expiryApplies && cloud.token_expires_at) {
    const exp = Date.parse(cloud.token_expires_at);
    if (Number.isFinite(exp) && nowMs > exp) return null;
  }
  if (cloud.token) return String(cloud.token);
  if (!cloud.workspace_id) return null;
  return loadMorningCliToken(cloud.workspace_id, env);
}

/** Public MCP server URL (no trailing slash). */
export function publicUrl() {
  return (process.env.MCP_PUBLIC_URL || `http://127.0.0.1:${process.env.MCP_PORT || 8787}`).replace(/\/$/, "");
}

/**
 * EVERY PRODUCTION SETTING THIS SERVER NEEDS, ASKED FOR ONCE, AT THE DOOR.
 *
 * Two settings decide whether a deployed server works at all, and both used to
 * be read long after it had reported itself healthy:
 *
 *   MCP_PUBLIC_URL — `allowedMcpHosts()` derives the accepted Host from it.
 *     Unset, `publicUrl()` answers `http://127.0.0.1:<port>`, so the allowlist
 *     holds 127.0.0.1, localhost, [::1] and the hard-coded fly.dev name, and a
 *     request to the custom domain is answered 403 "Invalid Host" — the exact
 *     defect fixed in app.js on 2026-09-17, walking straight back in through a
 *     variable nobody set. Fly's own health check passes on the .fly.dev name
 *     while every real client is refused, which is the worst shape: green, and
 *     serving nobody.
 *
 *   OAUTH_JWT_SECRET — `oauthConfig()` throws when it is missing in production,
 *     but it is called PER REQUEST. So the process boots, `/health` answers
 *     200, the health check goes green, and every `/oauth/token` call 500s.
 *
 *   MCP_SUPABASE_ANON_KEY / MCP_SUPABASE_PROVIDER — the same shape again: the
 *     door reads them per request, so /health went green and every
 *     /oauth/authorize answered 503 (added 2026-10-03).
 *
 * All four are now asked before the listener opens, and a production process that
 * cannot answer refuses to start instead of starting wrong. Outside production
 * nothing changes: the operator's own `--http` run has no public URL and is not
 * supposed to need one.
 */
/* The settings the guard below asks for, as data, so `bin/ready.mjs` reads the
 * same list the door enforces instead of a second copy of it. */
export const PRODUCTION_REQUIRED_SETTINGS = Object.freeze({
  MCP_PUBLIC_URL:
    "MCP_PUBLIC_URL — without it the Host allowlist is built from http://127.0.0.1, "
    + "so every request carrying the public hostname is refused 403 Invalid Host",
  OAUTH_JWT_SECRET:
    "OAUTH_JWT_SECRET — without it /health answers 200 and every /oauth/token call throws",
  /* CTO decision 2026-10-03: the Supabase door's two keys are asked here too.
   * supabaseAuthConfig() is read PER REQUEST, so without them the process
   * booted, /health went green, and every /oauth/authorize answered 503 —
   * a deployment nobody could sign in to. Guarded by
   * test/a-server-that-boots-unreachable-is-not-a-server.test.js. */
  MCP_SUPABASE_ANON_KEY:
    "MCP_SUPABASE_ANON_KEY — without it /health answers 200 and every /oauth/authorize answers 503 supabase_auth_not_configured",
  MCP_SUPABASE_PROVIDER:
    "MCP_SUPABASE_PROVIDER — without it /health answers 200 and every /oauth/authorize answers 503 supabase_auth_not_configured",
  /* 2026-10-24: there is no built-in project any more (see DEFAULT_API_BASE),
   * so a production server without one would boot, answer /health, and refuse
   * every tool call with plane_not_configured. */
  STWIN_SUPABASE_REF:
    "STWIN_SUPABASE_REF — without it there is no plane: /health answers 200 and every tool call is refused plane_not_configured",
});

/**
 * The shortest OAUTH_JWT_SECRET production will sign with (SEC-27). It is the
 * HMAC key for client_ids and access tokens and the HKDF input for sealed
 * refresh tokens; `openssl rand -base64 32` (the launch doc's command) gives 44.
 */
export const OAUTH_JWT_SECRET_MIN_BYTES = 32;

function secretTooShort(value) {
  const s = String(value ?? "");
  return s.trim() !== "" && Buffer.byteLength(s, "utf8") < OAUTH_JWT_SECRET_MIN_BYTES;
}

export function assertServableInProduction(env = process.env) {
  if (env.NODE_ENV !== "production") return;
  const missing = Object.entries(PRODUCTION_REQUIRED_SETTINGS)
    /* Trimmed: supabaseAuthConfig() trims, so a whitespace value is as absent
     * to the door as an unset one, and must be as absent to the guard. */
    .filter(([name]) => !String(env[name] ?? "").trim())
    .map(([, why]) => why);
  /* Present but short is not a secret either: a guessable HMAC key forges
   * every client_id and access token this server would accept. */
  if (secretTooShort(env.OAUTH_JWT_SECRET)) {
    missing.push(`OAUTH_JWT_SECRET — it is shorter than ${OAUTH_JWT_SECRET_MIN_BYTES} bytes; a short signing secret can be guessed and every token forged`);
  }
  if (missing.length) {
    throw new Error(
      `refusing to serve: NODE_ENV=production and ${missing.length} required setting(s) are absent or unusable.\n`
      + missing.map((m) => `  - ${m}`).join("\n")
      + "\nSet them (fly secrets set …) and start again. A server that boots without these is green and unreachable.",
    );
  }
}

/** Hostname of a URL, a bare `host`, or a `host:port` — "" when it parses as none. */
function hostnameOf(value) {
  const s = String(value || "").trim();
  if (!s) return "";
  try {
    return new URL(s.includes("://") ? s : `http://${s}`).hostname;
  } catch {
    return "";
  }
}

/**
 * The Host header hostnames this server answers — the SDK's DNS-rebinding
 * allow-list.
 *
 * `createMcpExpressApp()` with no options defaults `host` to '127.0.0.1' and so
 * installs `localhostHostValidation()`, which admits only `localhost`,
 * `127.0.0.1` and `[::1]`. Fly forwards the client's `Host: mcp.sessiontwin.ai`,
 * so every route — including the `/health` that `[[http_service.checks]]` in
 * mcp/fly.toml polls — answered 403 `Invalid Host` and the deployment could
 * never go healthy, while the code behind it was correct.
 *
 * These are HOSTNAMES: not URLs, not `host:port`. The SDK compares
 * `new URL('http://' + hostHeader).hostname` against this list
 * (server/middleware/hostHeaderValidation.js), so the Host header's port is
 * stripped before the comparison and an entry carrying a scheme or a port would
 * silently never match — a check that had ceased to be one. Every entry goes
 * through `hostnameOf` for that reason, including MCP_ALLOWED_HOSTS values,
 * which an operator may well write as `host:port`.
 */
export function allowedMcpHosts() {
  const extra = (process.env.MCP_ALLOWED_HOSTS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const names = [publicUrl(), "sessiontwin-mcp.fly.dev", "localhost", "127.0.0.1", "[::1]", ...extra]
    .map(hostnameOf)
    .filter(Boolean);
  return [...new Set(names)];
}

/** @returns {{ token?: string, workspace_id?: string, api_base?: string, plan?: string } | null} */
export function loadMorningCloudConfig() {
  const file = morningCloudFile();
  if (!file || !existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Resolved auth + API settings: OAuth request context overrides env.
 * @param {{ cloud?: object | null }} [opts] Pass `cloud: null` to ignore the morning link entirely —
 *   cloud.json AND the token store it points at (tests). Omitted, the link is read from
 *   morningStateDir() and its token resolved as morning resolves it (morningLinkedToken).
 */
export function loadConfig(opts = {}) {
  const ctx = getAuthContext();
  const cloud = Object.prototype.hasOwnProperty.call(opts, "cloud")
    ? opts.cloud
    : loadMorningCloudConfig();
  /* A REQUEST MAY USE ONLY THE CREDENTIALS IT BROUGHT.
   *
   * Each of these was a `||` chain starting at the context, and an OAuth context
   * ALWAYS carries `cliToken: null` — `resolveBearer` can fill that field only
   * from a matched `STWIN_TOKEN`, never from a JWT. So every OAuth caller fell
   * through to the SERVER's environment and to the operator's own
   * ~/.morning/cloud.json: a JWT for victim@example.com reached the upstream
   * carrying the operator's bearer on sessiontwin_link_status,
   * start_cli_mission, append_steps and close_mission. `workspaceId` and
   * `accessToken` had the same shape, so a JWT minted with an empty
   * workspace_id or b44 claim reached their workspace and their session too.
   *
   * The presence of a context is therefore the whole decision: an authenticated
   * request gets what its context holds and nothing else; an absent or empty
   * claim resolves to null and the tool refuses, which is the answer — it never
   * reaches past itself for one that is not the caller's. The env
   * and cloud.json fallbacks remain the operator's own path, which has no
   * context at all — stdio, or `--http --no-oauth` on their machine, where
   * mcpAuthMiddleware runs `next()` with the store unset for exactly that
   * reason. Guarded both ways by
   * test/a-tenant-may-not-borrow-the-operator.test.js. */
  const cliToken = ctx
    ? ctx.cliToken || null
    : process.env.STWIN_TOKEN || morningLinkedToken(cloud) || null;
  const workspaceId = ctx
    ? ctx.workspaceId || null
    : process.env.STWIN_WORKSPACE_ID || cloud?.workspace_id || null;
  const apiBase = String(process.env.STWIN_API_BASE || cloud?.api_base || cloud?.api || DEFAULT_API_BASE || "").replace(/\/$/, "");
  const plane = planeOf(apiBase);
  const accessToken = ctx ? ctx.accessToken || null : process.env.STWIN_ACCESS_TOKEN || null;

  return {
    cliToken,
    workspaceId,
    apiBase,
    plane,
    accessToken,
    hasCli: Boolean(cliToken),
    hasSession: Boolean(accessToken),
    /* WHOSE token `accessToken` is. `oauth` means a Supabase session issued by
     * the OAuth door; `client.js` never hands one to the Base44 SDK, whatever
     * base the operator configured. */
    principal: ctx?.principal === "oauth" ? "oauth" : "operator",
    morningConfigPath: morningCloudFile(),
    oauthSub: ctx?.sub || null,
  };
}

/**
 * WHERE THE OAUTH DOOR SENDS THE FOUNDER TO SIGN IN — Supabase Auth, the plane.
 *
 *   url       — the project's Auth host. Defaults to the same project ref as
 *               DEFAULT_API_BASE, so the door and the tools cannot name two
 *               different planes unless someone sets both on purpose. With no
 *               MCP_SUPABASE_URL and no STWIN_SUPABASE_REF it is "" and is
 *               listed in `missing` — the door refuses rather than guess.
 *   anonKey   — the project's public anon key. Supabase Auth refuses a request
 *               without it. It is public by design, but it is not in this
 *               repository, so it is operator config: MCP_SUPABASE_ANON_KEY.
 *   provider  — the Supabase Auth provider the authorize endpoint redirects
 *               to (`google`, `github`, …). Supabase Auth serves no hosted
 *               email+password page, and this server will not render one, so
 *               a redirect needs a provider. WHICH providers the hosted
 *               project has enabled is held in its dashboard and is NOT
 *               readable from this repository — so there is no default here,
 *               and an unset provider is refused by name at /oauth/authorize
 *               rather than guessed.
 *
 * `missing` lists what is unset, so the refusal can say exactly what to set.
 */
export function supabaseAuthConfig() {
  const url = String(process.env.MCP_SUPABASE_URL || (DEFAULT_API_BASE ? `https://${SUPABASE_PROJECT_REF}.supabase.co` : ""))
    .trim()
    .replace(/\/$/, "");
  const anonKey = String(process.env.MCP_SUPABASE_ANON_KEY || "").trim();
  const provider = String(process.env.MCP_SUPABASE_PROVIDER || "").trim().toLowerCase();
  const missing = [];
  if (!url) missing.push("STWIN_SUPABASE_REF");
  if (!anonKey) missing.push("MCP_SUPABASE_ANON_KEY");
  if (!provider) missing.push("MCP_SUPABASE_PROVIDER");
  return {
    url,
    anonKey,
    provider,
    functionsBase: url ? `${url}/functions/v1` : "",
    missing,
  };
}

/**
 * MCP_REDIRECT_URIS: extra OAuth redirect URIs, comma-separated, matched
 * EXACTLY. https only, at most 256 characters, no fragment: anything else in
 * the list is ignored. Other platforms' callbacks (ChatGPT, Grok, Gemini, VS
 * Code) are not admitted by default — their URIs are UNVERIFIED; README lists
 * the candidates.
 * @returns {string[]}
 */
export function extraRedirectUris(env = process.env) {
  return String(env.MCP_REDIRECT_URIS || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => {
      if (!s || s.length > 256) return false;
      try {
        const u = new URL(s);
        return u.protocol === "https:" && !u.hash && !u.username && !u.password;
      } catch {
        return false;
      }
    });
}

/* Outside production with no secret configured, this process signs with a
 * random secret of its own (SEC-27). It used to be the fixed string
 * "dev-only-change-me", so a deploy that forgot NODE_ENV signed every token
 * with a key printed in this repository. A random one is stable for the life
 * of the process and known to nobody; the cost is that tokens do not survive
 * a restart, which is acceptable for a dev run. */
let perProcessDevSecret = null;
function devSecret() {
  if (perProcessDevSecret === null) perProcessDevSecret = randomBytes(32).toString("base64url");
  return perProcessDevSecret;
}

export function oauthConfig() {
  const raw = process.env.OAUTH_JWT_SECRET;
  const secret = String(raw ?? "").trim() ? raw : "";
  if (process.env.NODE_ENV === "production") {
    if (!secret) throw new Error("OAUTH_JWT_SECRET is required in production");
    if (secretTooShort(secret)) {
      throw new Error(`OAUTH_JWT_SECRET must be at least ${OAUTH_JWT_SECRET_MIN_BYTES} bytes in production`);
    }
  }
  return {
    jwtSecret: secret || devSecret(),
    issuer: publicUrl(),
    resource: `${publicUrl()}/mcp`,
    codeTtlSec: 600,
    accessTtlSec: 3600,
    refreshTtlSec: 30 * 24 * 3600,
  };
}
