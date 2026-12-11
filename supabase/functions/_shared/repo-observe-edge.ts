/**
 * Repository observation on the live plane — matches base44/shared/repo-observe.js.
 *
 * WHY THIS FILE EXISTS. Until 2026-08-22 the live `register_repo` inserted a
 * workspace id, a full name, a default branch and a status. It never fetched the
 * repository, never read a file, never derived a stack. `observeRepository`
 * existed only under base44/, so on the plane a founder actually uses,
 * "connect your company repository" produced a routing string. The onboarding
 * page even read `repository.language / .framework / .package_manager` back, all
 * permanently undefined there, and its button said "Register + observe".
 *
 * A company that is a name is not a defined company, and everything downstream —
 * the Super Agent understanding the business, an employee's code context, a plan
 * grounded in the actual stack — starts from this being real.
 *
 * NO TOKEN REQUIRED. GitHub serves a public repository's metadata, language
 * histogram and file contents unauthenticated. That is the whole reason this can
 * ship before the OAuth app does: a founder pointing at a public repository gets
 * a defined company today, and a private one still registers by name and says so.
 * A token is used when one is supplied and is never required.
 *
 * WHAT IT REFUSES TO DO. It writes no verdict it did not observe. Every field it
 * cannot establish is absent rather than guessed — `unknown` is a fact and
 * `"npm"` by default would be a lie about someone's repository. Observation is
 * best-effort by construction: a rate limit, a private repo or a network failure
 * must never fail a registration the founder asked for.
 */

export interface RepoObservation {
  language: string | null;
  framework: string | null;
  package_manager: string | null;
  has_tests: boolean | null;
  visibility: string | null;
  /** The default branch GitHub named — the one package.json was read at. */
  default_branch: string | null;
  observed_at: string;
  /** What was reachable, so a reader can tell absence from failure. */
  source: "github" | "unreachable";
  /** Lines an employee's code context is built from. */
  code_context_lines: string[];
}

const UA = "sessiontwin-repo-observe";

/** owner/name, each segment encoded — never a path the caller composed. */
function encodePath(fullName: string): string {
  return String(fullName).split("/").map((seg) => encodeURIComponent(seg)).join("/");
}

/**
 * What a package manager may be called.
 *
 * `parsed.packageManager` is verbatim text from a third-party repository, and it
 * was written to the database, returned to the browser, and folded into the code
 * context an employee is handed — which is a prompt an agent reads. An
 * attacker-authored string reaching that is the injection surface this whole
 * observation opens. It is an enum in practice, so it is an enum here.
 */
const KNOWN_PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun", "poetry", "pip"]);

/** GitHub's own ceiling on an unauthenticated caller, per egress IP. */
export const UNAUTH_RATE_LIMIT_NOTE = "github_rate_limited";

async function gh(path: string, token?: string | null): Promise<unknown> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": UA,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`https://api.github.com${path}`, {
    headers,
    // A third party must not be able to hold a founder's registration open. The
    // handler already treats a failed observation as null columns; without a
    // deadline "failed" could take as long as the platform's wall clock.
    signal: AbortSignal.timeout(4000),
    // The origin is hard-coded on purpose. Following a redirect would hand the
    // choice of host back to the response.
    redirect: "manual",
  });
  if (res.status === 403 || res.status === 429) {
    const remaining = res.headers.get("x-ratelimit-remaining");
    if (remaining === "0") throw new Error(UNAUTH_RATE_LIMIT_NOTE);
  }
  if (!res.ok) throw new Error(`GitHub ${path} ${res.status}`);
  return res.json();
}

async function ghFile(fullName: string, path: string, ref: string, token?: string | null): Promise<string | null> {
  const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  const data = await gh(`/repos/${encodePath(fullName)}/contents/${path}${q}`, token) as
    { content?: string; encoding?: string } | null;
  if (!data?.content || data.encoding !== "base64") return null;
  return atob(String(data.content).replace(/\n/g, "")).slice(0, 80_000);
}

