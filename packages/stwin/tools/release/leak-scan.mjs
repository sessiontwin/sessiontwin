#!/usr/bin/env node
// leak-scan — does this tree carry anything that must not be published?
//
//   node tools/release/leak-scan.mjs [--root <dir>] [--manifest <file>] [--private <file>]
//                                    [--all] [--summary]
//
// Reads the patterns, drop list and allowlist from public-tree.manifest.json.
// Some patterns would leak by being written down (the operator's username, the
// closed product's name): the public manifest declares only their ids under
// `private_patterns`, and their values, with the allowlist entries that serve
// them, live in private-patterns.json beside this file (or --private). That
// file is on the drop list, so the public tree runs this scan without it: the
// declared ids are then reported NOT_MEASURED, never silently left out, and the
// verdict cannot be CLEAN.
// Every pattern match is a HIT unless an allowlist entry covers it, and an
// allowlist entry covers a hit only on a line of the exact file it names. The
// same allowlisted string in any other file is still a hit — that is the
// whole point of naming the file.
//
// Files: `git ls-files` when <root> holds a .git, otherwise every file under
// <root> (skipping .git/ and node_modules/). Tracked files are read from the
// working tree, so on a clean checkout this is a scan of HEAD. Paths on the
// manifest's drop list are skipped unless --all is given: they never reach the
// public tree, and the builder removes them before it scans.
//
// Exit codes:
//   0  CLEAN          — at least one file read, zero hits beyond the allowlist
//   1  LEAK           — one or more hits beyond the allowlist (each named)
//   2  usage or manifest error
//   3  NOT_MEASURED   — zero files read, or a declared private pattern was not
//                       loaded (no hit in the patterns that were). A scan that
//                       read nothing, or ran without its private patterns, is
//                       not clean.

import { readFileSync, existsSync, lstatSync, readlinkSync, readdirSync } from "node:fs";
import { join, resolve, dirname, isAbsolute } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MANIFEST = join(HERE, "public-tree.manifest.json");

const EXCERPT = 60;

class ManifestError extends Error {}

function relPathOk(p) {
  return typeof p === "string" && p.length > 0 && !isAbsolute(p) && !p.startsWith("/") &&
    !p.split("/").some((seg) => seg === ".." || seg === ".") && !p.includes("\\");
}

function parsePatterns(list, ids, where) {
  return list.map((p, i) => {
    if (!p || typeof p.id !== "string" || !p.id) throw new ManifestError(`${where}patterns[${i}] has no id`);
    if (ids.has(p.id)) throw new ManifestError(`${where}patterns[${i}] duplicates id ${p.id}`);
    ids.add(p.id);
    if (typeof p.regex !== "string" || !p.regex) throw new ManifestError(`pattern ${p.id} has no regex`);
    const flags = String(p.flags ?? "").replace(/g/g, "");
    let re;
    try { re = new RegExp(p.regex, flags + "g"); } catch (e) { throw new ManifestError(`pattern ${p.id}: ${e.message}`); }
    if (re.test("")) throw new ManifestError(`pattern ${p.id} matches the empty string`);
    const paths = p.paths ?? null;
    if (paths !== null && (!Array.isArray(paths) || paths.length === 0 || !paths.every(relPathOk))) {
      throw new ManifestError(`pattern ${p.id}: paths must be a non-empty array of repo-relative paths`);
    }
    return { id: p.id, regex: p.regex, flags, re, paths };
  });
}

function parseAllowlist(list, where) {
  return list.map((a, i) => {
    if (!a || !relPathOk(a.path) || a.path.endsWith("/")) throw new ManifestError(`${where}allowlist[${i}].path must name one file`);
    if (!Array.isArray(a.text) || a.text.length === 0 || !a.text.every((t) => typeof t === "string" && t.length > 0)) {
      throw new ManifestError(`${where}allowlist[${i}] (${a.path}) needs a non-empty text array`);
    }
    if (typeof a.reason !== "string" || !a.reason.trim()) throw new ManifestError(`${where}allowlist[${i}] (${a.path}) has no reason`);
    return { path: a.path, text: a.text, reason: a.reason, decision: String(a.decision ?? "") };
  });
}

