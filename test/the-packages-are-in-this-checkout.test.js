/**
 * THE PACKAGES ARE IN THIS CHECKOUT, AND ARE FOUND ONE WAY.
 *
 * Since 2026-10-30 this is one repository: the worker at packages/morning, the
 * runtime at packages/stwin, the Workforce plugin at plugins/workforce, each
 * imported with its history (founder decision, "one public repository"). About
 * seventy lookups used to spell `../morning` and `../stwin` — sibling
 * checkouts beside this one — and several of them SKIPPED or fell back to a
 * pinned copy when the sibling was missing. In the monorepo a missing package
 * is a broken checkout, so this file is where that absence goes red, by name,
 * instead of quietly shrinking what the other files measure.
 *
 * DISTINGUISHING OBSERVABLES (rule 4):
 *   - each package's own manifest names that package (a directory that merely
 *     exists, or holds the wrong thing, is not the package);
 *   - `requirePackage` on a path that is not there throws HARNESS naming it,
 *     and `packageDir` on a name nobody laid out throws — never undefined;
 *   - the stwin self-check baseline is TRACKED and NOT IGNORED, while a ledger
 *     file beside it IS ignored (the root .gitignore once said `.stwin/`, which
 *     would have dropped the baseline from the next `git add`);
 *   - no code here climbs to a sibling checkout by hand: a new `"..", "morning"`
 *     is a second layout waiting to drift from bin/packages.mjs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { PACKAGE_LAYOUT, REPO_ROOT, packageDir, packagePath, requirePackage } from "../bin/packages.mjs";

const MANIFESTS = {
  morning: [["package.json"], "@sessiontwin/morning"],
  stwin: [["package.json"], "stwin"],
  workforce: [[".claude-plugin", "plugin.json"], "workforce"],
};

test("every package bin/packages.mjs lays out is on disk, and is that package", () => {
  assert.deepEqual(Object.keys(PACKAGE_LAYOUT).sort(), Object.keys(MANIFESTS).sort(),
    "bin/packages.mjs and this file disagree on which packages exist");
  for (const [name, [file, expected]] of Object.entries(MANIFESTS)) {
    const p = join(packageDir(name), ...file);
    assert.ok(existsSync(p), `HARNESS: ${relative(REPO_ROOT, p)} is not in this checkout — the files that read ${name} measure nothing`);
    assert.equal(JSON.parse(readFileSync(p, "utf8")).name, expected, `${relative(REPO_ROOT, p)} is not ${expected}`);
  }
});

test("a path that is not there is HARNESS, and a name nobody laid out is refused", () => {
  assert.throws(() => requirePackage("morning", "no-such-file.js"), /^Error: HARNESS: packages\/morning\/no-such-file\.js is not in this checkout/);
  assert.throws(() => packageDir("sessiontwin"), /^Error: HARNESS: no package named "sessiontwin"/);
  assert.throws(() => packageDir(undefined), /^Error: HARNESS: no package named/);
  // control: a path that is there resolves to itself
  assert.equal(requirePackage("stwin", "package.json"), packagePath("stwin", "package.json"));
  assert.equal(packageDir("stwin", "/x"), join("/x", "packages", "stwin"));
});

function git(...args) {
  const r = spawnSync("git", ["-C", REPO_ROOT, ...args], { encoding: "utf8" });
  assert.ok(r.status !== null && !r.error, `HARNESS: git did not run: ${r.error?.message || r.signal}`);
  return r;
}

test("the stwin self-check baseline is tracked and not ignored; the ledger beside it is ignored", () => {
  const top = git("rev-parse", "--show-toplevel");
  assert.equal(top.status, 0, `HARNESS: ${REPO_ROOT} is not a git checkout — this check needs one:\n${top.stderr}`);
  const baseline = "packages/stwin/.stwin/selfcheck-baseline.json";
  assert.equal(git("ls-files", "--error-unmatch", "--", baseline).status, 0, `${baseline} is not tracked`);
  // check-ignore: 0 = ignored, 1 = not ignored. --no-index asks the rules, not the index.
  assert.equal(git("check-ignore", "-q", "--no-index", "--", baseline).status, 1, `${baseline} is ignored by a .gitignore rule`);
  assert.equal(git("check-ignore", "-q", "--no-index", "--", "packages/stwin/.stwin/events.jsonl").status, 0,
    "control: stwin's ledger under packages/stwin/.stwin/ is not ignored");
  assert.equal(git("check-ignore", "-q", "--no-index", "--", ".stwin/events.jsonl").status, 0,
    "control: this repository's own .stwin/ ledger is not ignored");
});

/** Code under the Company OS root that may not spell a sibling checkout by hand. */
const SCANNED = ["bin", "scripts", "test", "supabase", "e2e", "mcp", "src"];
const HAND_SPELLED = [
  /["']\.\.["'],\s*(?:["']\.\.["'],\s*)*["'](?:morning|stwin)["']/,
  /["'`](?:\.\.\/)+(?:morning|stwin)\//,
  /dirname\(ROOT\),\s*["'](?:morning|stwin)["']/,
  // a parent-of-the-checkout directory joined with a NAME held in a variable:
  // the sibling layout spelled so no literal shows (test/a-mac-without-node…
  // read ../<pkg>/package.json this way and skipped in the monorepo, measured
  // 2026-10-30 in the AFTER run).
  /join\((?:PARENT|dirname\(ROOT\)),\s*(?:pkg|name|repo|sibling|product)\b/,
];

function* codeFiles(dir) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === "node_modules" || ent.name.startsWith(".")) continue;
    const p = join(dir, ent.name);
    if (ent.isDirectory()) yield* codeFiles(p);
    else if (/\.(?:m?js|ts)$/.test(ent.name)) yield p;
  }
}

test("no code here reaches morning or stwin as a sibling checkout", () => {
  const offenders = [];
  let scanned = 0;
  for (const top of SCANNED) {
    const d = join(REPO_ROOT, top);
    if (!existsSync(d) || !statSync(d).isDirectory()) continue;
    for (const f of codeFiles(d)) {
      if (f === join(REPO_ROOT, "test", "the-packages-are-in-this-checkout.test.js")) continue;
      scanned++;
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (/^\s*(?:\*|\/\/)/.test(line)) return;   // prose naming the old layout is history, not a lookup
        if (HAND_SPELLED.some((re) => re.test(line))) offenders.push(`${relative(REPO_ROOT, f)}:${i + 1}: ${line.trim()}`);
      });
    }
  }
  assert.ok(scanned > 100, `HARNESS: scanned only ${scanned} files — the scan would prove nothing`);
  assert.deepEqual(offenders, [], "these spell the sibling layout by hand; use bin/packages.mjs");
});

test("the guard above sees a hand-spelled sibling in each spelling", () => {
  for (const line of [
    'const M = join(ROOT, "..", "morning");',
    "const S = join(here, '..', '..', 'stwin', rel);",
    'import { x } from "../../../morning/lib/x.js";',
    'const M = join(dirname(ROOT), "morning", "bin");',
    'const path = join(PARENT, pkg, "package.json");',
  ]) assert.ok(HAND_SPELLED.some((re) => re.test(line)), `missed: ${line}`);
  for (const line of [
    'const M = packageDir("morning", ROOT);',
    'import { x } from "../../packages/morning/lib/x.js";',
    'const SIGNATURE = join(PARENT, "helpers/macos/SessionTwinConnect.app");',
  ]) assert.ok(!HAND_SPELLED.some((re) => re.test(line)), `flagged a correct lookup: ${line}`);
});
