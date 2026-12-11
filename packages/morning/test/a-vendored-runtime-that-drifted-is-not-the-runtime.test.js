/**
 * A VENDORED RUNTIME THAT DRIFTED IS NOT THE RUNTIME.
 *
 * ── WHAT WAS BROKEN, MEASURED 2026-08-22 ─────────────────────────────────────
 *
 * `morning/package.json` said `"stwin": "file:../stwin"`. That is not a version
 * and not a package — it is a claim about one laptop's directory layout. On any
 * other Mac:
 *
 *     $ npm install /tmp/morning-0.1.0.tgz
 *     npm error Could not install from "../stwin" as it does not exist.
 *
 * So there was no installable morning. The connect helper's whole "find morning"
 * branch could only ever end in a refusal, and it said so honestly, which was
 * the right thing to say about a package that could not be installed.
 *
 * Two more of the same shape were in the shipped code, not just the manifest:
 * `lib/doctor.js` imported `../../stwin/src/graph.js` and
 * `../../stwin/src/participant-isolate.js` — relative paths that climb OUT of
 * the morning package into a sibling checkout. They resolve here and nowhere
 * else, and `morning doctor` is the first command a stranger runs.
 *
 * The fix is `scripts/vendor-stwin.js`: `npm pack` the stwin source into
 * `vendor/stwin-<version>.tgz` inside morning, and depend on THAT. A path
 * relative to the package root travels with the package.
 *
 * ── WHY THIS FILE EXISTS RATHER THAN A COMMENT SAYING "REMEMBER TO RE-VENDOR" ─
 *
 * A vendored copy is a copy. Edit `../stwin/src/*` and morning keeps installing
 * yesterday's runtime — silently, and silence is the failure that costs the day.
 * So the vendor step records a digest of the stwin source it packed, and this
 * file recomputes that digest whenever the stwin source tree is reachable. When
 * they disagree, the answer is `npm run vendor:stwin && npm install`.
 *
 * It also guards the way back: any dependency spec containing `../`, or any
 * shipped import climbing out of the package, fails here rather than on a
 * stranger's machine an hour after they gave up.
 *
 * ── WHAT IS NOT PROVEN HERE (rule 10) ────────────────────────────────────────
 *
 * Nothing here runs `npm pack` or `npm install` — this file is filesystem-only
 * and fast on purpose, because a packaging test that costs a minute is a
 * packaging test people stop running. It cannot show that the tarball installs;
 * only that the thing that would be packed still points at the runtime that is
 * actually here. The install itself is proven by hand in a clean /tmp directory,
 * and the result of that run is written up in the packaging record — not
 * asserted here, because an assertion that shells out to npm would be a
 * different, slower test wearing this one's name.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { skipUnlessPresent } from "./helpers/sibling.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  MORNING_ROOT,
  VENDOR_DIR,
  MANIFEST,
  readVendorManifest,
  sha256File,
  stwinSourceDigest,
  stwinSourceDir,
} from "../scripts/vendor-stwin.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = JSON.parse(readFileSync(join(MORNING_ROOT, "package.json"), "utf8"));

/** Directories package.json ships. Anything importing out of these is shipped. */
const SHIPPED_DIRS = (PKG.files || [])
  .filter((f) => f.endsWith("/"))
  .map((f) => f.replace(/\/$/, ""))
  .filter((f) => f !== "vendor");

