#!/usr/bin/env node
/**
 * VENDOR stwin INTO morning, SO A STRANGER'S MAC CAN INSTALL THIS.
 *
 * ── THE DEFECT THIS EXISTS TO CLOSE ──────────────────────────────────────────
 *
 * `morning`'s package.json declared `"stwin": "file:../stwin"`. That path is a
 * fact about ONE filesystem — this monorepo, on this laptop. Off it, the
 * specifier resolves to nothing, `npm install morning-0.1.0.tgz` fails before a
 * single line of morning runs, and the connect helper's "find morning" branch
 * can only ever end in a refusal. Measured, 2026-08-22, in an empty /tmp dir:
 *
 *     npm error Could not install from "../stwin" as it does not exist.
 *
 * So morning had no installable artifact at all. Not a bad one — none.
 *
 * ── WHAT THIS SCRIPT DOES, AND WHY THIS SHAPE ────────────────────────────────
 *
 * It runs `npm pack` on the stwin source tree and drops the resulting tarball
 * inside morning at `vendor/stwin-<version>.tgz`, then points package.json at
 * THAT: `"stwin": "file:vendor/stwin-<version>.tgz"`. A path relative to the
 * package root travels with the package; a path relative to a sibling directory
 * does not. npm extracts the vendored tarball into `node_modules/stwin` on the
 * stranger's machine exactly as it would a registry download.
 *
 * Vendoring, not publishing. morning is AGPL-3.0-only (since 2026-11-30; it was
 * Apache-2.0 from 2026-10-24) and stwin is Apache-2.0 (since stwin c66d8af,
 * 2026-10-20), which an AGPL work may bundle as-is; both are still
 * `private: true`. A registry publish is a business decision with an npm
 * account attached, and it is not this script's to make. Nothing here uploads
 * anything.
 *
 * ── STALENESS IS THE PRICE, AND IT IS PAID EXPLICITLY ────────────────────────
 *
 * A vendored copy is a copy: edit `../stwin/src/*` and morning keeps installing
 * yesterday's runtime, silently, which is worse than the broken path it
 * replaced — a wrong answer beats no answer only for someone who does not know
 * it is wrong. So this script also writes `vendor/stwin.vendored.json`, which
 * records the stwin version, the tarball's sha256, and a digest computed over
 * the stwin source files that `files[]` would ship. `test/a-vendored-runtime-
 * that-drifted-is-not-the-runtime.test.js` recomputes that digest whenever the
 * stwin source tree is reachable and goes red the moment the two disagree.
 *
 * The digest is computed here rather than read off the tarball because npm's
 * own tarball is not byte-reproducible (it stamps mtimes), so hashing the .tgz
 * against a rebuild would flag drift on every run and teach everyone to ignore
 * it. Content of the source files is the thing that actually changed or did not.
 *
 * ── USAGE ────────────────────────────────────────────────────────────────────
 *
 *     npm run vendor:stwin              # from morning/, stwin at ../stwin
 *     STWIN_SRC=/path/to/stwin node scripts/vendor-stwin.js
 *
 * Then `npm install` so `node_modules/stwin` and the lockfile follow.
 * `prepack` runs it too, so `npm pack` cannot produce a tarball whose vendored
 * runtime is older than the source sitting next to it.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const MORNING_ROOT = join(HERE, "..");
export const VENDOR_DIR = join(MORNING_ROOT, "vendor");
export const MANIFEST = join(VENDOR_DIR, "stwin.vendored.json");

/** Where the stwin source tree lives when it is reachable at all. */
export function stwinSourceDir() {
  return resolve(process.env.STWIN_SRC || join(MORNING_ROOT, "..", "stwin"));
}

/**
 * Files that never belong in a content digest even when they sit inside a
 * `files[]` directory: npm would not ship them and a scratch tree full of them
 * would make the digest a random number.
 */
const SKIP = new Set(["node_modules", ".git", ".stwin", ".DS_Store"]);

function walk(root, rel, out) {
  const abs = join(root, rel);
  let st;
  try {
    st = statSync(abs);
  } catch {
    return; // a files[] entry naming something absent is stwin's problem, not ours
  }
  if (st.isDirectory()) {
    for (const name of readdirSync(abs).sort()) {
      if (SKIP.has(name) || name.startsWith(".")) continue;
      walk(root, join(rel, name), out);
    }
    return;
  }
  out.push(rel);
}

