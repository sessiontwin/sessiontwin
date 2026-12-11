/**
 * Service-account tokens — the programmatic door into the Company OS.
 *
 * A Super Agent is a program. Until now the only way to reach `functions/workspace`
 * was `base44.auth.me()`, i.e. a browser session, so a machine principal had two
 * options: impersonate a human, or not exist. Both are wrong. This file is the
 * third option.
 *
 * It is NOT a second authentication system. It is the same vocabulary:
 *
 *   · the credential is hashed exactly the way `cli-token.js` hashes the
 *     workspace CLI token, with its OWN domain-separation string, so the same
 *     bytes can never mean the same thing to both;
 *   · the principal it produces is `serviceAccountPrincipal()` from `access.js`,
 *     which already exists and is already `service_account` in the §3 matrix;
 *   · the scopes it may carry are DERIVED from that matrix (`grantableScopes`),
 *     not hand-listed here, so a matrix edit can never leave a stale list behind;
 *   · authorization is still `can()`. This file grants nothing on its own.
 *
 * The properties it is responsible for, each enforced below rather than assumed:
 *
 *   distinct     `stsa_` ≠ `stwin_`, and different hash domains
 *   hash-only    the raw token is returned once at mint and never stored
 *   scoped       an explicit list, sanitized against the matrix on the way in
 *                AND on the way out (a tampered row cannot widen itself)
 *   tenant-bound one workspace_id, resolved from the row, never from the caller
 *   expiring     a mandatory `expires_at`; a row without one fails closed
 *   revocable    `revoked_at`/`status` refuse immediately, and revoke also drops
 *                the stored hash so the lookup itself can no longer match
 *   narrow       `MACHINE_ALLOWED_ACTIONS` — an allowlist of what a machine may
 *                ask for at all, checked before dispatch, independent of IAM
 *
 * What it deliberately does NOT do: mint itself, widen itself, or name its own
 * role. `role:assign`, `member:manage`, `billing:manage` and
 * `integration:rotate_secrets` are all `N` for `service_account` in the matrix,
 * and no scope lifts an `N`.
 */
import { grantableScopes } from "./access.js";

/** Distinct from `stwin_` (workspace CLI). The two can never be confused. */
export const SERVICE_TOKEN_PREFIX = "stsa_";

/** Its own hash domain. The same raw string hashes differently as a CLI token. */
const SERVICE_TOKEN_HASH_DOMAIN = "sessiontwin-service-account-v1:";

/**
 * Everything a `service_account` credential may ever be granted: exactly the
 * `P` cells of its row in the §3 matrix. Derived, never typed — a permission
 * whose cell is `N` cannot be requested, so it cannot be mis-sold at mint time.
 */
export const SERVICE_TOKEN_GRANTABLE_SCOPES = Object.freeze(grantableScopes("service_account"));

/**
 * The first Super Agent flow: read company state, delegate a mission, observe
 * the outcome. Nothing else. Least privilege is the default, not an option.
 */
export const SUPER_AGENT_DEFAULT_SCOPES = Object.freeze([
  "workspace:read",
  "mission:read",
  "mission:enqueue",
]);

/**
 * The actions of `functions/workspace` a machine principal may reach AT ALL.
 *
 * This is a second, independent gate in front of IAM, and it is deliberately an
 * allowlist of what is open rather than a denylist of what is closed: a new
 * action added to that function next month is refused to machines by default
 * and has to be opted in on purpose. "Its IAM cell would have allowed it" is
 * not a reason to reach it — the founder's instruction is START NARROW.
 *
 * `advance` is intentionally narrow: one mission_id in the token's own
 * workspace, OR (machine only) a workspace-scoped heartbeat with no
 * mission_id. Both require `mission:enqueue`. Neither opens the unscoped
 * all-tenants cron tick. Cross-tenant targets refuse as "mission not found"
 * (same as a stranger). A machine cannot mint tokens: `create_service_token`
 * is not on this list.
 */
export const MACHINE_ALLOWED_ACTIONS = Object.freeze([
  "os",                    // read company state
  "mission_detail",        // observe the outcome
  "start_machine_mission", // create + delegate a mission
  "advance",               // in-tenant mission tick or workspace heartbeat
]);