function readJson(file, what) {
  let raw;
  try { raw = readFileSync(file); } catch (e) {
    if (e.code === "ENOENT") return null;
    throw new ManifestError(`cannot read ${what} ${file}: ${e.message}`);
  }
  let m;
  try { m = JSON.parse(raw.toString("utf8")); } catch (e) { throw new ManifestError(`${what} ${file} is not JSON: ${e.message}`); }
  if (!m || typeof m !== "object" || Array.isArray(m)) throw new ManifestError(`${what} ${file} is not an object`);
  return { raw, m };
}

/**
 * Load and validate a manifest. Throws ManifestError on anything malformed.
 *
 * `privateFile` overrides where the private patterns are read from; by default
 * it is the manifest's `private_patterns.file`, resolved beside this script (so
 * a copy of the manifest elsewhere still uses the real private patterns). An
 * absent private file is not an error: its declared ids come back in
 * `notMeasured`. A present one whose ids differ from the declared ids is.
 */
export function loadManifest(file = DEFAULT_MANIFEST, { privateFile = null } = {}) {
  const pub = readJson(file, "manifest");
  if (pub === null) throw new ManifestError(`cannot read manifest ${file}: no such file`);
  const { raw, m } = pub;
  if (!Array.isArray(m.patterns) || m.patterns.length === 0) throw new ManifestError("manifest.patterns must be a non-empty array");
  const ids = new Set();
  const patterns = parsePatterns(m.patterns, ids, "");

  // ── private patterns: ids here, values in a file that never ships ───────
  let privateInfo = null;
  const notMeasured = [];
  let allowlistPrivate = [];
  if (m.private_patterns !== undefined) {
    const pp = m.private_patterns;
    if (!pp || typeof pp !== "object" || typeof pp.file !== "string" || !pp.file ||
        !Array.isArray(pp.ids) || pp.ids.length === 0 || !pp.ids.every((x) => typeof x === "string" && x)) {
      throw new ManifestError("manifest.private_patterns needs a file and a non-empty ids array");
    }
    const declared = [...new Set(pp.ids)];
    if (declared.length !== pp.ids.length) throw new ManifestError("manifest.private_patterns.ids has a duplicate");
    for (const id of declared) if (ids.has(id)) throw new ManifestError(`private pattern ${id} is also a public pattern`);
    const pfile = privateFile ? resolve(privateFile) : resolve(HERE, pp.file);
    const priv = readJson(pfile, "private patterns");
    if (priv === null) {
      for (const id of declared) notMeasured.push({ id, why: String(pp.why ?? "") });
      privateInfo = { file: pfile, sha256: null, loaded: false };
    } else {
      if (!Array.isArray(priv.m.patterns)) throw new ManifestError(`private patterns ${pfile}: patterns must be an array`);
      const loaded = parsePatterns(priv.m.patterns, ids, "private ");
      const got = new Set(loaded.map((p) => p.id));
      const missing = declared.filter((id) => !got.has(id));
      const extra = [...got].filter((id) => !declared.includes(id));
      if (missing.length || extra.length) {
        throw new ManifestError(`private patterns ${pfile} do not match manifest.private_patterns.ids` +
          (missing.length ? `; missing: ${missing.join(", ")}` : "") + (extra.length ? `; undeclared: ${extra.join(", ")}` : ""));
      }
      patterns.push(...loaded);
      allowlistPrivate = parseAllowlist(priv.m.allowlist ?? [], "private ");
      privateInfo = { file: pfile, sha256: createHash("sha256").update(priv.raw).digest("hex"), loaded: true };
    }
  }

  const drop = (m.drop ?? []).map((d, i) => {
    if (!d || !relPathOk(d.path)) throw new ManifestError(`drop[${i}].path must be a repo-relative path`);
    if (typeof d.reason !== "string" || !d.reason.trim()) throw new ManifestError(`drop[${i}] (${d.path}) has no reason`);
    return { path: d.path, reason: d.reason };
  });
  const pendingDrop = (m.pending_drop ?? []).map((d, i) => {
    if (!d || !relPathOk(d.path)) throw new ManifestError(`pending_drop[${i}].path must be a repo-relative path`);
    return { path: d.path, decision: String(d.decision ?? ""), reason: String(d.reason ?? "") };
  });
  const allowlist = [...parseAllowlist(m.allowlist ?? [], ""), ...allowlistPrivate];
  // rewrite: what public-tree.mjs changes in its TREE COPY (never in the
  // repository). Each entry names one file and a pattern by id, so a private
  // pattern's text stays in the private file; `expect` is how many matches that
  // file must hold, and any other count fails the build (a rewrite that stopped
  // matching is a check that ceased to exist).
  const declaredIds = new Set([...ids, ...notMeasured.map((n) => n.id)]);
  const rewrite = (m.rewrite ?? []).map((w, i) => {
    if (!w || !relPathOk(w.path) || w.path.endsWith("/")) throw new ManifestError(`rewrite[${i}].path must name one file`);
    if (typeof w.pattern !== "string" || !declaredIds.has(w.pattern)) throw new ManifestError(`rewrite[${i}] (${w.path}) names pattern ${JSON.stringify(w.pattern)}, which this manifest does not declare`);
    if (typeof w.to !== "string") throw new ManifestError(`rewrite[${i}] (${w.path}) needs a "to" string`);
    if (!Number.isInteger(w.expect) || w.expect < 1) throw new ManifestError(`rewrite[${i}] (${w.path}) needs "expect", the number of matches (at least 1)`);
    if (typeof w.reason !== "string" || !w.reason.trim()) throw new ManifestError(`rewrite[${i}] (${w.path}) has no reason`);
    const pat = patterns.find((p) => p.id === w.pattern) ?? null;   // null: a private pattern that was not loaded
    return { path: w.path, pattern: w.pattern, to: w.to, expect: w.expect, reason: w.reason, regex: pat ? new RegExp(pat.regex, pat.flags + "g") : null };
  });
  const sha256 = createHash("sha256").update(raw).digest("hex");
  return { file, sha256, patterns, notMeasured, private: privateInfo, drop, pendingDrop, allowlist, rewrite };
}

