/** Minimal GitHub REST helpers for connection validation. Isomorphic fetch. */

function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "sessiontwin-git-connection",
  };
}

/**
 * The transport, injectable.
 *
 * Every call below reaches real GitHub in production. A test that cannot swap
 * the transport can only assert that a function was *called*, which is exactly
 * the confusion this lane exists to remove: an attempted install and a
 * completed install must never be the same observation. With a fake transport
 * the test asserts on what GitHub actually answered.
 */
function http(opts) {
  return opts?.fetchImpl || fetch;
}

/** Attach the HTTP status to the error so callers can classify without regex. */
function githubError(message, status, body) {
  const err = new Error(`${message} (${status})${body ? `: ${String(body).slice(0, 120)}` : ""}`);
  err.status = status;
  return err;
}

/**
 * @param {string} token
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<{ login: string, id: any, scopes: string[]|null }>}
 *   `scopes` is what GitHub says this credential carries, read from the
 *   `X-OAuth-Scopes` response header. `null` means the header was absent —
 *   fine-grained PATs do not send it — and null is UNKNOWN, never "all of them".
 */
export async function githubWhoami(token, opts = {}) {
  const res = await http(opts)("https://api.github.com/user", {
    headers: githubHeaders(token),
  });
  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`GitHub auth failed (${res.status}): ${err.slice(0, 120)}`);
  }
  const data = await res.json();
  const header = res.headers?.get?.("x-oauth-scopes");
  return {
    login: String(data.login || ""),
    id: data.id,
    scopes: header === null || header === undefined ? null : String(header),
  };
}

/** @param {string} token @param {string} fullName owner/name @param {{fetchImpl?: typeof fetch}} [opts] */
export async function githubRepoMeta(token, fullName, opts = {}) {
  const res = await http(opts)(`https://api.github.com/repos/${fullName}`, {
    headers: githubHeaders(token),
  });
  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`Cannot access ${fullName} (${res.status}): ${err.slice(0, 120)}`);
  }
  const data = await res.json();
  return {
    full_name: String(data.full_name || fullName).toLowerCase(),
    default_branch: String(data.default_branch || "main"),
    private: Boolean(data.private),
  };
}

/**
 * List repos visible to the token (owner + collaborator + org member).
 * Caps pages so onboarding stays snappy — founder can still type a name.
 *
 * @param {string} token
 * @param {{ perPage?: number, maxPages?: number }} [opts]
 * @returns {Promise<{ full_name: string, private: boolean, default_branch: string, description: string|null }[]>}
 */
export async function githubListUserRepos(token, opts = {}) {
  const perPage = Math.min(100, Math.max(1, Number(opts.perPage) || 50));
  const maxPages = Math.min(5, Math.max(1, Number(opts.maxPages) || 2));
  const out = [];
  const seen = new Set();

  for (let page = 1; page <= maxPages; page += 1) {
    const url = new URL("https://api.github.com/user/repos");
    url.searchParams.set("per_page", String(perPage));
    url.searchParams.set("page", String(page));
    url.searchParams.set("sort", "updated");
    url.searchParams.set("affiliation", "owner,collaborator,organization_member");

    const res = await http(opts)(url, { headers: githubHeaders(token) });
    if (!res.ok) {
      const err = await res.text().catch(() => "");
      throw new Error(`GitHub list repos failed (${res.status}): ${err.slice(0, 120)}`);
    }
    const batch = await res.json();
    if (!Array.isArray(batch) || batch.length === 0) break;

    for (const row of batch) {
      const full_name = String(row?.full_name || "").toLowerCase();
      if (!full_name || seen.has(full_name)) continue;
      seen.add(full_name);
      out.push({
        full_name,
        private: Boolean(row.private),
        default_branch: String(row.default_branch || "main"),
        description: row.description ? String(row.description).slice(0, 160) : null,
      });
    }
    if (batch.length < perPage) break;
  }

  return out;
}

/* ── repository webhooks ───────────────────────────────────────────────────────
 *
 * Until this block existed there was no call to `POST /repos/{repo}/hooks`
 * anywhere in the backend. Installing the hook was a sentence in a docstring,
 * which meant a founder who connected a repo got a product that looked
 * connected and received nothing. These four functions are the whole of the
 * GitHub side; everything that decides *whether* to call them lives in
 * `github-webhook.js`.
 *
 * Each returns what GitHub answered. None of them returns "probably".
 */