/** Missions / objectives one machine heartbeat will attempt. Same budget as the cron tick. */
export const MACHINE_HEARTBEAT_CAP = 4;

/**
 * Tenant + scope gate for machine `advance` — pure, so tests can pin
 * cross-tenant refuse without standing up Deno.handlers.
 *
 * @param {{ workspace_id?: string|null, mission?: {id?:string, workspace_id?:string}|null, scopes?: string[] }} args
 * @returns {{ ok: true, mission_id: string } | { ok: false, status: number, error: string, reason?: string }}
 */
export function machineAdvanceGate({ workspace_id, mission, scopes = [] } = {}) {
  const wsId = workspace_id != null ? String(workspace_id) : "";
  if (!wsId) {
    return { ok: false, status: 400, error: "workspace_id is required", reason: "missing_workspace" };
  }
  if (!mission || !mission.id) {
    return { ok: false, status: 404, error: "mission not found", reason: "missing_mission" };
  }
  if (String(mission.workspace_id || "") !== wsId) {
    // Same answer a stranger gets — do not confirm the other tenant exists.
    return { ok: false, status: 404, error: "mission not found", reason: "cross_tenant" };
  }
  const list = Array.isArray(scopes) ? scopes : [];
  if (!list.includes("mission:enqueue")) {
    return {
      ok: false,
      status: 403,
      error: "forbidden",
      reason: "scope_required:mission:enqueue",
    };
  }
  return { ok: true, mission_id: String(mission.id) };
}

/**
 * Workspace-scoped heartbeat: no mission_id, this tenant only.
 *
 * This is the product clock that is not GitHub Actions and not `npm run tick`.
 * A machine principal (morning watch, or `scripts/machine-heartbeat.mjs`)
 * calls workspace `advance` without a mission_id; the handler then ticks
 * this workspace's missions and Super Agents. Cross-tenant is impossible
 * here because there is no target id to aim at another row.
 *
 * @param {{ workspace_id?: string|null, scopes?: string[] }} args
 * @returns {{ ok: true, workspace_id: string, heartbeat: true } | { ok: false, status: number, error: string, reason?: string }}
 */
export function machineHeartbeatGate({ workspace_id, scopes = [] } = {}) {
  const wsId = workspace_id != null ? String(workspace_id) : "";
  if (!wsId) {
    return { ok: false, status: 400, error: "workspace_id is required", reason: "missing_workspace" };
  }
  const list = Array.isArray(scopes) ? scopes : [];
  if (!list.includes("mission:enqueue")) {
    return {
      ok: false,
      status: 403,
      error: "forbidden",
      reason: "scope_required:mission:enqueue",
    };
  }
  return { ok: true, workspace_id: wsId, heartbeat: true };
}

/**
 * How many tokens `list_service_tokens` returns. The list is the only way to
 * find an id to revoke, so the handler reads one past this and reports
 * `truncated` rather than quietly hiding the rest.
 */
export const SERVICE_TOKEN_LIST_CAP = 50;

/** Short-lived by default: hours, not months. */
export const DEFAULT_TTL_HOURS = 12;
/** A machine credential that outlives a week is a machine credential nobody revokes. */
export const MAX_TTL_HOURS = 168;
export const MIN_TTL_HOURS = 1;

/** @param {unknown} raw */
export function isServiceToken(raw) {
  return typeof raw === "string" && raw.startsWith(SERVICE_TOKEN_PREFIX) && raw.length > SERVICE_TOKEN_PREFIX.length;
}

/**
 * SHA-256 over a domain-separated string, mirroring `hashCliToken`'s
 * construction with a different domain. Only the digest is ever stored.
 * @param {string} raw
 */
