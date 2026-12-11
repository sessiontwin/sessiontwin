/**
 * GITHUB SIGN-IN FOR THE REPOSITORY PICKER — the half of "pick repositories
 * from a list" (PLAN-TO-100 A3) that needs no pasted token.
 *
 * The flow, all of it on the `workspace` function, all of it owner-only and
 * browser-session-only:
 *
 *   github_oauth_status    is sign-in configured on this plane at all?
 *   github_oauth_start     mint a single-use `state`, store ONLY its hash
 *                          (bound to this company, this owner's address and
 *                          this owner's auth user id, ten minutes), and hand
 *                          back GitHub's authorize URL.
 *   github_oauth_callback  GitHub sent them back to /github/callback with
 *                          `code` and `state`. The SPA posts both here under
 *                          their own session. The state is consumed in ONE
 *                          conditional UPDATE (right hash, right company, right
 *                          person, not consumed, not expired) — so a replay, an
 *                          expired state, a state minted for someone else and
 *                          a state nobody minted are all refused before GitHub
 *                          is asked anything. Then the code is exchanged
 *                          server-side, the repositories are listed with the
 *                          resulting token (`listGithubRepos`, the same reader
 *                          the pasted-token picker uses), the token is REVOKED
 *                          at GitHub, and the list goes back to the page.
 *
 * THE GITHUB TOKEN IS STORED NOWHERE. Nothing on this plane needs a GitHub
 * credential after the list is drawn: `register_repo` takes a name, and the
 * worker on their Mac uses their own git. So the token lives in this function's
 * memory for one listing, is sent to GitHub's revoke endpoint, and is dropped.
 * It is not written to a row, not logged, not returned to the browser, and
 * never quoted in an error. Storing it would create a credential store this
 * plane has no use for — and a leak of it would be a read/write key to every
 * private repository the user owns.
 *
 * THE SCOPE IS `repo`, AND THAT IS WIDER THAN THIS NEEDS. GitHub OAuth Apps
 * have no read-only scope for private repositories: listing a private
 * repository's NAME requires `repo`, which also grants write. `read:user` is
 * not requested — listing needs no profile. The alternatives were weighed:
 *   · no scope at all lists public repositories only — the stranger's company
 *     code is usually private, so the list would mostly be empty;
 *   · a GitHub App can ask for read-only "Metadata", but it is a different
 *     thing for the founder to create and install per organisation.
 * The page says `repo` plainly before the user presses the button, and the damage
 * window is closed from this side: the authorization — and with it every
 * token — is removed at GitHub right after the one listing (`grant_revoked`
 * says whether GitHub confirmed it).
 *
 * ENV. `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` — the names
 * docs/OAUTH-CONNECTORS.md and scripts/operator-oauth-bootstrap.sh already use
 * for the same OAuth App. Either one unset (or blank) is
 * `github_oauth_not_configured`, never a button that opens a GitHub error page.
 * The callback URL is `<SITE_URL origin>/github/callback`, derived here and
 * never taken from the request: a caller-supplied redirect would let the code
 * be sent anywhere.
 */

import { configuredSiteOrigin } from "./site-origin.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type OAuthRefusal = {
  ok: false;
  status: number;
  reason: string;
  error: string;
  github_status?: number;
};

/** The one scope requested. See the header for why it is `repo`. */
export const GITHUB_OAUTH_SCOPES = Object.freeze(["repo"]) as readonly string[];

/** A state is good for ten minutes, once. */
export const GITHUB_OAUTH_STATE_TTL_S = 600;

/** Live (unconsumed, unexpired) states one company may hold at once. */
export const GITHUB_OAUTH_MAX_LIVE_STATES = 5;

const GITHUB_AUTHORIZE = "https://github.com/login/oauth/authorize";
const GITHUB_ACCESS_TOKEN = "https://github.com/login/oauth/access_token";
const GITHUB_API = "https://api.github.com";
const EXCHANGE_TIMEOUT_MS = 8_000;
const UA = "sessiontwin-repo-picker";

const STATE_SHAPE = /^stgh_[0-9a-f]{64}$/;
/* GitHub's codes are 20 hex characters today. The shape is kept loose enough
 * not to break on a format change and tight enough that nothing but a code
 * reaches the form body. */