/** Does repo-relative `rel` fall under manifest path `p` (a file, or a directory ending in "/")? */
export function underPath(rel, p) {
  return p.endsWith("/") ? rel.startsWith(p) : rel === p;
}

function listFiles(root) {
  if (existsSync(join(root, ".git"))) {
    const r = spawnSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`git ls-files failed in ${root}: ${(r.stderr || "").trim()}`);
    return { mode: "tracked", files: r.stdout.split("\0").filter(Boolean).sort() };
  }
  // A package of a larger repository (packages/stwin of the monorepo, since
  // 2026-10-30) has no .git of its own. Its tracked files are what ships, and
  // `git ls-files` run inside it lists exactly those, relative to it. An empty
  // answer (a directory nobody committed, inside some other checkout) is NOT
  // read as "nothing to scan": it falls through to the walk below.
  const prefix = spawnSync("git", ["-C", root, "rev-parse", "--show-prefix"], { encoding: "utf8" });
  if (prefix.status === 0 && prefix.stdout.trim() !== "") {
    const r = spawnSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`git ls-files failed in ${root}: ${(r.stderr || "").trim()}`);
    const files = r.stdout.split("\0").filter(Boolean).sort();
    if (files.length > 0) return { mode: "tracked", files };
  }
  const out = [];
  const walk = (dir, prefix) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (ent.name === ".git" || ent.name === "node_modules") continue;
        walk(join(dir, ent.name), rel);
      } else {
        out.push(rel);
      }
    }
  };
  walk(root, "");
  return { mode: "walked", files: out.sort() };
}

function readContent(abs) {
  const st = lstatSync(abs);
  // A symlink is published as its target string, so that string is what is scanned.
  if (st.isSymbolicLink()) return readlinkSync(abs);
  if (!st.isFile()) return null;
  return readFileSync(abs).toString("utf8");
}

function excerpt(line, start, end) {
  const a = Math.max(0, start - EXCERPT);
  const b = Math.min(line.length, end + EXCERPT);
  return (a > 0 ? "…" : "") + line.slice(a, b).replace(/\t/g, " ") + (b < line.length ? "…" : "");
}

