/**
 * The company map, derived — pure functions only.
 *
 * Stage 3 (2026-08-29). The scan mission runs on the founder's machine because
 * the clone already lives here; what leaves is THIS file's output and nothing
 * else. The rule it exists to keep: paths, counts and digests go up — file
 * contents never do. The cloud enforces the same rule again at the door
 * (sessiontwin _shared/repo-scan.ts checkCompanyMap refuses a payload carrying
 * content keys), but a rule enforced only at the far end is a rule this side
 * never promised.
 *
 * Everything here is derived from `git ls-files` names and `git log` metadata.
 * No file is ever opened. That is not an optimisation — it is the privacy
 * sentence on the landing page, kept true by construction.
 */

/**
 * The plane's two bounds on a map, mirrored (F261): `COMPANY_MAP_MAX_BYTES`
 * (UTF-8 bytes of the JSON) and the longest string an area may carry before it
 * is refused as `map_carries_contents` — both in
 * sessiontwin/supabase/functions/_shared/repo-scan.ts. The plane is TypeScript
 * for Deno, so these are copies, and test/a-map-of-a-wide-repo-is-still-a-map
 * asks the plane's own checker whether they still agree.
 */
export const COMPANY_MAP_MAX_BYTES = 256 * 1024;
export const MAX_STRING_IN_AREA = 200;
export const OTHER_AREAS_PATH = "(other areas)";

const LANGUAGE_BY_EXT = Object.freeze({
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", tsx: "typescript", mts: "typescript",
  py: "python", rb: "ruby", go: "go", rs: "rust", java: "java",
  kt: "kotlin", swift: "swift", c: "c", h: "c", cc: "cpp", cpp: "cpp",
  cs: "csharp", php: "php", sql: "sql", sh: "shell", bash: "shell",
  css: "css", scss: "css", html: "html", md: "markdown", mdx: "markdown",
});

const TEST_HINT = /(^|\/)(tests?|__tests__|spec|specs)(\/|$)|\.(test|spec)\.[a-z]+$/i;
const CI_HINT = /^\.github\/workflows\//;
const DOC_HINT = /(^|\/)(docs?|documentation)(\/|$)|\.mdx?$/i;
const MANIFEST_NAMES = new Set([
  "package.json", "pyproject.toml", "cargo.toml", "go.mod", "gemfile",
  "pom.xml", "build.gradle", "requirements.txt", "composer.json",
]);

/**
 * The area a path belongs to: its top-level directory, except that a bare
 * `src/` is opened one level deeper — "src" as one blob hides exactly the
 * structure a company map exists to show. Root files map to ".".
 */