/**
 * A stable fingerprint of the stwin source that `files[]` would ship.
 *
 * Deliberately NOT `npm pack --dry-run`: the staleness test must stay
 * filesystem-only and fast, and must not need npm (or a network-capable npm) to
 * answer "did the runtime change".
 *
 * A `!`-prefixed entry is an exclusion, as npm reads it: stwin 2a9ede2
 * (2026-10-19) ships `demo/` but not `!demo/repo/`. Walked as a plain path it
 * named nothing, so every file under `demo/repo/` — git-ignored, regenerated
 * by `stwin demo`, never in the tarball — was digested. MEASURED 2026-10-24:
 * re-vendored from a `git archive` of stwin bf0809d (101 files), the live
 * checkout beside it digested 110 (9 under demo/repo/) and the drift check
 * went red on a runtime that matched. The digest covers what would ship, so
 * excluded paths are dropped.
 */
export function stwinSourceDigest(dir = stwinSourceDir()) {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const paths = ["package.json"];
  const norm = (e) => String(e).split("\\").join("/").replace(/^\.\//, "").replace(/\/+$/, "");
  const entries = pkg.files || [];
  const excluded = entries.filter((e) => String(e).startsWith("!")).map((e) => norm(String(e).slice(1))).filter(Boolean);
  for (const entry of entries) {
    if (String(entry).startsWith("!")) continue;
    walk(dir, norm(entry), paths);
  }
  const shipped = (p) => !excluded.some((x) => p === x || p.startsWith(`${x}/`));
  const uniq = [...new Set(paths.map((p) => p.split("\\").join("/")))].filter(shipped).sort();
  const h = createHash("sha256");
  for (const p of uniq) {
    h.update(p);
    h.update("\0");
    h.update(createHash("sha256").update(readFileSync(join(dir, p))).digest("hex"));
    h.update("\n");
  }
  return { digest: `sha256:${h.digest("hex")}`, version: pkg.version, files: uniq.length };
}

export function sha256File(p) {
  return `sha256:${createHash("sha256").update(readFileSync(p)).digest("hex")}`;
}

/** Read the recorded state of the vendored copy, or null if nothing is vendored. */
export function readVendorManifest() {
  if (!existsSync(MANIFEST)) return null;
  return JSON.parse(readFileSync(MANIFEST, "utf8"));
}

/**
 * The real `ps` snapshot this script checks against: every process on the
 * machine, its pid, and its FULL command line (`-ww` — unwrapped, because a
 * truncated argv can silently drop the very path we are looking for).
 *
 * A function, not a top-level call, so a test can hand `processesUnder` a
 * stand-in instead of the real process table.
 */
function defaultPs() {
  return execFileSync("ps", ["-A", "-ww", "-o", "pid=,command="], { encoding: "utf8" });
}

/**
 * Every LIVE process whose command line names a path inside `dir` — read from
 * the kernel via `ps`, not guessed from a pidfile or a lock file, because a
 * pidfile only proves someone once started a process, never that it is the
 * process running right now.
 *
 * MEASURED, 2026-08-30 22:28:09: this script deleted `node_modules/stwin`
 * while pid 83043 (started 21:37:21) was mid-mission, executing exactly
 * `node_modules/stwin/bin/stwin.js run …`. The directory was absent for the
 * 17 seconds until `npm install` re-extracted it. That night, no damage was
 * measured — Node had already loaded what it needed — but a lazy `import()`
 * anywhere inside that window kills a live mission with an error that looks
 * like a code bug and is not one.
 *
 * Matching is substring-on-the-real-path, not argv tokenising: this
 * repository's own path contains spaces ("my project dir"), which makes
 * splitting a command line on whitespace ambiguous between a path boundary
 * and a path that merely has a space in it. The directory we care about is
 * one literal, known string; asking "does this command line contain that
 * string, immediately followed by `/` or the end of the line" is exactly as
 * precise and does not require guessing where an argument begins.
 *
 * Matched against TWO spellings of `dir`, not one, and the raw spelling is
 * checked first — `ps` prints the literal argv a process was launched with,
 * never a resolved path, so a process started as
 * `node /var/folders/…/T/x/bin/y.js` shows exactly that in `ps`, even though
 * `/var` is itself a symlink to `/private/var` on macOS. `realpathSync`ing
 * `dir` before matching (which is the right move for the repo-lock KEY in
 * `repo-lock.js` — both sides of that comparison go through the same
 * resolution) would here compare a RESOLVED directory against an
 * UNRESOLVED command line and silently match nothing. MEASURED: an earlier
 * version of this function did exactly that and failed to see its own test
 * fixture's process (`/var/folders/…` on disk, `/private/var/folders/…`
 * after `realpathSync`) — a live process invisible to its own guard is
 * worse than no guard, because it prints nothing and refuses nothing.
 * `realpathSync`'s answer is kept as a SECOND candidate — not the only one —
 * so a process launched through a different, already-resolved spelling of
 * the same directory is still caught.
 *
 * @param {string} dir
 * @param {{ps?: () => string}} [opts]
 * @returns {{pid: number, command: string}[]}
 */
export function processesUnder(dir, { ps = defaultPs } = {}) {
  const strip = (p) => (p.endsWith("/") ? p.slice(0, -1) : p);
  const needles = new Set([strip(resolve(String(dir || "")))]);
  try {
    needles.add(strip(realpathSync(dir)));
  } catch {
    // dir does not exist (or a component of it does not) — the raw spelling
    // above is still a valid, literal string to check ps for.
  }
  const hits = [];
  for (const line of ps().split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    if (pid === process.pid) continue; // this process is never "running from" the directory it is about to delete
    const command = m[2];
    if ([...needles].some((n) => command === n || command.includes(`${n}/`))) {
      hits.push({ pid, command });
    }
  }
  return hits;
}

/**
 * `null` when it is safe to delete `extracted` — otherwise the refusal, in
 * this repository's house shape (`{missing, why, do}` — `lib/run.js`'s
 * `ensureStarted`, `lib/done-when.js`, `lib/fleet-claim.js` all use it).
 *
 * `force: true` proceeds anyway and prints, loudly, exactly what it
 * overrode — a stale lock or a zombie process must never brick the operator,
 * but overriding it is a deliberate act with its own paper trail, not a
 * silent one.
 */
export function refuseIfInUse(extracted, { force = false, ps } = {}) {
  const hits = processesUnder(extracted, { ps });
  if (!hits.length) return null;

  const named = hits.map((h) => `pid ${h.pid} (${h.command})`).join("; ");
  if (force) {
    console.error(`  --force: overriding ${hits.length} live process(es) running from ${extracted}:`);
    for (const h of hits) console.error(`    pid ${h.pid}  ${h.command}`);
    return null;
  }

  return {
    missing: "an idle node_modules/stwin",
    why: `${hits.length} live process(es) are executing from ${extracted} right now: ${named}. `
      + "Deleting the directory a running process is reading from leaves a hole — measured "
      + "2026-08-30, a 17-second window with the directory entirely absent — that a lazy "
      + "`import()` inside it turns into a mission-killing error that looks like a code bug "
      + "and is not one.",
    do: "Wait for it to finish (`morning watch status` if it is a claimed mission), or pass "
      + "--force to override deliberately once you know it is safe.",
  };
}

export function vendorStwin({ src = stwinSourceDir(), quiet = false, force = false, ps } = {}) {
  const say = (s) => { if (!quiet) console.log(s); };
  if (!existsSync(join(src, "package.json"))) {
    throw new Error(
      `stwin source not found at ${src}\n`
      + "  This script regenerates morning's vendored copy of the stwin runtime and\n"
      + "  needs the stwin source tree to do it. Point it at one with STWIN_SRC=…\n"
      + "  An installed copy of morning never runs this — vendor/ ships prebuilt.",
    );
  }

  // BEFORE anything else runs, and well before the delete below: a refusal
  // that fires once node_modules/stwin is already gone is not a refusal.
  // See processesUnder()'s header — this is the 2026-08-30 22:28:09 incident.
  const extractedEarly = join(MORNING_ROOT, "node_modules", "stwin");
  const blocked = refuseIfInUse(extractedEarly, { force, ps });
  if (blocked) {
    const err = new Error(`refusing to vendor — node_modules/stwin is in use (${blocked.missing})`);
    err.blocked = blocked;
    throw err;
  }

  const { digest, version, files } = stwinSourceDigest(src);
  mkdirSync(VENDOR_DIR, { recursive: true });

  // npm pack writes <name>-<version>.tgz; --pack-destination puts it here.
  const out = execFileSync(
    "npm",
    ["pack", "--pack-destination", VENDOR_DIR, "--json"],
    { cwd: src, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  const packed = JSON.parse(out)[0];
  const tarball = packed.filename;
  const tarballPath = join(VENDOR_DIR, tarball);
  if (!existsSync(tarballPath)) throw new Error(`npm pack reported ${tarball} but it is not at ${tarballPath}`);

  /* Exactly one vendored runtime, always. A directory holding two versions is a
   * directory where package.json's answer to "which one" is the only answer,
   * and the other one ships anyway inside morning's own tarball. */
  for (const name of readdirSync(VENDOR_DIR)) {
    if (name.endsWith(".tgz") && name !== tarball) {
      rmSync(join(VENDOR_DIR, name));
      say(`  removed stale ${name}`);
    }
  }

  const spec = `file:vendor/${tarball}`;
  const pkgPath = join(MORNING_ROOT, "package.json");
  const raw = readFileSync(pkgPath, "utf8");
  const pkg = JSON.parse(raw);
  const before = pkg.dependencies?.stwin;
  pkg.dependencies = { ...(pkg.dependencies || {}), stwin: spec };
  const next = `${JSON.stringify(pkg, null, 2)}\n`;
  if (next !== raw) writeFileSync(pkgPath, next);

  /* MEASURED 2026-08-22, and it is the trap this whole mechanism would die in:
   * a re-vendor at the SAME stwin version writes the same filename, so the
   * dependency spec does not change, so `npm install` says "up to date" and
   * leaves the OLD extracted copy in node_modules. Every test then runs against
   * the runtime you just replaced, and passes. Deleting the extracted copy here
   * makes the next `npm install` re-extract by force. */
  const extracted = extractedEarly;
  if (existsSync(extracted)) {
    // Re-checked here, not just up front: `npm pack` above can run for
    // seconds, and the gap between "checked" and "deleted" is exactly the
    // window the 2026-08-30 incident lives in. Re-reading the live process
    // table immediately before the delete does not make the two operations
    // atomic (nothing outside a filesystem lock on the directory could), but
    // it is the same discipline `acquireRepoLock`'s header asks for: check
    // right where you act, not once, earlier, and trust it.
    const late = refuseIfInUse(extracted, { force, ps });
    if (late) {
      const err = new Error(`refusing to remove node_modules/stwin — it started being used since the earlier check (${late.missing})`);
      err.blocked = late;
      throw err;
    }
    rmSync(extracted, { recursive: true, force: true });
    say("  removed node_modules/stwin — run `npm install` to re-extract");
  }

  /* Same trap, one layer down and worse, because it survives deleting
   * node_modules: package-lock.json pins an `integrity` for the old tarball,
   * npm matches that hash in ~/.npm/_cacache and re-extracts the CACHED bytes
   * rather than reading the file we just wrote. Measured: the new tarball
   * carried an export the installed copy did not have. Dropping the lock entry
   * makes npm hash the file on disk and record that instead. */
  const lockPath = join(MORNING_ROOT, "package-lock.json");
  if (existsSync(lockPath)) {
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    if (lock.packages?.["node_modules/stwin"]) {
      delete lock.packages["node_modules/stwin"];
      writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
      say("  dropped the stale node_modules/stwin entry from package-lock.json");
    }
  }

  const manifest = {
    name: "stwin",
    version,
    spec,
    tarball,
    tarball_bytes: statSync(tarballPath).size,
    tarball_sha256: sha256File(tarballPath),
    source_digest: digest,
    source_file_count: files,
    vendored_at: vendoredAt(),
    note:
      "Regenerate with `npm run vendor:stwin`. source_digest fingerprints the stwin "
      + "source files that stwin's package.json files[] would ship; the staleness test "
      + "recomputes it whenever that source tree is reachable.",
  };
  writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);

  say(`  vendored stwin@${version} → vendor/${tarball} (${manifest.tarball_bytes} bytes)`);
  say(`  source digest ${digest} over ${files} files from ${relative(MORNING_ROOT, src) || src}`);
  if (before !== spec) say(`  package.json dependencies.stwin: ${before} → ${spec}`);
  return manifest;
}

/**
 * `--check`: the pack-time gate. Answers "would `npm pack` ship the runtime that
 * is actually here", and NOTHING else — it never regenerates.
 *
 * That restraint is the point. The obvious design is a `prepack` that re-vendors
 * automatically, and it is wrong: re-vendoring deletes `node_modules/stwin`, and
 * `node_modules/stwin` is precisely what `bundleDependencies` packs INTO the
 * tarball. A self-healing prepack would therefore produce, silently, a morning
 * tarball with an empty bundle — an artifact that installs and then cannot find
 * its own runtime. So the pack step refuses and tells you the two commands
 * instead of half-running them.
 */
export function checkVendor() {
  const problems = [];
  const pkg = JSON.parse(readFileSync(join(MORNING_ROOT, "package.json"), "utf8"));
  const spec = pkg.dependencies?.stwin;
  const m = readVendorManifest();

  if (!m) problems.push(`no ${relative(MORNING_ROOT, MANIFEST)} — nothing has been vendored`);
  else {
    if (spec !== m.spec) problems.push(`package.json says ${spec}, vendored manifest says ${m.spec}`);
    const tgz = join(VENDOR_DIR, m.tarball);
    if (!existsSync(tgz)) problems.push(`vendor/${m.tarball} is missing`);
    else if (sha256File(tgz) !== m.tarball_sha256) problems.push(`vendor/${m.tarball} does not match its recorded sha256`);
  }

  /* Bundling packs what is in node_modules, not what is in vendor/. An absent
   * or unextracted copy means the tarball would carry an empty bundle. */
  const extracted = join(MORNING_ROOT, "node_modules", "stwin");
  if (!existsSync(join(extracted, "package.json"))) {
    problems.push("node_modules/stwin is not installed — bundleDependencies would pack nothing");
  } else if (m) {
    const installed = JSON.parse(readFileSync(join(extracted, "package.json"), "utf8"));
    if (installed.version !== m.version) {
      problems.push(`node_modules/stwin is ${installed.version}, vendored tarball is ${m.version}`);
    }
  }

  const src = stwinSourceDir();
  if (m && existsSync(join(src, "package.json"))) {
    const now = stwinSourceDigest(src);
    if (now.version !== m.version) problems.push(`stwin source is ${now.version}, vendored copy is ${m.version}`);
    else if (now.digest !== m.source_digest) problems.push(`the stwin source at ${src} changed since it was vendored`);
  }

  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.includes("--check")) {
      const problems = checkVendor();
      if (problems.length) {
        console.error("vendor-stwin --check FAILED:");
        for (const p of problems) console.error(`  · ${p}`);
        console.error("\n  → npm run vendor:stwin && npm install");
        process.exit(1);
      }
      const m = readVendorManifest();
      const src = stwinSourceDir();
      /* "current" is a claim about the stwin source. With no source here (the
       * CI checks out morning alone) only the tarball, manifest and install
       * were checked, and the line says exactly that. */
      if (existsSync(join(src, "package.json"))) {
        console.log(`  vendored stwin@${m.version} is current (${m.tarball}, ${m.tarball_bytes} bytes), compared with the stwin source at ${src}`);
      } else {
        console.log(`  vendored stwin@${m.version} matches its tarball, manifest and install (${m.tarball}, ${m.tarball_bytes} bytes)`);
        console.log(`  NOT compared with the stwin source: none at ${src} (set STWIN_SRC, or check out stwin/ beside morning)`);
      }
    } else {
      vendorStwin({ force: process.argv.includes("--force") });
    }
  } catch (e) {
    console.error(`vendor-stwin: ${e.message}`);
    if (e.blocked) {
      console.error(`  missing: ${e.blocked.missing}`);
      console.error(`  why: ${e.blocked.why}`);
      console.error(`  do: ${e.blocked.do}`);
    }
    process.exit(1);
  }
}

/**
 * When the vendoring happened, as the manifest records it. A reproducible build
 * (the public-tree builder) sets SOURCE_DATE_EPOCH — the reproducible-builds.org
 * convention, whole seconds since 1970 — so two builds of the same inputs write
 * the same bytes; otherwise it is now. A SOURCE_DATE_EPOCH that is not whole
 * seconds is refused by name, never replaced by the clock (it would quietly stop
 * being reproducible).
 */
export function vendoredAt(env = process.env, now = () => new Date()) {
  const raw = env?.SOURCE_DATE_EPOCH;
  if (raw === undefined || raw === "") return now().toISOString();
  if (!/^\d{1,12}$/.test(String(raw))) {
    throw new Error(`SOURCE_DATE_EPOCH=${JSON.stringify(raw)} is not whole seconds since 1970 — unset it, or give it the build's timestamp`);
  }
  return new Date(Number(raw) * 1000).toISOString();
}
