#!/usr/bin/env node
/**
 * A secret in the tree is found before it ships.
 *
 *   node bin/check-tree-secrets.js            # npm run check:tree-secrets
 *
 * WHAT WAS TRUE BEFORE THIS FILE (docs/STATE-2026-08-30.md, row "Secret scan
 * scans nothing"). `npm run check-secrets` asks the live plane whether the
 * production secrets are SET. `bin/check-leaks.sh` asks the right question of
 * the tree — but through `gitleaks`, and on a machine without that binary it
 * refuses at its first line (measured 2026-09-17: "gitleaks not installed",
 * exit 1, 8 ms, zero files read). Refusing is correct and is still not a scan.
 * Nothing in `npm test` or `npm run check` has ever read a tracked file looking
 * for a key.
 *
 * WHAT THIS MEASURES. Every file in `git ls-files -z` — the index, so a staged
 * new file counts and a gitignored one (node_modules/, dist/, .env.local) is
 * out by construction — plus, when it exists, the built `dist/` (the artifact
 * is what ships; a clean src/ proves nothing about the bundle). Untracked,
 * un-added scratch is NOT in the surface: it can neither produce a finding nor
 * hide one, because a finding lives in a file, and the file list comes from
 * git, not from the disk. History is NOT_MEASURED here; a key committed and
 * deleted last week is a different gate with a different remedy (rotate, then
 * rewrite).
 *
 * Measured 2026-09-17 on this tree: 1341 tracked files + 354 in dist/ =
 * 415 MB, 438 of them binary, all read and regexed in under one second. So no
 * file is skipped for being large or binary — a skip list is a place to hide.
 *
 * THE INSTRUMENT PROVES ITSELF EVERY RUN. This repository's most-repeated
 * defect is the check that ceased to be a check (`no_changes_under` returned
 * PASS for months; `changes_under` was implemented and absent from the kind
 * list). So every pattern below has a POSITIVE CONTROL — a fake credential of
 * the right shape in `test/fixtures/secret-scan/<pattern>.txt` — and the
 * controls are scanned in the same process, with the same regexes, on every
 * run. Two lists are compared BOTH ways: a pattern without a fixture is a
 * refusal, and a fixture without a pattern that fired in it is a refusal. That
 * second direction is the one that matters: comment out a pattern and its
 * fixture is still on disk, still unfired, and this exits 2 — never 0. The
 * fixture directory is not exempt from the scan; it is held to a stricter
 * standard (exactly one finding per file, of the pattern the file is named
 * for), so a real key pasted into a fixture is still a finding.
 *
 * THREE EXIT CODES, NEVER TWO — "clean" and "not measured" are different
 * sentences:
 *
 *   0  scanned, no findings, every control fired
 *   1  scanned, findings (printed as file:line, pattern, first 6 chars)
 *   2  the instrument is broken or the surface is unknown: a control did not
 *      fire, git could not list the tree, a listed file could not be read, an
 *      allow entry matches nothing, an allowlist file is not tracked. Findings
 *      already seen are still printed — they are a lower bound, not a verdict.
 *
 * ALLOWING A MATCH. Two shapes, both with a reason a reviewer can disagree
 * with, and both are themselves checked: an allow that matches nothing is a
 * check that ceased to be a check, and exits 2.
 *
 *   inline   any comment on the SAME LINE containing
 *                secret-scan: allow <reason>
 *            where <reason> is prose (a reason written literally as a
 *            placeholder in angle brackets, like the one in this sentence, is
 *            documentation, not an allow — it neither allows nor goes stale).
 *   file     `.secret-scan-allow` at the repo root, one entry per line:
 *                <path> <pattern> <reason…>
 *            `#` starts a comment. The file must be TRACKED, or it is an
 *            exemption nobody reviewed and the run refuses.
 *
 * Secret VALUES are never printed. A finding shows the first six characters
 * and the length, which is enough to find the line and not enough to use it.
 *
 * OPTIONS (for the suite that grades this file; a plain run needs none)
 *   --root <dir>       git tree to scan (default: this repository)
 *   --scan <dir>       scan a plain directory instead of a git tree; dist/ is
 *                      then scanned only when --dist names it
 *   --dist <dir>       the built artifact (default: <root>/dist, when present)
 *   --no-dist          do not scan dist/ even if present
 *   --controls <dir>   fixture directory (default: <repo>/test/fixtures/secret-scan)
 *   --allowlist <f>    allowlist file (default: <root>/.secret-scan-allow)
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");

/* ── the patterns ──────────────────────────────────────────────────────────
 *
 * Each name is also a fixture file name. `L` and `R` are the boundary guards:
 * a token embedded in a longer base64/hex run is not that token. Minimum
 * lengths are the point — `ghp_x`, `whsec_test`, `stwin_x` are the doc examples
 * this tree already carries (26 of them, surveyed 2026-09-17) and none is a
 * credential. The shapes for this product's own tokens come from
 * supabase/functions/_shared/cli-token.ts (24 random bytes → 48 hex) and
 * _shared/service-token.ts (32 bytes → 64 hex).
 */
