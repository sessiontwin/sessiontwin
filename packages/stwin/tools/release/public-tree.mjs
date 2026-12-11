#!/usr/bin/env node
// public-tree — build the tree a public repository would be created from.
//
//   node tools/release/public-tree.mjs --out <new dir> [--repo <dir>] [--ref HEAD]
//                                      [--manifest <file>] [--skip-test]
//
// The only way the public tree is made (plan D4, risk "leaked history"): never
// a flip of the private repository, whose history carries the leaks, always a
// fresh tree from `git archive`. Five steps, in this order:
//
//   1. git archive <ref>              into --out (must not exist, or be empty)
//   2. apply the drop list            from public-tree.manifest.json; an entry
//                                     that matches nothing FAILS the build; a
//                                     directory the drop leaves empty goes too.
//                                     Then the manifest's "rewrite" entries, in
//                                     this tree copy only: one file, a pattern
//                                     by id, its expected count (any other
//                                     count FAILS the build)
//   3. git init + one commit          so git-dependent tests have a .git
//   4. leak scan                      tools/release/leak-scan.mjs over the tree
//   5. npm test                       in the tree; a pass is written
//                                     "PASS (participant-executed)" — it is the
//                                     repository's own suite grading itself
//
// Every step runs even when an earlier one failed, so one run reports
// everything. The npm test log is written beside the tree (<out>.npm-test.log),
// never inside it.
//
// Exit codes:
//   0  every step ran and passed
//   1  a step failed (stale drop entry, leak, npm test red, git failure)
//   2  usage or manifest error; nothing was built
//   3  nothing failed, but npm test was skipped (--skip-test): NOT_MEASURED

import { existsSync, mkdirSync, readdirSync, rmSync, rmdirSync, lstatSync, writeFileSync, readFileSync } from "node:fs";
import { join, resolve, dirname, relative, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadManifest, scanTree, formatReport, verdictOf, DEFAULT_MANIFEST } from "./leak-scan.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

function usage() {
  return "usage: node tools/release/public-tree.mjs --out <new dir> [--repo <dir>] [--ref HEAD] [--manifest <file>] [--skip-test]\n";
}

