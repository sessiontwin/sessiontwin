/**
 * Observe a registered repository — facts only, never invented stack.
 *
 * Each fact is tagged observed | unknown. Missing files are unknown, not
 * "no framework". The Brain and Formation may cite these; they must not
 * upgrade unknown into a guess.
 */

/**
 * @param {string} token workspace GitHub PAT
 * @param {string} fullName owner/name
 * @param {{ full_name?: string, default_branch?: string, private?: boolean }} meta
 * @returns {Promise<{
 *   private: boolean|null,
 *   default_branch: string|null,
 *   language: string|null,
 *   package_manager: string|null,
 *   framework: string|null,
 *   has_tests: boolean|null,
 *   facts: { key: string, value: string, provenance: "observed"|"unknown", source: string|null }[],
 *   code_context_lines: string[],
 * }>}
 */
export async function observeRepository(token, fullName, meta = {}) {
  const name = String(fullName || meta.full_name || "").toLowerCase();
  const branch = String(meta.default_branch || "main");
  const facts = [];
  const push = (key, value, provenance, source = null) => {
    facts.push({
      key,
      value: value == null ? "unknown" : String(value).slice(0, 200),
      provenance,
      source,
    });
  };

  push("full_name", name || "unknown", name ? "observed" : "unknown", "github.repos");
  push("default_branch", branch, meta.default_branch ? "observed" : "unknown", "github.repos");
  if (typeof meta.private === "boolean") {
    push("visibility", meta.private ? "private" : "public", "observed", "github.repos");
  } else {
    push("visibility", "unknown", "unknown", null);
  }

  let language = null;
  try {
    const langs = await githubJson(token, `/repos/${name}/languages`);
    const top = Object.entries(langs || {}).sort((a, b) => b[1] - a[1])[0];
    if (top?.[0]) {
      language = String(top[0]);
      push("language", language, "observed", "github.languages");
    } else {
      push("language", "unknown", "unknown", "github.languages");
    }
  } catch {
    push("language", "unknown", "unknown", "github.languages");
  }

  let package_manager = null;
  let framework = null;
  let has_tests = null;
  const pkg = await githubFileText(token, name, "package.json", branch).catch(() => null);
  if (pkg) {
    try {
      const parsed = JSON.parse(pkg);
      const deps = { ...(parsed.dependencies || {}), ...(parsed.devDependencies || {}) };
      if (parsed.packageManager) {
        package_manager = String(parsed.packageManager).split("@")[0];
      } else if (deps.pnpm || parsed.engines?.pnpm) {
        package_manager = "pnpm";
      }
      // Undeclared is unknown, not "npm" — a yarn or bun repo reads the same.
      push("package_manager", package_manager || "unknown", package_manager ? "observed" : "unknown", "package.json");

      if (deps.next) framework = "next";
      else if (deps.nuxt) framework = "nuxt";
      else if (deps["react-scripts"] || deps.react) framework = "react";
      else if (deps.vue) framework = "vue";
      else if (deps["@angular/core"]) framework = "angular";
      else if (deps.express || deps.fastify || deps.hono) framework = "node-server";
      push("framework", framework || "unknown", framework ? "observed" : "unknown", "package.json");

      const scripts = parsed.scripts || {};
      has_tests = Boolean(scripts.test || scripts["test:unit"] || deps.vitest || deps.jest || deps.mocha);
      push("has_tests", has_tests ? "yes" : "no", "observed", "package.json");
    } catch {
      push("package_manager", "unknown", "unknown", "package.json");
      push("framework", "unknown", "unknown", "package.json");
      push("has_tests", "unknown", "unknown", "package.json");
    }
  } else {
    const py = await githubFileText(token, name, "pyproject.toml", branch).catch(() => null)
      || await githubFileText(token, name, "requirements.txt", branch).catch(() => null);
    if (py) {
      package_manager = "pip";
      push("package_manager", "pip", "observed", "python-manifest");
      language = language || "Python";
    } else {
      push("package_manager", "unknown", "unknown", null);
    }
    push("framework", "unknown", "unknown", null);
    push("has_tests", "unknown", "unknown", null);
  }

  const code_context_lines = [
    `- Repository — ${name || "unknown"}`,
    `- Default branch — ${branch}`,
    language ? `- Language — ${language}` : `- Language — unknown`,
    package_manager ? `- Package manager — ${package_manager}` : `- Package manager — unknown`,
    framework ? `- Framework — ${framework}` : `- Framework — unknown`,
    has_tests === true
      ? `- Tests — scripts or runners observed in package.json`
      : has_tests === false
        ? `- Tests — none observed in package.json`
        : `- Tests — unknown`,
  ];

  return {
    private: typeof meta.private === "boolean" ? meta.private : null,
    default_branch: branch,
    language,
    package_manager,
    framework,
    has_tests,
    facts,
    code_context_lines,
  };
}

async function githubJson(token, path) {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "sessiontwin-repo-observe",
    },
  });
  if (!res.ok) throw new Error(`GitHub ${path} ${res.status}`);
  return res.json();
}

async function githubFileText(token, fullName, path, ref) {
  const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  const data = await githubJson(token, `/repos/${fullName}/contents/${path}${q}`);
  if (!data?.content || data.encoding !== "base64") return null;
  const raw = String(data.content).replace(/\n/g, "");
  // Browser-safe atob; Deno has atob too.
  const decoded = typeof atob === "function"
    ? atob(raw)
    : Buffer.from(raw, "base64").toString("utf8");
  return decoded.slice(0, 80_000);
}

/**
 * Standing code_context blob from an observation — same shape hire/SA expect.
 * @param {Awaited<ReturnType<typeof observeRepository>>} observation
 * @param {string} fullName
 */
export function codeContextFromObservation(observation, fullName) {
  const lines = observation?.code_context_lines?.length
    ? observation.code_context_lines
    : [`- Repository — ${fullName}`];
  return {
    digest: "repo-observed",
    lines: lines.slice(0, 30),
    shown: Math.min(30, lines.length),
    truncated: 0,
    node_count: lines.length,
  };
}
