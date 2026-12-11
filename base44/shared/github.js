/**
 * The repository, over REST.
 *
 * Base44's GitHub connector is a Builder-plan feature and it is not offered on
 * this account at all — `connectors list-available` returns nine Google
 * integrations and nothing else. It would not have been the right tool anyway:
 * it is built for dashboards, for reading pull requests into an app. We need to
 * write one.
 *
 * A backend function is Deno with `fetch`, and GitHub has an API. So this talks
 * to it directly with a token held in a secret, which is both simpler and the
 * only thing available.
 *
 * What it buys is the thing the product was missing. Until now the worker was
 * handed a description and returned a snippet nobody could run: real-looking
 * work on a repository that did not exist. Now it reads the actual file, writes
 * an actual branch, opens an actual pull request — and the tests that decide are
 * GitHub Actions, running on a clean checkout, in a process the agent has no
 * token for and no way to reach.
 */

const API = "https://api.github.com";

/**
 * How long after a push a missing check run still counts as "not started".
 *
 * Two minutes is generous for GitHub Actions, which usually queues within
 * seconds, and the cost of being generous is only that a repository with no
 * workflows takes two minutes to be told so. The cost of being ungenerous is a
 * correct fix rejected because its tests had not begun — which is what happened
 * the first time this ran against a real pull request.
 */
const GRACE_SECONDS = 120;

export class GitHubError extends Error {
  constructor(status, path, detail) {
    super(`GitHub ${status} on ${path}: ${detail}`);
    this.name = "GitHubError";
    this.status = status;
  }
}

export class NoToken extends Error {
  constructor() {
    super(
      "GITHUB_TOKEN is not set. The runtime refuses to pretend it opened a pull request. " +
      "Install a fine-grained token with `base44 secrets set \"GITHUB_TOKEN=github_pat_...\"`.",
    );
    this.name = "NoToken";
  }
}

function token() {
  const t = typeof Deno !== "undefined" ? Deno.env.get("GITHUB_TOKEN") : process.env.GITHUB_TOKEN;
  if (!t) throw new NoToken();
  return t;
}

/**
 * A repo file path, safe to interpolate into a GitHub URL.
 *
 * SECURITY (fixed 2026-08-09). `repo` was normalised and allowlist-checked, but `path`
 * was interpolated raw — and `new URL()`/`fetch` resolve `..` segments. So
 *
 *   path = "../../../victim-org/private-repo/contents/.env"
 *
 * turned `/repos/acme/allowed/contents/<path>` into
 * `/repos/victim-org/private-repo/contents/.env`, escaping the allowlist entirely while
 * still carrying the platform PAT. Read gave you any private repo the token could see;
 * the PUT in `writeFile` gave you an authenticated commit into it, i.e. code execution
 * in that repo's CI. `"../../../../user/repos"` enumerated the token's whole reach.
 *
 * @param {string} path
 * @returns {string} the path with every segment validated and encoded
 */
function ghPath(path) {
  const raw = String(path ?? "");
  if (!raw) throw new GitHubError(0, raw, "empty path");
  if (raw.startsWith("/")) throw new GitHubError(0, raw, "path must be repo-relative");
  const segments = raw.split("/");
  for (const s of segments) {
    if (s === "" || s === "." || s === "..") {
      throw new GitHubError(0, raw,
        `refusing path segment ${JSON.stringify(s)} — traversal outside the repository`);
    }
  }
  return segments.map(encodeURIComponent).join("/");
}

/**
 * A branch name, ref or sha, safe to interpolate.
 *
 * Same class of bug in the query string rather than the path: an unencoded `branch`
 * reaching `pulls?head=owner:${head}&state=open` let a caller inject extra parameters
 * (`head="b&state=all&base=main"`), steering an API call it does not own.
 */
function ghRef(ref) {
  const raw = String(ref ?? "");
  if (!raw) throw new GitHubError(0, raw, "empty ref");
  return encodeURIComponent(raw);
}

/**
 * Belt and braces: refuse any URL that changes shape when resolved.
 *
 * Every call site builds its path by interpolation, and one missed `ghPath` is a repeat
 * of the bug above. A path containing `..`, `//`, or anything else the URL parser
 * rewrites will not survive the round-trip, so this catches the whole class at the one
 * choke point every request passes through — including call sites added later.
 */
function assertUrlIsLiteral(path) {
  const u = new URL(`${API}${path}`);
  const resolved = `${u.pathname}${u.search}`;
  if (resolved !== path) {
    throw new GitHubError(0, path,
      `refusing a GitHub URL that does not survive normalisation (resolved to ${resolved}) ` +
      `— a path or ref was interpolated without ghPath()/ghRef()`);
  }
}

