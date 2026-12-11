/**
 * Supabase Auth + Edge Functions client (Base44-shaped duck type for React OS).
 */
import { createClient } from "@supabase/supabase-js";
import { linkSessionFromServer } from "./link-check-client.js";

const EMAIL_KEY = "stwin_session_email";
const WS_KEY = "stwin_workspace_id";

/**
 * Wall-clock ceiling on any Edge call from the browser.
 *
 * A bare `fetch` has no timeout. On a black-holed TCP connection — laptop
 * sleep/wake, a VPN flap, a captive portal that swallows the SYN — the promise
 * never settles, so `OS.runtime.jsx`'s `load()` never reaches its `finally`,
 * `loading` stays true, and /os renders `<OSSkeleton />` for as long as the tab
 * is open, with no error and no way for the founder to learn why. The same
 * failure had already been paid for once on the bootstrap path (see the comment
 * on `setLoading(false)` in OS.runtime.jsx).
 *
 * 60s, not the 15s poll cadence: this is a ceiling on a HUNG socket, not a
 * latency budget. Every interactive Edge call in this product answers well
 * inside it, so a request that reaches this line has stopped, not slowed. An
 * abort surfaces as an ordinary thrown Error, which the callers already render.
 */
export const EDGE_TIMEOUT_MS = 60_000;
/**
 * The login door asks "is sign-up open?" before the user types. A founder who is
 * shown an empty form for a minute while that call hangs has been told
 * nothing; the door must say "the backend did not answer" within 5s
 * (the 2026-09-17 audit §2.1, §2.8). Measured on a cold dev load, the page
 * itself takes ~1.1s before the call starts, so 3s leaves room; the hosted
 * edge answers this action in well under one.
 */
export const SIGNUP_STATUS_TIMEOUT_MS = 3_000;

/**
 * Ceiling on every `sb.auth.*` call — `getUser`, `getSession`'s own silent
 * refresh, `signInWithPassword`, `signUp`, `verifyOtp`, `resend`,
 * `signInWithOAuth`, `signInWithOtp`, `signOut`.
 *
 * `grep -n "AbortSignal\|timeout\|AbortController" src/lib/os-api.js` finds
 * nothing, and that grep is not wrong — `os-api.js` never calls `fetch`
 * itself, it calls `invoke()`, which calls `client.functions.invoke`, and
 * both real clients this file builds route that specific call through
 * `fetchJsonWithTimeout` above. What it does NOT cover is the nine call sites
 * above: none of them are `client.functions.invoke`, all nine are
 * `@supabase/auth-js`'s OWN request path (`GoTrueClient` → `_request` →
 * `_handleRequest`, in `node_modules/@supabase/auth-js/dist/module/lib/fetch.js`),
 * which that library builds with a bare, uncontrolled `fetch` and no
 * `AbortController`, `AbortSignal`, or timeout option anywhere in its source
 * — confirmed by reading it, not assumed. So a founder whose `client.auth.me()`
 * (session.js `requireAuth`/`ensureWorkspace`; connect.js, three call sites)
 * lands on a black-holed connection sees the ORIGINAL defect this file's
 * header describes, one layer below where it was first found and fixed: no
 * error, no retry, `loading` never leaves `true`, on a call that runs before
 * a single Edge Function is ever reached.
 *
 * THE FIX IS ONE SEAM, NOT NINE CALL SITES. `createClient(url, key,
 * {global: {fetch}})` is threaded by `@supabase/supabase-js` into
 * `_initSupabaseAuthClient` (`SupabaseClient.js`) and from there into every
 * `GoTrueClient` request — confirmed by reading `SupabaseClient.js`'s
 * constructor, not assumed. `supabaseAuthFetch` below is what
 * `createSupabaseAuthOsClient` hands `createClient` for exactly that reason:
 * one wrapped `fetch`, nine call sites covered, without editing a library this
 * project does not own.
 *
 * THE NUMBER: identical to `EDGE_TIMEOUT_MS`, not a fresh guess. An auth call
 * is the same class of thing as an Edge Function call — one interactive round
 * trip a founder is waiting on, not a poll — so the same "a request that
 * reaches this line has stopped, not slowed" reasoning applies unchanged.
 * Kept as its own named constant rather than a second use of
 * `EDGE_TIMEOUT_MS`'s name so that if a specific door (say, an OAuth
 * redirect provider that is measured to need longer) is later found to need
 * more, it gets its own constant instead of the ceiling being raised for
 * every other door that already lives inside 60s — the exact failure mode a
 * global timeout invites, named so nobody "fixes" a slow door by widening
 * this one. Chosen by this lane, 2026-09-18, on the reasoning above; not
 * measured against a live edge the way `SIGNUP_STATUS_TIMEOUT_MS` was.
 */
export const SUPABASE_AUTH_TIMEOUT_MS = EDGE_TIMEOUT_MS;

/** GoTrue's `/auth/v1/settings` body says this provider is on — `true`, and
 * nothing else, is yes (E4). A missing `external`, a string "true", an error
 * body: no. */
export function providerEnabledIn(settings, provider) {
  return Boolean(settings && typeof settings === "object"
    && settings.external && typeof settings.external === "object"
    && settings.external[provider] === true);
}

