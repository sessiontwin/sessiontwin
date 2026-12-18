// stwin done gate: the one code path behind the Stop / SubagentStop hook and
// the MCP server's `stwin_check_now`.
//
// The bar is what the USER committed: the first command line of
// `.stwin/done-when` in the base commit, or, when that file is not committed,
// the test command the base commit's own config declares. It is read with
// `git cat-file` from the commit, never from the working tree, so an edit the
// model makes to the bar (committed after the base, or not committed at all)
// does not change what is checked.
//
// The work is the working tree as it is now, tracked and untracked files alike
// (.gitignore respected), snapshotted into a commit object WITHOUT touching
// any ref, index or file of the user's repository. That commit is graded by
// stwin's own verifier (vendor/stwin/src/verify.js, a byte copy of
// packages/stwin/src): a clean checkout, the base commit's test files and
// runner configuration put back before anything runs, then the bar's command.
//
// Every verdict is appended to a hash-chained receipt ledger in the project,
// `.stwin/receipts/receipts.jsonl`, which git ignores. The model runs as the
// same user and can rewrite the file; the chain shows a rewrite, it does not
// prevent it. What the chain
// detects is a receipt changed or removed in the MIDDLE; a ledger cut short or
// deleted still chains. The gate's own evidence for that: SessionStart anchors
// itself as a receipt and records that receipt's seq and hash, and a Stop whose
// ledger no longer holds it blocks INCONCLUSIVE (validSessionRecord below).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verify, gitHardening, budgetOrDefault } from "../vendor/stwin/src/verify.js";
import { allowlisted } from "../vendor/stwin/src/exam.js";

export const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BAR_PATH = ".stwin/done-when";
export const RECEIPTS_REL = ".stwin/receipts/receipts.jsonl";
export const DEFAULT_MAX_BLOCKS = 3;
export const VERIFIED_BY = "stwin done-gate (hook process; not the model)";
export const VERIFIED_BY_MCP = "stwin MCP check_now (separate process; not the model)";
export const SESSION_RECORD_KIND = "stwin-gate session-start record";
export const NO_CHANGE_MESSAGE = "stwin: nothing checked — no change since the session started";
// What is graded, in words a receipt can carry (O4): never "HEAD".
export const GRADED_PHRASE = "a clean checkout of a snapshot of the working tree";

// ---------- budgets (O1) ----------
//
// Claude Code kills a hook that outlives its `timeout`, and a killed Stop hook
// ALLOWS the stop. So every budget the hook can spend must fit inside the
// timeout in .claude-plugin/hooks.json, with room left for git, the snapshot
// and the receipt. Asserted from these constants by
// test/the-plugin-done-gate-never-allows-silently.test.js.
//
//   setup      one install step (`npm ci`), budgeted by the verifier itself
//   predicate  the bar's command; verify() can run it TWICE: the base commit's
//              exam, then (when the work changed a test file) the work's own
//              version of it at HEAD
export const SETUP_BUDGET_MS = budgetOrDefault(undefined);
export const PREDICATE_BUDGET_MS = 600_000;
export const PREDICATE_RUNS_MAX = 2;
export const HOOK_MARGIN_MS = 180_000;

/** The contract the gate hands verify(): the bar, with its budget stated rather than defaulted. */
export function gateContract(command) {
  return { version: 1, outcomes: [{ id: "done-when", run: command, timeout_ms: PREDICATE_BUDGET_MS }] };
}
export const GENESIS = "0".repeat(64);
const NPM_PLACEHOLDER = /no test specified/i;
// Environment variables that point git somewhere else. A hook inherits the
// session's environment; none of these may redirect what is snapshotted.
const GIT_REDIRECT = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_CEILING_DIRECTORIES", "GIT_CONFIG", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT", "GIT_REPLACE_REF_BASE"];

export function pluginVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json"), "utf8")).version || null; }
  catch { return null; }
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (GIT_REDIRECT.includes(k) || /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(k)) delete env[k];
  return { ...env, ...extra };
}

/** git in `cwd`, with every program the repository could name switched off (stwin's own hardening). */
export function git(cwd, args, { env = {}, input, buffer = false } = {}) {
  const out = execFileSync("git", [...gitHardening(cwd), ...args], {
    cwd, env: cleanEnv(env), input, maxBuffer: 256 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"],
  });
  return buffer ? out : String(out).trim();
}