async function call(path, init = {}) {
  assertUrlIsLiteral(path);
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      authorization: `Bearer ${token()}`,
      "user-agent": "sessiontwin",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new GitHubError(res.status, path, detail.slice(0, 300));
  }
  return res.status === 204 ? null : res.json();
}

/**
 * UTF-8 to base64, in chunks.
 *
 * `String.fromCharCode(...bytes)` over a whole file spreads every byte as an
 * argument and V8 throws somewhere between 64k and 125k of them. The limit is
 * engine-dependent, which is the worst kind: it works on every file you test
 * with and throws on the first real one.
 */
function base64(text) {
  const bytes = new TextEncoder().encode(text);
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(s);
}

/* ── reading ─────────────────────────────────────────────────────────────── */

/**
 * A file's current contents and its blob sha.
 *
 * The sha matters: an update without it, or with a stale one, is rejected. That
 * is GitHub refusing a lost update, and it is the behaviour we want — two ticks
 * that raced would otherwise have one silently overwrite the other.
 *
 * @param {string} repo  "owner/name"
 * @param {string} path
 * @param {string} [ref]
 * @returns {Promise<{content: string, sha: string, path: string}>}
 */
export async function readFile(repo, path, ref) {
  const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  const f = await call(`/repos/${repo}/contents/${ghPath(path)}${q}`);
  if (f.type !== "file") {
    throw new GitHubError(200, path, `not a file (type=${f.type})`);
  }
  // `encoding` is a field to read, not a constant. Above 1MB the API answers
  // with `content: ""` and `encoding: "none"` — and an empty string passes a
  // `typeof === "string"` check happily. That path hands the worker an empty
  // file, it dutifully "corrects" nothing, and the runtime commits a change
  // that deletes the file. CI might even stay green if nothing imports it.
  // Silent corruption, from a guard that looked adequate.
  if (f.encoding !== "base64" || !f.content) {
    throw new GitHubError(200, path,
      `cannot be read as text (encoding=${f.encoding}, size=${f.size}). Files over 1MB are not returned by this API.`);
  }
  const bytes = Uint8Array.from(atob(f.content.replace(/\n/g, "")), (c) => c.charCodeAt(0));
  return { content: new TextDecoder().decode(bytes), sha: f.sha, path: f.path };
}

/** The head commit of a branch. */
export async function headSha(repo, branch = "main") {
  const r = await call(`/repos/${repo}/git/ref/heads/${ghRef(branch)}`);
  return r.object.sha;
}

/* ── writing ─────────────────────────────────────────────────────────────── */

/**
 * Create a branch, or accept that it already exists.
 *
 * Idempotent on purpose. A tick that dies after branching and before opening the
 * pull request will be retried, and a retry that fails on "already exists" would
 * strand the mission on its own earlier progress.
 */
export async function ensureBranch(repo, branch, fromSha) {
  try {
    await call(`/repos/${repo}/git/refs`, {
      method: "POST",
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: fromSha }),
    });
    return { created: true };
  } catch (e) {
    if (e.status === 422) return { created: false };   // already exists
    throw e;
  }
}

/** Remove a branch ref — used only by the write probe to clean up after itself. */
export async function deleteBranch(repo, branch) {
  await call(`/repos/${repo}/git/refs/heads/${ghRef(branch)}`, { method: "DELETE" });
}

/**
 * Commit one file onto a branch.
 * @returns {Promise<{sha: string, unchanged: boolean}>} the new head commit
 */
export async function writeFile(repo, path, content, branch, message) {
  const existing = await readFile(repo, path, branch).catch(() => null);

  // An identical file produces no commit, no push, and therefore no CI run —
  // and a pull request with no checks is exactly the shape that could read as a
  // pass. Say so here rather than discover it as a green verdict on nothing.
  if (existing && existing.content === content) {
    return { sha: await headSha(repo, branch), unchanged: true };
  }

  const body = {
    message,
    content: base64(content),
    branch,
    ...(existing ? { sha: existing.sha } : {}),
  };
  const r = await call(`/repos/${repo}/contents/${ghPath(path)}`, { method: "PUT", body: JSON.stringify(body) });
  return { sha: r.commit.sha, unchanged: false };
}

/**
 * Open a pull request, or return the one that is already open for this branch.
 */
export async function ensurePullRequest(repo, { head, base = "main", title, body }) {
  const open = await call(
    `/repos/${repo}/pulls?head=${ghRef(`${repo.split("/")[0]}:${head}`)}&state=open`);
  if (open.length) return { number: open[0].number, url: open[0].html_url, created: false };

  const pr = await call(`/repos/${repo}/pulls`, {
    method: "POST",
    body: JSON.stringify({ head, base, title, body, maintainer_can_modify: true }),
  });
  return { number: pr.number, url: pr.html_url, created: true };
}