const L = "(?<![A-Za-z0-9_-])";
const R = "(?![A-Za-z0-9_-])";

/** A JWT is a service-role finding only if its payload SAYS so. The Supabase
 * anon key has the same shape and is public by design (it sits in the built
 * bundle on purpose); matching the `eyJ` prefix alone would make every run red
 * for a reason no edit could fix — the death check-leaks.sh documents. */
function isServiceRoleJwt(token) {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return payload && payload.role === "service_role";
  } catch {
    return false;
  }
}

export const PATTERNS = [
  { name: "anthropic-key", re: `${L}sk-ant-[A-Za-z0-9_-]{32,}${R}` },
  { name: "openai-key", re: `${L}sk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{40,}${R}` },
  { name: "stripe-live-secret", re: `${L}sk_live_[A-Za-z0-9]{24,}${R}` },
  { name: "stripe-test-secret", re: `${L}sk_test_[A-Za-z0-9]{24,}${R}` },
  { name: "stripe-restricted-key", re: `${L}rk_live_[A-Za-z0-9]{24,}${R}` },
  { name: "stripe-webhook-secret", re: `${L}whsec_[A-Za-z0-9]{24,}${R}` },
  { name: "github-token", re: `${L}gh[pousr]_[A-Za-z0-9]{36}${R}` },
  { name: "github-fine-grained-token", re: `${L}github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59}${R}` },
  { name: "aws-access-key", re: `${L}(?:AKIA|ASIA)[0-9A-Z]{16}${R}` },
  { name: "private-key-block", re: `-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----` },
  { name: "supabase-service-role-jwt", re: `${L}eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}${R}`, confirm: isServiceRoleJwt },
  { name: "stwin-cli-token", re: `${L}stwin_[0-9a-f]{48}${R}` },
  { name: "stsa-service-token", re: `${L}stsa_[0-9a-f]{64}${R}` },
  { name: "slack-webhook", re: `https://hooks\\.slack\\.com/services/[A-Za-z0-9]+/[A-Za-z0-9]+/[A-Za-z0-9]{16,}` },
  { name: "discord-webhook", re: `https://(?:ptb\\.|canary\\.)?discord(?:app)?\\.com/api/webhooks/[0-9]{6,}/[A-Za-z0-9_-]{32,}` },
];

/* One pass per file, not one per pattern: 15 passes over 415 MB is a budget
 * this gate does not have. The match is attributed afterwards by testing each
 * pattern anchored against the matched text alone. */
const COMBINED = new RegExp(PATTERNS.map((p) => `(?:${p.re})`).join("|"), "g");
const ANCHORED = PATTERNS.map((p) => ({ ...p, anchored: new RegExp(`^(?:${p.re})$`) }));

/* The inline allow marker. The reason is what follows on the line, minus a
 * closing comment token. A reason that is a placeholder in angle brackets is
 * documentation of the marker, not a use of it. */
const ALLOW_MARKER = /secret-scan:\s*allow\b[ \t]*(.*)$/m;