/** Shape one hook row down to the facts we act on. */
function hookSummary(row) {
  if (!row) return null;
  return {
    id: row.id ?? null,
    active: row.active !== false,
    events: Array.isArray(row.events) ? row.events.map(String) : [],
    url: String(row.config?.url || ""),
    // GitHub redacts the secret to "********" — its presence is all we can see,
    // and all we need: it tells us a secret is configured, not which one.
    has_secret: Boolean(row.config?.secret),
  };
}

/**
 * @param {string} token @param {string} fullName owner/name
 * @param {{ fetchImpl?: typeof fetch, perPage?: number }} [opts]
 * @returns {Promise<ReturnType<typeof hookSummary>[]>}
 */
export async function githubListRepoHooks(token, fullName, opts = {}) {
  const perPage = Math.min(100, Math.max(1, Number(opts.perPage) || 100));
  const res = await http(opts)(
    `https://api.github.com/repos/${fullName}/hooks?per_page=${perPage}`,
    { headers: githubHeaders(token) },
  );
  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw githubError(`Cannot list webhooks on ${fullName}`, res.status, err);
  }
  const rows = await res.json();
  return Array.isArray(rows) ? rows.map(hookSummary) : [];
}

/**
 * Install a webhook. Requires `admin:repo_hook` — a token without it gets 404
 * from GitHub (not 403), because GitHub hides endpoints a credential may not
 * reach. That 404 is therefore a permission answer, not a missing repo.
 *
 * @param {string} token @param {string} fullName
 * @param {{ url: string, secret: string, events?: string[] }} hook
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 */
export async function githubCreateRepoHook(token, fullName, hook, opts = {}) {
  const url = String(hook?.url || "").trim();
  const secret = String(hook?.secret || "");
  if (!url) throw new Error("webhook delivery url is required");
  if (!secret) throw new Error("webhook secret is required");

  const res = await http(opts)(`https://api.github.com/repos/${fullName}/hooks`, {
    method: "POST",
    headers: { ...githubHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "web",
      active: true,
      events: Array.isArray(hook.events) && hook.events.length ? hook.events : ["check_run", "pull_request"],
      config: { url, secret, content_type: "json", insecure_ssl: "0" },
    }),
  });
  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw githubError(`Cannot install webhook on ${fullName}`, res.status, err);
  }
  return hookSummary(await res.json());
}

/**
 * Read one hook back. `found: false` on 404 — the only honest reading of
 * "GitHub does not have this hook", and distinct from a thrown error, which
 * means we could not find out.
 *
 * @param {string} token @param {string} fullName @param {string|number} hookId
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 */
export async function githubGetRepoHook(token, fullName, hookId, opts = {}) {
  const res = await http(opts)(
    `https://api.github.com/repos/${fullName}/hooks/${hookId}`,
    { headers: githubHeaders(token) },
  );
  if (res.status === 404) return { found: false, hook: null, status: 404 };
  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw githubError(`Cannot read webhook ${hookId} on ${fullName}`, res.status, err);
  }
  return { found: true, hook: hookSummary(await res.json()), status: res.status };
}

/**
 * Replace an existing hook's secret and events in place — used when a repo is
 * re-registered and the workspace secret has rotated.
 *
 * @param {string} token @param {string} fullName @param {string|number} hookId
 * @param {{ url: string, secret: string, events?: string[] }} hook
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 */
export async function githubUpdateRepoHook(token, fullName, hookId, hook, opts = {}) {
  const res = await http(opts)(`https://api.github.com/repos/${fullName}/hooks/${hookId}`, {
    method: "PATCH",
    headers: { ...githubHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({
      active: true,
      events: Array.isArray(hook?.events) && hook.events.length ? hook.events : ["check_run", "pull_request"],
      config: {
        url: String(hook?.url || ""),
        secret: String(hook?.secret || ""),
        content_type: "json",
        insecure_ssl: "0",
      },
    }),
  });
  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw githubError(`Cannot update webhook ${hookId} on ${fullName}`, res.status, err);
  }
  return hookSummary(await res.json());
}
