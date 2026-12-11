/**
 * Auth + workspace session for the React SPA (bundled SDK via ./connect.js).
 */
import { connect } from "./connect.js";
import { devBypassEnabled } from "./dev-bypass.js";
import { DEV_EMAIL, DEV_WS_ID } from "./dev-identity.js";
import { invoke } from "./api.js";
import { safeNext } from "./safe-url.js";
import { FOUNDER_HOME, companyIsStaffed, founderAuthNext, resolveFounderHome } from "./founder-home.js";
import { isConnectionSetupIncomplete } from "./connection-checklist-logic.js";
import { localLiveAllowed } from "./local-live.js";
import { termsAtEntry } from "./terms-at-entry.js";

const WS_KEY = "stwin_workspace_id";
const USER_KEY = "stwin_session_email";
/* Who bindSessionUser last bound — written by nothing else. The Supabase
 * client stores the signed-in email under USER_KEY itself in me(), before any
 * caller binds, so comparing against USER_KEY saw the new user as the old one
 * and kept the old workspace id. */
const BOUND_KEY = "stwin_bound_user";

export function getSessionEmail() {
  try { return localStorage.getItem(USER_KEY) || null; } catch { return null; }
}

/** Bind (or clear) the active user. Switching accounts drops the old workspace id. */
export function bindSessionUser(email) {
  const next = (email || "").trim().toLowerCase() || null;
  try {
    const prev = (localStorage.getItem(BOUND_KEY) || "").toLowerCase() || null;
    if (prev && next && prev !== next) {
      localStorage.removeItem(WS_KEY);
    }
    if (next) {
      localStorage.setItem(USER_KEY, next);
      localStorage.setItem(BOUND_KEY, next);
    } else {
      localStorage.removeItem(USER_KEY);
      localStorage.removeItem(BOUND_KEY);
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

/** The door a signed-in founder is sent to when nobody named a page: Login's
 * default `next`. It is a router as well as a page — it shows the company form
 * only to a founder with no company, and sends everyone else on. */
export const FOUNDER_DOOR = "/onboarding";

/**
 * WHERE A SIGNED-IN FOUNDER LANDS — asked once, by whoever navigates first.
 *
 * This decision used to live only in /onboarding's boot effect, so a signed-in
 * /login hard-navigated to /onboarding, which rendered its busy shell and then
 * navigated AGAIN (to /onboarding/setup or /os). Two navigators in sequence,
 * with a rendered page between them at a URL that was about to change: what
 * /login "took them to" depended on when you looked (the 2026-11-13 QA audit's
 * "/login redirect race (/onboarding vs /onboarding/setup)"; measured 11 of 12
 * visits read /onboarding at the style oracle's capture point, 1 of 12
 * /onboarding/setup). Login and Onboarding now ask this same function, so the
 * door goes straight to where the user lands
 * (test/a-signed-in-door-sends-them-in-one-step.test.js).
 *
 * Returns FOUNDER_DOOR for a founder with no company (the form is where the user
 * lands), else resolveFounderHome's answer. Throws when the plane fails the
 * company or health read — the caller decides what to say; nothing is guessed.
 */
export async function founderLanding(client, invokeFn = invoke) {
  const list = await invokeFn(client, "workspace", { action: "list" });
  if (!list?.workspaces?.length) return FOUNDER_DOOR;
  const saved = getWorkspaceId();
  const wsId = saved && list.workspaces.some((w) => w.id === saved) ? saved : list.workspaces[0].id;
  const health = await invokeFn(client, "workspace", {
    action: "connection_health",
    workspace_id: wsId,
  });
  setWorkspaceId(wsId);
  if (isConnectionSetupIncomplete(health)) return resolveFounderHome({ setupIncomplete: true });
  const osRes = await invokeFn(client, "workspace", {
    action: "os",
    workspace_id: wsId,
    window_hours: 24,
  }).catch(() => null);
  const agents = osRes?.agents || osRes?.team?.agents || [];
  return resolveFounderHome({ setupIncomplete: false, staffed: companyIsStaffed(agents) });
}

/**
 * Hard navigate so a fresh client always reloads the token from localStorage.
 *
 * A named page (`next` from the URL) is opened synchronously, exactly as named.
 * The default door is resolved first (founderLanding) so the user is sent ONCE, to
 * where the user lands. If that cannot be resolved here — no live session visible
 * to a fresh client yet, or the plane failed a read — the user is sent to the door
 * itself, which asks again and says what failed with a Retry: the old route,
 * never a guessed destination.
 */
export function goAfterAuth(path) {
  const dest = founderAuthNext(path, safeNext);
  if (dest !== FOUNDER_DOOR) {
    window.location.assign(dest);
    return Promise.resolve(dest);
  }
  return (async () => {
    let landing = FOUNDER_DOOR;
    try {
      const link = await connect();
      if (link.mode === "live" && link.client) landing = await founderLanding(link.client);
    } catch (e) {
      console.warn(`Where the user lands was not resolved at the door; ${FOUNDER_DOOR} will ask again: ${e?.message || e}`);
      landing = FOUNDER_DOOR;
    }
    window.location.assign(landing);
    return landing;
  })();
}

/** What a page shows when requireAuth could not learn whether the user is signed in. */
export const BACKEND_DID_NOT_ANSWER = "The sign-in service did not answer, so whether you are still signed in is not known. "
  + "Nothing was signed out here; reload this page in a moment.";

/** @returns {Promise<{client: any, me: any, login: Function}>} */
export async function requireAuth(redirectTo) {
  if (devBypassEnabled()) {
    const client = (await connect()).client;
    bindSessionUser(DEV_EMAIL);
    if (!getWorkspaceId()) setWorkspaceId(DEV_WS_ID);
    return {
      client,
      me: { email: DEV_EMAIL, id: "dev-user", full_name: "Local preview" },
      login: () => {},
    };
  }

  // Localhost founder live: ASK `connect()` FIRST, bounce to inject only when
  // it has no live answer. The pre-emptive bounce that used to sit here sent
  // every bearer-less localhost load to `/__local_live` before `connect()` was
  // ever consulted — so the injected service bearer stomped a genuine founder
  // login every time, and every owner action answered "service token cannot
  // hire_agent". Measured 2026-08-16 across three separate login attempts.
  // `connect()` already prefers a real Supabase Auth session and still falls
  // back to the bearer, so the inject remains the localhost default for a
  // machine with no session — a fallback again, not a veto.

  const link = await connect();
  /* A browser whose sign-in backend did not answer is not a signed-out
   * browser (QA-30 item 5): sending it to /login made an outage look like a
   * sign-out. Nothing is cleared and nobody is redirected; the page shows
   * this sentence, and a reload asks again. */
  if (link.unreachable) {
    throw Object.assign(new Error(BACKEND_DID_NOT_ANSWER), { offline: true, outcome_unknown: true });
  }
  const next = safeNext(
    redirectTo
      ?? (location.pathname + location.search + location.hash),
    FOUNDER_HOME,
  );
  if (link.mode !== "live" || !link.client) {
    // A dev server that OPTED INTO the service-bearer injection re-injects
    // instead of asking for a login. Every other server — the self-host
    // office above all, which used to land here on every Sign out (E1,
    // 2026-10-29) — sends a signed-out browser to /login, as hosted does.
    if (
      localLiveAllowed()
      && (location.hostname === "localhost" || location.hostname === "127.0.0.1")
    ) {
      location.href = `/__local_live?next=${encodeURIComponent(next)}`;
      throw new Error("redirecting to local live inject");
    }
    location.href = `/login?next=${encodeURIComponent(next)}`;
    throw new Error("redirecting to sign in");
  }
  const me = await link.client.auth.me();
  bindSessionUser(me?.email);
  /* An EXISTING session is asked about the Terms here too, not only at /login
   * (legal audit L-03): a browser already signed in that goes straight to /os
   * never passed termsGate. "Not yet" → /login, whose boot runs termsSettled
   * and shows the Terms panel, then sends them on to `next`. The plane unable
   * to answer → through, unrecorded, said in the console — the same named
   * fail-open as /login (src/lib/terms-at-entry.js). */
  const terms = await termsAtEntry({ client: link.client, invoke });
  if (terms.ask) {
    location.href = `/login?next=${encodeURIComponent(next)}`;
    throw new Error("redirecting to sign in");
  }
  if (terms.why) console.warn(`Terms acceptance not checked at entry: ${terms.why}`);
  return { client: link.client, me, login: link.login };
}

export async function signOut(client) {
  if (import.meta.env?.DEV && devBypassEnabled()) {
    bindSessionUser(null);
    location.href = "/";
    return;
  }
  await client.auth.logout();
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
      setWorkspaceId(null);
    }
  }

  const ensured = await invoke(client, "workspace", { action: "ensure" });
  if (ensured?.workspace) {
    setWorkspaceId(ensured.workspace.id);
    return ensured.workspace;
  }

  location.href = "/onboarding";
  throw new Error("redirecting to onboarding");
}

/** Update landing CTAs when already signed in. */
export async function wireLandingAuth() {
  const cta = document.getElementById("header-cta");
  const heroCta = document.getElementById("hero-cta-primary");
  if (!cta && !heroCta) return;
  const link = await connect();
  if (link.mode === "live") {
    if (cta) { cta.textContent = "Open Company OS"; cta.href = FOUNDER_HOME; }
    if (heroCta) { heroCta.textContent = "Open Company OS"; heroCta.href = FOUNDER_HOME; }
  }
}