function redact(secret) {
  return `${secret.slice(0, 6)}… (${secret.length} chars)`;
}

/**
 * Scan one file's bytes. Returns findings and the allow markers seen, with
 * line numbers. Latin-1 decoding keeps byte offsets and never throws on a
 * binary file; every shape above is ASCII.
 */
export function scanContent(buf, path) {
  const text = buf.toString("latin1");
  const findings = [];
  const markers = [];

  let line = 1;
  let scanned = 0;
  const lineAt = (idx) => {
    for (; scanned < idx; scanned++) if (text.charCodeAt(scanned) === 10) line++;
    return line;
  };
  const lineText = (idx) => {
    const start = text.lastIndexOf("\n", idx - 1) + 1;
    const end = text.indexOf("\n", idx);
    return text.slice(start, end === -1 ? text.length : end);
  };

  COMBINED.lastIndex = 0;
  for (const m of text.matchAll(COMBINED)) {
    const hit = m[0];
    const pat = ANCHORED.find((p) => p.anchored.test(hit));
    if (!pat) continue; // cannot happen: COMBINED is the union of ANCHORED
    if (pat.confirm && !pat.confirm(hit)) continue;
    findings.push({ path, line: lineAt(m.index), pattern: pat.name, redacted: redact(hit), lineText: lineText(m.index) });
  }

  if (text.includes("secret-scan:")) {
    line = 1; scanned = 0;
    const re = /secret-scan:/g;
    for (const m of text.matchAll(re)) {
      const lt = lineText(m.index);
      const mm = ALLOW_MARKER.exec(lt);
      if (!mm) continue;
      const reason = mm[1].replace(/(\*\/|-->|\*\))\s*$/, "").trim();
      if (/^<[^>]*>$/.test(reason)) continue; // a placeholder documents the marker
      markers.push({ path, line: lineAt(m.index), reason });
    }
  }
  return { findings, markers };
}

/* ── the surface ─────────────────────────────────────────────────────────── */

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

function gitTracked(root) {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  return out.split("\0").filter(Boolean);
}

function readListed(root, rel, gitMode) {
  const abs = join(root, rel);
  try {
    return readFileSync(abs);
  } catch (e) {
    if (gitMode && e.code === "ENOENT") {
      // Tracked, deleted from the working tree: the content is still in the
      // repository, so it is still in the question.
      return execFileSync("git", ["show", `:${rel}`], { cwd: root, maxBuffer: 1 << 28 });
    }
    throw e;
  }
}