export async function hashServiceToken(raw) {
  const data = new TextEncoder().encode(`${SERVICE_TOKEN_HASH_DOMAIN}${String(raw).trim()}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 32 bytes of CSPRNG. Shown once, at mint. @returns {string} */
export function mintServiceToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${SERVICE_TOKEN_PREFIX}${hex}`;
}

/** Displayable stub. Enough to identify a token in an audit, useless as a secret. */
export function serviceTokenPrefix(raw) {
  return `${String(raw).slice(0, 14)}…`;
}

/**
 * The Authorization header, and only the Authorization header.
 *
 * `report/entry.js:188` established this and stated why: a token accepted from
 * the JSON body ends up in access logs and error reports. Same rule here, same
 * one-line implementation, so the two cannot drift.
 * @param {Request} req
 */
export function bearerFromRequest(req) {
  const header = req?.headers?.get?.("authorization") || "";
  return header.match(/^Bearer\s+(\S+)/i)?.[1] || null;
}

/**
 * Keep only scopes this role may actually hold. Applied at mint (so a bad
 * request is a 400) and again at resolve (so a hand-edited row cannot widen a
 * live token). Order and duplicates are normalized away.
 * @param {unknown} requested
 */
export function sanitizeScopes(requested) {
  const list = Array.isArray(requested) ? requested : [];
  const kept = [];
  const rejected = [];
  for (const s of list) {
    const scope = typeof s === "string" ? s.trim() : "";
    if (!scope) continue;
    if (!SERVICE_TOKEN_GRANTABLE_SCOPES.includes(scope)) {
      if (!rejected.includes(scope)) rejected.push(scope);
      continue;
    }
    if (!kept.includes(scope)) kept.push(scope);
  }
  return { scopes: kept, rejected };
}

/**
 * Mint-time scope resolution. An unknown or ungrantable scope is REFUSED, not
 * silently dropped — a caller who is told "ok" about a scope they did not get
 * will build on a permission they do not have.
 * @param {unknown} requested
 */
export function resolveRequestedScopes(requested) {
  if (requested === undefined || requested === null) {
    return { ok: true, scopes: [...SUPER_AGENT_DEFAULT_SCOPES] };
  }
  if (!Array.isArray(requested)) {
    return { ok: false, error: "scopes must be an array", grantable: SERVICE_TOKEN_GRANTABLE_SCOPES };
  }
  const { scopes, rejected } = sanitizeScopes(requested);
  if (rejected.length) {
    return {
      ok: false,
      error: `scope not grantable to a service account: ${rejected.join(", ")}`,
      rejected,
      grantable: SERVICE_TOKEN_GRANTABLE_SCOPES,
    };
  }
  if (!scopes.length) {
    return { ok: false, error: "at least one scope is required", grantable: SERVICE_TOKEN_GRANTABLE_SCOPES };
  }
  return { ok: true, scopes };
}

/**
 * TTL policy. Absent → the short default. Out of range → refused, so nobody
 * gets a year-long credential by passing a big number and reading `ok: true`.
 * @param {unknown} hours
 */
export function resolveTtlHours(hours) {
  if (hours === undefined || hours === null || hours === "") {
    return { ok: true, hours: DEFAULT_TTL_HOURS };
  }
  const n = Number(hours);
  if (!Number.isFinite(n) || n < MIN_TTL_HOURS || n > MAX_TTL_HOURS) {
    return {
      ok: false,
      error: `ttl_hours must be between ${MIN_TTL_HOURS} and ${MAX_TTL_HOURS} (default ${DEFAULT_TTL_HOURS})`,
    };
  }
  return { ok: true, hours: n };
}

/** ISO expiry `hours` from `from`. */
export function expiryFrom(hours, from = new Date()) {
  return new Date(from.getTime() + hours * 3600 * 1000).toISOString();
}

/**
 * The status a token ACTUALLY has, which is not always the status stored on it.
 *
 * `status` is a stored field and only revocation writes to it, so an expired
 * row keeps saying `active` forever while `resolveServiceToken` refuses it. A
 * founder deciding what to revoke would be reading a credential list where a
 * dead token is indistinguishable from a live one — a beautiful lie about
 * security state, which is the kind §38 exists to forbid. Derived, so the
 * displayed state cannot drift from the enforced one.
 */
export function effectiveTokenStatus(row, now = new Date()) {
  if (!row) return null;
  if (row.revoked_at || row.status === "revoked") return "revoked";
  const expiresAt = Date.parse(row.expires_at);
  // A row with no parseable expiry is refused by `resolveServiceToken`; say so
  // here too rather than showing it as usable.
  if (!Number.isFinite(expiresAt)) return "invalid";
  if (expiresAt <= now.getTime()) return "expired";
  return row.status === "active" || row.status == null ? "active" : String(row.status);
}

/**
 * Everything about a token that is safe to hand back. The raw secret is not in
 * here and neither is the hash — the API returns the secret exactly once, from
 * the mint handler, out of the mint call's own local variable.
 */
export function publicServiceToken(row, now = new Date()) {
  if (!row) return null;
  const status = effectiveTokenStatus(row, now);
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    name: row.name ?? null,
    token_prefix: row.token_prefix ?? null,
    scopes: Array.isArray(row.scopes) ? [...row.scopes] : [],
    // The enforced state, not the stored one. `stored_status` is kept beside it
    // so the two are visibly different things rather than one silently winning.
    status,
    usable: status === "active",
    stored_status: row.status ?? "active",
    expires_at: row.expires_at ?? null,
    revoked_at: row.revoked_at ?? null,
    created_by: row.created_by ?? null,
    created_date: row.created_date ?? null,
    last_used_at: row.last_used_at ?? null,
    last_action: row.last_action ?? null,
    last_outcome: row.last_outcome ?? null,
    use_count: Number(row.use_count) || 0,
  };
}