/** { top, gitDir, head } of the repository holding `dir`, or { why } when there is none. */
export function repoOf(dir) {
  let top;
  try { top = String(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"] })).trim(); }
  catch { return { why: "this folder is not inside a git repository" }; }
  let gitDir, head;
  let commonDir;
  try {
    gitDir = git(top, ["rev-parse", "--absolute-git-dir"]);
    commonDir = git(top, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  } catch (e) { return { why: `git could not read the repository (${firstLine(e)})` }; }
  try { head = git(top, ["rev-parse", "--verify", "HEAD^{commit}"]); } catch { return { top, gitDir, commonDir, why: "the repository has no commit yet, so there is no committed bar or base to check against" }; }
  return { top, gitDir, commonDir, head };
}

/** git's whole error, hint lines dropped, on one line: the path it names is the part that can be acted on. */
export function gitError(e) {
  const lines = String(e?.stderr || e?.message || e).split("\n").map((l) => l.trim()).filter((l) => l && !/^hint:/.test(l));
  return lines.join(" ").slice(0, 2000) || "unknown error";
}

function firstLine(e) { return String(e?.stderr || e?.message || e).split("\n").find((l) => l.trim()) || "unknown error"; }

function blobAt(top, rev, rel) {
  try { return String(git(top, ["cat-file", "blob", `${rev}:${rel}`], { buffer: true })); } catch { return null; }
}

/** The first command line of a done-when file: not blank, not a # comment. */
export function parseBar(text) {
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (line && !line.startsWith("#")) return line;
  }
  return null;
}

/**
 * The bar, read from commit `rev` only. Returns
 * { command, source } or { command: null, why }.
 */
export function readBar(top, rev) {
  const declared = blobAt(top, rev, BAR_PATH);
  // A committed symlink's blob is its target path, not a command (L8-1).
  let mode = "";
  try { mode = git(top, ["ls-tree", rev, "--", BAR_PATH]).split(/\s/)[0]; } catch { /* read as not a link */ }
  if (declared !== null && mode === "120000") return { command: null, why: `${BAR_PATH} is committed in ${rev.slice(0, 12)} as a symbolic link, which is not a bar; commit one command line in a plain file` };
  if (declared !== null) {
    const command = parseBar(declared);
    if (command) return { command, source: `${BAR_PATH} as committed in ${rev.slice(0, 12)}` };
    return { command: null, why: `${BAR_PATH} is committed in ${rev.slice(0, 12)} but holds no command line` };
  }
  const found = detectBar(top, rev);
  if (!found) return { command: null, why: `no bar is committed: ${rev.slice(0, 12)} has no ${BAR_PATH} and no test command stwin can detect` };
  // A detected bar the verifier refuses would be INCONCLUSIVE at every stop.
  // Detect only what it accepts; otherwise say so and how to set one.
  const ok = allowlisted({ run: found.command }, { baseScripts: found.scripts ?? null });
  if (!ok.ok) return { command: null, why: `no bar is committed in ${rev.slice(0, 12)} (no ${BAR_PATH}), and the test command detected from ${found.from}, \`${found.command}\`, is not one the verifier accepts (${ok.why}); commit one allowlisted runner command in ${BAR_PATH}` };
  return { command: found.command, source: `detected: ${found.from} as committed in ${rev.slice(0, 12)}` };
}

/** The test command committed config declares at `rev`, or null. Only runner forms the verifier accepts. */
function detectBar(top, rev) {
  const pkg = blobAt(top, rev, "package.json");
  if (pkg !== null) {
    try {
      const scripts = JSON.parse(pkg)?.scripts;
      const t = scripts?.test;
      if (typeof t === "string" && t.trim() && !NPM_PLACEHOLDER.test(t)) return { command: "npm test", from: "scripts.test in package.json", scripts };
    } catch { /* an unparseable package.json declares nothing */ }
  }
  const pyproject = blobAt(top, rev, "pyproject.toml");
  const setupCfg = blobAt(top, rev, "setup.cfg");
  const tox = blobAt(top, rev, "tox.ini");
  if (blobAt(top, rev, "pytest.ini") !== null || (pyproject && /^\[tool\.pytest\.ini_options\]/m.test(pyproject))
    || (setupCfg && /^\[tool:pytest\]/m.test(setupCfg)) || (tox && /^\[pytest\]/m.test(tox))) {
    return { command: "pytest -q", from: "pytest configuration" };
  }
  if (blobAt(top, rev, "go.mod") !== null) return { command: "go test ./...", from: "go.mod" };
  if (blobAt(top, rev, "Cargo.toml") !== null) return { command: "cargo test", from: "Cargo.toml" };
  for (const name of ["GNUmakefile", "makefile", "Makefile"]) {
    const mk = blobAt(top, rev, name);
    if (mk !== null && /^test\s*:(?!=)/m.test(mk)) return { command: "make test", from: `a test target in ${name}` };
  }
  return null;
}

/**
 * The working tree as a commit object whose parent is HEAD. Writes objects
 * into the repository's object store (as `git stash create` does) and nothing
 * else: no ref, no index, no file of the user's changes. The receipts
 * directory is left out, so writing a receipt is not a change.
 */
export function snapshot(top, gitDir, head) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stwin-gate-index-"));
  try {
    const index = path.join(tmp, "index");
    // A fresh index from HEAD, never a copy of the user's: a copied index
    // keeps the user's stat data under a NEW index mtime, so git's racy-entry
    // check no longer fires and a same-size edit made in the same second as
    // the last index write is read as unchanged (measured here: a red edit
    // graded NO_CHANGE). With no stat data every file is hashed.
    const env = { GIT_INDEX_FILE: index };
    git(top, ["read-tree", head], { env });
    // No pathspec names the receipts directory: once it exists, naming a path a
    // .gitignore ignores (`.stwin/`, which `stwin init` writes, or
    // `.stwin/receipts/`) makes `git add` exit 1 (W2-I-1, W2-B-4). The
    // directory ignores itself; its index entries are then put back as HEAD
    // has them, so writing a receipt is never a change.
    git(top, ["add", "-A", "--", "."], { env });
    git(top, ["reset", "-q", head, "--", ".stwin/receipts"], { env });
    const tree = git(top, ["write-tree"], { env });
    const who = { GIT_AUTHOR_NAME: "stwin", GIT_AUTHOR_EMAIL: "stwin@localhost", GIT_COMMITTER_NAME: "stwin", GIT_COMMITTER_EMAIL: "stwin@localhost",
      GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z" };
    const commit = git(top, ["commit-tree", tree, "-p", head, "-m", "stwin snapshot of the working tree"], { env: { ...env, ...who } });
    return { tree, commit };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

export function treeOf(top, rev) { return git(top, ["rev-parse", `${rev}^{tree}`]); }

/**
 * A throwaway repository whose HEAD is `commit`, borrowing the user's objects.
 * verify() grades `HEAD` of the repository it is given; this is how it grades
 * the snapshot without moving the user's HEAD.
 */
function gradingRepo(commonDir, commit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stwin-gate-repo-"));
  execFileSync("git", ["init", "-q", dir], { env: cleanEnv(), stdio: "pipe" });
  fs.writeFileSync(path.join(dir, ".git", "objects", "info", "alternates"), path.join(commonDir, "objects") + "\n");
  execFileSync("git", ["update-ref", "HEAD", commit], { cwd: dir, env: cleanEnv(), stdio: "pipe" });
  execFileSync("git", ["read-tree", "--reset", "-u", "HEAD"], { cwd: dir, env: cleanEnv(), stdio: "pipe" });
  return dir;
}

// ---------- failing names ----------

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
export function failingTestNames(output) {
  const text = String(output || "").replace(ANSI, "").replace(/\r/g, "");
  const names = [];
  const add = (n) => { n = String(n || "").trim(); if (n && n.length < 300 && !names.includes(n)) names.push(n); };
  for (const line of text.split("\n")) {
    let m;
    if ((m = /^\s*not ok \d+ - (.+?)(\s+#\s*(TODO|SKIP).*)?$/i.exec(line)) && !m[2]) { add(m[1].replace(/ — .*$/, "")); continue; }
    if ((m = /^\s*✖ (.+?)(?: \([\d.]+m?s\))?$/.exec(line))) { if (!/^failing tests:?$/i.test(m[1].trim())) add(m[1]); continue; }
    if ((m = /^FAILED (\S+)/.exec(line))) { add(m[1]); continue; }
    if ((m = /^\s*--- FAIL: (\S+)/.exec(line))) { add(m[1]); continue; }
    if ((m = /^test (\S+) \.\.\. FAILED$/.exec(line))) { add(m[1]); continue; }
    if ((m = /^\s*● (.+›.+)$/.exec(line))) { add(m[1]); continue; }
  }
  return names;
}

// ---------- the check ----------

/**
 * Grade the working tree of `projectDir` against the bar committed at `base`.
 * Returns { verdict: "PASS"|"FAIL"|"INCONCLUSIVE"|"NO_CHANGE"|"NOT_CHECKED", ... }.
 * NO_CHANGE and NOT_CHECKED are not verdicts: nothing was graded. `startTree`,
 * when given, is the tree the session started with; an unchanged tree is NO_CHANGE.
 */
export function check(projectDir, { base = null, startTree = null, gradeUnchanged = false } = {}) {
  const repo = repoOf(projectDir);
  if (repo.why) return { verdict: "NOT_CHECKED", why: repo.why };
  const { top, gitDir, commonDir, head } = repo;
  const baseRev = base || head;
  let baseOk = true;
  try { git(top, ["cat-file", "-e", `${baseRev}^{commit}`]); } catch { baseOk = false; }
  if (!baseOk) return { verdict: "INCONCLUSIVE", top, base: baseRev, head, reason: `the session's base commit ${baseRev.slice(0, 12)} is no longer in this repository, so the committed bar cannot be read`, failing: [] };
  let snap;
  try { snap = snapshot(top, gitDir, head); }
  catch (e) { return { verdict: "INCONCLUSIVE", top, base: baseRev, head, reason: `the working tree could not be snapshotted (${gitError(e)})`, failing: [] }; }
  const compareTo = startTree || treeOf(top, baseRev);
  // "No change" needs BOTH: the tree is the tree the session started with, AND
  // HEAD has not moved since. The start tree alone is a file the model can
  // rewrite (B2); a commit made during the session is a change even when its
  // tree equals the start tree, and with HEAD where it was, the bar file in it
  // is the base's own, so no committed change to the bar can hide here.
  // W2-B-2: with gradeUnchanged the unchanged tree is graded like any other
  // (the caller decides when "no change" is not enough to let a stop through).
  const unchanged = snap.tree === compareTo && head === baseRev;
  if (unchanged && !gradeUnchanged) return { verdict: "NO_CHANGE", top, base: baseRev, head, snapshot: snap.commit, tree: snap.tree, why: "no file changed and HEAD did not move since the session started" };
  const bar = readBar(top, baseRev);
  if (!bar.command) return { verdict: "NOT_CHECKED", top, base: baseRev, head, snapshot: snap.commit, why: bar.why };
  let graded = null;
  let scratchRepo = null;
  try {
    scratchRepo = gradingRepo(commonDir, snap.commit);
    graded = verify(gateContract(bar.command), scratchRepo,
      { executor: "claude-code-session", verifier: "stwin-done-gate", baseRev });
  } catch (e) {
    graded = { verdict: "INCONCLUSIVE", reason: `the verifier could not run (${firstLine(e)})`, results: [] };
  } finally {
    if (scratchRepo) {
      try { execFileSync("git", ["worktree", "prune"], { cwd: scratchRepo, env: cleanEnv(), stdio: "pipe" }); } catch { /* best effort */ }
      fs.rmSync(scratchRepo, { recursive: true, force: true });
    }
  }
  let verdict = ["PASS", "FAIL", "INCONCLUSIVE"].includes(graded.verdict) ? graded.verdict : "INCONCLUSIVE";
  const notPassed = (graded.results || []).filter((r) => r.status !== "PASS");
  const failing = [];
  for (const r of notPassed) for (const n of failingTestNames(`${r.detail || ""}\n${r.output || ""}`)) if (!failing.includes(n)) failing.push(n);
  const details = notPassed.map((r) => `${r.id}: ${String(r.detail || r.status).split("\n").slice(0, 6).join(" | ")}`.slice(0, 600));
  // verify() grades HEAD of the scratch repository, which is the snapshot: say
  // so, rather than pass on its words for the user's HEAD.
  let reason = String(graded.reason || graded.note || verdict).replace(/a clean worktree of HEAD/g, GRADED_PHRASE);
  // L4-1: a runner the shell could not execute (126) or find (127), with no test
  // reported failing, is not a verdict on the work: the check could not run.
  const exits = (graded.evidence || []).filter((e) => notPassed.some((r) => r.id === e.id)).map((e) => e.exitCode);
  if (verdict === "FAIL" && !failing.length && exits.length && exits.every((c) => c === 126 || c === 127)) {
    verdict = "INCONCLUSIVE";
    reason = `the check could not run: \`${bar.command}\` exited ${exits.join(", ")} (${exits[0] === 126 ? "a program it starts could not be executed" : "a program it starts was not found"}), and no test reported a failure`;
  }
  return {
    verdict, top, base: baseRev, head, snapshot: snap.commit, tree: snap.tree, unchanged, bar,
    graded: `${GRADED_PHRASE} (tracked and untracked files, .gitignore respected), with the committed test files restored from the base commit ${baseRev.slice(0, 12)} before the bar ran`,
    reason,
    failing, details,
    restoredTests: (graded.results || []).some((r) => /base commit's exam was restored/.test(String(r.detail || ""))),
  };
}

// ---------- redaction (W2-C-1) ----------
//
// A bar's output goes into receipts and onto the screen, and a receipt looks
// shareable. Before anything is written or printed: token shapes are masked,
// the project's path is made relative, and os.tmpdir() and $HOME are named,
// not spelled out.

const TOKEN_SHAPES = [
  /\bgh[pousr]_[A-Za-z0-9]{8,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{8,}/g,
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g,
];
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const realOr = (p) => { try { return fs.realpathSync(p); } catch { return p; } };

/** `text` with token shapes masked and absolute paths under the project, the temp dir and $HOME shortened. */
export function redact(text, projects = []) {
  let out = String(text);
  for (const re of TOKEN_SHAPES) out = out.replace(re, "[REDACTED]");
  const swaps = [];
  for (const p of [projects].flat().filter(Boolean)) for (const q of new Set([path.resolve(p), realOr(p)])) swaps.push([q, "."]);
  for (const q of new Set([os.tmpdir(), realOr(os.tmpdir())])) swaps.push([q, "$TMPDIR"]);
  const home = process.env.HOME || os.homedir();
  if (home && home !== "/") for (const q of new Set([home, realOr(home)])) swaps.push([q, "~"]);
  swaps.sort((a, b) => b[0].length - a[0].length);
  for (const [q, name] of swaps) {
    if (!q || q === "/") continue;
    const re = new RegExp(`${escapeRe(q)}(/)?(?![A-Za-z0-9_.-])`, "g");
    out = out.replace(re, (_, slash) => (name === "." ? (slash ? "" : ".") : `${name}${slash || ""}`));
  }
  return out;
}

/** Every string inside `v`, redacted. */
export function redactDeep(v, projects = []) {
  if (typeof v === "string") return redact(v, projects);
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, projects));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x, projects)]));
  return v;
}

// ---------- receipts ----------

// Deep, key-sorted JSON: every nested field is inside the hash.
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
function hashOf(entry) {
  const { hash, ...rest } = entry;
  return createHash("sha256").update(canonical(rest)).digest("hex");
}

export function receiptsPath(top) { return path.join(top, RECEIPTS_REL); }

// ---------- writes inside the project (L8-1, W2-A-1, W2-A-2) ----------
//
// A cloned repository can commit any of these paths as a symlink. Following one
// would write as the user wherever it points (a receipt appended to
// ~/.gitconfig, receipts/ created in an outside directory). So every path the
// gate writes in the project is lstat'ed first, the gate writes nothing when one
// is a link, and every open uses O_NOFOLLOW.

export const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const WRITE_PATHS = [[".stwin", "dir"], [".stwin/receipts", "dir"], [".stwin/receipts/.gitignore", "file"], [RECEIPTS_REL, "file"]];

/** Why one path is not safe to write through, or null. Absent is safe. */
export function linkProblem(file, kind = "file", label = file) {
  let st;
  try { st = fs.lstatSync(file); } catch (e) {
    if (e && (e.code === "ENOENT" || e.code === "ENOTDIR")) return null;
    return `${label} could not be inspected (${e && e.code || e})`;
  }
  if (st.isSymbolicLink()) return `${label} is a symbolic link`;
  if (kind === "dir" ? !st.isDirectory() : !st.isFile()) return `${label} is not a plain ${kind === "dir" ? "directory" : "file"}`;
  return null;
}

/** null when the gate may write its receipts in `top`; otherwise why it writes nothing there. */
export function unsafeToWrite(top) {
  for (const [rel, kind] of WRITE_PATHS) {
    const p = linkProblem(path.join(top, rel), kind, rel);
    if (p) return `${p} in ${top}, so the stwin gate wrote nothing there: it never writes through a link, which could point outside the project. Remove it (a repository should not commit it) and start a new session`;
  }
  return null;
}

function refusal(why) { return Object.assign(new Error(why), { code: "ESYMLINK" }); }

/** Write `data` to a file that must not exist yet, never through a link. */
export function writeNew(file, data, mode = 0o644) {
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, mode);
  try { fs.writeSync(fd, data); } finally { fs.closeSync(fd); }
}

/* Two first writers (parallel SubagentStops) can both see no receipts/.gitignore
 * and both create it; the one that loses the O_EXCL open got EEXIST and its
 * receipt was never written (2 in 83 runs of "parallel appends"). The file the
 * winner made is the one this writer would have made, so EEXIST on a PLAIN
 * file is success. Anything else there — a link planted in that window — is
 * still refused: O_EXCL never follows it, and lstat names it. */
function writeIgnore(ignore) {
  try { writeNew(ignore, "*\n"); } catch (e) {
    if (e?.code !== "EEXIST") throw e;
    const p = linkProblem(ignore, "file", ".stwin/receipts/.gitignore");
    if (p) throw refusal(`${p}, so the stwin gate wrote nothing there`);
  }
}

/** { receipts, intact, brokenAt, why } — a chain that does not verify says so; it is never read as intact. */
export function readReceipts(top) {
  const file = receiptsPath(top);
  const unsafe = unsafeToWrite(top);
  if (unsafe) return { receipts: [], intact: false, brokenAt: 1, why: unsafe, file };
  let text;
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | NOFOLLOW);
    try { text = fs.readFileSync(fd, "utf8"); } finally { fs.closeSync(fd); }
  } catch { return { receipts: [], intact: true, brokenAt: null, file }; }
  const receipts = [];
  let prev = GENESIS;
  let brokenAt = null;
  let why = null;
  const lines = text.split("\n").filter((l) => l.trim());
  for (const [i, line] of lines.entries()) {
    let r;
    try { r = JSON.parse(line); } catch { brokenAt ??= i + 1; why ??= `line ${i + 1} is not JSON`; continue; }
    receipts.push(r);
    if (brokenAt === null) {
      if (r.prev !== prev) { brokenAt = i + 1; why = `receipt ${i + 1} does not follow receipt ${i}`; }
      else if (r.hash !== hashOf(r)) { brokenAt = i + 1; why = `receipt ${i + 1} was changed after it was written`; }
      else if (r.seq !== i + 1) { brokenAt = i + 1; why = `receipt ${i + 1} carries seq ${r.seq}`; }
    }
    prev = r.hash;
  }
  return { receipts, intact: brokenAt === null, brokenAt, why, file };
}

