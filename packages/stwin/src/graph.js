// Code-graph integration — built into the runtime, never a user install step.
//
// Why this module exists:
//
//   The brief's CODE CONTEXT section needs a bounded map of where the goal
//   lives. That map used to require a separate Python tool (`graphifyy`).
//   Operators of morning / this runtime should not know that name — they run
//   our tools and the graph appears.
//
//   Default path: a zero-dependency Node indexer (`buildNativeGraph`) that
//   walks source, extracts symbols deterministically, and writes the same
//   `graphify-out/graph.json` shape `graphContext` already consumes.
//
//   Optional upgrade: if a `graphify` CLI is on PATH it is preferred (richer
//   AST). If it is absent or fails, native build runs. A mission never fails,
//   waits, or changes verdict because a graph is absent or thin.
//
// This module does the I/O. `compileBrief` stays pure over events and receives
// the already-compiled context through `opts.graph`.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, statSync, lstatSync, existsSync, readdirSync, utimesSync, renameSync, rmSync } from "node:fs";
import { join, relative, extname } from "node:path";
import { createHash } from "node:crypto";
// One durable whole-file write for the entire runtime — see src/atomic.js
// for what a bare temp-then-rename does not survive.
import { writeFileAtomicSync } from "./atomic.js";



const OUT_DIR = "graphify-out";
const GRAPH_FILE = "graph.json";

// Extensions we index. Not every language graphify supports — enough that a
// normal product repo gets useful CODE CONTEXT without an external tool.
const SOURCE_EXTS = new Set([
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".go", ".rs", ".java",
  ".rb", ".c", ".h", ".cpp", ".cs", ".kt", ".swift", ".php", ".sql", ".sh",
]);
const SKIP_DIRS = new Set([OUT_DIR, "node_modules", ".git", ".stwin", "dist", "build", "coverage"]);

/** Cap walk cost inside a blocking pre-launch path. */
const MAX_FILES = 400;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_NODES = 2000;

/**
 * Is the `graphify` CLI on PATH? Cheap, cached per process. Prefer it when
 * present; never required.
 * @param {(cmd:string,args:string[],opts:object)=>{status:number|null,error?:Error}} [runner]
 */
let _availCache;
export function graphifyAvailable(runner = spawnSync) {
  if (_availCache !== undefined) return _availCache;
  let r;
  try {
    r = runner("graphify", ["--version"], { encoding: "utf8", timeout: 10_000 });
  } catch {
    return (_availCache = false);
  }
  return (_availCache = !r.error && r.status === 0);
}

/** Reset the availability memo — tests only, since PATH changes between them. */
export function _resetGraphifyCache() { _availCache = undefined; }

/** Bounded walk of source paths under root (relative). */
function listSourceFiles(root) {
  const out = [];
  const walk = (dir) => {
    if (out.length >= MAX_FILES) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    // Stable order — digest must not depend on filesystem readdir order.
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= MAX_FILES) return;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(join(dir, e.name));
      } else {
        const ext = extname(e.name).toLowerCase();
        if (SOURCE_EXTS.has(ext)) out.push(join(dir, e.name));
      }
    }
  };
  walk(root);
  return out;
}

/** The newest mtime among source files under root, or 0 if none. */
function newestSourceMtime(root) {
  let newest = 0;
  for (const abs of listSourceFiles(root)) {
    try { newest = Math.max(newest, statSync(abs).mtimeMs); } catch { /* raced */ }
  }
  return newest;
}

/**
 * Mark the graph as verified-current by advancing its mtime, the one value
 * `graphState` reads to decide staleness. Called only after a builder has
 * succeeded over the present sources.
 *
 * The stamp is `max(now, newest source + 1ms)`, not `now`. macOS keeps mtimes
 * at sub-millisecond precision while `Date` truncates to whole milliseconds, so
 * a plain `new Date()` stamp can land *below* a source written in the same
 * millisecond — leaving the graph stale exactly when the build was fastest.
 * That is the rule-11 shape: a check that quietly stops checking on one input.
 *
 * Never throws: failing to touch leaves the graph stale, which is the safe
 * direction — it rebuilds next time rather than claiming a freshness it cannot
 * back.
 * @returns {boolean} whether the mtime was advanced
 */
function touchGraph(root, now = () => Date.now()) {
  const path = join(root, OUT_DIR, GRAPH_FILE);
  try {
    const stampMs = Math.max(now(), Math.ceil(newestSourceMtime(root)) + 1);
    const seconds = stampMs / 1000;
    utimesSync(path, seconds, seconds);
    return true;
  } catch {
    return false;
  }
}