/**
 * `fetch` with a bounded life, THROUGH THE BODY. Never returns a pending
 * promise forever, and never reports a timeout as anything other than a
 * failure — a call we stopped waiting for is Unknown, not an empty answer
 * (§38).
 *
 * The ceiling covers BOTH TCP phases, and it has to. `fetch` resolves the
 * moment response HEADERS arrive; the body is a second, separately stallable
 * read. A helper that returned the Response here and cleared its timer would
 * hand every caller a live `await res.json()` with no controller behind it —
 * measured against a server that writes headers and one byte and never ends,
 * headers came back in 10ms and `res.json()` was still pending 3s later with
 * `timeoutMs = 250`. That is the original skeleton-forever defect one TCP
 * phase later, so the helper owns the parse: the timer is cleared only once
 * the body has settled, and the caller is handed a plain object, never a
 * half-read Response it could unwittingly wait on.
 *
 * The abort is detected by our own `timedOut` flag rather than the error's
 * name. An aborted body read rejects as `AbortError` in Node/undici and in
 * Chrome, but the shape is engine-specific (Safari has thrown a bare
 * `TypeError` for the same event); the flag is the fact we set ourselves.
 *
 * A body that arrives complete but unparseable is a different thing from a
 * body that never arrived: the server DID answer, so that stays `{}` and the
 * caller's status check decides, exactly as before. Only a stopped read
 * becomes the §38 "nothing here is known" error.
 *
 * Returns `{ ok, status, statusText, headers, json }` — `json` already
 * parsed. `headers` is the Response's own `Headers` (an empty `Headers` when a
 * test double answers without one), because `@supabase/auth-js`'s
 * `handleError` reads `response.headers.get("x-supabase-api-version")` on
 * EVERY non-2xx answer; without it each Auth refusal (wrong password, unknown
 * magic-link address, dead session, sign-out) threw a TypeError instead of
 * resolving `{ error }` (test/supabase-auth-refusals-reach-the-door-as-auth-errors.test.js).
 */