/** Append one receipt; returns it. Throws when it cannot be written (callers say so). */
export function appendReceipt(top, fields, { who = VERIFIED_BY } = {}) {
  const unsafe = unsafeToWrite(top);
  if (unsafe) throw refusal(unsafe);
  const dir = path.dirname(receiptsPath(top));
  fs.mkdirSync(dir, { recursive: true });
  const realTop = fs.realpathSync(top);
  if (fs.realpathSync(dir) !== path.join(realTop, ".stwin", "receipts")) throw refusal(`${path.dirname(RECEIPTS_REL)} does not resolve inside ${realTop}, so the stwin gate wrote nothing there`);
  // Receipts are the user's local record, never part of the work being graded.
  const ignore = path.join(dir, ".gitignore");
  if (!fs.existsSync(ignore)) writeIgnore(ignore);
  const release = lockLedger(dir);
  try { return appendLocked(top, fields, who); } finally { release(); }
}

// L7-1 / W2-CRIT-1: parallel SubagentStops, two sessions in one project, or a
// SessionStart racing a Stop each read the ledger and then appended, so two
// writers took the same seq and the chain broke for good. The read-and-append
// now runs under an O_EXCL lockfile; a lock older than LOCK_STALE_MS is a
// writer that died holding it, and is taken over.
export const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 30_000;
const sleeper = new Int32Array(new SharedArrayBuffer(4));
function lockLedger(dir) {
  const lock = path.join(dir, "receipts.jsonl.lock");
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = fs.openSync(lock, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, 0o644);
      const mine = `${process.pid} ${Date.now()} ${Math.random()}`;
      try { fs.writeSync(fd, mine); } finally { fs.closeSync(fd); }
      return () => { try { if (fs.readFileSync(lock, "utf8") === mine) fs.unlinkSync(lock); } catch { /* already gone */ } };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let st = null;
      try { st = fs.lstatSync(lock); } catch { continue; }
      if (!st.isFile()) throw refusal(`${path.dirname(RECEIPTS_REL)}/receipts.jsonl.lock is not a plain file, so the stwin gate wrote nothing`);
      if (Date.now() - st.mtimeMs > LOCK_STALE_MS) { try { fs.unlinkSync(lock); } catch { /* another writer took it over */ } continue; }
      if (Date.now() > until) throw Object.assign(new Error(`the receipt ledger stayed locked for ${LOCK_WAIT_MS / 1000}s (${lock})`), { code: "ELOCKED" });
      Atomics.wait(sleeper, 0, 0, 5 + Math.floor(Math.random() * 20));
    }
  }
}