/**
 * What the graph looks like on disk right now. Never throws — a broken or
 * absent graph is a fact reported, not an error raised.
 * @returns {{present:boolean, path:string, digest:string|null, nodeCount:number|null,
 *            mtimeMs:number|null, stale:boolean, reason:string}}
 */
export function graphState(root = process.cwd()) {
  const path = join(root, OUT_DIR, GRAPH_FILE);
  if (!existsSync(path)) {
    return { present: false, path, digest: null, nodeCount: null, mtimeMs: null, stale: true, reason: "no graph built yet" };
  }
  let raw, mtimeMs, parsed;
  try {
    raw = readFileSync(path, "utf8");
    mtimeMs = statSync(path).mtimeMs;
    parsed = JSON.parse(raw);
  } catch (e) {
    return { present: false, path, digest: null, nodeCount: null, mtimeMs: null, stale: true,
             reason: `graph unreadable: ${String(e.message || e).split("\n")[0].slice(0, 80)}` };
  }
  const digest = createHash("sha256").update(raw).digest("hex").slice(0, 12);
  const nodeCount = Array.isArray(parsed.nodes) ? parsed.nodes.length : null;
  const newest = newestSourceMtime(root);
  const stale = newest > mtimeMs;
  return {
    present: true, path, digest, nodeCount, mtimeMs,
    stale, reason: stale ? "a source file is newer than the graph" : "fresh",
  };
}

/**
 * Extract symbol labels from one source file. Deterministic regexes — not a
 * full AST, and not claimed as one. Good enough for CODE CONTEXT ranking.
 */
function extractSymbols(rel, text, ext) {
  const hits = [];
  const push = (label, line) => {
    if (!label || hits.length >= 40) return;
    hits.push({ label, line });
  };
  const lines = text.split(/\r?\n/);

  if ([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx"].includes(ext)) {
    for (let i = 0; i < lines.length; i++) {
      const L = lines[i];
      let m;
      if ((m = L.match(/^\s*(?:export\s+)?(?:async\s+)?function\s+\*?\s*([A-Za-z_$][\w$]*)/))) push(`${m[1]}()`, i + 1);
      else if ((m = L.match(/^\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/))) push(`${m[1]}`, i + 1);
      else if ((m = L.match(/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(|function\b)/))) push(`${m[1]}()`, i + 1);
      else if ((m = L.match(/^\s*export\s+(?:async\s+)?function\s+\*?\s*([A-Za-z_$][\w$]*)/))) push(`${m[1]}()`, i + 1);
    }
  } else if (ext === ".py") {
    for (let i = 0; i < lines.length; i++) {
      const L = lines[i];
      let m;
      if ((m = L.match(/^\s*(?:async\s+)?def\s+([A-Za-z_][\w]*)\s*\(/))) push(`${m[1]}()`, i + 1);
      else if ((m = L.match(/^\s*class\s+([A-Za-z_][\w]*)\s*[:(]/))) push(`${m[1]}`, i + 1);
    }
  } else if (ext === ".go") {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^func\s+(?:\([^)]+\)\s+)?([A-Za-z_][\w]*)\s*\(/);
      if (m) push(`${m[1]}()`, i + 1);
    }
  } else if (ext === ".rs") {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_][\w]*)\s*(?:<[^>]*>)?\s*\(/);
      if (m) push(`${m[1]}()`, i + 1);
    }
  } else if ([".java", ".kt", ".cs", ".swift"].includes(ext)) {
    for (let i = 0; i < lines.length; i++) {
      const L = lines[i];
      let m;
      if ((m = L.match(/\b(?:class|interface|struct|enum)\s+([A-Za-z_][\w]*)/))) push(`${m[1]}`, i + 1);
      else if ((m = L.match(/\b(?:public|private|protected|internal|fun|func)\s+(?:static\s+)?(?:[\w<>\[\]]+\s+)?([A-Za-z_][\w]*)\s*\(/))) {
        if (!["if", "for", "while", "switch", "catch", "return"].includes(m[1])) push(`${m[1]}()`, i + 1);
      }
    }
  } else if (ext === ".rb") {
    for (let i = 0; i < lines.length; i++) {
      const L = lines[i];
      let m;
      if ((m = L.match(/^\s*def\s+([A-Za-z_][\w?!]*)/))) push(`${m[1]}()`, i + 1);
      else if ((m = L.match(/^\s*class\s+([A-Za-z_][\w]*)/))) push(`${m[1]}`, i + 1);
    }
  }

  // Always include the file itself so a goal that names a path still matches.
  return hits;
}