const CODE_SHAPE = /^[A-Za-z0-9_-]{8,128}$/;
const TOKEN_SHAPE = /^[A-Za-z0-9_]{20,255}$/;

export const GITHUB_OAUTH_NOT_CONFIGURED: OAuthRefusal = Object.freeze({
  ok: false,
  status: 503,
  reason: "github_oauth_not_configured",
  error: "GitHub sign-in is not configured on this plane yet — GITHUB_CLIENT_ID and "
    + "GITHUB_CLIENT_SECRET are not set. Type owner/name, or list with a pasted token.",
}) as OAuthRefusal;

type EnvGet = (name: string) => string | undefined;

export type GithubOAuthConfig =
  | { configured: true; clientId: string; clientSecret: string }
  | { configured: false };

export function githubOAuthConfig(env: EnvGet): GithubOAuthConfig {
  const clientId = String(env("GITHUB_CLIENT_ID") ?? "").trim();
  const clientSecret = String(env("GITHUB_CLIENT_SECRET") ?? "").trim();
  if (!clientId || !clientSecret) return { configured: false };
  return { configured: true, clientId, clientSecret };
}

/**
 * `<SITE_URL origin>/github/callback`. SITE_URL is sometimes a full URL (…/login).
 * null when SITE_URL is unset or unparseable — no fallback origin
 * (`site-origin.ts`): GitHub would send the authorization code to somebody
 * else's office. Start and callback refuse by name on null.
 */
export function githubOAuthRedirectUri(siteUrl: unknown): string | null {
  const origin = configuredSiteOrigin(siteUrl);
  return origin === null ? null : `${origin}/github/callback`;
}

export function mintOAuthState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `stgh_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function oauthStateShapeOk(raw: unknown): raw is string {
  return typeof raw === "string" && STATE_SHAPE.test(raw);
}

export function oauthCodeShapeOk(raw: unknown): raw is string {
  return typeof raw === "string" && CODE_SHAPE.test(raw);
}

/** What the database keeps instead of the state: its SHA-256, domain-separated. */
export async function hashOAuthState(raw: string): Promise<string> {
  const data = new TextEncoder().encode(`sessiontwin-github-oauth-state-v1:${String(raw || "")}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function buildGithubAuthorizeUrl(
  opts: { clientId: string; redirectUri: string; state: string },
): string {
  const u = new URL(GITHUB_AUTHORIZE);
  u.searchParams.set("client_id", opts.clientId);
  u.searchParams.set("redirect_uri", opts.redirectUri);
  u.searchParams.set("scope", GITHUB_OAUTH_SCOPES.join(" "));
  u.searchParams.set("state", opts.state);
  u.searchParams.set("allow_signup", "false");
  return u.toString();
}

/**
 * Why a state could not be consumed, read from the one row that carries its
 * hash IN THIS COMPANY. Called only after the conditional UPDATE matched
 * nothing, so it classifies a refusal and never grants anything.
 */
export function classifyUnusableState(
  row: { actor?: unknown; user_id?: unknown; consumed_at?: unknown; expires_at?: unknown } | null,
  who: { actor: string; userId: string },
  nowMs = Date.now(),
): OAuthRefusal {
  if (!row) {
    return {
      ok: false,
      status: 400,
      reason: "github_oauth_state_unknown",
      error: "This GitHub sign-in was not started from this company's session. Nothing was listed — "
        + "press Connect GitHub again.",
    };
  }
  if (row.consumed_at) {
    return {
      ok: false,
      status: 400,
      reason: "github_oauth_state_used",
      error: "This GitHub sign-in was already finished once, and a sign-in is finished only once. "
        + "Nothing was listed — press Connect GitHub again.",
    };
  }
  if (String(row.actor ?? "") !== who.actor || String(row.user_id ?? "") !== who.userId) {
    return {
      ok: false,
      status: 403,
      reason: "github_oauth_state_not_yours",
      error: "This GitHub sign-in was started by someone else. Nothing was listed.",
    };
  }
  const exp = Date.parse(String(row.expires_at ?? ""));
  if (!Number.isFinite(exp) || exp < nowMs) {
    return {
      ok: false,
      status: 400,
      reason: "github_oauth_state_expired",
      error: "This GitHub sign-in took longer than ten minutes and expired. Nothing was listed — "
        + "press Connect GitHub again.",
    };
  }
  /* Right company, right person, unconsumed, unexpired — and the UPDATE still
   * matched nothing. That is a race lost to another tab, or a write that
   * failed. Either way it is not a yes. */
  return {
    ok: false,
    status: 409,
    reason: "github_oauth_state_not_consumed",
    error: "This GitHub sign-in could not be marked finished, so it was not used. Nothing was listed — "
      + "press Connect GitHub again.",
  };
}