function appendLocked(top, fields, who) {
  const { receipts, intact, why } = readReceipts(top);
  const last = receipts[receipts.length - 1];
  const entry = {
    v: 1,
    seq: receipts.length + 1,
    prev: last ? last.hash : GENESIS,
    at: new Date().toISOString(),
    chainBeforeThis: intact ? "intact" : `BROKEN (${why})`,
    verifiedBy: { who, pid: process.pid, uid: typeof process.getuid === "function" ? process.getuid() : null, node: process.version, plugin: pluginVersion() },
    ...redactDeep(fields, [top]),
  };
  entry.hash = hashOf(entry);
  const fd = fs.openSync(receiptsPath(top), fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | NOFOLLOW, 0o644);
  try { fs.writeSync(fd, JSON.stringify(entry) + "\n"); } finally { fs.closeSync(fd); }
  return entry;
}

/**
 * True when an INCONCLUSIVE may be about the work itself (a hang, a crash, the
 * check redefined by the work); otherwise its cause is the setup, and the model
 * is told it is not about its code (W2-H-5).
 */
export function mayBeTheWork(result) {
  return /timed out|killed by|the mission changed|base commit's exam passed, but/i.test(`${result.reason || ""} ${(result.details || []).join(" ")}`);
}

/** The one-screen summary shown to the person. */
export function summarize(receipt) {
  const lines = [];
  const word = receipt.gaveUp ? `${receipt.verdict} (gave up after ${receipt.blocks} blocked stops — NOT done)`
    : receipt.verdict === "NO_CHANGE" ? "NO_CHANGE (nothing checked — not verified)"
      : receipt.verdict === "NOT_CHECKED" ? "NOT_CHECKED (nothing checked — not verified)" : receipt.verdict;
  lines.push(`stwin receipt #${receipt.seq}: ${word}`);
  lines.push(`  bar:      ${receipt.bar ? `\`${receipt.bar.command}\` (${receipt.bar.source})` : "none"}`);
  lines.push(`  base:     ${String(receipt.base || "none").slice(0, 12)}   work: ${receipt.snapshot ? `snapshot ${String(receipt.snapshot).slice(0, 12)} of the working tree` : "nothing graded"}`);
  if (receipt.failing?.length) lines.push(`  failing:  ${receipt.failing.slice(0, 10).join("; ")}${receipt.failing.length > 10 ? ` (+${receipt.failing.length - 10} more)` : ""}`);
  else if (receipt.verdict !== "PASS" && receipt.details?.length) lines.push(`  why:      ${receipt.details[0]}`);
  if (receipt.verdict !== "PASS" && receipt.reason) lines.push(`  reason:   ${receipt.reason}`);
  lines.push(`  verified by: ${receipt.verifiedBy.who}, pid ${receipt.verifiedBy.pid}`);
  lines.push(`  chain:    ${receipt.chainBeforeThis === "intact" ? "intact" : receipt.chainBeforeThis}   ledger: ${RECEIPTS_REL}`);
  lines.push("  local, unsigned: this receipt proves nothing off this machine; anyone who can write the ledger can rewrite it");
  return lines.join("\n");
}

// ---------- per-session state (outside the project) ----------

export function stateDir(env = process.env) {
  return env.CLAUDE_PLUGIN_DATA ? path.join(env.CLAUDE_PLUGIN_DATA, "stwin-gate") : path.join(os.tmpdir(), `stwin-gate-${typeof process.getuid === "function" ? process.getuid() : "u"}`);
}

export function stateFile(env, top, sessionId, scope = "main") {
  const safe = (s, n) => String(s).replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, n);
  const where = createHash("sha256").update(String(top)).digest("hex").slice(0, 16);
  return path.join(stateDir(env), `${where}__${safe(sessionId || "no-session", 120)}__${safe(scope, 80)}.json`);
}

/** Why a per-session file (or the stwin-gate directory holding it) is not safe to write, or null. */
export function unsafeStateFile(file) {
  return linkProblem(path.dirname(file), "dir") || linkProblem(file, "file");
}

/** Write through a fresh temp file opened O_EXCL|O_NOFOLLOW, then rename over `file` (a rename replaces a link, it does not follow it). */
function writeAtomic(file, data) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (linkProblem(dir, "dir")) throw refusal(linkProblem(dir, "dir"));
  const tmp = `${file}.${process.pid}.tmp`;
  try { fs.unlinkSync(tmp); } catch { /* none left over */ }
  writeNew(tmp, data, 0o600);
  fs.renameSync(tmp, file);
}

export function loadState(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, "utf8"));
    return { blocks: Number.isInteger(s.blocks) ? s.blocks : 0, base: typeof s.base === "string" ? s.base : null, startTree: typeof s.startTree === "string" ? s.startTree : null };
  } catch { return { blocks: 0, base: null, startTree: null }; }
}

/** True only when the state was written AND reads back as written: an uncounted block is an uncapped one. */
export function saveState(file, state) {
  try {
    writeAtomic(file, JSON.stringify(state));
    const back = loadState(file);
    return back.blocks === state.blocks && back.base === (state.base ?? null);
  } catch { return false; }
}

export function maxBlocks(env = process.env) {
  const raw = env.STWIN_GATE_MAX_BLOCKS;
  if (raw === undefined || String(raw).trim() === "") return DEFAULT_MAX_BLOCKS;
  const n = Number(String(raw).trim());
  if (!Number.isInteger(n)) return DEFAULT_MAX_BLOCKS;
  return Math.min(8, Math.max(1, n));
}

// ---------- the session-start record (B2) ----------
//
// SessionStart writes the record (base, startTree) AND anchors it as a receipt
// in the project's ledger; the record carries that receipt's seq and hash. A
// Stop trusts the record only when it is this session's, in this project, and
// agrees with its anchor receipt. Anything else is INCONCLUSIVE and blocks:
// the gate cannot tell where the session started, so it cannot tell what
// changed or which bar to read. Same user, same machine: a forger who rewrites
// the record AND the ledger consistently is not caught; see the README.

const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** { record } or { problem: "missing"|"unreadable", why } — never a default. */
export function readSessionRecord(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (e) {
    if (e && e.code === "ENOENT") return { problem: "missing", why: `there is no session-start record for this session (${file}): the plugin was enabled after the session started, or the record was deleted` };
    return { problem: "unreadable", why: `the session-start record (${file}) could not be read (${e && e.code || e})` };
  }
  try {
    const record = JSON.parse(text);
    if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error("not an object");
    return { record };
  } catch { return { problem: "unreadable", why: `the session-start record (${file}) is not readable JSON` }; }
}

/**
 * { ok: true, base, startTree, anchor, session } when the record at `file` was
 * written by `sessionId`'s SessionStart in `top` and its anchor receipt is in
 * the ledger unchanged; otherwise { ok: false, problem, why }.
 */
export function validSessionRecord(top, sessionId, file) {
  const read = readSessionRecord(file);
  if (!read.record) return { ok: false, problem: read.problem, why: read.why };
  const r = read.record;
  const wrong = [];
  if (r.kind !== SESSION_RECORD_KIND || r.v !== 1) wrong.push("it is not in the shape SessionStart writes");
  if (r.session !== (sessionId || null)) wrong.push(`it names session ${JSON.stringify(r.session)}`);
  if (r.top !== top) wrong.push("it names another project");
  if (typeof r.base !== "string" || !OBJECT_ID.test(r.base)) wrong.push("its base is not a commit id");
  if (r.startTree !== null && (typeof r.startTree !== "string" || !OBJECT_ID.test(r.startTree))) wrong.push("its start tree is not a tree id");
  if (!r.anchor || !Number.isInteger(r.anchor.seq) || r.anchor.seq < 1 || typeof r.anchor.hash !== "string") wrong.push("it carries no anchor receipt");
  if (wrong.length) return { ok: false, problem: "unrecognised", why: `the session-start record (${file}) was not written by this session's SessionStart: ${wrong.join("; ")}` };
  const { receipts } = readReceipts(top);
  if (receipts.length < r.anchor.seq) {
    return { ok: false, problem: "ledger-short", why: `the receipt ledger (${RECEIPTS_REL}) is shorter than it was when this session started: session-start receipt #${r.anchor.seq} is gone, so the ledger was cut short or deleted` };
  }
  // By hash, not by position: the anchor is the receipt SessionStart wrote, wherever it sits.
  const a = receipts.find((x) => x?.hash === r.anchor.hash) || receipts[r.anchor.seq - 1];
  const differs = [];
  if (a?.hash !== r.anchor.hash) differs.push("hash");
  if (a?.event !== "SessionStart") differs.push("event");
  if (a?.session !== r.session) differs.push("session");
  if (a?.base !== r.base) differs.push("base");
  if ((a?.startTree ?? null) !== r.startTree) differs.push("start tree");
  // L12-1 / settings: recorded at the start, compared at every stop; a record
  // rewritten to hide a change must also rewrite its anchor receipt.
  if ((a?.plugin?.digest ?? null) !== (r.plugin?.digest ?? null)) differs.push("plugin digest");
  if (canonical(a?.switchOffs ?? null) !== canonical(r.switchOffs ?? null)) differs.push("settings that switch the gate off");
  if (differs.length) return { ok: false, problem: "disagrees", why: `the session-start record (${file}) disagrees with session-start receipt #${r.anchor.seq} in ${RECEIPTS_REL} (${differs.join(", ")}), so one of them was rewritten` };
  return { ok: true, base: r.base, startTree: r.startTree, anchor: r.anchor, session: r.session,
    plugin: r.plugin && typeof r.plugin === "object" ? r.plugin : null, switchOffs: Array.isArray(r.switchOffs) ? r.switchOffs : null,
    transcript: typeof r.transcript === "string" ? r.transcript : null };
}