/**
 * Zero-dependency graph build. Same on-disk shape as graphify's graph.json so
 * `graphContext` / brief / report stay unchanged.
 * @returns {{ok:boolean, built:boolean, reason:string, digest?:string, nodeCount?:number, buildMs?:number}}
 */
export function buildNativeGraph(root = process.cwd(), { now = () => Date.now(), force = false } = {}) {
  const before = graphState(root);
  if (before.present && !before.stale && !force) {
    return { ok: true, built: false, reason: "graph is fresh", digest: before.digest, nodeCount: before.nodeCount };
  }

  const t0 = now();
  const files = listSourceFiles(root);
  if (!files.length) {
    return { ok: false, built: false, reason: "no indexable source files" };
  }

  const nodes = [];
  const links = [];
  const idOf = (key) => createHash("sha256").update(key).digest("hex").slice(0, 12);

  for (const abs of files) {
    if (nodes.length >= MAX_NODES) break;
    let st;
    try { st = statSync(abs); } catch { continue; }
    if (st.size > MAX_FILE_BYTES) continue;

    let text;
    try { text = readFileSync(abs, "utf8"); } catch { continue; }
    const rel = relative(root, abs).split("\\").join("/");
    const ext = extname(abs).toLowerCase();
    const fileId = idOf(`file:${rel}`);
    nodes.push({
      id: fileId,
      label: rel,
      source_file: rel,
      source_location: "L1",
    });

    const symbols = extractSymbols(rel, text, ext);
    let prevSym = null;
    for (const sym of symbols) {
      if (nodes.length >= MAX_NODES) break;
      const sid = idOf(`sym:${rel}:${sym.label}:${sym.line}`);
      nodes.push({
        id: sid,
        label: sym.label,
        source_file: rel,
        source_location: `L${sym.line}`,
      });
      links.push({ source: fileId, target: sid, relation: "contains" });
      if (prevSym) links.push({ source: prevSym, target: sid, relation: "same_file" });
      prevSym = sid;
    }
  }

  if (!nodes.length) {
    return { ok: false, built: false, reason: "no indexable symbols found" };
  }

  // Stable serialization — same tree ⇒ same digest bytes.
  nodes.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  links.sort((a, b) =>
    String(a.source).localeCompare(String(b.source))
    || String(a.target).localeCompare(String(b.target))
    || String(a.relation).localeCompare(String(b.relation)));

  const body = JSON.stringify({ nodes, links, directed: true, builder: "stwin-native" });
  const outDir = join(root, OUT_DIR);
  mkdirSync(outDir, { recursive: true });
  writeFileAtomicSync(join(outDir, GRAPH_FILE), body);

  const after = graphState(root);
  return {
    ok: after.present,
    built: true,
    reason: after.present ? "built (native)" : "native build wrote an unreadable graph",
    digest: after.digest,
    nodeCount: after.nodeCount,
    buildMs: now() - t0,
  };
}

/**
 * Build (or rebuild) the graph if missing or stale. Prefers graphify when on
 * PATH; otherwise (or on failure) uses the built-in native indexer. Never
 * asks the operator to install anything.
 *
 * `selfIgnore` says what was done to keep the graph out of the user's work:
 * `{action, state, detail}`. action is what was carried out: "wrote",
 * "appended" or "none". state is "IGNORED" (git ignores the graph), "TRACKED"
 * (the user's, left alone), "ABSENT" (no graphify-out/ was built), "NOT_IGNORED"
 * (git answered, and the graph is neither tracked nor ignored: the runtime's
 * write failed, or an ignore file it left alone does not cover the graph) or
 * "UNKNOWN" (git could not answer).
 * `detail` names why; for NOT_IGNORED and UNKNOWN the same line goes to stderr
 * once per root.
 * @returns {{ok:boolean, built:boolean, reason:string, digest?:string, nodeCount?:number, buildMs?:number, builder?:string, selfIgnore:{action:string, state:string, detail:string}}}
 */