/**
 * Exchange the code for a token, server-side, with the client secret. The
 * token comes back to the caller and nowhere else; no branch of this function
 * puts it — or GitHub's own error prose — into a refusal.
 */
export async function exchangeGithubCode(
  opts: { clientId: string; clientSecret: string; code: string; redirectUri: string },
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: true; token: string; scopes: string[] } | OAuthRefusal> {
  let res: Response;
  try {
    res = await fetchImpl(GITHUB_ACCESS_TOKEN, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": UA,
      },
      body: new URLSearchParams({
        client_id: opts.clientId,
        client_secret: opts.clientSecret,
        code: opts.code,
        redirect_uri: opts.redirectUri,
      }).toString(),
      signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
      redirect: "manual",
    });
  } catch {
    return {
      ok: false,
      status: 502,
      reason: "github_unreachable",
      error: "GitHub could not be reached to finish sign-in — no answer arrived. Nothing was listed or saved.",
    };
  }
  let parsed: Record<string, unknown> | null = null;
  try {
    const j = await res.json();
    parsed = j && typeof j === "object" ? j as Record<string, unknown> : null;
  } catch {
    parsed = null;
  }
  const token = typeof parsed?.access_token === "string" ? parsed.access_token.trim() : "";
  if (res.ok && TOKEN_SHAPE.test(token)) {
    const scopes = String(parsed?.scope ?? "").split(/[,\s]+/).filter(Boolean);
    return { ok: true, token, scopes };
  }
  /* GitHub answers a bad code with HTTP 200 and `{"error": "bad_verification_code"}`.
   * The error CODE is matched to classify; its description is never relayed. */
  if (typeof parsed?.error === "string") {
    const known = /^(bad_verification_code|incorrect_client_credentials|redirect_uri_mismatch|unverified_user_email)$/
      .test(parsed.error);
    return {
      ok: false,
      status: 400,
      reason: "github_oauth_code_rejected",
      error: "GitHub refused to finish this sign-in"
        + (known ? ` (${parsed.error})` : "")
        + ". Codes are single-use and expire in minutes. Nothing was listed — press Connect GitHub again.",
      github_status: res.status,
    };
  }
  return {
    ok: false,
    status: 502,
    reason: "github_response_unusable",
    error: `GitHub answered the sign-in (HTTP ${res.status}) with something that is not a token. `
      + "Nothing was listed or saved.",
    github_status: res.status,
  };
}

/**
 * Remove the authorization at GitHub (DELETE /applications/{client_id}/grant),
 * which revokes every token under it. Was DELETE …/token, which killed this one
 * token and left the `repo` authorization listed on their GitHub account — while
 * the sentence the user read said the permission was revoked (audit F224). Returns
 * true only on GitHub's 204; false for any other answer; null when GitHub
 * could not be reached. Never throws: a revoke that failed is reported, not
 * allowed to hide the list.
 */
export async function revokeGithubGrant(
  opts: { clientId: string; clientSecret: string; token: string },
  fetchImpl: FetchLike = fetch,
): Promise<boolean | null> {
  try {
    const res = await fetchImpl(`${GITHUB_API}/applications/${encodeURIComponent(opts.clientId)}/grant`, {
      method: "DELETE",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": UA,
        Authorization: `Basic ${btoa(`${opts.clientId}:${opts.clientSecret}`)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ access_token: opts.token }),
      signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
      redirect: "manual",
    });
    return res.status === 204;
  } catch {
    return null;
  }
}