/**
 * Scan a tree. Returns { root, mode, filesRead, skippedDropped, missing,
 * hits: [...], allowed: [...], perPattern, unusedAllow }.
 */
export function scanTree({ root, manifest, includeDropped = false }) {
  root = resolve(root);
  const { mode, files } = listFiles(root);
  const hits = [];
  const allowed = [];
  const usedAllow = new Set();
  let filesRead = 0;
  let skippedDropped = 0;
  const missing = [];
  for (const rel of files) {
    if (!includeDropped && manifest.drop.some((d) => underPath(rel, d.path))) { skippedDropped++; continue; }
    const abs = join(root, ...rel.split("/"));
    let content;
    try { content = readContent(abs); } catch { missing.push(rel); continue; }
    if (content === null) continue;
    filesRead++;
    const patterns = manifest.patterns.filter((p) => !p.paths || p.paths.some((q) => underPath(rel, q)));
    if (patterns.length === 0) continue;
    const allowFor = manifest.allowlist.map((a, i) => ({ a, i })).filter(({ a }) => a.path === rel);
    const lines = content.split("\n");
    for (let ln = 0; ln < lines.length; ln++) {
      const line = lines[ln];
      for (const p of patterns) {
        p.re.lastIndex = 0;
        let m;
        while ((m = p.re.exec(line)) !== null) {
          const start = m.index;
          const end = start + m[0].length;
          if (m[0].length === 0) { p.re.lastIndex++; continue; }
          let coveredBy = -1;
          for (const { a, i } of allowFor) {
            for (const t of a.text) {
              let k = line.indexOf(t);
              while (k !== -1) {
                if (k <= start && k + t.length >= end) { coveredBy = i; break; }
                k = line.indexOf(t, k + 1);
              }
              if (coveredBy !== -1) break;
            }
            if (coveredBy !== -1) break;
          }
          const hit = { pattern: p.id, path: rel, line: ln + 1, col: start + 1, match: m[0], excerpt: excerpt(line, start, end) };
          if (coveredBy === -1) hits.push(hit);
          else { usedAllow.add(coveredBy); allowed.push({ ...hit, allow: coveredBy }); }
        }
      }
    }
  }
  const perPattern = manifest.patterns.map((p) => {
    const h = hits.filter((x) => x.pattern === p.id);
    const a = allowed.filter((x) => x.pattern === p.id);
    return {
      id: p.id,
      hits: h.length,
      lines: new Set(h.map((x) => `${x.path}:${x.line}`)).size,
      files: new Set(h.map((x) => x.path)).size,
      allowed: a.length,
    };
  });
  const unusedAllow = manifest.allowlist.map((a, i) => ({ ...a, i })).filter(({ i }) => !usedAllow.has(i));
  const notMeasured = manifest.notMeasured ?? [];
  return { root, mode, filesListed: files.length, filesRead, skippedDropped, missing, hits, allowed, perPattern, unusedAllow, notMeasured };
}

/**
 * 0 CLEAN, 1 LEAK, 3 NOT_MEASURED. A hit is a leak whatever else is missing;
 * otherwise a scan that read nothing, or ran without a declared private
 * pattern, is NOT_MEASURED — never CLEAN.
 */
export function verdictOf(result) {
  if (result.filesRead === 0) return { code: 3, word: "NOT_MEASURED", reason: "zero files were read; a scan that read nothing is not clean" };
  if (result.hits.length > 0) return { code: 1, word: "LEAK" };
  const nm = result.notMeasured ?? [];
  if (nm.length > 0) {
    return { code: 3, word: "NOT_MEASURED",
      reason: `${nm.length} declared private pattern(s) were not loaded (${nm.map((p) => p.id).join(", ")}); ` +
        "the patterns that ran found 0 hits beyond the allowlist, which is not a clean scan" };
  }
  return { code: 0, word: "CLEAN" };
}