async function fetchJsonWithTimeout(url, init, { label = "request", timeoutMs = EDGE_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    let json = {};
    try {
      json = await res.json();
    } catch (err) {
      // A stopped read is Unknown and must reach the caller as such; a
      // complete-but-unparseable body is an answer, and stays empty.
      if (timedOut || err?.name === "AbortError") throw err;
      json = {};
    }
    return {
      ok: res.ok,
      status: res.status,
      statusText: typeof res.statusText === "string" ? res.statusText : "",
      headers: res.headers ?? new Headers(),
      json,
    };
  } catch (err) {
    if (timedOut || err?.name === "AbortError") {
      // `outcome_unknown` is the same fact as the sentence, for a caller that
      // must act on it: a write we stopped waiting for may have landed.
      throw Object.assign(new Error(
        `${label} did not answer within ${Math.round(timeoutMs / 1000)}s — the request was stopped, `
        + "so nothing here is known to have succeeded or failed.",
      ), { outcome_unknown: true });
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A `fetch` implementation `createClient({global: {fetch}})` can be built
 * with, so every `sb.auth.*` call inherits `fetchJsonWithTimeout`'s ceiling
 * instead of `@supabase/auth-js`'s own unbounded one — see
 * `SUPABASE_AUTH_TIMEOUT_MS`'s comment above for why this seam exists and
 * why the number is what it is.
 *
 * DELIBERATELY THIN: this does not reimplement a bounded fetch. It calls
 * `fetchJsonWithTimeout` — the one function in this file that already owns
 * both TCP phases, the named "did not answer" error, and the "an unparseable
 * body is an answer, not a timeout" distinction — and repackages its
 * already-fully-read body into the shape `@supabase/auth-js` actually
 * reads from a response: `looksLikeFetchResponse` (its `lib/helpers.js`)
 * checks `status`, `ok` and a `json` *function*, and `handleError` (its
 * `lib/fetch.js`) also reads `headers.get(...)` and `statusText` on every
 * non-2xx answer — so those are carried through too, or every refusal
 * becomes a TypeError at the door. Because `fetchJsonWithTimeout` has already read the body to
 * completion before this returns, there is no lazy `.json()` call left for a
 * stalled body to hang on — the two-phase problem is closed by construction,
 * not by a second copy of the guard against it.
 *
 * @param {number} timeoutMs
 * @returns {typeof fetch}
 */
export function supabaseAuthFetch(timeoutMs = SUPABASE_AUTH_TIMEOUT_MS) {
  return async function timedAuthFetch(input, init) {
    const { ok, status, statusText, headers, json } = await fetchJsonWithTimeout(input, init, {
      label: "Supabase Auth",
      timeoutMs,
    });
    return {
      ok,
      status,
      statusText,
      headers,
      json: async () => json,
      text: async () => JSON.stringify(json),
    };
  };
}

function readLs(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLs(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(value));
  } catch { /* private */ }
}

export function supabaseProjectConfigured() {
  const url = String(import.meta.env?.VITE_SUPABASE_URL || "").trim();
  const anon = String(import.meta.env?.VITE_SUPABASE_ANON_KEY || "").trim();
  return Boolean(url && anon);
}

/**
 * Absolute base for Edge Function calls.
 *
 * `VITE_SUPABASE_FUNCTIONS_URL` is `/functions/v1` in this repo, which is
 * correct for `npm run dev`: vite.config.js proxies that path to the Supabase
 * project, so the browser stays same-origin and no CORS deploy is needed.
 *
 * In a BUILD there is no proxy. A relative base resolves against whatever host
 * serves the SPA — on 2026-08-16 that was Cloudflare Pages, which answered
 * `POST https://sessiontwin.ai/functions/v1/workspace` with 405 and broke every
 * API call in production while the deploy itself reported success.
 *
 * So a relative override is honoured only in dev. In a build it is ignored in
 * favour of the absolute project URL — the value that is actually reachable.
 */
export function supabaseFunctionsBase() {
  const explicit = String(import.meta.env?.VITE_SUPABASE_FUNCTIONS_URL || "").trim();
  const isAbsolute = /^https?:\/\//i.test(explicit);
  if (explicit && (isAbsolute || import.meta.env?.DEV)) {
    return explicit.replace(/\/$/, "");
  }
  const url = String(import.meta.env?.VITE_SUPABASE_URL || "").replace(/\/$/, "");
  return url ? `${url}/functions/v1` : "";
}

/** Legacy paste-bearer path (CLI/service token in localStorage). */
export function supabaseOsConfigured() {
  if (typeof window === "undefined") return false;
  if (supabaseProjectConfigured()) return false; // Auth path owns connect when project env is set
  const base = supabaseFunctionsBase() || readLs("stwin_supabase_api_base") || "";
  const token = readLs("stwin_supabase_bearer") || "";
  return Boolean(String(base).trim() && String(token).trim());
}

export function setSupabaseOsCredentials({ apiBase, bearer, email, workspaceId } = {}) {
  if (apiBase != null) writeLs("stwin_supabase_api_base", String(apiBase).replace(/\/$/, ""));
  if (bearer != null) writeLs("stwin_supabase_bearer", String(bearer).trim());
  if (email != null) writeLs(EMAIL_KEY, String(email).trim().toLowerCase());
  if (workspaceId != null) writeLs(WS_KEY, String(workspaceId));
}

export function clearSupabaseOsCredentials() {
  writeLs("stwin_supabase_bearer", null);
  writeLs("stwin_supabase_api_base", null);
}

/**
 * The one call that must NOT carry a stored workspace id.
 *
 * `workspace` + `action: "list"` is the DISCOVERY call: it asks the token which
 * workspaces it has. Injecting the stored id into it lets a STALE id poison the
 * exact request that would have replaced it. `OS.runtime.jsx`'s bootstrap
 * already heals a bad saved id —
 *
 *     const id = saved && list.some((w) => w.id === saved) ? saved : list[0].id;
 *
 * — but that line is unreachable when `list` itself is refused, so /os renders
 * "Could not open. workspace_id does not match token" with a Retry that repeats
 * the identical loop for ever. Measured 2026-09-06 against the live handler
 * with a real founder token:
 *
 *     {action:"list"}                            -> 200  workspaces:[SessionTwin]
 *     {action:"list", workspace_id:"ws-brightwell"} -> 403  workspace_id does not match token
 *
 * `ws-brightwell` is a dev fixture from `dev-state.js`; one visit to the local
 * preview leaves it in localStorage and every later real session is locked out.
 *
 * Scoped to `list` deliberately: every other action IS workspace-scoped, and
 * dropping the id from those would send a request the server must refuse.
 */
function carriesWorkspaceScope(name, body) {
  return !(name === "workspace" && body?.action === "list");
}

/**
 * A reply body is not a selection.
 *
 * `invoke` used to store `json.workspace.id` after EVERY successful call. The
 * plane's `workspace` `get` answers `list[0]` for a signed-in user, not the
 * workspace the request named (BACKLOG #91), so opening anything in company B
 * rewrote their stored selection to company A, and Settings / ApproveMac then
 * acted on A — a Mac could be linked to the wrong company.
 *
 * The stored id is written from a reply only when
 *   - the call created a company (`create`): its new id is the selection, and
 *     there is no requested id to compare it with;
 *   - the call was `ensure` and nothing was selected (no id was sent);
 *   - the reply names exactly the workspace the request named.
 * A page that switches companies calls `setWorkspaceId` itself.
 * Held by test/a-reply-may-not-switch-the-selected-company.test.js.
 */
function replyIsTheSelection(name, body, json) {
  const replied = json?.workspace?.id;
  if (!replied) return false;
  const asked = body?.workspace_id;
  if (name === "workspace" && body?.action === "create") return true;
  if (asked) return String(replied) === String(asked);
  return name === "workspace" && body?.action === "ensure";
}

export function createSupabaseOsClient(opts = {}) {
  const apiBase = String(
    opts.apiBase || supabaseFunctionsBase() || readLs("stwin_supabase_api_base") || "",
  ).replace(/\/$/, "");
  const bearer = String(opts.bearer || readLs("stwin_supabase_bearer") || "").trim();
  const email = String(opts.email || readLs(EMAIL_KEY) || "founder@supabase.local").trim();
  const workspaceId = String(opts.workspaceId || readLs(WS_KEY) || "").trim() || null;
  const anon = String(opts.anonKey || import.meta.env?.VITE_SUPABASE_ANON_KEY || "").trim();

  if (!apiBase || !bearer) {
    throw new Error("Supabase OS client needs apiBase + bearer");
  }

  return {
    platform: "supabase",
    workspaceId,
    auth: {
      async isAuthenticated() {
        return Boolean(bearer);
      },
      async me() {
        return { email, id: `supabase:${email}`, full_name: email.split("@")[0] };
      },
      async logout() {
        clearSupabaseOsCredentials();
      },
    },
    functions: {
      async invoke(name, data = {}) {
        const body = { ...(data || {}) };
        if (!body.workspace_id && workspaceId && carriesWorkspaceScope(name, body)) {
          body.workspace_id = workspaceId;
        }
        const { ok, status, json } = await fetchJsonWithTimeout(`${apiBase}/${name}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${bearer}`,
            "Content-Type": "application/json",
            ...(anon ? { apikey: anon } : {}),
          },
          body: JSON.stringify(body),
        }, { label: `Supabase ${name}` });
        if (!ok) {
          const err = new Error(json?.error || `Supabase ${name} failed (${status})`);
          err.response = { data: json, status };
          throw err;
        }
        return { data: json };
      },
    },
  };
}

