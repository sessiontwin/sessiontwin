/**
 * THE ROSTER AGENT A HIRE NAMES, HANDED TO THE PARTICIPANT — OR REFUSED BY NAME.
 *
 * Design: sessiontwin-workspace docs/launch/integration/ROSTER-WIRING.md. The
 * cloud stores one roster slug on the hire and the claim carries it as
 * `employee.roster_slug`. This end owns what that employee file SAYS: the slug
 * is resolved against this package's own `employees/agents/<slug>.md`, never
 * against agent text from the network, and the receipt records which text
 * (slug + sha256) the mission ran under.
 *
 * ── HOW IT REACHES THE PARTICIPANT, AND WHY NOT THE DESIGN'S FLAG ───────────
 *
 * The design (§3.2, option C) launches Claude Code with `--plugin-dir <derived
 * dir> --agent workforce:<slug>`, appended by stwin's `launch()`. The vendored
 * stwin does not do that: its `claude-code` adapter declares one appendable
 * flag, `resume`, and nothing else. The two ways around it without changing
 * stwin are both refused here on purpose:
 *
 *   · `participants.json` args, or an `"agent"` key in `.claude/settings*.json`
 *     — both live in the tree the participant edits, so the participant would
 *     choose its successor's agent ("a worker that can choose its successor's
 *     flags is a worker that can disarm what watches it", stwin
 *     participant.js), and the settings files are the ones stwin reads for its
 *     governance hooks. Not this module's to write.
 *
 * So, until stwin declares an agent flag (ROSTER-WIRING §6 Step 4), the agent
 * travels the way the employee skill already does:
 *
 *   <repo>/.claude/agents/<slug>.md          the DERIVED file — frontmatter
 *                                            minus `isolation` and `memory`,
 *                                            body byte-identical (a project
 *                                            agent to Claude Code)
 *   <repo>/.claude/morning-roster/scripts/<slug>/…
 *                                            the role's shipped checkers, where
 *                                            the body's own `find .` fallback
 *                                            looks for them
 *   brief §REPOSITORY                        a pointer to the file, by path and
 *                                            hash — the one document a
 *                                            participant is guaranteed to read
 *
 * and the receipt says so: `delivery: "repo-file+brief-pointer"`,
 * `main_thread_agent: false`. Whether a model, so briefed, works BY the file
 * is NOT_MEASURED (ROSTER-WIRING §8 T0 has not been run); the receipt must
 * never let an eval read this arm as the `--agent` arm.
 *
 * `isolation: worktree` and `memory: project` are removed because both move
 * writes away from the one checkout stwin grades (§3.2, R3, R4): a delegated
 * run of this file as a subagent would otherwise edit a worktree nobody grades.
 *
 * ── WHAT IS NEVER SILENT ────────────────────────────────────────────────────
 *
 * No slug is the path before this existed: nothing written, no line, no
 * `agent` on the receipt. Any OTHER outcome that does not bind — a value that
 * is not a slug, a slug this install does not ship, a name the repository
 * already uses for its own agent — is a REFUSAL with a named reason: a loud
 * line and `applied: false` on the receipt. The mission still runs, with the
 * department template (§7.6: version skew is a thinner brief, not a refusal of
 * the work). Rule 11: "silently ignored" would make a refused slug read on the
 * receipt exactly like no slug at all.
 *
 * ── WHAT IT DELETES, AND ON WHOSE WORD ──────────────────────────────────────
 *
 * The next claim removes what this one wrote, so mission one's agent never
 * briefs mission two. The record of what was written is kept in MORNING'S OWN
 * STATE (`<morning-home>/roster/deliveries/<hash of the repo's realpath>.json`),
 * never in the tree the participant edits. The first version kept it at
 * `.claude/morning-roster/manifest.json` — a path stwin's protected-path list
 * does not cover — and a planted manifest made morning delete
 * `.claude/settings.json` and, through a symlinked `.claude/link`, a file
 * outside the repository: morning deleting for the participant what the
 * participant may not delete itself. No file in the repository is read as a
 * deletion list now. Even morning's own record is held to what a binding can
 * have written: `.claude/agents/<slug>.md` and files under
 * `.claude/morning-roster/scripts/<slug>/`, for the record's own valid slug,
 * reached through real directories only (every component lstat'ed, no
 * symlink), removed only while their bytes are the bytes it wrote; and a
 * directory only if this machine created it and it is empty.
 *
 * Never throws.
 */
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { morningHome } from "./paths.js";