/* ── the verdict ─────────────────────────────────────────────────────────── */

/**
 * What CI says about a commit.
 *
 * The return shape has four states and no boolean, deliberately. Everything this
 * project is about lives in the difference between "finished and failed" and
 * "has not started yet" — collapsing them into `passed: false` would be
 * survivable, but collapsing them into `passed: true` is the failure the whole
 * runtime exists to prevent, and a single boolean invites exactly that.
 *
 * `pending` after a push is normal: a workflow run does not exist the instant
 * the ref moves. `none` is not pending — it means the repository ran nothing,
 * and a pull request nothing checked has not been verified by anybody.
 *
 * @returns {Promise<{state: "passed"|"failed"|"pending"|"none", runs: object[], failed: object[]}>}
 */
export async function checksFor(repo, sha) {
  // How old the commit is, because "no check runs" means two opposite things.
  // A workflow run does not exist the instant a ref moves — for the first
  // minute or so the API answers exactly as it would for a repository that runs
  // nothing at all. Reading that as "nothing checked this" convicts work whose
  // tests had not started; reading it as "fine" is worse. The age is what tells
  // them apart, so it is measured rather than guessed at by the caller.
  let ageSeconds = null;
  try {
    const commit = await call(`/repos/${repo}/commits/${ghRef(sha)}`);
    const at = commit?.commit?.committer?.date ?? commit?.commit?.author?.date;
    if (at) ageSeconds = Math.max(0, Math.round((Date.now() - new Date(at).getTime()) / 1000));
  } catch { /* the age is a refinement; not having it must not fail the read */ }

  const r = await call(`/repos/${repo}/commits/${ghRef(sha)}/check-runs?per_page=100`);
  const runs = (r.check_runs ?? []).map((c) => ({
    id: c.id, name: c.name, status: c.status, conclusion: c.conclusion, url: c.html_url,
  }));

  if (runs.length === 0) {
    // Inside the grace window this is "not started", which is pending. Outside
    // it, the repository genuinely ran nothing and the work is unverified.
    const started = ageSeconds !== null && ageSeconds > GRACE_SECONDS;
    return { state: started ? "none" : "pending", runs, failed: [], age_seconds: ageSeconds, waiting_to_start: !started };
  }

  // `waiting` means a deployment environment is holding the run for a manual
  // approval. It is not progress and it will not resolve on its own, so polling
  // it is waiting forever. Everything else that is not `completed` is genuinely
  // still moving — including `requested` and `pending`, which are in the
  // response enum even though the query enum only offers three values.
  const blocked = runs.filter((c) => c.status === "waiting");
  if (blocked.length) {
    return { state: "failed", runs, failed: blocked, age_seconds: ageSeconds, needs_human: true };
  }

  const unfinished = runs.filter((c) => c.status !== "completed");
  if (unfinished.length) return { state: "pending", runs, failed: [], age_seconds: ageSeconds };

  // `neutral` and `skipped` are not passes, but they are not failures either;
  // treating them as success is how a workflow that skipped itself becomes a
  // green verdict. Only `success` counts.
  const failed = runs.filter((c) => c.conclusion !== "success");
  return { state: failed.length ? "failed" : "passed", runs, failed, age_seconds: ageSeconds };
}

/**
 * The log of a failed job, so the worker is sent back with the real error
 * rather than "it failed".
 *
 * The logs endpoint answers with a redirect to a short-lived URL; `fetch`
 * follows it, but the redirect target must not carry our Authorization header,
 * so it is fetched separately.
 */
export async function jobLog(repo, jobId, { tail = 4000 } = {}) {
  const res = await fetch(`${API}/repos/${repo}/actions/jobs/${jobId}/logs`, {
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      authorization: `Bearer ${token()}`,
      "user-agent": "sessiontwin",
    },
    redirect: "follow",
  });
  if (!res.ok) return `(could not read the job log: ${res.status})`;
  const text = await res.text();
  return text.length > tail ? `…\n${text.slice(-tail)}` : text;
}

/** The check runs for a commit, as failing job ids the logs endpoint accepts. */
export async function failureDetail(repo, sha) {
  const { failed } = await checksFor(repo, sha);
  const parts = [];
  for (const f of failed.slice(0, 2)) {
    parts.push(`── ${f.name} (${f.conclusion}) ──\n${await jobLog(repo, f.id).catch(() => "(no log)")}`);
  }
  return parts.join("\n\n") || "(no failing job produced a log)";
}
