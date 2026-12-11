/**
 * Auth + workspace session — Slack-shaped gate before the product.
 *
 * Workspace id in localStorage is bound to the signed-in email so a second
 * account on the same browser cannot inherit the previous user's selection.
 */
import { connect } from "./connect.js";
import { invoke } from "./api.js";
import { safeNext } from "./safe-url.js";

const WS_KEY = "stwin_workspace_id";
const USER_KEY = "stwin_session_email";

export function getSessionEmail() {
  try { return localStorage.getItem(USER_KEY) || null; } catch { return null; }
}

/** Bind (or clear) the active user. Switching accounts drops the old workspace id. */
export function bindSessionUser(email) {
  const next = (email || "").trim().toLowerCase() || null;
  try {
    const prev = (localStorage.getItem(USER_KEY) || "").toLowerCase() || null;
    if (prev && next && prev !== next) {
      localStorage.removeItem(WS_KEY);
    }
    if (next) localStorage.setItem(USER_KEY, next);
    else {
      localStorage.removeItem(USER_KEY);
      localStorage.removeItem(WS_KEY);
    }
  } catch { /* private mode */ }
}

export function getWorkspaceId() {
  try { return localStorage.getItem(WS_KEY) || null; } catch { return null; }
}

export function setWorkspaceId(id) {
  try { if (id) localStorage.setItem(WS_KEY, id); else localStorage.removeItem(WS_KEY); } catch {}
}

/** Hard navigate so a fresh client always reloads the token from localStorage. */
export function goAfterAuth(path) {
  window.location.assign(safeNext(path, "/app"));
}

/** @returns {Promise<{client: any, me: any, login: Function}>} */
export async function requireAuth(redirectTo) {
  const link = await connect();
  if (link.mode !== "live" || !link.client) {
    const next = safeNext(
      redirectTo
        ?? (location.pathname + location.search + location.hash),
      "/app",
    );
    location.href = `/login?next=${encodeURIComponent(next)}`;
    throw new Error("redirecting to sign in");
  }
  const me = await link.client.auth.me();
  bindSessionUser(me?.email);
  return { client: link.client, me, login: link.login };
}

export async function signOut(client) {
  try { await client.auth.logout(); } catch {}
  bindSessionUser(null);
  location.href = "/";
}

export async function ensureWorkspace(client) {
  const me = await client.auth.me().catch(() => null);
  if (me?.email) bindSessionUser(me.email);

  let id = getWorkspaceId();
  if (id) {
    try {
      const got = await invoke(client, "workspace", { action: "get", workspace_id: id });
      if (got?.workspace) return got.workspace;
    } catch {
      // Stale id from another account / deleted workspace — drop it.
      setWorkspaceId(null);
    }
  }

  const ensured = await invoke(client, "workspace", { action: "ensure" });
  if (ensured?.workspace) {
    setWorkspaceId(ensured.workspace.id);
    return ensured.workspace;
  }

  // No membership yet — create one in onboarding.
  location.href = "/onboarding";
  throw new Error("redirecting to onboarding");
}

/**
 * The landing no longer calls this, and it no longer calls connect().
 *
 * Until 2026-09-17 it ran on every load of / and awaited connect(), which
 * fetched the abandoned plane's SDK from esm.sh for every visitor in order to
 * upgrade the CTA to "Open agent" for anyone still signed into Base44. That
 * path is dead for every visitor (docs/open/landing-still-loads-the-abandoned-sdk.md),
 * so the CTA stands as authored: Sign in -> /login. Kept as an export so an old
 * import fails loudly at the call site's expectations, not at module load.
 *
 * @returns {Promise<{changed: false, why: string}>}
 */
export async function wireLandingAuth() {
  return { changed: false, why: "the landing CTA stands as authored; the Base44 upgrade path is refused" };
}