/**
 * Verify a presented token. Fail-closed at every step, and the row is the only
 * authority on which tenant it belongs to — the caller never gets to say.
 *
 * @param {any} sr service-role client
 * @param {string} raw the presented bearer token
 * @param {{now?: Date}} [opts]
 * @returns {Promise<{ok:false,reason:string}|{ok:true,token:object,scopes:string[]}>}
 */
export async function resolveServiceToken(sr, raw, { now = new Date() } = {}) {
  if (!isServiceToken(raw)) return { ok: false, reason: "not_a_service_token" };
  if (!sr?.entities?.ServiceAccountToken?.filter) {
    return { ok: false, reason: "service_tokens_unavailable" };
  }

  const digest = await hashServiceToken(raw);
  const [row] = await sr.entities.ServiceAccountToken
    .filter({ token_hash: digest }, "-created_date", 1)
    .catch(() => []);
  // Revoke clears `token_hash`, so a revoked token normally dies here.
  if (!row) return { ok: false, reason: "unknown_token" };

  // …and again on the row, so a revoked token that somehow kept its hash still
  // fails. Two independent reasons to refuse, because one of them is a field.
  if (row.revoked_at || row.status === "revoked") return { ok: false, reason: "revoked" };
  if (row.status && row.status !== "active") return { ok: false, reason: "inactive" };

  // Expiry is mandatory. A row with no parseable expiry is a bug, and a bug in
  // a credential's lifetime is refused rather than treated as "never expires".
  const expiresAt = Date.parse(row.expires_at);
  if (!Number.isFinite(expiresAt)) return { ok: false, reason: "no_expiry" };
  if (expiresAt <= now.getTime()) return { ok: false, reason: "expired" };

  // Tenant binding. A token that does not name exactly one workspace is not a
  // tenant-bound credential and is refused outright.
  if (!row.workspace_id) return { ok: false, reason: "unbound_token" };

  const { scopes } = sanitizeScopes(row.scopes);
  if (!scopes.length) return { ok: false, reason: "no_scopes" };

  return { ok: true, token: row, scopes };
}

/**
 * Is this action open to a machine principal at all? (Checked before dispatch.)
 *
 * Strictly a string: `["os"]` stringifies to `"os"`, and a JSON body can carry
 * an array. The dispatcher compares `action === "os"` with `===`, so a coerced
 * match here would open the allowlist for a value no handler would then serve —
 * the two gates must agree on what "the action is os" means.
 */
export function machineMayRequestAction(action) {
  return typeof action === "string" && MACHINE_ALLOWED_ACTIONS.includes(action);
}