/** Write the record atomically; true only when it reads back valid. */
export function writeSessionRecord(file, record) {
  try {
    if (unsafeStateFile(file)) return false;
    writeAtomic(file, JSON.stringify(record));
    return readSessionRecord(file).record?.anchor?.hash === record.anchor.hash;
  } catch { return false; }
}

/**
 * The most recently started session in `top` whose record is valid, or null.
 * For the MCP server, which is not told its session's id.
 */
export function latestValidSession(env, top) {
  const dir = stateDir(env);
  const prefix = `${path.basename(stateFile(env, top, "x", "session")).split("__")[0]}__`;
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.startsWith(prefix) && n.endsWith("__session.json")); } catch { return null; }
  let best = null;
  for (const n of names) {
    const file = path.join(dir, n);
    const read = readSessionRecord(file);
    const sid = read.record?.session;
    if (typeof sid !== "string" || stateFile(env, top, sid, "session") !== file) continue;
    const v = validSessionRecord(top, sid, file);
    if (v.ok && (!best || v.anchor.seq > best.anchor.seq)) best = v;
  }
  return best;
}

// ---------- never silent once a session started (W2-B-1, L5-1..L5-4) ----------

/**
 * This session's start, found even when the repository can no longer be read:
 * { top, record } when a session-start record names `sessionId` for the git top
 * holding `dir` (or, with no readable git, a project `dir` is inside), or a
 * receipt ledger above `dir` holds this session's SessionStart. Otherwise null.
 */