function parseArgs(argv) {
  const a = { repo: resolve(HERE, "..", ".."), ref: "HEAD", out: null, manifest: DEFAULT_MANIFEST, skipTest: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${k} needs a value`); return v; };
    if (k === "--repo") a.repo = resolve(val());
    else if (k === "--ref") a.ref = val();
    else if (k === "--out") a.out = resolve(val());
    else if (k === "--manifest") a.manifest = resolve(val());
    else if (k === "--skip-test") a.skipTest = true;
    else if (k === "-h" || k === "--help") a.help = true;
    else throw new Error(`unknown argument ${k}`);
  }
  return a;
}

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, ...opts });
}

function say(line) { process.stdout.write(line + "\n"); }

/** git with a neutral identity, no signing, and no hooks from anywhere. */
function git(cwd, args, extraEnv = {}) {
  return run("git", [
    "-c", "user.name=stwin release", "-c", "user.email=release@invalid",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "init.defaultBranch=main",
    ...args,
  ], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...extraEnv } });
}

function countFiles(dir) {
  let n = 0;
  const walk = (d) => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      if (ent.isDirectory()) { if (ent.name !== ".git") walk(join(d, ent.name)); } else n++;
    }
  };
  walk(dir);
  return n;
}

export function build({ repo, ref, out, manifest, skipTest }) {
  const failures = [];
  const steps = {};

  // ── 1. git archive ──────────────────────────────────────────────────────
  const sha = run("git", ["-C", repo, "rev-parse", "--verify", `${ref}^{commit}`]);
  if (sha.status !== 0) {
    failures.push(`ref ${ref} does not resolve in ${repo}`);
    return { failures, steps };
  }
  const commit = sha.stdout.trim();
  // stwin is packages/stwin of the monorepo since 2026-10-30: archive the tree
  // at this package's path in that commit, never the whole repository. In the
  // standalone stwin repository the prefix is empty and this is `commit` itself.
  // The archive runs from the repository's top: run from a subdirectory, git
  // archive also filters to that subdirectory's path, so `<commit>:<prefix>`
  // (whose paths no longer carry the prefix) came out EMPTY (measured on git
  // 2.43, 2026-10-30).
  const at = run("git", ["-C", repo, "rev-parse", "--show-prefix", "--show-toplevel"]);
  if (at.status !== 0) {
    failures.push(`git rev-parse --show-prefix failed in ${repo}: ${String(at.stderr).trim()}`);
    return { failures, steps };
  }
  const [prefix = "", top = ""] = at.stdout.split("\n").map((x) => x.trim());
  if (!top) {
    failures.push(`git rev-parse --show-toplevel answered nothing in ${repo}`);
    return { failures, steps };
  }
  const treeish = prefix ? `${commit}:${prefix.replace(/\/$/, "")}` : commit;
  mkdirSync(out, { recursive: true });
  const archive = run("git", ["-C", top, "archive", "--format=tar", treeish], { encoding: "buffer" });
  if (archive.status !== 0) {
    failures.push(`git archive failed: ${String(archive.stderr).trim()}`);
    return { failures, steps };
  }
  const untar = spawnSync("tar", ["-x", "-f", "-", "-C", out], { input: archive.stdout, maxBuffer: 64 * 1024 * 1024 });
  if (untar.status !== 0) {
    failures.push(`tar -x failed: ${String(untar.stderr).trim()}`);
    return { failures, steps };
  }
  const archived = countFiles(out);
  steps.archive = { commit, files: archived };
  say(`[1/5] git archive ${ref} (${commit}) -> ${out}: ${archived} files`);

  // ── 2. drop list ────────────────────────────────────────────────────────
  const dropped = [];
  const stale = [];
  for (const d of manifest.drop) {
    const target = join(out, ...d.path.replace(/\/$/, "").split("/"));
    let isThere = false;
    try { lstatSync(target); isThere = true; } catch { /* absent */ }
    if (!isThere || (d.path.endsWith("/") && !lstatSync(target).isDirectory())) { stale.push(d.path); continue; }
    rmSync(target, { recursive: true, force: true });
    dropped.push(d.path);
  }
  // A directory the drop left empty goes too: git never tracks an empty
  // directory, so leaving it would make the tree on disk differ from the commit
  // (seen 2026-10-28: an empty .claude/ after .claude/settings.json was dropped).
  const pruned = [];
  for (const p of dropped) {
    let dir = dirname(join(out, ...p.replace(/\/$/, "").split("/")));
    while (dir.startsWith(out + sep) && existsSync(dir) && readdirSync(dir).length === 0) {
      rmdirSync(dir);
      pruned.push(relative(out, dir).split(sep).join("/") + "/");
      dir = dirname(dir);
    }
  }
  steps.drop = { dropped, stale, pruned, pending: manifest.pendingDrop };
  say(`[2/5] drop list: ${dropped.length} dropped, ${stale.length} stale, ${manifest.pendingDrop.length} pending (not applied)`);
  for (const p of dropped) say(`      dropped  ${p}`);
  for (const p of pruned) say(`      pruned   ${p} (left empty by the drop)`);
  for (const p of stale) say(`      STALE    ${p} — matched nothing in the archive`);
  for (const p of manifest.pendingDrop) say(`      pending  ${p.path} (${p.decision}) — not applied until decided`);
  if (stale.length) failures.push(`${stale.length} drop entr${stale.length === 1 ? "y" : "ies"} matched nothing: ${stale.join(", ")}`);

  // rewrites in the tree copy, by pattern id (manifest "rewrite"); the count is
  // printed, never the matched text
  const rewritten = [];
  for (const w of manifest.rewrite ?? []) {
    const target = join(out, ...w.path.split("/"));
    let text = null;
    try { if (lstatSync(target).isFile()) text = readFileSync(target, "utf8"); } catch { /* absent */ }
    if (text === null) { failures.push(`rewrite ${w.path} ${w.pattern}: the file is not in the tree`); say(`      STALE    rewrite ${w.path} — no such file`); continue; }
    if (w.regex === null) { failures.push(`rewrite ${w.path} ${w.pattern}: the private pattern is not loaded, so the rewrite cannot run`); say(`      NOT_MEASURED rewrite ${w.path} ${w.pattern} — private pattern not loaded`); continue; }
    const found = (text.match(w.regex) ?? []).length;
    if (found !== w.expect) { failures.push(`rewrite ${w.path} ${w.pattern}: found ${found}, expected ${w.expect}`); say(`      DRIFT    rewrite ${w.path} ${w.pattern}: found ${found}, expected ${w.expect}`); continue; }
    writeFileSync(target, text.replace(w.regex, () => w.to));
    rewritten.push(`${w.path}: ${w.pattern} x${found}`);
    say(`      rewrote  ${w.path}: ${w.pattern} x${found}`);
  }
  steps.rewrite = rewritten;

  // ── 3. git init + one commit ────────────────────────────────────────────
  const onDisk = countFiles(out);
  const init = git(out, ["init", "-q"]);
  // --force: every file here was tracked upstream; a .gitignore inside the
  // archive must not silently leave one out of the public commit.
  const add = init.status === 0 ? git(out, ["add", "-A", "--force"]) : init;
  const msg = `Public tree from ${commit.slice(0, 12)}`;
  const commitR = add.status === 0
    ? git(out, ["commit", "-q", "--no-verify", "-m", msg])
    : add;
  let committed = 0;
  if (commitR.status === 0) {
    const ls = git(out, ["ls-files", "-z"]);
    committed = ls.stdout.split("\0").filter(Boolean).length;
    const count = git(out, ["rev-list", "--count", "HEAD"]).stdout.trim();
    steps.git = { commits: Number(count), files: committed };
    say(`[3/5] git init + commit: ${count} commit, ${committed} files tracked (${onDisk} on disk)`);
    if (committed !== onDisk) failures.push(`the public commit tracks ${committed} files but ${onDisk} are on disk`);
  } else {
    failures.push(`git init/add/commit failed: ${String(commitR.stderr).trim()}`);
    say(`[3/5] git init + commit: FAILED — ${String(commitR.stderr).trim()}`);
  }

  // ── 4. leak scan ────────────────────────────────────────────────────────
  const scan = scanTree({ root: out, manifest });
  const verdict = verdictOf(scan);
  steps.scan = { verdict: verdict.word, hits: scan.hits.length, allowed: scan.allowed.length, files: scan.filesRead };
  say(`[4/5] leak scan: ${verdict.word}`);
  say(formatReport(scan, manifest).split("\n").map((l) => `      ${l}`).join("\n"));
  if (verdict.code !== 0) failures.push(`leak scan ${verdict.word}: ${scan.hits.length} hit(s) beyond the allowlist`);

  // ── 5. npm test ─────────────────────────────────────────────────────────
  if (skipTest) {
    steps.test = { verdict: "NOT_MEASURED" };
    say("[5/5] npm test: NOT_MEASURED (--skip-test)");
  } else {
    const log = `${out}.npm-test.log`;
    const t0 = Date.now();
    const t = run("npm", ["test"], { cwd: out, env: { ...process.env, npm_config_update_notifier: "false" } });
    const text = `${t.stdout ?? ""}${t.stderr ?? ""}`;
    writeFileSync(log, text);
    const tally = {};
    for (const k of ["tests", "suites", "pass", "fail", "cancelled", "skipped", "todo"]) {
      const m = text.match(new RegExp(`^# ${k} (\\d+)$`, "m"));
      if (m) tally[k] = Number(m[1]);
    }
    const secs = Math.round((Date.now() - t0) / 1000);
    const word = t.status === 0 ? "PASS (participant-executed)" : "FAIL";
    steps.test = { verdict: word, exit: t.status, signal: t.signal, tally, log, seconds: secs };
    say(`[5/5] npm test: ${word} — exit ${t.status}${t.signal ? ` signal ${t.signal}` : ""}, ${secs}s, ` +
      (Object.keys(tally).length ? Object.entries(tally).map(([k, v]) => `${k} ${v}`).join(", ") : "no TAP tally found") +
      `; log ${log}`);
    if (t.status !== 0) failures.push(`npm test exited ${t.status}${t.signal ? ` (${t.signal})` : ""}`);
  }
  return { failures, steps };
}

