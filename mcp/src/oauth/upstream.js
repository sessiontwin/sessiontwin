import { refreshSession } from "./supabase-auth.js";

/**
 * A SIGNED-IN USER'S SUPABASE SESSION, KEPT ALIVE FROM THEIR OWN GRANT.
 *
 * The door holds their Supabase access and refresh tokens in their grant
 * (`oauthStore`). The access token lives an hour; the MCP access token also
 * lives an hour, but nothing keeps the two clocks together — a client that
 * refreshes late, or a clock that drifts, presents a valid MCP token over a
 * dead Supabase one, and the plane answers 401. So a request whose grant's
 * upstream token is expired (or within UPSTREAM_SKEW_MS of it) is refreshed
 * here, from THAT grant's refresh token, before the tools run.
 *
 * ONE REFRESH PER GRANT AT A TIME. Supabase rotates refresh tokens; two
 * concurrent requests each presenting the same refresh token would be a reuse
 * (inside GoTrue's reuse interval it is tolerated, past it the session is
 * revoked). Concurrent callers for the same grant share one in-flight refresh.
 */
export const UPSTREAM_SKEW_MS = 60_000;

/** @type {Map<string, Promise<any>>} */
const inflight = new Map();

/** Whether the grant's upstream access token must be refreshed before use. A missing expiry is expired. */
export function upstreamExpired(grant, now = Date.now()) {
  const at = Number(grant?.upstream_expires_at);
  return !(Number.isFinite(at) && at > now + UPSTREAM_SKEW_MS);
}

/**
 * Refresh `grant`'s upstream session in place. Throws the error
 * `refreshSession` throws (`reason` = supabase_unreachable | upstream_refresh_failed).
 * @param {{ grant_id: string, upstream_access_token: string, upstream_refresh_token: string, upstream_expires_at: number }} grant
 * @param {{ url: string, anonKey: string }} supa
 */
export function refreshGrantUpstream(grant, supa) {
  const key = String(grant.grant_id);
  const running = inflight.get(key);
  if (running) return running;
  const p = (async () => {
    const fresh = await refreshSession(supa, grant.upstream_refresh_token);
    grant.upstream_access_token = fresh.access_token;
    grant.upstream_refresh_token = fresh.refresh_token;
    grant.upstream_expires_at = fresh.expires_at;
    return grant;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