export function ensureGraph(root = process.cwd(), { astOnly = true, force = false, runner = spawnSync, now = () => Date.now() } = {}) {
  // Decided BEFORE either builder runs: whether the directory is the runtime's
  // to ignore. After a build it usually exists, so "did we create it" can
  // only be read now. Asked on the fresh path too, so a graph an earlier version
  // left untracked in the tree stops counting as work on the next launch.
  const plan = planSelfIgnore(root);
  let result;
  try {
    const before = graphState(root);
    if (before.present && !before.stale && !force) {
      result = { ok: true, built: false, reason: "graph is fresh", digest: before.digest, nodeCount: before.nodeCount };
    } else {
      result = buildGraph(root, { astOnly, runner, now });
    }
    return result;
  } finally {
    const selfIgnore = applySelfIgnore(root, plan);
    reportSelfIgnore(root, selfIgnore);
    if (result) result.selfIgnore = selfIgnore;
  }
}

// ── The graph is the runtime's file, not the user's work ──────────────────
//
// MEASURED 2026-10-08: `graphify-out/graph.json` written here into the user's
// repository showed as `?? graphify-out/`, an agent's `git add -A` committed
// it, and that commit alone satisfied the synthesised `work` outcome
// (`changes_under ["."]`): VerificationVerdict work PASS "changed:
// graphify-out/graph.json" for a mission that did nothing. Guarded by
// test/the-code-graph-is-not-the-work.test.js.
//
// The fix is local to the directory: a `graphify-out/.gitignore` holding `*`
// ignores every file in it, itself included, so `git status` stays clean and
// `git add -A` cannot stage it — without touching any file the user owns.
// A `graphify-out/.gitignore` that is already there is the user's: it is never
// replaced, and when it does not ignore graph.json one line is appended that does.
//
// The boundary: a `graphify-out/` the user TRACKS is the user's, and nothing is
// written into it. Ownership is asked of git, read-only, with no program the
// repository names allowed to run (the same three `-c` flags as
// `GIT_NO_PROGRAMS` in src/verify.js; `ls-files` and `check-ignore` read the
// index and the ignore files and run no filter driver, so no filter override
// is needed). Git's exit 128 is NOT read as "nothing is tracked" unless git
// said the directory is not a repository: a corrupt index or a refused
// `safe.directory` also exit 128, and there the answer is UNKNOWN. When git
// cannot answer, the ignore file is written only if the runtime is about to
// create the directory itself — never into a directory that pre-existed and
// might be tracked — and the UNKNOWN is reported, never swallowed. A write or
// append that fails is reported too (NOT_IGNORED), and no report says a file
// was written before the write has returned.
//
// Nothing is written through a link. MEASURED 2026-10-09 (c1b2 verifier): a
// `graphify-out/.gitignore` that was a symbolic link got appended to through
// the link, on every ensure, into a file outside the repository — git does not
// read a symlinked .gitignore, so check-ignore stayed false and the plan said
// "append" each time. Both the directory and the file are now looked at with
// lstat: a graphify-out that is not a real directory, or an ignore file that is
// not a regular file, gets nothing written through it and the state git answers
// is reported. And a line the runtime appends is never appended a second time,
// even when a later line of the user's undoes it.
const SELF_IGNORE_FILE = ".gitignore";
const SELF_IGNORE_BODY =
  "# Written by stwin: the code graph is the runtime's index, not your work.\n" +
  "# Ignoring the whole directory keeps it out of `git status` and `git add -A`,\n" +
  "# so a commit made with those does not carry it into a verdict that grades\n" +
  "# what changed (a `git add -f` still can). To track the graph instead, delete\n" +
  "# this file and commit graphify-out/ in the same step: the runtime writes no\n" +
  "# ignore file into a graphify-out/ that git tracks, and writes this one again\n" +
  "# while git does not.\n" +
  "*\n";
const SELF_IGNORE_APPEND =
  "# Added by stwin: the code graph is the runtime's index, not your work.\n" +
  `/${GRAPH_FILE}\n`;
const GIT_READ_ONLY = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "submodule.recurse=false"];
const firstLine = (e) => String(e?.message || e).split("\n")[0];

/**
 * One read-only git question, asked in the C locale so the one stderr line
 * this module reads ("not a git repository") is not translated.
 * @returns {{status:number|null, stderr:string, failed?:string}}
 */
function askGit(root, args) {
  let r;
  try {
    r = spawnSync("git", [...GIT_READ_ONLY, ...args], {
      cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10_000,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
    });
  } catch (e) {
    return { status: null, stderr: "", failed: firstLine(e) };
  }
  if (r.error) return { status: null, stderr: "", failed: firstLine(r.error) };
  if (r.status === null) return { status: null, stderr: "", failed: `killed by ${r.signal || "a signal"}` };
  return { status: r.status, stderr: clip(String(r.stderr || "").trim().split("\n")[0]) };
}