function main() {
  let args, manifest;
  try {
    args = parseArgs(process.argv.slice(2));
    if (args.help) { process.stdout.write(usage()); return 0; }
    if (!args.out) throw new Error("--out <new dir> is required");
    if (existsSync(args.out) && readdirSync(args.out).length > 0) throw new Error(`--out ${args.out} exists and is not empty`);
    if (existsSync(`${args.out}.npm-test.log`)) throw new Error(`${args.out}.npm-test.log already exists`);
    manifest = loadManifest(args.manifest);
  } catch (e) {
    process.stderr.write(`public-tree: ${e.message}\n${usage()}`);
    return 2;
  }
  say(`public-tree: repo=${args.repo} ref=${args.ref}`);
  say(`public-tree: manifest=${manifest.file} sha256=${manifest.sha256.slice(0, 16)}`);
  const { failures, steps } = build({ ...args, manifest });
  say("");
  if (failures.length) {
    say(`public-tree: FAIL — ${failures.length} problem(s):`);
    for (const f of failures) say(`  - ${f}`);
    return 1;
  }
  if (steps.test?.verdict === "NOT_MEASURED") {
    say(`public-tree: NOT_MEASURED — steps 1-4 passed, npm test was skipped. Tree: ${args.out}`);
    return 3;
  }
  say(`public-tree: PASS — tree at ${args.out}; npm test ${steps.test.verdict}`);
  return 0;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main();
