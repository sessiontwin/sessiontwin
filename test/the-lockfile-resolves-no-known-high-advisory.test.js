/**
 * THE LOCKFILE RESOLVES NO VERSION A KNOWN HIGH ADVISORY NAMES (2026-10-29).
 *
 * THE DEFECT. A stranger's first `npm install` printed "4 high severity
 * vulnerabilities" (docs/open-source/STRANGER-WALK-2026-10-29.md, finding 8).
 * `npm audit` named four packages, all devDependencies:
 *
 *   playwright     1.55.0   GHSA-7mvr-c777-76hp   fixed in 1.55.1
 *   sharp          0.35.4   GHSA-wq5f-xc86-pv6w   fixed in 0.35.5
 *   source-map-js  1.2.1    GHSA-68fv-2mgg-jv7q   fixed in 1.2.2 (via postcss, via vite)
 *   vite           8.2.1    GHSA-9jrq-w75r-8gcw, GHSA-rq7h-c2jc-7f22,
 *                           GHSA-vfpm-58rq-9qcg and three launch-editor
 *                           advisories             fixed in 8.2.4
 *
 * vite is not only a build tool here: `npm run selfhost` serves the office
 * with the vite DEV server (bin/selfhost.mjs), so its dev-server advisories
 * reach the self-host path. Triage: the npm audit of 2026-10-29.
 *
 * THE GUARD. `npm audit` needs the network and a live advisory database, so
 * it cannot be a hermetic test. This test pins the four fixes it found:
 *   · every copy of each package in package-lock.json is at or above the
 *     fixed version;
 *   · each direct devDependency's declared floor in package.json is at or
 *     above it, so an `npm install` without the lock cannot resolve back;
 *   · deno.lock records the same specifiers as package.json. The deno e2e
 *     harness rewrites a stale deno.lock on every run, which dirties the tree
 *     and makes `prepare --stamp` refuse (496d760);
 *   · no code names `playwright@<exact version>` below the fix. The OS browser
 *     journey (bin/os-browser-journey.mjs) installed `playwright@1.55.0` by a
 *     literal of its own when node_modules lacked it — the vulnerable version
 *     would have come back through the gate after the pin moved. It now reads
 *     package.json's pin.
 *
 * WHAT WOULD MAKE THIS STOP BEING A CHECK (CLAUDE.md rule 11): an empty
 * table, a package that vanished from the lock, a version string that does not
 * parse. Each of those FAILS here, by name; none of them passes. The compare
 * itself is watched refusing a vulnerable version below.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const ADVISORIES = [
  { pkg: "playwright", fixed: "1.55.1", ids: ["GHSA-7mvr-c777-76hp"], direct: true },
  { pkg: "playwright-core", fixed: "1.55.1", ids: ["GHSA-7mvr-c777-76hp"], direct: false },
  { pkg: "sharp", fixed: "0.35.5", ids: ["GHSA-wq5f-xc86-pv6w"], direct: true },
  { pkg: "source-map-js", fixed: "1.2.2", ids: ["GHSA-68fv-2mgg-jv7q"], direct: false },
  {
    pkg: "vite",
    fixed: "8.2.4",
    ids: ["GHSA-9jrq-w75r-8gcw", "GHSA-rq7h-c2jc-7f22", "GHSA-vfpm-58rq-9qcg", "GHSA-698v-4r3x-3vcv", "GHSA-r825-w8mm-5pxw", "GHSA-587h-7wmj-h5pm"],
    direct: true,
  },
];

/** [major, minor, patch] or null. A prerelease or anything odd is null: never "new enough" by accident. */
function parse(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v ?? "").trim());
  return m ? m.slice(1).map(Number) : null;
}