export function areaOf(path) {
  const p = String(path || "").replace(/^\.\//, "");
  const parts = p.split("/");
  if (parts.length === 1) return ".";
  if (parts[0] === "src" && parts.length > 2) return `src/${parts[1]}`;
  return parts[0];
}

function extOf(path) {
  const base = String(path).split("/").pop() || "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

/**
 * Group tracked file PATHS into areas with counts and flags.
 * @param {string[]} paths — from `git ls-files`, names only.
 */
export function deriveAreas(paths) {
  const areas = new Map();
  for (const raw of paths || []) {
    const path = String(raw || "").trim();
    if (!path) continue;
    const key = areaOf(path);
    if (!areas.has(key)) {
      areas.set(key, {
        path: key,
        files: 0,
        languages: {},
        tests: false,
        ci: false,
        docs: false,
        manifest: false,
      });
    }
    const a = areas.get(key);
    a.files += 1;
    const lang = LANGUAGE_BY_EXT[extOf(path)];
    if (lang) a.languages[lang] = (a.languages[lang] || 0) + 1;
    if (TEST_HINT.test(path)) a.tests = true;
    if (CI_HINT.test(path)) a.ci = true;
    if (DOC_HINT.test(path)) a.docs = true;
    if (MANIFEST_NAMES.has((path.split("/").pop() || "").toLowerCase())) a.manifest = true;
  }
  return [...areas.values()].sort((x, y) => y.files - x.files);
}

/** The dominant language of an area, or null — never a guess. */
export function dominantLanguage(area) {
  const entries = Object.entries(area?.languages || {});
  if (!entries.length) return null;
  entries.sort((a, b) => b[1] - a[1]);
  return entries[0][0];
}

/**
 * Fold `git log --name-only` output (already split into per-commit path lists)
 * into commits-per-area. The caller parses git; this stays pure.
 * @param {string[][]} commitsFiles — one array of paths per commit.
 */
export function activityByArea(commitsFiles) {
  const commits = new Map();
  for (const files of commitsFiles || []) {
    const touched = new Set((files || []).map(areaOf));
    for (const key of touched) {
      commits.set(key, (commits.get(key) || 0) + 1);
    }
  }
  return commits;
}

/**
 * Assemble the v1 map. Every field is derived; absent measurements are null,
 * never zero — a scan that could not read git history has not measured "no
 * activity" (§38).
 *
 * @param {{
 *   repo: string,
 *   paths: string[],
 *   commitsFiles?: string[][] | null,
 *   contributors?: number | null,
 *   graph?: { digest?: string, node_count?: number, builder?: string } | null,
 *   scannedAtIso: string,
 *   windowDays?: number,
 * }} input
 */
export function buildCompanyMap(input) {
  const areas = deriveAreas(input.paths);
  const activity = input.commitsFiles ? activityByArea(input.commitsFiles) : null;
  const windowDays = input.windowDays || 90;

  const row = (a) => ({
    path: a.path,
    files: a.files,
    language: dominantLanguage(a),
    tests: a.tests,
    ci: a.ci,
    docs: a.docs,
    manifest: a.manifest,
    // null when history was unreadable — unmeasured, not idle.
    commits_window: activity ? (activity.get(a.path) || 0) : null,
  });

  const assemble = (kept, folded) => ({
    schema: "sessiontwin.company_map.v1",
    repo: String(input.repo || ""),
    scanned_at: String(input.scannedAtIso || ""),
    totals: {
      files: (input.paths || []).length,
      areas: areas.length,
      areas_folded: folded.length,
      contributors: input.contributors ?? null,
      commits_window_days: activity ? windowDays : null,
    },
    graph: input.graph
      ? {
        digest: input.graph.digest || null,
        node_count: input.graph.node_count ?? null,
        builder: input.graph.builder || null,
      }
      : null,
    areas: folded.length ? [...kept.map(row), foldedRow(folded, input.commitsFiles)] : kept.map(row),
  });

  /* F261: a map the plane refuses is no map at all, and every Rescan would be
   * refused the same way. An area whose name is over the plane's string bound
   * would be read there as file contents, and the smallest areas past the byte
   * budget are the tail: both fold into one row whose counts still add up.
   * Measured spaced (JSON with indent), which is never smaller than the form
   * the store's own octet_length check reads. */
  const named = areas.filter((a) => a.path.length <= MAX_STRING_IN_AREA);
  let keep = named.length;
  for (;;) {
    const kept = named.slice(0, keep);
    const keptSet = new Set(kept);
    const map = assemble(kept, areas.filter((a) => !keptSet.has(a)));
    if (keep === 0 || Buffer.byteLength(JSON.stringify(map, null, 1), "utf8") <= COMPANY_MAP_MAX_BYTES) return map;
    keep = Math.floor(keep * 0.9);
  }
}

/** One row for the areas that did not fit — sums and "any", never a guess. */
function foldedRow(folded, commitsFiles) {
  const names = new Set(folded.map((a) => a.path));
  return {
    path: OTHER_AREAS_PATH,
    files: folded.reduce((s, a) => s + a.files, 0),
    language: null,
    tests: folded.some((a) => a.tests),
    ci: folded.some((a) => a.ci),
    docs: folded.some((a) => a.docs),
    manifest: folded.some((a) => a.manifest),
    // Commits that touched any folded area, each counted once.
    commits_window: commitsFiles
      ? commitsFiles.filter((files) => (files || []).some((p) => names.has(areaOf(p)))).length
      : null,
  };
}