/** git's first stderr line, whole: a path in it is the part that matters. Bounded only against a runaway line. */
const clip = (line, max = 1000) => (line.length > max ? `${line.slice(0, max)}…` : line);

/** What is at `p`, without following a link: "dir", "file", "absent" or "other" (a link, a socket…). Throws on EACCES and the like. */
function kindAt(p) {
  const s = lstatSync(p, { throwIfNoEntry: false });
  if (!s) return "absent";
  return s.isDirectory() ? "dir" : s.isFile() ? "file" : "other";
}

const NOT_A_REPO = /not a git repository/i;
const noAnswer = (what, r) => `git ${what} gave no answer (${r.failed ?? `exit ${r.status}${r.stderr ? `: ${r.stderr}` : ""}`})`;

/**
 * Is `graphify-out/` tracked in the repository at `root`?
 * @returns {{tracked:true|false|null, repo:boolean|null, detail:string}} tracked is null when git gave no answer
 */
function outDirTracked(root) {
  const r = askGit(root, ["ls-files", "--error-unmatch", "--", OUT_DIR]);
  if (r.status === 0) return { tracked: true, repo: true, detail: `${OUT_DIR}/ is tracked` };
  // 1: inside a work tree, nothing under the path is tracked.
  if (r.status === 1) return { tracked: false, repo: true, detail: `${OUT_DIR}/ is not tracked` };
  // 128 says only "fatal". Not a repository means nothing can be tracked; a
  // corrupt index or a refused safe.directory means git did not look.
  if (r.status === 128 && NOT_A_REPO.test(r.stderr)) return { tracked: false, repo: false, detail: "not a git repository" };
  return { tracked: null, repo: null, detail: `${noAnswer("ls-files", r)}; whether ${OUT_DIR}/ is tracked is UNKNOWN` };
}

/** Does git ignore graphify-out/graph.json? `ignored` is true / false / null (no answer). */
function graphIgnored(root) {
  const r = askGit(root, ["check-ignore", "-q", "--no-index", "--", `${OUT_DIR}/${GRAPH_FILE}`]);
  if (r.status === 0) return { ignored: true, detail: `git ignores ${OUT_DIR}/${GRAPH_FILE}` };
  if (r.status === 1) return { ignored: false, detail: `git does not ignore ${OUT_DIR}/${GRAPH_FILE}` };
  return { ignored: null, detail: `${noAnswer("check-ignore", r)}; whether ${OUT_DIR}/${GRAPH_FILE} is ignored is UNKNOWN` };
}

/**
 * What this ensure should do to keep the graph out of the user's work, decided
 * before any build. Never throws, never writes.
 *
 * `detail` holds only what is already true when the plan is made: what git
 * answered and, for a plan that does nothing, that nothing is done. What a
 * write or an append did is said by `applySelfIgnore`, after it has happened.
 * @returns {{action:"write"|"append"|"none", state:string|null, repo:boolean|null, detail:string}}
 *   state is final for "none"; for "write"/"append" it is null (settled after
 *   the action) or "UNKNOWN" (git gave no answer, and no write changes that).
 */
