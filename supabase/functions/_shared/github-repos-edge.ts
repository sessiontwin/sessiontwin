/**
 * The repository picker's list, on the plane that has no GitHub sign-in.
 *
 * WHY THIS FILE EXISTS. `list_github_repos` on this plane returns the names
 * already registered — it never asks GitHub, because there is no GitHub session
 * to ask with: `github-oauth` is a Base44 edge function and nothing under
 * supabase/functions serves it. So "pick company repos from a list" (docs/GO.md
 * step 4) was, on the plane a founder actually uses, "type owner/name from
 * memory". This lists what a token the user pastes can see, so the user can pick instead.
 * Typing owner/name stays the fallback and needs nothing from here.
 *
 * THE TOKEN IS USED ONCE AND KEPT NOWHERE. The plane has no store for a GitHub
 * credential — `repo-observe-edge.ts` takes its token as an argument and its
 * only caller passes null — so this takes the same path: an argument, sent to
 * api.github.com in one Authorization header per page, and dropped when the
 * function returns. It is not written to a row, not logged (`_shared/log.ts`
 * reads two named body keys and never the body), and never echoed in a
 * response or an error. GitHub's own error text is not relayed either: a third
 * party's prose does not get to choose what this plane tells the founder.
 *
 * WHAT COMES BACK is four fields per repository — full_name, default_branch,
 * private, pushed_at — and nothing from inside one. No file, no description, no
 * README reaches this plane through this door.
 *
 * EVERY FAILURE IS NAMED, and none of them is an empty list:
 *   github_token_required     nothing usable was pasted            400
 *   github_token_rejected     GitHub answered 401, or 403 that is
 *                             not any kind of rate limit            400
 *   github_rate_limited       429; 403 with 0 remaining; 403 with
 *                             retry-after or a secondary/abuse
 *                             rate-limit message                    429
 *   github_unreachable        no HTTP answer (network, timeout)     502
 *   github_response_unusable  an answer this cannot read           502
 * Zero repositories is `ok: true, repos: []` — a fact GitHub stated, not a
 * failure. A 400 and not a 401 for a rejected token, so a caller reading the
 * status can never mistake GitHub refusing THEIR token for this plane refusing
 * their session.
 */
import { normalizeRepoFullName } from "./os-snapshot.ts";

export type GithubRepo = {
  full_name: string;
  default_branch: string | null;
  private: boolean | null;
  pushed_at: string | null;
};

export type GithubReposRefusal = {
  ok: false;
  status: number;
  reason: string;
  error: string;
  github_status?: number;
  resets_at?: string;
};

export type GithubReposResult =
  | {
    ok: true;
    repos: GithubRepo[];
    /** The page ceiling was reached with GitHub still returning full pages. */
    truncated: boolean;
    /** Rows GitHub sent whose full_name is not a well-formed owner/name. */
    unreadable: number;
    /**
     * A repository arrived on two pages, which proves the pushed-at order
     * moved during the listing — and a repository pushed meanwhile moved UP
     * into a page already read, so it may be on none (audit F226).
     */
    order_moved: boolean;
  }
  | GithubReposRefusal;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const GITHUB_REPOS_PER_PAGE = 100;
/* The two numbers below are one budget. The browser stops waiting for an edge
 * call at 60 s (`EDGE_TIMEOUT_MS` in src/lib/supabase-os-client.js); five pages
 * at eight seconds each is 40 s worst case, so this function always answers
 * before its caller gives up on it. Raising either one past that line turns a
 * slow GitHub into "did not answer" on their screen while this is still working. */
const GITHUB_REPOS_MAX_PAGES = 5;
const GITHUB_REPOS_PAGE_TIMEOUT_MS = 8_000;

const UA = "sessiontwin-repo-picker";

/* Every GitHub token alphabet — classic `ghp_…`, fine-grained `github_pat_…`,
 * OAuth `gho_…`, the old 40-hex form — is letters, digits and underscores.
 * Anything else is not a token, and refusing it here keeps a pasted newline or
 * a stray `Bearer ` out of an HTTP header. */
const TOKEN_SHAPE = /^[A-Za-z0-9_]{20,255}$/;

function resetsAt(res: Response): string | undefined {
  const epoch = Number(res.headers.get("x-ratelimit-reset"));
  if (!Number.isFinite(epoch) || epoch <= 0) return undefined;
  return new Date(epoch * 1000).toISOString();
}

/** `retry-after` is whole seconds from now (GitHub's secondary limit). */
function retryAfterAt(res: Response): string | undefined {
  const raw = (res.headers.get("retry-after") ?? "").trim();
  if (!/^[0-9]{1,6}$/.test(raw)) return undefined;
  return new Date(Date.now() + Number(raw) * 1000).toISOString();
}