/**
 * Fire-and-forget cache warm, without becoming an unhandled rejection.
 *
 * `createSupabaseAuthOsClient` used to write this inline as
 * `currentEmail().then((e) => { if (e) writeLs(...) })` with no `.catch`. A
 * rejected `getEmail()` — the transport-level case `GoTrueClient._getUser`
 * rethrows for anything that is not itself an AuthError, e.g. a plain network
 * failure while a session's access_token is being checked against `/user` —
 * had nothing to land on: not awaited by any caller, not caught here, it
 * became an unhandled promise rejection the moment the microtask queue ran.
 * This is a cache warm, not a read the rest of the client depends on — a
 * failure here must cost nothing louder than a cold cache, which is exactly
 * what `auth.me()` already treats as normal (see its own `if (error ...)`
 * branch). Exported so the failure path is exercised directly rather than
 * inferred from source text.
 *
 * @param {() => Promise<string|null>} getEmail
 * @param {(email: string) => void} onEmail
 * @returns {Promise<void>}
 */
export function warmEmailCache(getEmail, onEmail) {
  return Promise.resolve()
    .then(() => getEmail())
    .then((email) => {
      if (email) onEmail(email);
    })
    .catch(() => {
      /* Best-effort only. A cold cache is honest; a crashed tab is not. */
    });
}

/**
 * Full browser Auth client — magic link / password / Google via Supabase Auth,
 * Edge calls with the session access_token.
 */
/**
 * THE INVITE EMAIL SIGNED NOBODY IN.
 *
 * An owner's invite is sent server-side with `auth.admin.inviteUserByEmail`,
 * so GoTrue's /verify redirect carries the session in the URL HASH
 * (`#access_token=…&refresh_token=…&type=invite`) — the implicit shape. This
 * client is `flowType: "pkce"`, and auth-js (2.116.0, GoTrueClient
 * `_getSessionFromURL`) refuses an implicit callback on a PKCE client with
 * "Not a valid PKCE flow url." A stranger clicking their invite landed on /login
 * signed out, with nothing saying why. Measured in the installed library
 * 2026-09-23; the live email itself was not sent.
 *
 * So the hash is read here and handed to `setSession`, which checks the token
 * with the server. Only the link types GoTrue sends by email are accepted, and
 * only when BOTH tokens are present — anything else is left alone.
 *
 * @param {string} hash  location.hash, with or without the leading "#"
 * @returns {{access_token: string, refresh_token: string, type: string} | null}
 */