function planSelfIgnore(root) {
  const dir = join(root, OUT_DIR);
  const file = join(dir, SELF_IGNORE_FILE);
  const name = `${OUT_DIR}/${SELF_IGNORE_FILE}`;
  const none = (state, detail) => ({ action: "none", state, repo: null, detail });
  let dirKind, fileKind;
  try {
    dirKind = kindAt(dir);
    fileKind = dirKind === "dir" ? kindAt(file) : "absent";
  } catch (e) {
    return none("UNKNOWN", `${OUT_DIR}/ could not be inspected (${firstLine(e)}); nothing is written`);
  }
  if (dirKind !== "dir" && dirKind !== "absent") {
    // A link (or a file) where the directory should be. Git does not look
    // through a link, and whatever it points at is not the runtime's to write.
    const t = outDirTracked(root);
    if (t.tracked === true) return none("TRACKED", `${t.detail}; nothing is written into it`);
    return none("UNKNOWN", `${OUT_DIR} is not a directory (a symbolic link or a file), and git does not look through it, so whether ${OUT_DIR}/${GRAPH_FILE} is ignored is UNKNOWN; the runtime writes nothing through it`);
  }
  const existed = dirKind === "dir";
  try {
    if (existed && fileKind !== "absent") {
      const regular = fileKind === "file";
      // The runtime's own file, byte for byte, needs no git question at all —
      // but only a regular file: git does not read a .gitignore through a link.
      if (regular && readFileSync(file, "utf8") === SELF_IGNORE_BODY) return none("IGNORED", `the runtime's ${name} is in place`);
      const t = outDirTracked(root);
      if (t.tracked === true) return none("TRACKED", `${t.detail}; nothing is written into it`);
      if (t.tracked === null) return none("UNKNOWN", `${t.detail}; the existing ${name} is left as it is`);
      // Outside a repository git answers no check-ignore, so whether the file
      // covers the graph was never checked; IGNORED would be unmeasured.
      if (!t.repo) return none("UNKNOWN", `not a git repository, so git cannot say whether the existing ${name} ignores ${GRAPH_FILE}; it is left as it is`);
      const g = graphIgnored(root);
      if (g.ignored === true) return none("IGNORED", `the existing ${name} is left as it is; ${g.detail}`);
      if (g.ignored === null) return none("UNKNOWN", `${g.detail}; the existing ${name} is left as it is`);
      if (!regular) return none("NOT_IGNORED", `${t.detail}; the existing ${name} is not a regular file (a symbolic link or a directory), which git does not read as an ignore file; the runtime writes nothing through it; ${g.detail}`);
      return { action: "append", state: null, repo: true, detail: `${t.detail}; the existing ${name} does not ignore /${GRAPH_FILE}` };
    }
  } catch (e) {
    return none("UNKNOWN", `${name} unreadable: ${firstLine(e)}; nothing is written`);
  }
  const t = outDirTracked(root);
  if (t.tracked === true) return none("TRACKED", `${t.detail}; no ignore file is written into it`);
  if (t.tracked === false) return { action: "write", state: null, repo: t.repo, detail: t.detail };
  // No answer from git. Only a directory the runtime creates itself is
  // provably not the user's; the UNKNOWN is reported either way.
  return existed
    ? none("UNKNOWN", `${t.detail}; ${OUT_DIR}/ was already there, so no ignore file is written into it`)
    : { action: "write", state: "UNKNOWN", repo: null, detail: t.detail };
}

/**
 * Carry out the plan after the build, then say what happened. Never throws,
 * never replaces a file. Every clause about a write is added here, after the
 * write returned or threw, and the final state is what git then answers, not
 * what the file was meant to do.
 */
function applySelfIgnore(root, plan) {
  if (plan.action === "none") return { action: "none", state: plan.state, detail: plan.detail };
  const dir = join(root, OUT_DIR);
  const path = join(dir, SELF_IGNORE_FILE);
  const name = `${OUT_DIR}/${SELF_IGNORE_FILE}`;
  let action = "none";
  let did;
  let failed = false;
  try {
    // Looked at again, without following a link: the build ran in between.
    const dirKind = kindAt(dir);
    if (plan.action === "write" && dirKind === "absent") {
      // Nothing was built, so there is nothing to keep out of the work.
      return { action, state: plan.state ?? "ABSENT", detail: `${plan.detail}; no ${OUT_DIR}/ was built, so no ignore file was written` };
    }
    if (dirKind !== "dir") {
      return { action, state: "UNKNOWN", detail: `${plan.detail}; ${OUT_DIR} is not a directory after the build (a symbolic link or a file), and the runtime writes nothing through it` };
    }
  } catch (e) {
    return { action, state: "UNKNOWN", detail: `${plan.detail}; ${OUT_DIR}/ could not be inspected after the build (${firstLine(e)}), and nothing is written` };
  }
  try {
    if (plan.action === "write") {
      if (kindAt(path) !== "absent") {
        did = `a ${name} appeared during the build and was left as it is`;
      } else {
        // "wx" also refuses a link that appears in the meantime, dangling or not.
        writeFileSync(path, SELF_IGNORE_BODY, { flag: "wx" });
        action = "wrote"; did = `wrote ${name}`;
      }
    } else if (kindAt(path) !== "file") {
      did = `${name} is no longer a regular file, and the runtime writes nothing through it`;
    } else {
      const had = readFileSync(path, "utf8");
      if (had.split(/\r?\n/).some((l) => l.trim() === `/${GRAPH_FILE}`)) {
        // Already there and git still does not ignore the graph: a later line
        // undoes it, on purpose or not. Adding it again would only grow the file.
        did = `the line /${GRAPH_FILE} is already in ${name}, so it is not added again`;
      } else {
        const sep = had === "" || had.endsWith("\n") ? "" : "\n";
        writeFileSync(path, sep + SELF_IGNORE_APPEND, { flag: "a" });
        action = "appended"; did = `appended /${GRAPH_FILE} to the existing ${name}`;
      }
    }
  } catch (e) {
    failed = true;
    did = plan.action === "write"
      ? `writing ${name} failed (${firstLine(e)})`
      : `appending to ${name} failed (${firstLine(e)})`;
  }
  const detail = `${plan.detail}; ${did}`;
  // Git could not say whether the directory is tracked: no write settles that.
  if (plan.state === "UNKNOWN") return { action, state: "UNKNOWN", detail };
  if (plan.repo === false) {
    // Outside a repository git answers no check-ignore; only the runtime's
    // own write is known to ignore everything in the directory.
    return { action, state: action === "wrote" ? "IGNORED" : failed ? "NOT_IGNORED" : "UNKNOWN", detail };
  }
  const g = graphIgnored(root);
  const state = g.ignored === true ? "IGNORED" : g.ignored === false ? "NOT_IGNORED" : "UNKNOWN";
  return { action, state, detail: `${detail}; ${g.detail}` };
}