/** Same shape the plane enforces on `agents.roster_slug` (ROSTER-WIRING §6 Step 2). */
export const ROSTER_SLUG = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;

/** How the agent text reaches the participant today. See the header. */
export const ROSTER_DELIVERY = "repo-file+brief-pointer";

/** Why it is not the main thread's agent, in the words the receipt carries. */
export const MAIN_THREAD_WHY = "the vendored stwin's claude-code adapter declares no agent flag, so the participant "
  + "is launched without --agent; the file is a project agent and the brief points at it (ROSTER-WIRING §6 Step 4 not landed)";

/**
 * The largest agent file, and the largest checker script, this machine will
 * copy into a repository. The shipped roster's largest file is ~78 KB; a file
 * many times that is not an agent text, and is refused rather than copied.
 */
export const ROSTER_AGENT_MAX_BYTES = 512 * 1024;

/** Keys removed from the derived frontmatter, and the receipt's word for each. */
const STRIPPED_KEYS = [["isolation", "-isolation"], ["memory", "-memory"]];

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = join(HERE, "..");

/** The roster this package ships: `<package>/employees`. */
export function defaultRosterRoot() {
  return join(PACKAGE_ROOT, "employees");
}

function morningVersion() {
  try { return JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")).version || "UNKNOWN"; }
  catch { return "UNKNOWN"; }
}

const sha256 = (b) => createHash("sha256").update(b).digest("hex");

function lstatOrNull(p) {
  try { return lstatSync(p); } catch { return null; }
}

/** The repository as one canonical path: the record's key, and the base every walk starts from. */
function canonicalRepo(repo) {
  try { return realpathSync(repo); } catch { return resolve(String(repo || "")); }
}

/** The directory, under `.claude/`, that holds a role's checker scripts. */
const SCRIPTS_DIR = [".claude", "morning-roster", "scripts"];

/**
 * Where this machine records what it delivered into `repo`: in its own state
 * directory, keyed by the repository's realpath — never in the tree the
 * participant edits (see the header).
 *
 * @param {string} repo
 * @param {{home?: string}} [opts]  morning's state directory; `morningHome()` by default
 */
export function rosterDeliveryRecordPath(repo, { home } = {}) {
  const key = sha256(canonicalRepo(repo)).slice(0, 32);
  return join(home || morningHome(), "roster", "deliveries", `${key}.json`);
}

/** morning's state dir, or null when it cannot be resolved (a bad MORNING_HOME). */
function stateHome(home) {
  if (home) return home;
  try { return morningHome(); } catch { return null; }
}

/** `a/b/c` as segments, or null if it is not a plain relative path (no `..`, `.`, empty, `\`, NUL). */
function plainSegments(rel) {
  if (typeof rel !== "string" || !rel || rel.includes("\\") || rel.includes("\0")) return null;
  const parts = rel.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return null;
  return parts;
}

/** May a record for `slug` name this file? Only what a binding writes. */
function deletableFile(parts, slug) {
  const s = parts.join("/");
  if (s === `.claude/agents/${slug}.md`) return true;
  const pre = [...SCRIPTS_DIR, slug];
  return parts.length > pre.length && pre.every((p, i) => parts[i] === p);
}

/** May a record for `slug` name this directory? Only one a binding can create. */
function deletableDir(parts, slug) {
  const s = parts.join("/");
  if ([".claude", ".claude/agents", ".claude/morning-roster", ".claude/morning-roster/scripts"].includes(s)) return true;
  const pre = [...SCRIPTS_DIR, slug];
  return parts.length >= pre.length && pre.every((p, i) => parts[i] === p);
}

/**
 * `base/parts…`, provided every component above the last is a REAL directory
 * (lstat: a symlink is not one), so nothing reached through it can be outside
 * `base`. Returns the absolute path and the last component's lstat, or null.
 */
function walkReal(base, parts) {
  let at = base;
  for (let i = 0; i < parts.length - 1; i += 1) {
    at = join(at, parts[i]);
    const st = lstatOrNull(at);
    if (!st || !st.isDirectory()) return null;
  }
  const abs = join(at, parts[parts.length - 1]);
  return { abs, st: lstatOrNull(abs) };
}

/** Empty directories this machine created, deepest first; any that holds anything stays. */
function removeCreatedDirs(base, dirs, slug) {
  const ordered = [...new Set(dirs)]
    .map((d) => plainSegments(d))
    .filter((parts) => parts && deletableDir(parts, slug))
    .sort((a, b) => b.length - a.length);
  for (const parts of ordered) {
    const w = walkReal(base, parts);
    if (!w || !w.st || !w.st.isDirectory()) continue;
    try {
      if (readdirSync(w.abs).length) continue;
      rmdirSync(w.abs);
    } catch { /* not provably empty — left alone */ }
  }
}

/**
 * Remove what a previous binding into `repo` wrote, by this machine's own
 * record, and only what the record may name (see the header). Returns whether
 * there was a record for this repository to apply, and the brief lines that
 * binding wrote (null when the record predates keeping them) — so the caller
 * can replace exactly those, and keep every other line this machine wrote
 * (a resumed mission's test-command lines: see `previous_brief_lines`).
 */
function clearPrevious(repo, home) {
  const none = { cleared: false, previous: [] };
  if (!home) return none;
  const rp = rosterDeliveryRecordPath(repo, { home });
  const st = lstatOrNull(rp);
  if (!st || !st.isFile()) return none;
  let rec = null;
  try { rec = JSON.parse(readFileSync(rp, "utf8")); } catch { rec = null; }
  const base = canonicalRepo(repo);
  // A record that is not this repository's, or names no valid slug, is not
  // applied — and not deleted either: it is not provably about this tree.
  if (!rec || rec.repo !== base || typeof rec.slug !== "string" || !ROSTER_SLUG.test(rec.slug)) return none;
  const previous = Array.isArray(rec.brief_lines) && rec.brief_lines.every((l) => typeof l === "string")
    ? rec.brief_lines
    : null;
  for (const f of Array.isArray(rec.files) ? rec.files : []) {
    if (typeof f?.sha256 !== "string") continue;
    const parts = plainSegments(f.path);
    if (!parts || !deletableFile(parts, rec.slug)) continue;
    const w = walkReal(base, parts);
    if (!w || !w.st || !w.st.isFile()) continue;
    try {
      if (sha256(readFileSync(w.abs)) === f.sha256) unlinkSync(w.abs);
    } catch { /* unreadable — not provably ours, left alone */ }
  }
  removeCreatedDirs(base, Array.isArray(rec.dirs) ? rec.dirs : [], rec.slug);
  try { rmSync(rp, { force: true }); } catch { /* best effort */ }
  return { cleared: true, previous };
}

/** Write the record atomically, 0600, under morning's state dir. */
function writeRecord(repo, home, record) {
  const rp = rosterDeliveryRecordPath(repo, { home });
  mkdirSync(dirname(rp), { recursive: true, mode: 0o700 });
  const tmp = `${rp}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  renameSync(tmp, rp);
  return rp;
}

/**
 * A directory chain under `base` that is safe to write into: every existing
 * component is a real directory, never a symlink a previous participant could
 * have planted to send this write somewhere else. Directories it creates are
 * appended to `created` (relative, `/`-joined) so they can be recorded.
 */
function safeDir(base, parts, created) {
  let at = base;
  for (let i = 0; i < parts.length; i += 1) {
    at = join(at, parts[i]);
    const st = lstatOrNull(at);
    if (st && !st.isDirectory()) return { ok: false, error: `${parts.slice(0, i + 1).join("/")} is not a directory` };
    if (!st) {
      mkdirSync(at);
      created.push(parts.slice(0, i + 1).join("/"));
    }
  }
  return { ok: true, dir: at };
}

/** Frontmatter block and body, or null. The body is every byte after the closing `---` line. */
function splitAgent(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) return null;
  return { frontmatter: m[1], body: text.slice(m[0].length) };
}

/** Drop the stripped top-level keys (and any indented continuation lines under them). */
function deriveFrontmatter(frontmatter) {
  const kept = [];
  const removed = [];
  let skipping = false;
  for (const line of frontmatter.split("\n")) {
    if (skipping && /^[ \t]/.test(line)) continue;
    skipping = false;
    const key = /^([A-Za-z_][\w-]*)\s*:/.exec(line)?.[1];
    const hit = key ? STRIPPED_KEYS.find(([k]) => k === key) : null;
    if (hit) {
      skipping = true;
      if (!removed.includes(hit[1])) removed.push(hit[1]);
      continue;
    }
    kept.push(line);
  }
  return { text: kept.join("\n"), removed: STRIPPED_KEYS.map(([, w]) => w).filter((w) => removed.includes(w)) };
}

/** Every regular file under a role's script dir, minus python caches. Symlinks are not followed. */
function scriptFiles(dir) {
  const out = [];
  const walk = (d) => {
    let names = [];
    try { names = readdirSync(d).sort(); } catch { return; }
    for (const n of names) {
      if (n === "__pycache__" || n.endsWith(".pyc")) continue;
      const p = join(d, n);
      const st = lstatOrNull(p);
      if (!st) continue;
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) out.push(p);
    }
  };
  walk(dir);
  return out;
}

function slugLabel(value) {
  if (typeof value === "string") return value;
  try { return JSON.stringify(value).slice(0, 80); } catch { return String(value).slice(0, 80); }
}

function refusal(slug, refused, reason, cleared, previous) {
  return {
    applied: false,
    slug,
    refused,
    reason,
    cleared,
    previous_brief_lines: previous,
    brief_lines: [],
    receipt: { slug, applied: false, refused, reason },
  };
}

/**
 * Resolve `employee.roster_slug` and hand that agent to the participant.
 *
 * @param {object|null} employee  the claim's employee (`roster_slug` absent or null ⇒ unbound)
 * @param {string} repo
 * @param {{root?: string, home?: string}} [opts]  the roster root (`<root>/agents/<slug>.md`;
 *   this package's by default) and morning's state directory, where the record of what was
 *   delivered is kept (`morningHome()` by default)
 * @returns {{applied: boolean, slug?: string, refused?: string, reason?: string, cleared: boolean,
 *   brief_lines: string[], previous_brief_lines: string[]|null, receipt: object|null, path?: string, source?: string,
 *   source_sha256?: string, body_sha256?: string, derived?: string[], delivery?: string,
 *   main_thread_agent?: boolean, scripts?: string[]}}
 */
export function materializeRosterAgent(employee, repo, { root = defaultRosterRoot(), home } = {}) {
  const state = stateHome(home);
  /* `previous_brief_lines`: the brief lines the binding just cleared wrote —
   * [] when nothing was cleared, null when a record was cleared that did not
   * keep them. The caller replaces exactly these in the brief, so a resumed
   * mission's other machine lines (its test-command lines) are kept. */
  let cleared = false;
  let previous = [];
  try { ({ cleared, previous } = clearPrevious(repo, state)); } catch { /* never throws */ }

  const has = employee && typeof employee === "object" && Object.prototype.hasOwnProperty.call(employee, "roster_slug");
  const value = has ? employee.roster_slug : undefined;
  if (value === undefined || value === null) {
    return { applied: false, cleared, previous_brief_lines: previous, brief_lines: [], receipt: null };
  }

  const version = morningVersion();
  const slug = slugLabel(value);
  if (typeof value !== "string" || !ROSTER_SLUG.test(value)) {
    return refusal(slug, "invalid_roster_slug",
      `${JSON.stringify(slug)} is not a roster slug (lowercase letters, digits and inner hyphens, at most 40)`, cleared, previous);
  }

  const agentsDir = join(root, "agents");
  const src = join(agentsDir, `${value}.md`);
  if (!lstatOrNull(agentsDir)?.isDirectory()) {
    return refusal(slug, "roster_not_shipped",
      `this morning ${version} carries no roster at ${agentsDir}, so ${value} cannot be resolved`, cleared, previous);
  }
  const sst = lstatOrNull(src);
  if (!sst || !sst.isFile()) {
    return refusal(slug, "unknown_roster_slug", `${value} is not in the roster shipped with morning ${version}`, cleared, previous);
  }
  if (sst.size > ROSTER_AGENT_MAX_BYTES) {
    return refusal(slug, "roster_agent_too_large",
      `employees/agents/${value}.md is ${sst.size} bytes, over the ${ROSTER_AGENT_MAX_BYTES}-byte cap — not an agent text`, cleared, previous);
  }

  let sourceBytes;
  try { sourceBytes = readFileSync(src); } catch (err) {
    return refusal(slug, "unreadable_roster_agent", `employees/agents/${value}.md could not be read: ${err.code || err.message}`, cleared, previous);
  }
  const text = sourceBytes.toString("utf8");
  const parts = splitAgent(text);
  if (!parts) {
    return refusal(slug, "unreadable_roster_agent", `employees/agents/${value}.md has no frontmatter block`, cleared, previous);
  }
  const bodySha = sha256(Buffer.from(parts.body, "utf8"));
  const derived = deriveFrontmatter(parts.frontmatter);
  const derivedBytes = Buffer.from(`---\n${derived.text}\n---\n${parts.body}`, "utf8");

  const base = canonicalRepo(repo);
  const destRel = `.claude/agents/${value}.md`;
  const dest = join(base, ".claude", "agents", `${value}.md`);
  if (lstatOrNull(dest)) {
    return refusal(slug, "repo_agent_exists",
      `the repository already has ${destRel}, and morning holds no record of writing it — it is left as it is`, cleared, previous);
  }
  if (!state) {
    return refusal(slug, "write_failed",
      "morning's state directory could not be resolved (MORNING_HOME), so a delivery could never be cleared — nothing written", cleared, previous);
  }

  // Everything to write, planned before anything is: [relative path parts, bytes].
  const plan = [[[".claude", "agents", `${value}.md`], derivedBytes]];
  const scriptRoot = join(root, "scripts", value);
  if (lstatOrNull(scriptRoot)?.isDirectory()) {
    for (const f of scriptFiles(scriptRoot)) {
      const size = lstatOrNull(f)?.size ?? 0;
      if (size > ROSTER_AGENT_MAX_BYTES) {
        return refusal(slug, "roster_agent_too_large",
          `${relative(root, f).split(sep).join("/")} is ${size} bytes, over the ${ROSTER_AGENT_MAX_BYTES}-byte cap`, cleared, previous);
      }
      let bytes;
      try { bytes = readFileSync(f); } catch (err) {
        return refusal(slug, "unreadable_roster_agent", `${relative(root, f)} could not be read: ${err.code || err.message}`, cleared, previous);
      }
      plan.push([[...SCRIPTS_DIR, value, ...relative(scriptRoot, f).split(sep)], bytes]);
    }
  }

  const created = [];
  const written = [];
  let recordPath = null;
  const undo = () => {
    for (const p of written) { try { rmSync(p, { force: true }); } catch { /* best effort */ } }
    removeCreatedDirs(base, created, value);
    if (recordPath) { try { rmSync(recordPath, { force: true }); } catch { /* best effort */ } }
  };
  try {
    // Directories first, each component lstat'ed (safeDir); then every target is
    // checked free; then the record — BEFORE any file, so a crash mid-delivery
    // still leaves a record the next claim can clear by; then the files.
    for (const [rel] of plan) {
      const d = safeDir(base, rel.slice(0, -1), created);
      if (!d.ok) { undo(); return refusal(slug, "write_failed", d.error, cleared, previous); }
    }
    for (const [rel] of plan.slice(1)) {
      if (lstatOrNull(join(base, ...rel))) {
        undo();
        return refusal(slug, "write_failed", `${rel.join("/")} already exists`, cleared, previous);
      }
    }
    const scripts = plan.slice(1).map(([rel]) => rel.join("/"));
    const scriptDir = `${SCRIPTS_DIR.join("/")}/${value}/`;
    const briefLines = [
      `Employee agent: you work as the roster agent \`${value}\`. Its full instructions are \`${destRel}\` `
        + `(body sha256 ${bodySha.slice(0, 12)}): read that file in full before acting and work by it. `
        + "This brief's contract and done-when still decide when the mission is done.",
      ...(scripts.length ? [`The checker scripts that agent names are under \`${scriptDir}\`.`] : []),
      "Work and commit on the current branch: do not create or switch branches or worktrees — only this checkout is graded.",
    ];
    // The brief lines ride on the record, so the next claim — a resumed
    // mission's included — replaces exactly these and no other machine line.
    recordPath = writeRecord(repo, state, {
      v: 1,
      repo: base,
      slug: value,
      files: plan.map(([rel, bytes]) => ({ path: rel.join("/"), sha256: sha256(bytes) })),
      dirs: created,
      brief_lines: briefLines,
      written_at: new Date().toISOString(),
    });
    for (const [rel, bytes] of plan) {
      const out = join(base, ...rel);
      writeFileSync(out, bytes, { flag: "wx", mode: 0o444 });
      written.push(out);
      chmodSync(out, 0o444);
    }
    // No read-back hash check here, on purpose: the derived text is built from
    // `parts.body` itself, so a check that re-split it could never refuse
    // (mutation-tested 2026-10-21: deleting it changed no test). What holds
    // "the participant reads the resolved body byte for byte" is the test that
    // re-splits the delivered file independently and compares it to the source
    // (test/a-roster-agent-reaches-the-participant.test.js), and the
    // participant's own hash on the receipt path.

    const receipt = {
      slug: value,
      applied: true,
      source: `employees/agents/${value}.md`,
      source_sha256: sha256(sourceBytes),
      body_sha256: bodySha,
      delivery: ROSTER_DELIVERY,
      main_thread_agent: false,
      main_thread_why: MAIN_THREAD_WHY,
      derived: derived.removed,
      morning_version: version,
    };
    return {
      applied: true,
      slug: value,
      cleared,
      previous_brief_lines: previous,
      path: join(repo, ".claude", "agents", `${value}.md`),
      source: receipt.source,
      source_sha256: receipt.source_sha256,
      body_sha256: bodySha,
      derived: derived.removed,
      delivery: ROSTER_DELIVERY,
      main_thread_agent: false,
      scripts,
      brief_lines: briefLines,
      receipt,
    };
  } catch (err) {
    undo();
    return refusal(slug, "write_failed", String(err?.message || err).slice(0, 200), cleared, previous);
  }
}

/**
 * The run-log line. `null` exactly when there was no slug — the old path
 * prints nothing; every other outcome prints.
 */
export function rosterAgentLine(out) {
  if (!out || (!out.applied && !out.refused)) return null;
  // A value that is not a slug is printed escaped, so it cannot carry a line
  // break (or anything else) into the run log as if it were morning's words.
  const label = typeof out.slug === "string" && ROSTER_SLUG.test(out.slug) ? out.slug : JSON.stringify(String(out.slug));
  if (out.applied) {
    return `roster: ${out.slug} · sha256 ${out.body_sha256.slice(0, 12)} · .claude/agents/${out.slug}.md`
      + `${out.derived?.length ? ` (${out.derived.join(" ")})` : ""}`
      + " — delivered as a project agent + brief pointer, not as the main-thread agent (stwin has no agent flag yet)";
  }
  if (out.refused === "unknown_roster_slug") {
    return `roster: ${label} UNKNOWN to morning ${morningVersion()} — this mission runs with the department template only`;
  }
  return `roster: ${label} REFUSED (${out.refused}: ${out.reason}) — this mission runs with the department template only`;
}