function jsFilesUnder(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) jsFilesUnder(p, out);
    else if (/\.(js|mjs|cjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("the dependency on stwin is one a stranger's npm can resolve", () => {
  it("names a tarball inside this package, never a sibling directory", () => {
    const spec = PKG.dependencies?.stwin;
    assert.ok(spec, "morning has no dependency on stwin at all");
    assert.match(
      spec,
      /^file:vendor\/stwin-[^/]+\.tgz$/,
      `dependencies.stwin is ${JSON.stringify(spec)} — it must be `
      + "`file:vendor/stwin-<version>.tgz`, a path that travels with the package. "
      + "Run `npm run vendor:stwin`.",
    );
  });

  it("has no dependency whose spec climbs out of the package", () => {
    const all = { ...(PKG.dependencies || {}), ...(PKG.devDependencies || {}), ...(PKG.optionalDependencies || {}) };
    for (const [name, spec] of Object.entries(all)) {
      assert.ok(
        !String(spec).includes("../"),
        `dependency ${name} is ${JSON.stringify(spec)} — a \`../\` specifier resolves `
        + "on this filesystem and nowhere else; that is the defect this file exists for",
      );
    }
  });

  it("bundles the runtime, because a nested file: spec does not survive install", () => {
    /* MEASURED 2026-08-22, in an empty /tmp directory, with `"stwin":
     * "file:vendor/stwin-0.1.0.tgz"` and no bundling:
     *
     *   npm warn tarball tarball data for stwin@file:vendor/stwin-0.1.0.tgz
     *     (null) seems to be corrupted. Trying again.        ×4
     *   npm error ENOENT: no such file or directory, open
     *     '…/node_modules/morning/vendor/stwin-0.1.0.tgz'
     *
     * npm builds the dependency tree BEFORE it extracts morning, so the
     * vendored tarball it is told to read does not exist yet. The `file:` spec
     * is still the right declaration — it names exactly what was vendored, and
     * it fails loudly rather than silently resolving some unrelated package
     * called `stwin` off the public registry — but it is not the mechanism.
     * `bundleDependencies` is: npm packs `node_modules/stwin` INTO morning's
     * tarball and the extracted copy is already in place at install time. */
    assert.ok(
      (PKG.bundleDependencies || []).includes("stwin"),
      "bundleDependencies does not include stwin — `npm install <morning.tgz>` "
      + "on a machine without this monorepo fails with ENOENT on vendor/*.tgz",
    );
  });

  it("gates `npm pack` on the vendored copy being current", () => {
    /* prepack CHECKS and refuses; it deliberately does not re-vendor. Vendoring
     * deletes node_modules/stwin, which is the very directory bundleDependencies
     * packs, so a self-healing prepack would ship an empty bundle. */
    assert.equal(PKG.scripts?.prepack, "node scripts/vendor-stwin.js --check");
    assert.equal(PKG.scripts?.["vendor:stwin"], "node scripts/vendor-stwin.js");
  });

  it("ships the vendor directory it depends on", () => {
    assert.ok(
      (PKG.files || []).includes("vendor/"),
      "package.json files[] does not include vendor/ — the tarball would pack "
      + "a dependency spec pointing at a directory it did not ship",
    );
  });

  it("has exactly one vendored tarball, and package.json names it", () => {
    const tgz = readdirSync(VENDOR_DIR).filter((f) => f.endsWith(".tgz"));
    assert.deepEqual(
      tgz.length,
      1,
      `vendor/ holds ${tgz.length} tarballs (${tgz.join(", ")}) — the unnamed ones `
      + "ship inside morning's own tarball as dead weight",
    );
    assert.equal(PKG.dependencies.stwin, `file:vendor/${tgz[0]}`);
    assert.ok(existsSync(join(VENDOR_DIR, tgz[0])));
  });
});

describe("the vendored runtime is the runtime that is actually here", () => {
  it("records what it vendored", () => {
    assert.ok(existsSync(MANIFEST), `${MANIFEST} is missing — run \`npm run vendor:stwin\``);
    const m = readVendorManifest();
    assert.equal(m.name, "stwin");
    assert.equal(m.spec, PKG.dependencies.stwin);
    assert.ok(m.source_digest?.startsWith("sha256:"));
  });

  it("the tarball on disk is the tarball that was recorded", () => {
    const m = readVendorManifest();
    const p = join(VENDOR_DIR, m.tarball);
    assert.equal(
      sha256File(p),
      m.tarball_sha256,
      `vendor/${m.tarball} does not hash to what stwin.vendored.json recorded — `
      + "it was replaced or truncated. Run `npm run vendor:stwin`.",
    );
  });

  /* The packed tarball ships no tests, so this only ever runs in a checkout.
   * There, a stwin source that is absent used to be a quiet skip — the drift
   * check ceased to exist on any machine without the sibling. It now follows
   * test/helpers/sibling.mjs: HARNESS when absent, unless the run declared
   * MORNING_TEST_SIBLINGS=absent (the CI), and then a skip naming where it looked. */
  it("matches the stwin source next to it", { skip: skipUnlessPresent("the stwin source", [join(stwinSourceDir(), "package.json")]) }, () => {
    const src = stwinSourceDir();
    assert.ok(existsSync(join(src, "package.json")),
      `HARNESS: no stwin source at ${src} (STWIN_SRC, or stwin/ beside morning) — nothing to compare the vendored copy against (test/helpers/sibling.mjs)`);
    const m = readVendorManifest();
    const now = stwinSourceDigest(src);
    assert.equal(
      now.version,
      m.version,
      `stwin source is ${now.version}, vendored copy is ${m.version} — `
      + "run `npm run vendor:stwin && npm install`",
    );
    assert.equal(
      now.digest,
      m.source_digest,
      "the stwin source tree changed since it was vendored, so `npm install morning` "
      + "would hand a stranger an older runtime than the one this repo tests against.\n"
      + "  → npm run vendor:stwin && npm install",
    );
  });

  /* The CI runs `npm run vendor:check` with no stwin source beside morning.
   * There it can check the tarball, the manifest and the install, and cannot
   * check drift from the source. It used to print "is current" either way: a
   * verdict on a comparison it never made. The observable that separates the
   * two runs is the line it prints. */
  it("--check with no stwin source says the source was not compared, never 'current'", () => {
    const box = mkdtempSync(join(tmpdir(), "morning vendor-check-"));
    try {
      const r = spawnSync(process.execPath, [join(MORNING_ROOT, "scripts", "vendor-stwin.js"), "--check"], {
        cwd: MORNING_ROOT, encoding: "utf8", timeout: 60_000,
        env: { ...process.env, STWIN_SRC: join(box, "no stwin here") },
      });
      assert.ok(r.status !== null && !r.error, `HARNESS: vendor-stwin --check did not run: ${r.error?.message || r.signal}`);
      assert.equal(r.status, 0, `the tarball, manifest and install checks failed on their own:\n${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /vendored stwin@\S+ matches its tarball, manifest and install/, r.stdout);
      assert.match(r.stdout, /NOT compared with the stwin source: none at .*no stwin here/, r.stdout);
      assert.doesNotMatch(r.stdout, /is current/, "a source it never read cannot make the copy current");
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  });

  it("--check with the stwin source beside it compares it, and says so", { skip: skipUnlessPresent("the stwin source", [join(stwinSourceDir(), "package.json")]) }, () => {
    assert.ok(existsSync(join(stwinSourceDir(), "package.json")),
      `HARNESS: no stwin source at ${stwinSourceDir()} (STWIN_SRC, or stwin/ beside morning) (test/helpers/sibling.mjs)`);
    const r = spawnSync(process.execPath, [join(MORNING_ROOT, "scripts", "vendor-stwin.js"), "--check"], {
      cwd: MORNING_ROOT, encoding: "utf8", timeout: 60_000,
    });
    assert.ok(r.status !== null && !r.error, `HARNESS: vendor-stwin --check did not run: ${r.error?.message || r.signal}`);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /vendored stwin@\S+ is current/, r.stdout);
    assert.match(r.stdout, /compared with the stwin source at /, r.stdout);
  });
});

describe("the vendored runtime is the runtime that is actually installed", () => {
  it("node_modules/stwin was installed from the tarball this tree vendors", () => {
    /* MEASURED 2026-09-17, first Linux run of this suite. `npm install` had run
     * on `main`; the branch checked out four minutes later carried a newer
     * vendor/stwin-0.1.0.tgz (the one with `stwin sweep`), and node_modules was
     * never reinstalled. Every check above stayed green — the manifest was
     * right, the tarball hashed to what was recorded, the source next door
     * matched — and three tests in an-idle-watch-sweeps-… failed with
     * "unknown command: sweep", which named nothing about the cause.
     *
     * npm records what it actually extracted in node_modules/.package-lock.json
     * (its "hidden lockfile"). The integrity it wrote is the sha512 of the
     * tarball it installed; this compares it to the sha512 of the tarball on
     * disk. Same name, same version, different bytes is exactly the drift the
     * file above cannot see, because nothing above looks at node_modules. */
    const installed = join(MORNING_ROOT, "node_modules", "stwin");
    assert.ok(existsSync(join(installed, "package.json")), "node_modules/stwin is not installed — run `npm install`");
    const hidden = join(MORNING_ROOT, "node_modules", ".package-lock.json");
    assert.ok(
      existsSync(hidden),
      "node_modules/.package-lock.json is missing, so what npm installed is UNKNOWN — this node_modules "
      + "was not produced by `npm install`; run it",
    );
    const entry = JSON.parse(readFileSync(hidden, "utf8")).packages?.["node_modules/stwin"];
    assert.ok(entry?.integrity, "the hidden lockfile has no integrity for node_modules/stwin — run `npm install`");
    const m = readVendorManifest();
    const tgz = join(VENDOR_DIR, m.tarball);
    const onDisk = `sha512-${createHash("sha512").update(readFileSync(tgz)).digest("base64")}`;
    assert.equal(
      entry.integrity,
      onDisk,
      `node_modules/stwin was installed from a different vendor/${m.tarball} than the one in this tree `
      + "(same name and version, different bytes) — the tests run against a runtime this repo does not vendor.\n"
      + "  → npm install",
    );
  });
});

describe("shipped code resolves everything it imports from inside the package", () => {
  it("no shipped file imports through a path that climbs out of the package", () => {
    const offenders = [];
    for (const dir of SHIPPED_DIRS) {
      for (const file of jsFilesUnder(join(MORNING_ROOT, dir))) {
        const src = readFileSync(file, "utf8");
        for (const m of src.matchAll(/\bfrom\s+["'](\.\.\/\.\.\/[^"']+)["']/g)) {
          offenders.push(`${file.slice(MORNING_ROOT.length + 1)} → ${m[1]}`);
        }
      }
    }
    assert.deepEqual(
      offenders,
      [],
      "these imports leave the morning package and can only resolve in this monorepo:\n  "
      + offenders.join("\n  ")
      + "\n  Import through the package specifier (`stwin/graph`) instead.",
    );
  });

  it("every stwin subpath the shipped code imports is one the installed stwin exports", () => {
    const installed = join(MORNING_ROOT, "node_modules", "stwin");
    if (!existsSync(join(installed, "package.json"))) {
      assert.fail("node_modules/stwin is not installed — run `npm install`");
    }
    const spkg = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
    const specs = new Set();
    for (const dir of SHIPPED_DIRS) {
      for (const file of jsFilesUnder(join(MORNING_ROOT, dir))) {
        const src = readFileSync(file, "utf8");
        for (const m of src.matchAll(/\bfrom\s+["'](stwin(?:\/[^"']+)?)["']/g)) specs.add(m[1]);
      }
    }
    assert.ok(specs.size > 0, "no stwin imports found — this test is measuring nothing");
    for (const spec of [...specs].sort()) {
      const sub = spec === "stwin" ? "." : `./${spec.slice("stwin/".length)}`;
      const target = spkg.exports?.[sub];
      assert.ok(target, `stwin does not export ${sub}, but shipped code imports ${spec}`);
      assert.ok(
        existsSync(join(installed, target)),
        `stwin exports ${sub} → ${target}, which is not in the installed package. `
        + "stwin's package.json files[] does not ship it.",
      );
    }
  });

  it("ships the fleet worker `stwin fleet run` falls back to", () => {
    /* `lib/fleet.js` runs `stwin fleet run --failover script` and passes no
     * `--script`, so stwin uses its own default: `test/helpers/worker.js`.
     * stwin's files[] did not ship test/, so on a stranger's machine that
     * fallback was an ENOENT at the moment the fleet started. */
    const worker = join(MORNING_ROOT, "node_modules", "stwin", "test", "helpers", "worker.js");
    assert.ok(
      existsSync(worker),
      "the installed stwin has no test/helpers/worker.js — `stwin fleet run` "
      + "without --script (which is how lib/fleet.js calls it) cannot start a stream",
    );
  });
});

describe("the source digest covers what files[] ships, not what is on disk", () => {
  /* stwin 2a9ede2 ships `demo/` but not `!demo/repo/` — a git-ignored
   * directory `stwin demo` regenerates. The digest walked the `!` entry as a
   * path (which named nothing) and digested demo/repo/ anyway, so a stwin
   * checkout that had ever run its demo read as drifted from a runtime
   * vendored out of a clean `git archive` of the same commit. Measured
   * 2026-10-24: 110 files against 101, "matches the stwin source next to it"
   * red with the runtime current. The observable is the digest itself: equal
   * with the excluded directory present or absent, different when a file that
   * DOES ship changes (the control, so equality cannot be a digest that reads
   * nothing). */
  function tree(box, { excludedPresent, extraShipped = false }) {
    const dir = join(box, `src-${excludedPresent ? "with" : "without"}${extraShipped ? "-extra" : ""}`);
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "demo"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "stwin", version: "0.0.0", files: ["src/", "demo/", "!demo/repo/"] }));
    writeFileSync(join(dir, "src", "a.js"), "export const a = 1;\n");
    writeFileSync(join(dir, "demo", "run.sh"), "echo demo\n");
    if (excludedPresent) {
      mkdirSync(join(dir, "demo", "repo", "src"), { recursive: true });
      writeFileSync(join(dir, "demo", "repo", "contract.json"), "{}\n");
      writeFileSync(join(dir, "demo", "repo", "src", "token.mjs"), "export {};\n");
    }
    if (extraShipped) writeFileSync(join(dir, "demo", "more.sh"), "echo more\n");
    return dir;
  }

  it("a directory files[] excludes with `!` does not change the digest", () => {
    const box = mkdtempSync(join(tmpdir(), "morning digest-"));
    try {
      const without = stwinSourceDigest(tree(box, { excludedPresent: false }));
      const withIt = stwinSourceDigest(tree(box, { excludedPresent: true }));
      assert.equal(without.files, 3, `premise: package.json, src/a.js, demo/run.sh — got ${without.files}`);
      assert.equal(withIt.files, without.files, "files under an excluded `!demo/repo/` were counted as shipped");
      assert.equal(withIt.digest, without.digest, "files under an excluded `!demo/repo/` changed the digest");
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  });

  it("control: a file files[] does ship changes the digest", () => {
    const box = mkdtempSync(join(tmpdir(), "morning digest-"));
    try {
      const base = stwinSourceDigest(tree(box, { excludedPresent: true }));
      const extra = stwinSourceDigest(tree(box, { excludedPresent: true, extraShipped: true }));
      assert.equal(extra.files, base.files + 1);
      assert.notEqual(extra.digest, base.digest);
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  });
});