/** Say an UNKNOWN or a NOT_IGNORED once per root per process: ensureGraph runs on every brief. */
const _reported = new Set();
function reportSelfIgnore(root, { state, detail }) {
  if (state !== "UNKNOWN" && state !== "NOT_IGNORED") return;
  if (_reported.has(root)) return;
  _reported.add(root);
  try { process.stderr.write(`stwin graph: ${state}: ${detail}\n`); } catch { /* stderr closed: the result still carries it */ }
}

/** The build half of `ensureGraph`: graphify when present, else native. */
function buildGraph(root, { astOnly, runner, now }) {
  if (graphifyAvailable(runner)) {
    const args = ["update", ".", ...(astOnly ? ["--no-cluster"] : [])];
    const t0 = now();
    let r;
    try {
      r = runner("graphify", args, { cwd: root, encoding: "utf8", timeout: 300_000 });
    } catch (e) {
      r = { status: 1, error: e, stderr: String(e.message || e) };
    }
    if (!r.error && r.status === 0) {
      // graphify caches on content, `stale` is decided on mtime, and the two
      // disagree: when a source file's mtime moves without its content changing
      // — routine here, iCloud's fileproviderd rewrites mtimes on materialise —
      // graphify correctly writes nothing, so the file keeps its old mtime and
      // stays `stale` forever. `ensure` then reports "built" while every later
      // `status` reports stale, and every mission rebuilds a graph that was
      // already current. The successful run *is* the evidence the graph matches
      // the sources as of now, so record that in the one place staleness reads.
      // Touch only after success: a failed run must stay stale and fall through.
      touchGraph(root);
      const after = graphState(root);
      if (after.present) {
        return {
          ok: true, built: true, builder: "graphify",
          reason: "built",
          digest: after.digest, nodeCount: after.nodeCount, buildMs: now() - t0,
        };
      }
    }
    // Fall through to native — graphify failed or wrote nothing.
  }

  const native = buildNativeGraph(root, { now, force: true });
  if (native.ok) return { ...native, builder: "native" };
  return native;
}

/**
 * Should this ensure result be appended as GraphIndexed?
 * True when the digest is new to the ledger — including the common case where
 * morning doctor (or a prior `graph ensure` before `start`) built on disk but
 * never wrote an event.
 */
export function shouldRecordGraphIndex(existingDigest, result) {
  if (!result?.ok || !result.digest) return false;
  return Boolean(result.built || existingDigest !== result.digest);
}

/**
 * Ledger payload for GraphIndexed, including ranked CODE CONTEXT lines so
 * morning sync / cloud workers can inject them mid-mission.
 */
export function graphIndexEventPayload(root, goal, result) {
  if (!result?.ok) return null;
  const ctx = graphContext(root, goal);
  return {
    digest: result.digest,
    nodeCount: result.nodeCount,
    buildMs: result.buildMs ?? 0,
    code_context: ctx?.lines?.length ? {
      digest: ctx.digest,
      lines: ctx.lines,
      shown: ctx.shown,
      truncated: ctx.truncated,
      node_count: ctx.nodeCount,
    } : null,
  };
}

/** Goal → the keywords the CODE CONTEXT ranks against. Deterministic.
 *  Stopwords are dropped because substring matching makes them landmines:
 *  "the" lives inside "other.py" and would drag every file into scope. */