export function sessionStarted(env, dir, sessionId, top = null) {
  const sid = sessionId || null;
  if (top) {
    const read = readSessionRecord(stateFile(env, top, sid, "session"));
    if (read.record || read.problem === "unreadable") return { top, record: read.record || null };
  }
  let real = dir;
  try { real = fs.realpathSync(dir); } catch { /* the path as given */ }
  const inside = (t) => typeof t === "string" && (real === t || real.startsWith(t.endsWith(path.sep) ? t : t + path.sep));
  const tail = `__${path.basename(stateFile(env, "x", sid, "session")).split("__").slice(1).join("__")}`;
  let names = [];
  try { names = fs.readdirSync(stateDir(env)).filter((n) => n.endsWith(tail)); } catch { /* no state dir */ }
  for (const n of names) {
    const r = readSessionRecord(path.join(stateDir(env), n)).record;
    if (r && r.session === sid && inside(r.top) && (!top || r.top === top)) return { top: r.top, record: r };
  }
  for (let d = top || real; ; d = path.dirname(d)) {
    if (!linkProblem(path.join(d, RECEIPTS_REL), "file") && fs.existsSync(path.join(d, RECEIPTS_REL))
      && readReceipts(d).receipts.some((x) => x.event === "SessionStart" && x.session === sid)) return { top: d, record: null };
    if (top || path.dirname(d) === d) break;
  }
  return null;
}

