/**
 * The browser half of GitHub sign-in for the repository picker (PLAN-TO-100
 * A3). The plane half — state bound to their session, code exchanged
 * server-side, token revoked and stored nowhere — is
 * `supabase/functions/_shared/github-oauth-edge.ts`.
 *
 * What the browser keeps, and only for the length of one round trip to
 * GitHub, in sessionStorage (this tab only):
 *
 *   PENDING_KEY  { state, workspace_id, return_to } — written right before the
 *                redirect to GitHub. On return, /github/callback refuses to
 *                post anything unless the `state` GitHub sent back equals this
 *                one. That is a second check, not the first: the plane
 *                refuses any state it did not mint for this owner.
 *   LISTED_KEY   { repos, truncated, unreadable, order_moved, listed_at } — the names the
 *                callback listed, handed to the picker and cleared once read.
 *
 * No GitHub token is ever in the browser: the plane never sends one.
 */

export const GITHUB_OAUTH_PENDING_KEY = "st_github_oauth_pending";
export const GITHUB_OAUTH_LISTED_KEY = "st_github_oauth_listed";

/** A listed set older than this is stale — list again rather than trust it. */
const LISTED_MAX_AGE_MS = 30 * 60 * 1000;

/** Said before the user presses the button, because `repo` is wider than listing needs. */
export const GITHUB_SCOPE_SENTENCE =
  "GitHub asks for the “repo” permission: GitHub offers no read-only way to see private "
  + "repositories. sessiontwin uses it once, to list names, then revokes it at GitHub — the "
  + "sign-in is not saved.";

export const GITHUB_NOT_CONFIGURED_SENTENCE =
  "GitHub sign-in is not configured on this plane yet. Type owner/name, or list with a pasted token.";

function storage(s) {
  if (s) return s;
  try { return typeof sessionStorage !== "undefined" ? sessionStorage : null; } catch { return null; }
}

function readJson(key, s) {
  const st = storage(s);
  if (!st) return null;
  try {
    const raw = st.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(key, value, s) {
  const st = storage(s);
  if (!st) return false;
  try { st.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

function remove(key, s) {
  const st = storage(s);
  if (!st) return;
  try { st.removeItem(key); } catch { /* private mode */ }
}

/** Only same-app paths come back from sessionStorage — never a full URL. */
export function safeReturnPath(raw) {
  const p = String(raw ?? "");
  return /^\/[A-Za-z0-9/_?=&.#-]*$/.test(p) && !p.startsWith("//") ? p : "/onboarding/setup";
}

export function savePendingGithubOAuth({ state, workspaceId, returnTo }, s) {
  return writeJson(GITHUB_OAUTH_PENDING_KEY, {
    state: String(state || ""),
    workspace_id: String(workspaceId || ""),
    return_to: safeReturnPath(returnTo),
  }, s);
}

/** Read AND clear: a pending sign-in is finished (or abandoned) once. */
export function takePendingGithubOAuth(s) {
  const v = readJson(GITHUB_OAUTH_PENDING_KEY, s);
  remove(GITHUB_OAUTH_PENDING_KEY, s);
  if (!v || typeof v.state !== "string" || !v.state) return null;
  return { state: v.state, workspaceId: String(v.workspace_id || ""), returnTo: safeReturnPath(v.return_to) };
}

/**
 * GitHub's `?error=` on /github/callback, in our words (audit F228). The
 * parameter only SELECTS a sentence — it is never rendered, because anyone can
 * put any words in it and the page shows them under a sessiontwin heading.
 */
export function githubAuthorizeError(code) {
  if (code === "access_denied") {
    return {
      title: "GitHub authorization cancelled",
      sentence: "You cancelled at GitHub. Nothing was listed — you can try again from Settings → Connections or setup.",
    };
  }
  return {
    title: "GitHub sign-in not finished",
    sentence: "GitHub did not finish the sign-in. Nothing was listed — try again from Settings → Connections or setup.",
  };
}

/**
 * The browser-side state check. `null` when the URL's state is the one this
 * tab sent to GitHub; otherwise the sentence to show — and nothing is posted.
 */
export function callbackStateRefusal(pending, urlState) {
  if (!pending) {
    return "This tab did not start a GitHub sign-in (or it was already finished). Nothing was listed — press Connect GitHub again.";
  }
  if (!urlState || urlState !== pending.state) {
    return "GitHub came back with a sign-in this tab did not start. Nothing was listed — press Connect GitHub again.";
  }
  return null;
}

export function saveListedRepos(res, s, nowMs = Date.now()) {
  if (!Array.isArray(res?.repos)) return false;
  return writeJson(GITHUB_OAUTH_LISTED_KEY, {
    repos: res.repos,
    truncated: Boolean(res.truncated),
    unreadable: Number(res.unreadable) || 0,
    order_moved: Boolean(res.order_moved),
    listed_at: nowMs,
  }, s);
}

/** Read without clearing (safe inside a React state initializer). */
export function peekListedRepos(s, nowMs = Date.now()) {
  const v = readJson(GITHUB_OAUTH_LISTED_KEY, s);
  if (!v || !Array.isArray(v.repos)) return null;
  if (!Number.isFinite(v.listed_at) || nowMs - v.listed_at > LISTED_MAX_AGE_MS) return null;
  return {
    repos: v.repos.filter((r) => r && typeof r.full_name === "string"),
    truncated: Boolean(v.truncated),
    unreadable: Number(v.unreadable) || 0,
    order_moved: Boolean(v.order_moved),
  };
}

export function clearListedRepos(s) {
  remove(GITHUB_OAUTH_LISTED_KEY, s);
}

/**
 * What a sign-in listed, said whole: the count, the cut when the plane stopped
 * at its limit, and the rows it could not read. A cut list shown bare reads as
 * every repository the user has.
 */
export function listedReposSentence(listed) {
  if (!listed || !Array.isArray(listed.repos)) return "";
  const n = listed.repos.length;
  const unreadable = Number(listed.unreadable) || 0;
  return `${n} ${n === 1 ? "repository" : "repositories"} listed`
    + (listed.truncated ? ` — the ${n} most recently pushed; there may be more` : "")
    + "."
    + (unreadable
      ? ` ${unreadable} more ${unreadable === 1 ? "row" : "rows"} had no readable owner/name and ${unreadable === 1 ? "is" : "are"} not shown.`
      : "");
}

/**
 * What the picker offers, from `github_oauth_status`'s answer:
 *   null (not asked yet)       → checking
 *   configured: true           → the Connect GitHub button
 *   configured: false          → the sentence, and NO button
 *   anything else (a refusal)  → unknown, and no button — a button whose
 *                                availability nobody measured is not offered
 */
export function githubSignInOffer(status) {
  if (status == null) return { kind: "checking", sentence: "Checking whether GitHub sign-in is available…" };
  if (status.configured === true && !status.error) {
    return { kind: "button", label: "Connect GitHub", sentence: GITHUB_SCOPE_SENTENCE };
  }
  if (status.configured === false || status.reason === "github_oauth_not_configured") {
    return { kind: "not_configured", sentence: GITHUB_NOT_CONFIGURED_SENTENCE };
  }
  return {
    kind: "unknown",
    sentence: "Whether GitHub sign-in is available could not be checked just now. Type owner/name, or list with a pasted token.",
  };
}

/** Registered rows first as the plane lists them, then GitHub's, one row per name. */
export function mergeRepoLists(registered, listed) {
  const out = [];
  const seen = new Set();
  for (const r of [...(registered || []), ...(listed || [])]) {
    const name = typeof r?.full_name === "string" ? r.full_name : "";
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}