export function formatReport(result, manifest, { summary = false, includeDropped = false } = {}) {
  const out = [];
  out.push(`leak-scan: root=${result.root}`);
  out.push(`leak-scan: manifest=${manifest.file} sha256=${manifest.sha256.slice(0, 16)}`);
  if (manifest.private?.loaded) {
    out.push(`leak-scan: private patterns=${manifest.private.file} sha256=${manifest.private.sha256.slice(0, 16)}`);
  } else if (manifest.private) {
    out.push(`leak-scan: private patterns=${manifest.private.file} ABSENT — ` +
      `${(manifest.notMeasured ?? []).map((p) => p.id).join(", ")} NOT_MEASURED`);
  }
  out.push(`leak-scan: files listed=${result.filesListed} (${result.mode}) read=${result.filesRead} ` +
    `skipped-by-drop-list=${result.skippedDropped}${includeDropped ? " (--all: drop list not applied)" : ""}` +
    (result.missing.length ? ` unreadable=${result.missing.length}` : ""));
  if (!summary) {
    const ordered = [...result.hits].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line || a.col - b.col);
    for (const h of ordered) out.push(`HIT ${h.path}:${h.line}:${h.col} [${h.pattern}] ${h.excerpt}`);
  }
  out.push("");
  out.push("pattern                    hits  lines  files  allowlisted");
  for (const p of result.perPattern) {
    out.push(`${p.id.padEnd(26)} ${String(p.hits).padStart(4)}  ${String(p.lines).padStart(5)}  ${String(p.files).padStart(5)}  ${String(p.allowed).padStart(11)}`);
  }
  for (const p of result.notMeasured ?? []) out.push(`${p.id.padEnd(26)} NOT_MEASURED (private pattern not loaded)`);
  const files = [...new Set(result.hits.map((h) => h.path))];
  if (files.length) {
    out.push("");
    out.push(`files with hits beyond the allowlist (${files.length}):`);
    for (const f of files) out.push(`  ${f} (${result.hits.filter((h) => h.path === f).length})`);
  }
  if (result.unusedAllow.length) {
    out.push("");
    out.push(`allowlist entries that covered nothing in this tree (${result.unusedAllow.length}):`);
    for (const a of result.unusedAllow) out.push(`  ${a.path} ${JSON.stringify(a.text)}`);
  }
  const v = verdictOf(result);
  out.push("");
  if (v.code === 3) out.push(`leak-scan: NOT_MEASURED — ${v.reason}`);
  else if (v.code === 1) out.push(`leak-scan: LEAK — ${result.hits.length} hit(s) in ${files.length} file(s) beyond the allowlist (${result.allowed.length} allowlisted)`);
  else out.push(`leak-scan: CLEAN — 0 hits beyond the allowlist (${result.allowed.length} allowlisted) in ${result.filesRead} file(s)`);
  return out.join("\n");
}

function parseArgs(argv) {
  const a = { root: process.cwd(), manifest: DEFAULT_MANIFEST, private: null, all: false, summary: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined) throw new ManifestError(`${k} needs a value`); return v; };
    if (k === "--root") a.root = val();
    else if (k === "--manifest") a.manifest = val();
    else if (k === "--private") a.private = val();
    else if (k === "--all") a.all = true;
    else if (k === "--summary") a.summary = true;
    else if (k === "-h" || k === "--help") a.help = true;
    else throw new ManifestError(`unknown argument ${k}`);
  }
  return a;
}

function main() {
  let args, manifest;
  try {
    args = parseArgs(process.argv.slice(2));
    if (args.help) {
      process.stdout.write("usage: node tools/release/leak-scan.mjs [--root <dir>] [--manifest <file>] [--private <file>] [--all] [--summary]\n");
      return 0;
    }
    manifest = loadManifest(args.manifest, { privateFile: args.private });
  } catch (e) {
    process.stderr.write(`leak-scan: ${e.message}\n`);
    return 2;
  }
  if (!existsSync(args.root) || !lstatSync(args.root).isDirectory()) {
    process.stderr.write(`leak-scan: root ${args.root} is not a directory\n`);
    return 2;
  }
  const result = scanTree({ root: args.root, manifest, includeDropped: args.all });
  process.stdout.write(formatReport(result, manifest, { summary: args.summary, includeDropped: args.all }) + "\n");
  return verdictOf(result).code;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main();

export { ManifestError };