/** Same derivation as the base44 observer, kept in step by a drift test. */
export function frameworkFromDeps(deps: Record<string, unknown>): string | null {
  if (deps.next) return "next";
  if (deps.nuxt) return "nuxt";
  if (deps["react-scripts"] || deps.react) return "react";
  if (deps.vue) return "vue";
  if (deps["@angular/core"]) return "angular";
  if (deps.express || deps.fastify || deps.hono) return "node-server";
  return null;
}

export function packageManagerFrom(parsed: Record<string, any>, deps: Record<string, unknown>): string | null {
  if (parsed.packageManager) {
    const declared = String(parsed.packageManager).split("@")[0].trim().toLowerCase();
    // Unrecognised is null, not the raw string. A repository does not get to
    // choose what text this company stores and shows.
    return KNOWN_PACKAGE_MANAGERS.has(declared) ? declared : null;
  }
  if (deps.pnpm || parsed?.engines?.pnpm) return "pnpm";
  // Nothing declares it. A yarn or bun repo without a `packageManager` field
  // looks exactly like this, so "npm" here would be the guess the header forbids.
  return null;
}

export function hasTestsFrom(parsed: Record<string, any>, deps: Record<string, unknown>): boolean {
  const scripts = parsed.scripts || {};
  return Boolean(scripts.test || scripts["test:unit"] || deps.vitest || deps.jest || deps.mocha);
}

export async function observeRepositoryEdge(
  fullName: string,
  defaultBranch = "main",
  token: string | null = null,
): Promise<RepoObservation> {
  const name = String(fullName || "").toLowerCase();
  const out: RepoObservation = {
    language: null, framework: null, package_manager: null, has_tests: null,
    visibility: null, default_branch: null, observed_at: new Date().toISOString(),
    source: "unreachable", code_context_lines: [],
  };
  if (!name) return out;

  try {
    // Encoded per segment, so a path can never be assembled out of the name even
    // if a future caller reaches this without `normalizeRepoFullName` in front.
    const meta = await gh(`/repos/${encodePath(name)}`, token) as { private?: boolean; default_branch?: string };
    out.visibility = typeof meta?.private === "boolean" ? (meta.private ? "private" : "public") : null;
    out.source = "github";
    /* Carried OUT, not only followed (audit F94): the caller stored its own
     * "main" while this line knew better, and that stored value is the base
     * branch every employee's context pack names. */
    if (meta?.default_branch) {
      defaultBranch = String(meta.default_branch).trim().slice(0, 120) || defaultBranch;
      out.default_branch = defaultBranch;
    }
  } catch {
    // Private without a token, rate-limited, or gone. Registration still stands.
    return out;
  }

  try {
    const langs = await gh(`/repos/${encodePath(name)}/languages`, token) as Record<string, number>;
    const top = Object.entries(langs || {}).sort((a, b) => b[1] - a[1])[0];
    if (top?.[0]) out.language = String(top[0]);
  } catch { /* absent, not guessed */ }

  const pkg = await ghFile(name, "package.json", defaultBranch, token).catch(() => null);
  if (pkg) {
    try {
      const parsed = JSON.parse(pkg);
      const deps = { ...(parsed.dependencies || {}), ...(parsed.devDependencies || {}) };
      out.package_manager = packageManagerFrom(parsed, deps);
      out.framework = frameworkFromDeps(deps);
      out.has_tests = hasTestsFrom(parsed, deps);
    } catch { /* a package.json that does not parse tells us nothing */ }
  } else {
    const py = await ghFile(name, "pyproject.toml", defaultBranch, token).catch(() => null);
    if (py) {
      out.package_manager = /\[tool\.poetry\]/.test(py) ? "poetry" : "pip";
      out.has_tests = /pytest/.test(py);
    }
  }

  const lines: string[] = [`- Repository — ${name}`];
  if (out.language) lines.push(`- Language — ${out.language}`);
  if (out.framework) lines.push(`- Framework — ${out.framework}`);
  if (out.package_manager) lines.push(`- Package manager — ${out.package_manager}`);
  if (out.has_tests !== null) lines.push(`- Tests — ${out.has_tests ? "present" : "none found"}`);
  if (out.visibility) lines.push(`- Visibility — ${out.visibility}`);
  out.code_context_lines = lines;
  return out;
}