async function readPage(
  token: string,
  page: number,
  fetchImpl: FetchLike,
): Promise<{ ok: true; rows: unknown[] } | GithubReposRefusal> {
  // The origin is hard-coded and nothing from the caller is interpolated but a
  // page number this function counted itself.
  const url = "https://api.github.com/user/repos"
    + `?per_page=${GITHUB_REPOS_PER_PAGE}&page=${page}&sort=pushed`;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": UA,
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(GITHUB_REPOS_PAGE_TIMEOUT_MS),
      // Following a redirect would hand the choice of host — and the token in
      // the header — back to the response.
      redirect: "manual",
    });
  } catch {
    return {
      ok: false,
      status: 502,
      reason: "github_unreachable",
      error: "GitHub could not be reached — no answer arrived. Nothing was saved. "
        + "Try again, or type owner/name.",
    };
  }
  /* A 403 is not always the token. GitHub's SECONDARY (abuse) rate limit also
   * answers 403, with requests still left on the primary budget — it says so
   * with a `retry-after` header and/or a message naming the limit. Calling that
   * "GitHub refused this token" would send them to revoke a token that works.
   * The message is read to classify only; it is never relayed. */
  let secondary = false;
  if (res.status === 403 && res.headers.get("x-ratelimit-remaining") !== "0") {
    if (res.headers.get("retry-after") !== null) {
      secondary = true;
    } else {
      let message = "";
      try {
        const parsed = await res.clone().json();
        message = parsed && typeof parsed.message === "string" ? parsed.message : "";
      } catch {
        message = "";
      }
      secondary = /secondary rate limit|abuse (detection|rate limit)/i.test(message);
    }
  }
  const limited = res.status === 429
    || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0")
    || secondary;
  if (limited) {
    const at = resetsAt(res) ?? retryAfterAt(res);
    return {
      ok: false,
      status: 429,
      reason: "github_rate_limited",
      error: "GitHub's rate limit for this token is used up"
        + (at ? `; GitHub says it resets at ${at}.` : ".")
        + " Type owner/name, or try again later.",
      github_status: res.status,
      ...(at ? { resets_at: at } : {}),
    };
  }
  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      status: 400,
      reason: "github_token_rejected",
      error: `GitHub refused this token (HTTP ${res.status}). It may be expired, revoked, `
        + "or not allowed to list repositories. Nothing was saved.",
      github_status: res.status,
    };
  }
  let rows: unknown = null;
  if (res.ok) {
    try {
      rows = await res.json();
    } catch {
      rows = null;
    }
  }
  if (!Array.isArray(rows)) {
    return {
      ok: false,
      status: 502,
      reason: "github_response_unusable",
      error: `GitHub answered (HTTP ${res.status}) with something that is not a list of `
        + "repositories. Nothing was saved. Try again, or type owner/name.",
      github_status: res.status,
    };
  }
  return { ok: true, rows };
}

/**
 * Every repository the token can see, most recently pushed first, up to
 * GITHUB_REPOS_MAX_PAGES pages. `fetchImpl` is injectable so no test ever
 * reaches GitHub.
 *
 * A failure on any page refuses the whole call rather than returning the pages
 * before it: a list that silently stops partway reads as "these are all your
 * repositories", and that would be a claim nobody measured.
 */
export async function listGithubRepos(
  rawToken: unknown,
  fetchImpl: FetchLike = fetch,
): Promise<GithubReposResult> {
  const token = typeof rawToken === "string" ? rawToken.trim() : "";
  if (!TOKEN_SHAPE.test(token)) {
    return {
      ok: false,
      status: 400,
      reason: "github_token_required",
      error: "Paste a GitHub token to list your repositories — letters, digits and "
        + "underscores only, as GitHub issued it. Or type owner/name.",
    };
  }

  const repos: GithubRepo[] = [];
  const seen = new Set<string>();
  let unreadable = 0;
  let truncated = false;
  let orderMoved = false;

  for (let page = 1; page <= GITHUB_REPOS_MAX_PAGES; page += 1) {
    const read = await readPage(token, page, fetchImpl);
    if (!read.ok) return read;
    for (const row of read.rows) {
      const r = (row && typeof row === "object") ? row as Record<string, unknown> : {};
      const fullName = normalizeRepoFullName(r.full_name);
      if (!fullName) {
        unreadable += 1;
        continue;
      }
      // A push between two page reads moves the pushed repository UP into a
      // page already read and shifts every row between down by one: the row
      // at the boundary arrives twice (same repository, one row), and the
      // pushed repository itself is on no page read. The duplicate is the
      // only evidence of that, so it is said, not just dropped (audit F226).
      const key = fullName.toLowerCase();
      if (seen.has(key)) {
        orderMoved = true;
        continue;
      }
      seen.add(key);
      repos.push({
        full_name: fullName,
        default_branch: typeof r.default_branch === "string" && r.default_branch.trim()
          ? r.default_branch.trim().slice(0, 120)
          : null,
        private: typeof r.private === "boolean" ? r.private : null,
        pushed_at: typeof r.pushed_at === "string" && !Number.isNaN(Date.parse(r.pushed_at))
          ? new Date(r.pushed_at).toISOString()
          : null,
      });
    }
    if (read.rows.length < GITHUB_REPOS_PER_PAGE) break;
    if (page === GITHUB_REPOS_MAX_PAGES) truncated = true;
  }

  return { ok: true, repos, truncated, unreadable, order_moved: orderMoved };
}