/** true / false, or a string naming why it could not be compared. */
export function atLeast(version, fixed) {
  const a = parse(version);
  const b = parse(fixed);
  if (!a) return `version ${JSON.stringify(version)} does not parse`;
  if (!b) return `fixed version ${JSON.stringify(fixed)} does not parse`;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

/** The floor of a package.json range we use here: "1.55.1", "^8.2.4", "~0.35.5". */
function floor(range) {
  const m = /^[\^~=]?(\d+\.\d+\.\d+)$/.exec(String(range ?? "").trim());
  return m ? m[1] : null;
}

function copiesIn(lock, pkg) {
  return Object.entries(lock.packages || {})
    .filter(([path]) => path === `node_modules/${pkg}` || path.endsWith(`/node_modules/${pkg}`))
    .map(([path, entry]) => ({ path, version: entry.version }));
}

function lockfileFindings(lock) {
  const out = [];
  for (const a of ADVISORIES) {
    const copies = copiesIn(lock, a.pkg);
    if (copies.length === 0) {
      out.push(`${a.pkg}: not in package-lock.json at all — if it was removed on purpose, remove its row here; a row that matches nothing is not a check`);
      continue;
    }
    for (const c of copies) {
      const ok = atLeast(c.version, a.fixed);
      if (ok !== true) out.push(`${c.path} is ${c.version}; ${a.ids.join(", ")} fixed in ${a.fixed}${typeof ok === "string" ? ` (${ok})` : ""}`);
    }
  }
  return out;
}

test("the compare refuses a vulnerable version, and an unparseable one is not a pass", () => {
  assert.equal(atLeast("1.55.0", "1.55.1"), false);
  assert.equal(atLeast("0.35.4", "0.35.5"), false);
  assert.equal(atLeast("8.2.3", "8.2.4"), false);
  assert.equal(atLeast("1.55.1", "1.55.1"), true);
  assert.equal(atLeast("8.10.0", "8.2.4"), true, "numeric, not lexical");
  assert.equal(typeof atLeast("8.2.4-beta.1", "8.2.4"), "string");
  assert.equal(typeof atLeast(undefined, "8.2.4"), "string");
  // The same table, against the lock as it was on 2026-10-29 before the fix: every row is refused.
  const before = { packages: {
    "node_modules/playwright": { version: "1.55.0" },
    "node_modules/playwright-core": { version: "1.55.0" },
    "node_modules/sharp": { version: "0.35.4" },
    "node_modules/source-map-js": { version: "1.2.1" },
    "node_modules/vite": { version: "8.2.1" },
  } };
  assert.equal(lockfileFindings(before).length, ADVISORIES.length);
  assert.equal(lockfileFindings({ packages: {} }).length, ADVISORIES.length, "an empty lock is refused, not passed");
});

test("package-lock.json resolves no version the four 2026-10-29 high advisories name", () => {
  assert.ok(ADVISORIES.length >= 5, "the advisory table is not empty");
  const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"));
  assert.ok(lock.packages && Object.keys(lock.packages).length > 10, "package-lock.json has a packages map (lockfileVersion 3)");
  assert.deepEqual(lockfileFindings(lock), []);
});

test("package.json declares no floor below a fixed version, so a lockless install cannot resolve back", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const findings = [];
  for (const a of ADVISORIES.filter((x) => x.direct)) {
    if (!(a.pkg in deps)) { findings.push(`${a.pkg}: not declared in package.json`); continue; }
    const f = floor(deps[a.pkg]);
    const ok = f ? atLeast(f, a.fixed) : `range ${JSON.stringify(deps[a.pkg])} has no plain floor`;
    if (ok !== true) findings.push(`${a.pkg} "${deps[a.pkg]}": floor below ${a.fixed}${typeof ok === "string" ? ` (${ok})` : ""}`);
  }
  assert.deepEqual(findings, []);
});

test("deno.lock records the same floors as package.json, so the e2e harness does not rewrite it", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const deno = JSON.parse(readFileSync(join(ROOT, "deno.lock"), "utf8"));
  const recorded = deno?.workspace?.packageJson?.dependencies;
  assert.ok(Array.isArray(recorded) && recorded.length > 0, "deno.lock has a workspace.packageJson.dependencies list");
  const findings = [];
  for (const a of ADVISORIES.filter((x) => x.direct)) {
    const spec = recorded.find((s) => s.startsWith(`npm:${a.pkg}@`));
    if (!spec) { findings.push(`${a.pkg}: absent from deno.lock`); continue; }
    const f = floor(spec.slice(`npm:${a.pkg}@`.length));
    if (f !== floor(deps[a.pkg])) findings.push(`${a.pkg}: deno.lock records ${spec}, package.json declares "${deps[a.pkg]}"`);
  }
  assert.deepEqual(findings, []);
});

/** Every `playwright@<exact>` in a text, with its version. `@=1.2.3` and `@v1.2.3` are the same claim. */
export function exactPlaywrightSpecs(text) {
  return [...String(text).matchAll(/playwright@\s*[=v]?(\d+\.\d+\.\d+)/g)].map((m) => m[1]);
}

const SCANNED = ["bin", "scripts", "test", "e2e", ".github", "package.json"];
const SELF = fileURLToPath(import.meta.url);

function files(path) {
  let st;
  try { st = statSync(path); } catch { return []; }
  if (st.isFile()) return [path];
  if (!st.isDirectory()) return [];
  return readdirSync(path).filter((n) => n !== "node_modules").flatMap((n) => files(join(path, n)));
}

test("the scan sees a restated install, not only one spelling of it", () => {
  for (const line of [
    'execSync("npm install --no-save playwright@1.55.0")',
    "npm i -D playwright@=1.55.0",
    "npx playwright@v1.55.0 install",
    "`npm install playwright@ 1.55.0`",
  ]) assert.deepEqual(exactPlaywrightSpecs(line), ["1.55.0"], line);
  assert.deepEqual(exactPlaywrightSpecs("npm install playwright@${pin}"), [], "a derived version is not a literal");
});

test("no code installs or names a playwright version below the fix", () => {
  const scanned = SCANNED.flatMap((p) => files(join(ROOT, p))).filter((f) => f !== SELF && /\.(m?js|cjs|ts|json|ya?ml|sh)$/.test(f));
  assert.ok(scanned.length > 100, `the scan read ${scanned.length} files — fewer than 100 means it is not looking`);
  assert.ok(scanned.some((f) => f.endsWith(join("bin", "os-browser-journey.mjs"))), "the scan reads bin/os-browser-journey.mjs");
  const fixed = ADVISORIES.find((a) => a.pkg === "playwright").fixed;
  const findings = [];
  for (const f of scanned) {
    for (const v of exactPlaywrightSpecs(readFileSync(f, "utf8"))) {
      if (atLeast(v, fixed) !== true) findings.push(`${f.slice(ROOT.length + 1)}: playwright@${v} (fixed in ${fixed})`);
    }
  }
  assert.deepEqual(findings, []);
});