const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "into", "that", "this", "are", "was",
  "fix", "add", "make", "use", "all", "not", "off", "our", "its", "then",
]);
function keywords(goal) {
  const words = String(goal || "").toLowerCase().match(/[a-z_][a-z0-9_]{2,}/g) || [];
  return [...new Set(words.filter((w) => !STOPWORDS.has(w)))];
}

/**
 * A finished mission's own archive is not context for the next one.
 *
 * MEASURED 2026-08-22 (morning/test/overnight-recovery.test.js OV1). When a
 * repo runs a SECOND mission, `archiveTerminalLedger` leaves the first one at
 * `.stwin.<phase>-<id>-<ts>/` in the working tree. The native walker at
 * `walkSources` already skips every dot-directory, so it never saw them — but
 * the `graphify` CLI is preferred when on PATH, and it decides by `.gitignore`.
 * This repo happens to list `.stwin.completed-*`; a stranger's repo does not,
 * so mission one's `brief.md` was indexed and handed to mission two as context:
 *
 *   - MISSION mi_… — FIRST GOAL alpha — .stwin.completed-…/brief.md:L1
 *
 * That is the previous mission's GOAL, in the next mission's briefing. It never
 * touched a verdict — the ledger and the verifier are separate — but a worker
 * reading "the goal was alpha" while working on beta is being told something
 * about its own task that is not true.
 *
 * Filtered on READ rather than fixed by writing an ignore file into the
 * founder's repository: the runtime has no business editing the repo it governs to make
 * its own output cleaner, and a read-side rule holds no matter which builder
 * produced the graph or what the repo's ignore rules say.
 */
function notArchivedMission(node) {
  const where = String(node?.source_file || node?.file || "");
  return !/(^|[/\\])\.stwin\.[^/\\]*[/\\]/.test(where);
}

/**
 * A bounded, DETERMINISTIC slice of the graph relevant to the goal — the
 * `CODE CONTEXT` section a joining participant reads instead of grepping the
 * whole tree. No model, no query LLM: it ranks nodes whose label or file
 * mentions a goal keyword by their degree in the graph, breaks ties by id, and
 * takes the top `budget`. Same graph + same goal ⇒ same bytes, which is why
 * `compileBrief` can stay byte-for-byte deterministic while carrying it.
 *
 * @returns {{digest:string, lines:string[], nodeCount:number, shown:number, truncated:number}|null}
 */
export function graphContext(root, goal, { budget = 30 } = {}) {
  const st = graphState(root);
  if (!st.present) return null;
  let g;
  try { g = JSON.parse(readFileSync(st.path, "utf8")); } catch { return null; }
  const nodes = (Array.isArray(g.nodes) ? g.nodes : []).filter(notArchivedMission);
  const edges = Array.isArray(g.links) ? g.links : Array.isArray(g.edges) ? g.edges : [];
  if (!nodes.length) return null;

  const degree = new Map();
  for (const e of edges) {
    degree.set(e.source, (degree.get(e.source) || 0) + 1);
    degree.set(e.target, (degree.get(e.target) || 0) + 1);
  }
  const kws = keywords(goal);
  const hay = (n) => `${n.label || ""} ${n.source_file || ""}`.toLowerCase();
  const relevant = kws.length ? nodes.filter((n) => kws.some((k) => hay(n).includes(k))) : nodes;

  // Stable sort: degree desc, then id asc — no ties left to chance.
  const ranked = relevant
    .map((n) => ({ n, d: degree.get(n.id) || 0 }))
    .sort((a, b) => b.d - a.d || String(a.n.id).localeCompare(String(b.n.id)));

  const shown = ranked.slice(0, budget);
  const lines = shown.map(({ n, d }) => {
    const where = n.source_file ? ` — ${n.source_file}${n.source_location ? `:${n.source_location}` : ""}` : "";
    return `- ${n.label || n.id}${where}  [${d} links]`;
  });
  return { digest: st.digest, lines, nodeCount: nodes.length, shown: shown.length, truncated: Math.max(0, ranked.length - shown.length) };
}

/** Conservative baseline: one blind grep+read ≈ this many tokens avoided per graph node shown. */
export const GRAPH_TOKENS_PER_NODE = 2500;

/**
 * Estimated tokens saved by showing graph context instead of exploratory reads.
 * Returns null when there is nothing to measure — never 0 pretending to be data.
 * @param {{ shown?: number }|null|undefined} ctx
 * @returns {number|null}
 */
export function estimateGraphTokenSavings(ctx) {
  if (!ctx || typeof ctx.shown !== "number" || ctx.shown <= 0) return null;
  return ctx.shown * GRAPH_TOKENS_PER_NODE;
}