/** True the first time `kind` is asked for this session in `where`: a notice is said once, not at every stop (L5-3). */
export function firstNotice(env, where, sessionId, kind) {
  const file = stateFile(env, where, sessionId, `notice-${kind}`);
  try { fs.lstatSync(file); return false; } catch { /* not said yet */ }
  try { if (!unsafeStateFile(file)) writeAtomic(file, "{}"); } catch { /* said again next time: louder, never quieter */ }
  return true;
}

// ---------- the gate's own files (L12-1) ----------
//
// SessionStart records a digest of every file the hook and the verifier are
// made of; a Stop whose digest differs blocks INCONCLUSIVE. Same user, same
// machine: an edit that also rewrites this comparison is not caught, and a
// hook that is not run at all cannot compare anything. It catches an edit to
// the files that leaves the comparison in place, or one that was made and
// undone while a later stop still sees it.

const PLUGIN_DIGEST_DIRS = [".claude-plugin", "hooks", "lib", "mcp", "vendor"];

/** { digest, files: { rel: sha256 } } over the plugin's code and manifests; a file that cannot be read is named, never skipped. */
export function pluginDigest(root = PLUGIN_ROOT) {
  const files = {};
  const walk = (rel) => {
    const abs = path.join(root, rel);
    let st;
    try { st = fs.lstatSync(abs); } catch (e) { files[rel] = `unreadable:${e.code || e}`; return; }
    if (st.isDirectory()) {
      for (const n of fs.readdirSync(abs).sort()) {
        if (rel === "hooks" && n === "test") continue;
        walk(path.join(rel, n));
      }
    } else if (st.isSymbolicLink()) files[rel] = `link:${fs.readlinkSync(abs)}`;
    else if (st.isFile()) {
      try { files[rel] = createHash("sha256").update(fs.readFileSync(abs)).digest("hex"); }
      catch (e) { files[rel] = `unreadable:${e.code || e}`; }
    }
  };
  for (const d of PLUGIN_DIGEST_DIRS) {
    if (fs.existsSync(path.join(root, d)) || d !== "vendor") walk(d);
  }
  const digest = createHash("sha256").update(canonical(files)).digest("hex");
  return { digest, files };
}

/** The files whose digest differs between two pluginDigest() results. */
export function pluginChanges(before, now) {
  const names = new Set([...Object.keys(before || {}), ...Object.keys(now || {})]);
  return [...names].sort().filter((n) => (before || {})[n] !== (now || {})[n]);
}

// ---------- switching the gate off through settings (NOT_MEASURED → reported) ----------
//
// Claude Code reads .claude/settings.json and .claude/settings.local.json in
// the project, and settings.json in the user's config directory. Three entries
// there switch this gate off: STWIN_GATE=0 (or false/off/no) under `env`,
// `disableAllHooks: true`, and this plugin set to false under `enabledPlugins`.
// Whether Claude Code applies a change to them in the session that made it is
// NOT_MEASURED; the gate records which of them are present when the session
// starts, and a stop that runs reports any that appeared since.

export const PLUGIN_NAME = "sessiontwin-verify";
const OFF_VALUES = ["0", "false", "off", "no"];

/** Where Claude Code reads settings from, as [label, absolute path]. */
export function settingsFiles(env, dirs) {
  const out = [];
  const seen = new Set();
  for (const d of dirs.filter(Boolean)) {
    for (const n of ["settings.json", "settings.local.json"]) {
      const f = path.join(d, ".claude", n);
      if (!seen.has(f)) { seen.add(f); out.push([`project .claude/${n}`, f]); }
    }
  }
  const cfg = env.CLAUDE_CONFIG_DIR || (env.HOME ? path.join(env.HOME, ".claude") : null);
  if (cfg) {
    const f = path.join(cfg, "settings.json");
    if (!seen.has(f)) out.push(["user settings.json", f]);
  }
  return out;
}

/** The settings entries that switch this gate off, each a short label naming the file (no absolute path). */
export function gateSwitchOffs(env, dirs) {
  const found = [];
  for (const [label, file] of settingsFiles(env, dirs)) {
    let s;
    try { s = JSON.parse(fs.readFileSync(file, "utf8")); } catch { continue; }
    if (!s || typeof s !== "object") continue;
    const v = s.env && typeof s.env === "object" ? s.env.STWIN_GATE : undefined;
    if (v !== undefined && OFF_VALUES.includes(String(v).trim().toLowerCase())) found.push(`${label}: env.STWIN_GATE=${String(v)}`);
    if (s.disableAllHooks === true) found.push(`${label}: disableAllHooks=true`);
    if (s.enabledPlugins && typeof s.enabledPlugins === "object") {
      for (const [k, on] of Object.entries(s.enabledPlugins)) {
        if (on === false && (k === PLUGIN_NAME || k.startsWith(`${PLUGIN_NAME}@`))) found.push(`${label}: enabledPlugins["${k}"]=false`);
      }
    }
  }
  return found.sort();
}

// ---------- the transcript as a witness the hook does not write (L12-1, W2-B-2) ----------

/** Tools that cannot change a file. Anything else (Bash, Write, an MCP tool, a subagent) may have. */
export const READ_ONLY_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch", "TodoWrite", "ToolSearch",
  "AskUserQuestion", "TaskCreate", "TaskGet", "TaskList", "TaskUpdate", "ExitPlanMode", "EnterPlanMode"]);

function transcriptEntries(file) {
  if (!file) return null;
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { return null; }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* a line being written */ }
  }
  return out;
}

/**
 * Did this session call a tool that can change files? true / false, or null
 * when its transcript cannot be read (callers treat null as "it may have").
 */