function parseAllowlist(file) {
  const entries = [];
  const errors = [];
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((raw, i) => {
    const s = raw.replace(/#.*$/, "").trim();
    if (!s) return;
    const [path, pattern, ...reason] = s.split(/\s+/);
    if (!path || !pattern || reason.length === 0) {
      errors.push(`${basename(file)}:${i + 1}: an allow entry is "<path> <pattern> <reason…>"; this one has no reason`);
      return;
    }
    entries.push({ path, pattern, reason: reason.join(" "), line: i + 1, matched: 0 });
  });
  return { entries, errors };
}

/* ── the run ─────────────────────────────────────────────────────────────── */

export function run(argv, log = console.log, err = console.error) {
  const t0 = performance.now();
  const opt = { root: REPO, scan: null, dist: null, noDist: false, controls: join(REPO, "test/fixtures/secret-scan"), allowlist: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return resolve(argv[++i]); };
    if (a === "--root") opt.root = next();
    else if (a === "--scan") opt.scan = next();
    else if (a === "--dist") opt.dist = next();
    else if (a === "--no-dist") opt.noDist = true;
    else if (a === "--controls") opt.controls = next();
    else if (a === "--allowlist") opt.allowlist = next();
    else throw new Error(`unknown option ${a}`);
  }
  const gitMode = !opt.scan;
  const root = gitMode ? opt.root : opt.scan;
  const allowlistFile = opt.allowlist || join(root, ".secret-scan-allow");
  const broken = []; // reasons the instrument cannot claim "clean"

  log("");
  log("check-tree-secrets — a secret in the tree is found before it ships");
  log("========================================");
  log(`  ${gitMode ? "tree" : "dir"}:     ${root}`);

  // 1. the surface
  let listed;
  try {
    listed = gitMode ? gitTracked(root) : walk(root).map((p) => relative(root, p));
  } catch (e) {
    err(`  ✗ could not list the surface: ${e.message.split("\n")[0]}`);
    err("    Nothing was scanned. This is not a clean tree; it is an unlisted one.");
    return 2;
  }
  const controlsRel = relative(root, opt.controls);
  const controlsInside = controlsRel && !controlsRel.startsWith("..") && !resolve(controlsRel).startsWith(sep + "..");
  const treeFiles = controlsInside
    ? listed.filter((f) => !(f === controlsRel || f.startsWith(controlsRel + "/")))
    : listed;

  let distFiles = [];
  const distDir = opt.noDist ? null : opt.dist || (gitMode ? join(root, "dist") : null);
  if (distDir && existsSync(distDir) && statSync(distDir).isDirectory()) distFiles = walk(distDir);

  if (treeFiles.length === 0) {
    err("  ✗ the surface is empty: git lists no files. A scan of nothing exits 0");
    err("    and means nothing; this gate will not spend that as a PASS.");
    return 2;
  }

  // 2. scan the tree and the artifact
  const findings = [];
  const markers = [];
  let bytes = 0;
  const scanOne = (buf, shownPath) => {
    bytes += buf.length;
    const r = scanContent(buf, shownPath);
    findings.push(...r.findings);
    markers.push(...r.markers);
  };
  for (const rel of treeFiles) {
    let buf;
    try {
      buf = readListed(root, rel, gitMode);
    } catch (e) {
      err(`  ✗ listed but unreadable: ${rel} (${e.code || e.message})`);
      err("    A partial scan reported as a clean one is the failure this gate exists");
      err("    to prevent, so the run is a refusal.");
      return 2;
    }
    scanOne(buf, rel);
  }
  for (const abs of distFiles) scanOne(readFileSync(abs), relative(root, abs) || abs);

  log(`  surface:  ${treeFiles.length} ${gitMode ? "tracked files (git ls-files)" : "files"}` +
      (distDir && distFiles.length ? ` + ${distFiles.length} files in ${relative(root, distDir) || distDir}/ (the artifact)` : distDir ? ` (no ${relative(root, distDir) || "dist"}/ present — artifact NOT_MEASURED)` : "") +
      `, ${(bytes / 1e6).toFixed(1)} MB, nothing skipped`);

  // 3. the controls: every pattern must have fired in its own fixture, this run
  /* Every file in the control directory is read. `<pattern>.txt` is a control;
   * anything else there is ordinary content and its findings are findings —
   * the directory is excluded from the tree pass above only because it is
   * scanned here, and a file it holds that neither pass read would be a hole. */
  let controlFiles = [];
  const controlFindings = [];
  try {
    for (const abs of walk(opt.controls).sort()) {
      const shown = controlsInside ? relative(root, abs) : abs;
      const r = scanContent(readFileSync(abs), shown);
      if (dirname(abs) === resolve(opt.controls) && abs.endsWith(".txt")) {
        controlFiles.push(basename(abs));
        controlFindings.push(...r.findings.map((x) => ({ ...x, control: basename(abs, ".txt") })));
      } else findings.push(...r.findings);
    }
  } catch (e) {
    broken.push(`the control directory ${opt.controls} cannot be read (${e.code}); no pattern proved itself`);
  }
  const fired = new Set();
  for (const p of PATTERNS) {
    if (!controlFiles.includes(`${p.name}.txt`)) broken.push(`pattern ${p.name} has no positive control (expected ${p.name}.txt in the control directory)`);
  }
  for (const f of controlFiles) {
    const name = f.replace(/\.txt$/, "");
    const own = controlFindings.filter((x) => x.control === name && x.pattern === name);
    const other = controlFindings.filter((x) => x.control === name && x.pattern !== name);
    if (own.length === 1) fired.add(name);
    else if (own.length === 0) broken.push(`control ${name} DID NOT FIRE: the fixture is on disk and no pattern named ${name} found its planted secret`);
    else broken.push(`control ${name} fired ${own.length} times; a fixture plants exactly one secret`);
    // A fixture is not an exemption. Anything else in it is a finding.
    findings.push(...other);
  }
  if (controlFiles.length === 0 && broken.length === 0) broken.push("the control directory holds no fixtures; nothing proved itself");
  log(`  controls: ${fired.size}/${PATTERNS.length} patterns fired in their own fixture` +
      (controlFiles.length !== PATTERNS.length ? ` (${controlFiles.length} fixtures on disk)` : ""));

  // 4. allows — each must match something, or it is a check that ceased to be a check
  let allowEntries = [];
  if (existsSync(allowlistFile)) {
    if (gitMode) {
      const rel = relative(root, allowlistFile);
      if (!listed.includes(rel)) broken.push(`${rel} exists but is not tracked: an allowlist nobody can review is not an allowlist`);
    }
    const parsed = parseAllowlist(allowlistFile);
    allowEntries = parsed.entries;
    broken.push(...parsed.errors);
  }
  const kept = [];
  const allowed = [];
  for (const f of findings) {
    const inline = markers.find((m) => m.path === f.path && m.line === f.line);
    const entry = allowEntries.find((e) => e.path === f.path && e.pattern === f.pattern);
    if (inline) {
      if (!inline.reason) broken.push(`${f.path}:${f.line}: inline allow has no reason`);
      inline.matched = (inline.matched || 0) + 1;
      allowed.push({ ...f, reason: inline.reason });
    } else if (entry) {
      entry.matched++;
      allowed.push({ ...f, reason: entry.reason });
    } else kept.push(f);
  }
  for (const m of markers) {
    if (!m.matched) broken.push(`${m.path}:${m.line}: an inline allow marker matches nothing — a stale allow is a check that ceased to be a check`);
  }
  for (const e of allowEntries) {
    if (e.matched === 0) broken.push(`${basename(allowlistFile)}:${e.line}: allow entry "${e.path} ${e.pattern}" matches nothing — stale`);
  }
  log(`  allows:   ${allowed.length} match(es) allowed by ${markers.length} inline marker(s) and ${allowEntries.length} allowlist entr${allowEntries.length === 1 ? "y" : "ies"}`);
  for (const a of allowed) log(`            allowed  ${a.pattern}  ${a.path}:${a.line}  ${a.redacted}  — ${a.reason}`);

  // 5. the verdict
  const ms = Math.round(performance.now() - t0);
  log("");
  for (const f of kept) log(`  FINDING  ${f.pattern.padEnd(26)} ${f.path}:${f.line}  ${f.redacted}`);
  if (kept.length) log("");

  if (broken.length) {
    err(`  ✗ INSTRUMENT BROKEN — this run cannot say "clean" (${ms} ms)`);
    for (const b of broken) err(`    · ${b}`);
    if (kept.length) err(`    The ${kept.length} finding(s) above are a lower bound, not a verdict.`);
    err("");
    return 2;
  }
  if (kept.length) {
    err(`  ✗ ${kept.length} SECRET-SHAPED STRING(S) IN CONTENT THAT SHIPS (${ms} ms)`);
    err("    Each is in a file git tracks or in the built artifact, so each is fixable by");
    err("    editing a file. If one is real: rotate it first, then remove it. If it is a");
    err("    fixture, say why on the same line:  " + "secret-scan: " + "allow <why this cannot be live>");
    err("");
    return 1;
  }
  log(`  ✓ clean: no secret-shaped string in ${treeFiles.length + distFiles.length} files, and all ${PATTERNS.length} controls fired (${ms} ms)`);
  log("    (history NOT_MEASURED; untracked scratch NOT in the surface — it cannot hide a finding, and cannot be one)");
  log("");
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let code;
  try {
    code = run(process.argv.slice(2));
  } catch (e) {
    console.error(`  ✗ check-tree-secrets could not complete: ${e.message}`);
    code = 2;
  }
  process.exit(code);
}