export const IMPLICIT_LINK_TYPES = Object.freeze(["invite", "magiclink", "signup"]);
export function sessionFromImplicitHash(hash) {
  const raw = String(hash || "").replace(/^#/, "");
  if (!raw) return null;
  const p = new URLSearchParams(raw);
  const access_token = p.get("access_token") || "";
  const refresh_token = p.get("refresh_token") || "";
  const type = p.get("type") || "";
  if (!access_token || !refresh_token || !IMPLICIT_LINK_TYPES.includes(type)) return null;
  return { access_token, refresh_token, type };
}

/**
 * GOTRUE'S ERROR REDIRECT, READ (audit F216). An expired or used link comes
 * back as `error` / `error_code` / `error_description` — in the hash for the
 * implicit shape, in the query for PKCE — and nothing read it: the user got a
 * plain sign-in form with no sentence saying the link failed.
 *
 * The URL's own prose is never shown. Anyone can send them
 * /login#error_description=<anything>, so only a known code maps to a
 * sentence of ours; everything else gets one fixed sentence.
 *
 * @returns {{ code: string, message: string } | null}
 */
export function linkErrorFromUrl(hash, search) {
  for (const [raw, needsCode] of [[hash, false], [search, true]]) {
    const p = new URLSearchParams(String(raw || "").replace(/^[#?]/, ""));
    const code = p.get("error_code") || "";
    /* In the QUERY only GoTrue's own `error_code` counts: GitHub's
     * `?error=&error_description=` on /github/callback carries none, and is
     * GithubCallback's to read — not a sign-in link's failure to strip. */
    if (!code && (needsCode || !p.get("error_description"))) continue;
    return {
      code,
      message: code === "otp_expired"
        ? "That sign-in link has expired or was already used — send yourself a new one."
        : "That sign-in link did not work — send yourself a new one.",
    };
  }
  return null;
}

/**
 * WHOSE LINK IS IT (review of the first F216 patch). The account an implicit
 * link carries, read from its access token's payload WITHOUT verifying it —
 * so it only ever chooses which sentence to say, never whether the link is
 * adopted (a link over a session present is never adopted, whoever it names).
 *
 * @returns {string} the token's `sub`, or "" when it cannot be read
 */
export function accountOfAccessToken(jwt) {
  const payload = unverifiedPayloadOf(jwt);
  return typeof payload?.sub === "string" ? payload.sub : "";
}

function unverifiedPayloadOf(jwt) {
  try {
    const part = String(jwt || "").split(".")[1] || "";
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)));
  } catch {
    return null;
  }
}

/**
 * SIGN-IN CSRF (security audit 2026-11-13, SEC-14). A link in the URL hash is
 * NOT adopted on its own any more, even into an empty browser: anyone can send
 * them `/login#access_token=<their own>&refresh_token=…&type=magiclink`, and
 * adopting it silently signs them into THEIR account — where whatever the user types,
 * pairs or connects is theirs to read. The user is asked first: "Continue as <email>",
 * or "Not me", which discards it.
 *
 * THE ADDRESS ON THE BUTTON IS THE ONE THE SERVER RETURNED (round 2). The
 * first version read it from the link's own access token, unverified — and an
 * unsigned, expired token naming THEIR address beside the attacker's real
 * refresh token said "Continue as them@…" while auth-js, seeing the token
 * expired, refreshed with his refresh token and adopted HIS session. So the
 * link is first checked by the server in a throwaway, memory-only client;
 * the account that comes back is what the user is shown, and what the user confirms is
 * checked again against what is adopted. Nothing decoded from the link's own
 * token is ever displayed.
 *
 * NO NAME, NO PROMPT; A LOOK-ALIKE NAME, A WARNING (round 3). An account the
 * server returns with no address, or one unfit to display, used to get a
 * generic "Continue with the account in this link" — the user confirmed an account
 * the user was never shown. Such a link is now not offered at all (null → refused).
 * An address with any non-ASCII letter (a Cyrillic "а" looks like "a") is
 * shown with its domain in punycode, and `warning` names the address exactly
 * as the server sent it, so the difference is visible.
 *
 * @param {{ type: string } | null} implicit  the link, for its type
 * @param {{ id?: string, email?: string } | null} verifiedUser  the user the SERVER returned
 * @returns {{ type: string, email: string, userId: string, continueLabel: string, warning: string } | null}
 */
export function implicitLinkPrompt(implicit, verifiedUser) {
  if (!implicit || !IMPLICIT_LINK_TYPES.includes(implicit.type)) return null;
  const userId = typeof verifiedUser?.id === "string" ? verifiedUser.id : "";
  if (!userId) return null;
  const shown = displayableEmail(verifiedUser?.email);
  if (!shown) return null;
  return {
    type: implicit.type,
    email: shown.email,
    userId,
    continueLabel: `Continue as ${shown.email}`,
    warning: shown.nonAscii
      ? `This address is not only plain letters: the server sent "${shown.raw}". `
        + "Letters from other alphabets can look identical to the ones you expect — continue only if it is exactly your address."
      : "",
  };
}

/** An address fit to put on a button, or null — control characters, spaces,
 *  angle brackets and anything over 254 characters are never shown. A
 *  non-ASCII domain is shown in punycode (its xn-- form cannot pass for
 *  another), and `nonAscii` says whether the address had any such letter. */
function displayableEmail(raw) {
  if (typeof raw !== "string") return null;
  const e = raw.trim().toLowerCase();
  if (e.length > 254 || /[\u0000-\u001f\u007f-\u009f\s<>]/.test(e) || !/^[^@]+@[^@]+$/.test(e)) return null;
  const nonAscii = /[^\x20-\x7e]/.test(e);
  if (!nonAscii) return { email: e, raw: e, nonAscii };
  const at = e.lastIndexOf("@");
  const domain = e.slice(at + 1).split(".").map(punycodeLabel).join(".");
  if (!domain || /[^\x20-\x7e]/.test(domain)) return null;
  return { email: `${e.slice(0, at)}@${domain}`, raw: e, nonAscii };
}

/** One domain label in its ACE form (`xn--…`, RFC 3492), or the label itself
 *  when it is all ASCII. Display only — nothing is resolved or fetched. */
function punycodeLabel(label) {
  const cps = Array.from(label.normalize("NFC"), (c) => c.codePointAt(0));
  if (cps.every((c) => c < 0x80)) return label;
  const base = 36, tMin = 1, tMax = 26, skew = 38, damp = 700;
  const digit = (d) => String.fromCharCode(d < 26 ? 97 + d : 22 + d);
  const adapt = (delta, numPoints, first) => {
    delta = first ? Math.floor(delta / damp) : delta >> 1;
    delta += Math.floor(delta / numPoints);
    let k = 0;
    while (delta > ((base - tMin) * tMax) >> 1) { delta = Math.floor(delta / (base - tMin)); k += base; }
    return k + Math.floor(((base - tMin + 1) * delta) / (delta + skew));
  };
  let out = cps.filter((c) => c < 0x80).map((c) => String.fromCharCode(c)).join("");
  const basic = out.length;
  let h = basic;
  if (basic) out += "-";
  let n = 0x80, delta = 0, bias = 72;
  while (h < cps.length) {
    const m = Math.min(...cps.filter((c) => c >= n));
    delta += (m - n) * (h + 1);
    n = m;
    for (const c of cps) {
      if (c < n) delta += 1;
      if (c === n) {
        let q = delta;
        for (let k = base; ; k += base) {
          const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
          if (q < t) break;
          out += digit(t + ((q - t) % (base - t)));
          q = Math.floor((q - t) / (base - t));
        }
        out += digit(q);
        bias = adapt(delta, h + 1, h === basic);
        delta = 0;
        h += 1;
      }
    }
    delta += 1;
    n += 1;
  }
  return `xn--${out}`;
}

/* The link read from THIS page load's hash, held in memory only until the user
 * answers. The hash leaves the address bar at once; a second client built in
 * the same load (React StrictMode runs an effect twice in dev) must still be
 * able to ask them, so it is kept here rather than on one client. Never
 * written to storage. */
let heldImplicitLink = null;

/* An `{ error }` auth-js resolved, rethrown for the /login door WITH what
 * happened still on it. The door classifies by the exception, not its words
 * (Login.jsx `noAnswer` / `failureSentence`, QA-30): `status` (0 when the
 * request got no HTTP answer), `name` (`AuthRetryableFetchError` for a fetch
 * that never answered) and `outcome_unknown` are what it reads. A bare
 * `new Error(message)` dropped all three, so a network failure on magic-link
 * read "Failed to fetch." (test/an-auth-failure-keeps-what-happened-for-the-door.test.js).
 * `response.data.message` is the shape the door already read before. */
function authFailure(error) {
  const message = error?.message || "the sign-in backend refused the request";
  const out = new Error(message, { cause: error });
  if (typeof error?.name === "string" && error.name) out.name = error.name;
  const status = typeof error?.status === "number" ? error.status : Number.NaN;
  if (Number.isFinite(status)) out.status = status;
  if (error?.code !== undefined) out.code = error.code;
  if (error?.outcome_unknown === true) out.outcome_unknown = true;
  out.response = { ...(Number.isFinite(status) ? { status } : {}), data: { message } };
  return out;
}

/* Did this Auth call end WITHOUT the server deciding anything about the
 * session? auth-js's own definition of a retryable failure (no HTTP answer,
 * or a 502/503/504 from a gateway) or our own stopped request. A plain
 * TypeError is NOT counted: auth-js already wraps a rejected fetch, so a bare
 * TypeError here is a bug in code, not an outage. Used so an outage is not
 * read as a sign-out (QA-30 item 5): connect() says `unreachable`, and
 * requireAuth() stops instead of sending a signed-in browser to /login. */
export function authDidNotAnswer(error) {
  if (!error) return false;
  if (error.outcome_unknown === true) return true;
  const name = String(error.name || "");
  return name === "AuthRetryableFetchError" || name === "AbortError" || name === "TimeoutError";
}

/** The address bar without the link's tokens or GoTrue's error fields. */
function clearLinkFromUrl() {
  try {
    const q = new URLSearchParams(window.location.search);
    for (const k of ["error", "error_code", "error_description"]) q.delete(k);
    const search = q.toString() ? `?${q.toString()}` : "";
    window.history.replaceState(null, "", window.location.pathname + search);
  } catch {
    /* a hash left in the bar is what this exists to prevent; nothing else to try */
  }
}

export function createSupabaseAuthOsClient(opts = {}) {
  const url = String(opts.url || import.meta.env?.VITE_SUPABASE_URL || "").trim();
  const anon = String(opts.anonKey || import.meta.env?.VITE_SUPABASE_ANON_KEY || "").trim();
  const apiBase = String(opts.apiBase || supabaseFunctionsBase() || "").replace(/\/$/, "");
  if (!url || !anon || !apiBase) {
    throw new Error("Need VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY (+ functions URL)");
  }

  const sb = createClient(url, anon, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      flowType: "pkce",
    },
    // Every `sb.auth.*` call below — getUser, getSession's own silent
    // refresh, sign-in/up, OTP, sign-out — would otherwise run on
    // `@supabase/auth-js`'s own unbounded fetch. See `supabaseAuthFetch`'s
    // own comment for why this is the one seam that covers all nine call
    // sites without editing a library this project does not own.
    global: { fetch: supabaseAuthFetch() },
  });

  /* An invite / magic-link / recovery link that arrived in the implicit shape
   * (see sessionFromImplicitHash). Read once, before anything asks whether
   * the user is signed in, and cleared from the address bar on every branch. Into
   * an empty browser it is HELD, not adopted, until the user confirms (SEC-14). */
  const fromHash = typeof window !== "undefined" ? sessionFromImplicitHash(window.location?.hash) : null;
  if (fromHash) heldImplicitLink = fromHash;
  /* `let`: once the server has checked the link, it holds the tokens the
   * server returned (a refresh rotates the link's own refresh token). */
  let implicit = fromHash || heldImplicitLink;
  const linkRead = implicit;
  const linkError = typeof window !== "undefined" ? linkErrorFromUrl(window.location?.hash, window.location?.search) : null;
  /* Only into an EMPTY browser. A link carrying someone else's tokens must
   * not silently replace the session already here — that is how an attacker's
   * account gets linked to their Mac (review 2026-09-24). With a session present
   * the link is ignored; the user can sign out and open it again. "recovery" is not
   * adopted at all: nothing here offers the password reset it exists for. */
  /* What happened to the link is an answer Login reads (`linkOutcome`), and
   * the hash is cleared on EVERY branch — a refused link used to leave the
   * other account's refresh token in the address bar and in history (F216). */
  let linkSaid = linkError
    ? { outcome: "error_from_url", message: linkError.message }
    : { outcome: "none", message: "" };
  if (linkError && !implicit) clearLinkFromUrl();
  /* A session present is compared with the link's account before anything
   * is said: their OWN magic link (or an invite for their own account) in their own
   * browser is not "another account" — the user passes straight through, as the user
   * did before F216. Only a link naming a DIFFERENT account says so; one whose
   * account cannot be read says only what is known. */
  const presentVerdict = (session) => {
    const linkAccount = accountOfAccessToken(implicit.access_token);
    const hereAccount = session.user?.id || accountOfAccessToken(session.access_token);
    if (linkAccount && hereAccount && linkAccount === hereAccount) {
      return { outcome: "already_signed_in", message: "" };
    }
    if (linkAccount && hereAccount) {
      return {
        outcome: "refused_session_present",
        message: "This link was not used: another account is already signed in on this browser. "
          + "Sign out, then open the link again.",
      };
    }
    return {
      outcome: "refused_session_unknown",
      message: "This link was not used: this browser is already signed in. "
        + "Sign out, then open the link again.",
    };
  };
  /* The server is asked whose link this is, in a client that persists nothing
   * and refreshes nothing on its own: their browser's storage is untouched, and
   * the answer only decides what the confirmation says. */
  async function verifyLinkAside() {
    const { session, error } = await linkSessionFromServer({
      url, anonKey: anon, fetch: supabaseAuthFetch(),
      access_token: implicit.access_token, refresh_token: implicit.refresh_token,
    });
    if (error) return { error };
    const held = implicitLinkPrompt(implicit, session?.user);
    if (!session?.access_token || !session?.refresh_token || !held) {
      return { error: new Error("we could not tell which account it signs in — the server named none we can show you") };
    }
    implicit = { ...implicit, access_token: session.access_token, refresh_token: session.refresh_token };
    if (heldImplicitLink === linkRead) heldImplicitLink = implicit;
    return { held };
  }

  const adoptedFromLink = implicit
    ? sb.auth.getSession()
      .then(({ data }) => (data?.session
        ? { error: new Error("a session is already present — the link was not adopted"), present: data.session }
        : verifyLinkAside()))
      .then(({ error, present, held }) => {
        clearLinkFromUrl();
        /* An EMPTY browser: nothing is adopted until the user says the link is
         * theirs (SEC-14). `confirmLink()` adopts; `discardLink()` drops it. */
        if (held) {
          linkSaid = { outcome: "needs_confirmation", message: "", ...held };
          return false;
        }
        if (heldImplicitLink === linkRead) heldImplicitLink = null;
        if (error) {
          linkSaid = present
            ? presentVerdict(present)
            : {
              outcome: "refused_invalid",
              message: `That sign-in link could not be used — ${error.message || "the server did not accept it"}. Send yourself a new one.`,
            };
          return false;
        }
        linkSaid = { outcome: "adopted", message: "" };
        return true;
      })
      .catch((e) => {
        clearLinkFromUrl();
        if (heldImplicitLink === linkRead) heldImplicitLink = null;
        linkSaid = {
          outcome: "refused_invalid",
          message: `That sign-in link could not be used — ${e?.message || "no answer"}. Send yourself a new one.`,
        };
        return false;
      })
    : Promise.resolve(false);

  /* The user said the link is theirs: now, and only now, it is handed to the
   * server. A session that appeared meanwhile (another tab) still wins —
   * the link never replaces one. */
  let confirming = null;
  function confirmLink() {
    confirming ??= adoptedFromLink.then(async () => {
      if (linkSaid.outcome !== "needs_confirmation") return { ...linkSaid };
      const shown = linkSaid;
      if (heldImplicitLink === implicit || heldImplicitLink === linkRead) heldImplicitLink = null;
      try {
        const { data } = await sb.auth.getSession();
        if (data?.session) {
          linkSaid = presentVerdict(data.session);
          return { ...linkSaid };
        }
        const { data: set, error } = await sb.auth.setSession({ access_token: implicit.access_token, refresh_token: implicit.refresh_token });
        if (error) {
          linkSaid = {
            outcome: "refused_invalid",
            message: `That sign-in link could not be used — ${error.message || "the server did not accept it"}. Send yourself a new one.`,
          };
        } else if (set?.session?.user?.id !== shown.userId) {
          /* What the user confirmed is not what the server adopted: undone. */
          await sb.auth.signOut({ scope: "local" }).catch(() => {});
          linkSaid = {
            outcome: "refused_invalid",
            message: "That sign-in link could not be used — it did not sign in the account it showed. Send yourself a new one.",
          };
        } else {
          linkSaid = { outcome: "adopted", message: "" };
        }
      } catch (e) {
        linkSaid = {
          outcome: "refused_invalid",
          message: `That sign-in link could not be used — ${e?.message || "no answer"}. Send yourself a new one.`,
        };
      }
      return { ...linkSaid };
    });
    return confirming;
  }

  async function discardLink() {
    await adoptedFromLink;
    if (heldImplicitLink === implicit || heldImplicitLink === linkRead) heldImplicitLink = null;
    if (linkSaid.outcome === "needs_confirmation" && !confirming) {
      linkSaid = { outcome: "discarded", message: "" };
    }
    return { ...linkSaid };
  }

  async function accessToken() {
    await adoptedFromLink;
    const { data, error } = await sb.auth.getSession();
    /* An expired token whose refresh got no answer: auth-js keeps the stored
     * session and returns none. That is "not known", not "signed out". */
    if (!data.session && authDidNotAnswer(error)) throw authFailure(error);
    return data.session?.access_token || null;
  }

  async function currentEmail() {
    const { data } = await sb.auth.getUser();
    return data.user?.email?.toLowerCase() || null;
  }

  const client = {
    platform: "supabase",
    supabase: sb,
    auth: {
      async isAuthenticated() {
        return Boolean(await accessToken());
      },
      /** SEC-14: adopt the held link — only after the user clicked "Continue as …". */
      confirmLink,
      /** SEC-14: "Not me" — the held link is dropped, never adopted. */
      discardLink,
      /** What happened to a sign-in link in the URL: none | adopted |
       *  needs_confirmation (an empty browser, waiting for them: carries
       *  `type`, `email` (display only) and `continueLabel`) | discarded |
       *  already_signed_in (their own link, session already theirs) |
       *  refused_session_present (a DIFFERENT account is signed in here) |
       *  refused_session_unknown | refused_invalid | error_from_url. */
      async linkOutcome() {
        await adoptedFromLink;
        return { ...linkSaid };
      },
      async me() {
        const { data, error } = await sb.auth.getUser();
        if (error) throw authFailure(error);
        if (!data.user?.email) throw new Error("not signed in");
        const email = data.user.email.toLowerCase();
        writeLs(EMAIL_KEY, email);
        return {
          email,
          id: data.user.id,
          full_name: data.user.user_metadata?.full_name || email.split("@")[0],
        };
      },
      /* auth-js RESOLVES `{ error }` when the revoke is refused (5xx) or never
       * arrives (socket drop) — it does not throw. Discarding that result told
       * session.js signOut() the founder was signed out while the server still
       * held a live refresh token. A 401/403/404 (session already gone) comes
       * back as `error: null` from auth-js and still resolves here. */
      async logout() {
        const { error } = await sb.auth.signOut();
        if (error) {
          throw Object.assign(new Error(error.message || "sign-out was not confirmed by the server"), { cause: error });
        }
        writeLs(EMAIL_KEY, null);
      },
      async loginViaEmailPassword(email, password) {
        const { error } = await sb.auth.signInWithPassword({
          email: String(email).trim().toLowerCase(),
          password: String(password),
        });
        if (error) throw authFailure(error);
      },
      async register({ email, password }) {
        const { error } = await sb.auth.signUp({
          email: String(email).trim().toLowerCase(),
          password: String(password),
        });
        if (error) throw authFailure(error);
      },
      async verifyOtp({ email, otpCode }) {
        const { data, error } = await sb.auth.verifyOtp({
          email: String(email).trim().toLowerCase(),
          token: String(otpCode).trim(),
          type: "signup",
        });
        if (error) {
          const retry = await sb.auth.verifyOtp({
            email: String(email).trim().toLowerCase(),
            token: String(otpCode).trim(),
            type: "email",
          });
          if (retry.error) {
            throw authFailure(retry.error);
          }
          return { access_token: retry.data.session?.access_token };
        }
        return { access_token: data.session?.access_token };
      },
      async resendOtp(email) {
        const { error } = await sb.auth.resend({
          type: "signup",
          email: String(email).trim().toLowerCase(),
        });
        if (error) throw authFailure(error);
      },
      async loginWithProvider(provider, redirectTo) {
        const { error } = await sb.auth.signInWithOAuth({
          provider: provider === "google" ? "google" : provider,
          options: { redirectTo: redirectTo || window.location.origin + "/login" },
        });
        if (error) throw authFailure(error);
      },
      async setToken(token) {
        // Rare: paste access token. Persist as a session-less bearer via OS client keys.
        setSupabaseOsCredentials({ apiBase, bearer: token });
      },
      async requestMagicLink(email, redirectTo) {
        const { error } = await sb.auth.signInWithOtp({
          email: String(email).trim().toLowerCase(),
          options: {
            emailRedirectTo: redirectTo || `${window.location.origin}/login`,
            // Invite-only tip: never auto-create Auth users from magic link.
            shouldCreateUser: false,
          },
        });
        if (error) throw authFailure(error);
        return { sent: true, from: "Supabase Auth" };
      },
      /**
       * Is this sign-in provider switched on in the plane's own Auth? (E4,
       * 2026-10-29: "Continue with Google" was offered on a plane with no
       * Google provider and led to GoTrue's raw JSON 400.) GoTrue's public
       * `/auth/v1/settings` answers `external: { google: true|false, … }`.
       * Bounded like signupStatus; a refusal or a timeout THROWS, and the door
       * treats that as not offered — an unknown provider is not an enabled one.
       */
      async providerEnabled(provider, { timeoutMs = SIGNUP_STATUS_TIMEOUT_MS } = {}) {
        const { ok, status, json } = await fetchJsonWithTimeout(`${url.replace(/\/$/, "")}/auth/v1/settings`, {
          method: "GET",
          headers: { apikey: anon },
        }, { label: "auth settings", timeoutMs });
        if (!ok) throw new Error(`auth settings failed (${status})`);
        return providerEnabledIn(json, provider);
      },
      /**
       * Public Edge call (anon key, no session) — invite-only Login banner / gate.
       */
      async signupStatus(email, { timeoutMs = SIGNUP_STATUS_TIMEOUT_MS } = {}) {
        const { ok, status, json } = await fetchJsonWithTimeout(`${apiBase}/workspace`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${anon}`,
            apikey: anon,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            action: "signup_status",
            ...(email ? { email: String(email).trim().toLowerCase() } : {}),
          }),
        }, { label: "signup_status", timeoutMs });
        if (!ok) {
          throw Object.assign(new Error(json?.error || `signup_status failed (${status})`), {
            response: { data: json, status },
          });
        }
        return json;
      },
    },
    functions: {
      async invoke(name, data = {}) {
        const token = await accessToken();
        if (!token) throw new Error("Unauthorized — sign in first");
        const body = { ...(data || {}) };
        const wsId = readLs(WS_KEY);
        if (!body.workspace_id && wsId && carriesWorkspaceScope(name, body)) {
          body.workspace_id = wsId;
        }
        const { ok, status, json } = await fetchJsonWithTimeout(`${apiBase}/${name}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            apikey: anon,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        }, { label: `Supabase ${name}` });
        if (!ok) {
          const err = new Error(json?.error || `Supabase ${name} failed (${status})`);
          err.response = { data: json, status };
          throw err;
        }
        if (replyIsTheSelection(name, body, json)) writeLs(WS_KEY, json.workspace.id);
        return { data: json };
      },
    },
  };

  // Warm email cache when a session already exists. Best-effort only.
  void warmEmailCache(currentEmail, (e) => writeLs(EMAIL_KEY, e));

  return client;
}