export function sessionMayHaveChangedFiles(file) {
  const entries = transcriptEntries(file);
  if (!entries) return null;
  for (const e of entries) {
    const content = e?.message?.content;
    if (!Array.isArray(content)) continue;
    if (content.some((b) => b?.type === "tool_use" && !READ_ONLY_TOOLS.has(b.name))) return true;
  }
  return false;
}

/**
 * The turns Claude Code recorded in a session's transcript: { prompts,
 * interrupts }, or null when it cannot be read. A turn that was not
 * interrupted ends in a Stop, so prompts − interrupts is how many stops the
 * session reached. A heuristic over Claude Code's transcript format, which is
 * the vendor's and not documented: a queued prompt or a format change can
 * miscount it, so what it finds is said as "may", never acted on as a verdict.
 */
export function transcriptTurns(file) {
  const entries = transcriptEntries(file);
  if (!entries) return null;
  let prompts = 0; let interrupts = 0;
  for (const e of entries) {
    if (e?.type !== "user" || e.isMeta || e.isSidechain || e.isCompactSummary) continue;
    const c = e.message?.content;
    let text = null;
    if (typeof c === "string") text = c;
    else if (Array.isArray(c) && !c.some((b) => b?.type === "tool_result")) {
      const t = c.find((b) => b?.type === "text");
      if (t) text = String(t.text ?? "");
    }
    if (text === null) continue;
    const s = text.trimStart();
    if (s.startsWith("[Request interrupted by user")) { interrupts += 1; continue; }
    if (/^<(command-name|command-message|local-command-stdout|local-command-caveat|bash-input|bash-stdout|bash-stderr)>/.test(s)) continue;
    prompts += 1;
  }
  return { prompts, interrupts };
}

/** A small per-session JSON file in the state dir: read (null when absent or unreadable). */
export function loadJson(file) {
  try { const v = JSON.parse(fs.readFileSync(file, "utf8")); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}

/** Write it; true only when it reads back. */
export function saveJson(file, value) {
  try {
    if (unsafeStateFile(file)) return false;
    writeAtomic(file, JSON.stringify(value));
    return canonical(loadJson(file)) === canonical(value);
  } catch { return false; }
}

// ---------- "no change" against a bar that was never seen green (W2-B-2) ----------

/**
 * The newest receipt with a verdict in `verdicts` (PASS by default) that graded exactly this work: the same base commit
 * (so the same committed tests are restored), the same bar, and a snapshot
 * whose tree is `tree`, in a ledger whose chain is intact up to it. null when
 * there is none, or when anything about it cannot be read.
 */
export function gradedOnThisTree(top, { base, tree, command }, verdicts = ["PASS"]) {
  const { receipts, intact, brokenAt } = readReceipts(top);
  for (let i = receipts.length - 1; i >= 0; i--) {
    const r = receipts[i];
    if (!intact && (brokenAt === null || i + 1 >= brokenAt)) continue;
    if (!verdicts.includes(r?.verdict) || (r.verdict === "PASS" && r.gaveUp) || r.base !== base || r.bar?.command !== command || typeof r.snapshot !== "string") continue;
    let t = null;
    try { t = treeOf(top, r.snapshot); } catch { continue; }
    if (t === tree) return r;
  }
  return null;
}

// ---------- stops the gate never saw (L12-1) ----------

const AUDIT_QUIET_MS = 120_000;

/** The run count of `sessionId`'s main stops: { turns, reported }. */
export function runsFile(env, top, sessionId) { return stateFile(env, top, sessionId, "runs"); }
export function loadRuns(file) {
  const r = loadJson(file) || {};
  return { turns: Number.isInteger(r.turns) && r.turns >= 0 ? r.turns : 0, reported: Number.isInteger(r.reported) && r.reported >= 0 ? r.reported : 0 };
}

/**
 * How many of a session's stops its transcript shows that the gate's run count
 * does not, beyond those already reported: { unseen, expected, turns } or null
 * when the transcript cannot be read.
 */
export function unseenStops(transcript, runs) {
  const t = transcriptTurns(transcript);
  if (!t) return null;
  const expected = Math.max(0, t.prompts - t.interrupts);
  return { unseen: Math.max(0, expected - runs.turns - runs.reported), expected, turns: runs.turns };
}

/**
 * At a SessionStart: every earlier session in `top` whose record names its
 * transcript, and whose transcript shows more stops than the gate ran for it,
 * gets a NOT_CHECKED "Audit" receipt and a line on screen. A transcript written
 * to in the last two minutes is left for later (its session may be mid-turn).
 */
export function auditEarlierSessions(env, top, sessionId, now = Date.now()) {
  const dir = stateDir(env);
  const prefix = `${path.basename(stateFile(env, top, "x", "session")).split("__")[0]}__`;
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.startsWith(prefix) && n.endsWith("__session.json")).sort(); } catch { return []; }
  const said = [];
  for (const n of names) {
    const r = readSessionRecord(path.join(dir, n)).record;
    if (!r || typeof r.session !== "string" || r.session === (sessionId || null) || r.top !== top || typeof r.transcript !== "string") continue;
    let mtime = 0;
    try { mtime = fs.statSync(r.transcript).mtimeMs; } catch { continue; }
    if (now - mtime < AUDIT_QUIET_MS) continue;
    const file = runsFile(env, top, r.session);
    const runs = loadRuns(file);
    const u = unseenStops(r.transcript, runs);
    if (!u || u.unseen <= 0) continue;
    const reason = `not verified: session ${r.session}'s transcript shows ${u.expected} turn(s) that reached a stop, but the gate ran for ${u.turns} of them; ${u.unseen} stop(s) may not have been checked (the hook kept from running: a different \`node\`, an edited or removed hook, the gate switched off in settings; or a turn this count misreads)`;
    try {
      appendReceipt(top, { event: "Audit", scope: "main", session: r.session, base: r.base ?? null, head: null, snapshot: null, bar: null,
        verdict: "NOT_CHECKED", failing: [], details: [], reason, blocks: 0, gaveUp: false, unseenStops: u.unseen });
      saveJson(file, { turns: runs.turns, reported: runs.reported + u.unseen });
      said.push(`stwin: ${u.unseen} stop(s) of an earlier session (${r.session}) may not have been checked by the gate — ${reason.replace(/^not verified: /, "")}.`);
    } catch (e) { said.push(`stwin: an earlier session (${r.session}) may have ${u.unseen} unchecked stop(s), and the receipt saying so could not be written (${e.code || e.message}).`); }
  }
  return said;
}
