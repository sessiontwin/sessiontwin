#!/usr/bin/env node
/**
 * `npm test` — everything this machine can measure, and the rest BY NAME.
 *
 * WHY THIS EXISTS. Until 2026-10-24 `npm test` was `node --test test/*.test.js`
 * and a stranger's first command was a wall of red: measured as a non-root user
 * on a fresh clone, 212 failed and 44 were cancelled out of 6636. None of it was
 * the product. It was the department desks (red BY DESIGN, test/desk-graders.txt)
 * and suites that need things a fresh clone does not have — the stwin and
 * morning checkouts beside it (since 2026-10-30 they are packages/ of this
 * repository, and morning's dependencies are the prerequisite), deno, and (since ruling R2, 2026-10-25) python3. A first command that is red for reasons
 * nobody can act on teaches the reader that red means nothing here.
 *
 * WHAT IT DOES, and nothing is dropped silently:
 *   · the desks are not run here. `npm run test:desks` runs them, and CI's
 *     `desks` job runs that (they are red while the desks are empty, on purpose);
 *   · a file in test/prerequisites.json whose prerequisite this machine lacks is
 *     NOT run and is reported, by name, as NOT_MEASURED with the command that
 *     supplies it — before the run, and at the end as a FAILING test whose
 *     message is that same list (so the run is not a pass);
 *   · every other test/*.test.js runs under `node --test`, exactly as before.
 *
 * HOW, AND WHY THIS SHAPE (2026-10-28, B3). package.json runs
 *
 *     node bin/prepare.js && node bin/test-here.mjs && node --test
 *       --test-reporter=tap --test-reporter-destination=stdout
 *       --test-reporter=spec --test-reporter-destination=stderr .npm-test/*.test.js
 *
 * This file, run with NO arguments, probes the machine, plans, prints the plan
 * on stderr, and writes the plan as a directory: SELECTION_DIR holds one
 * symlink per selected file (`.npm-test/x.test.js -> ../test/x.test.js`) and,
 * when anything is NOT_MEASURED, one generated failing test (NOT_MEASURED_ENTRY).
 * `node --test` then runs exactly that directory. node runs a symlinked main
 * module from its real path, so `import.meta.url`, relative imports and the
 * `file:line` of a failure are the real test file's.
 *
 * The previous body (6de2406 … 9ecafae) was two halves around `node --test`:
 * `f=$(node bin/test-here.mjs --select) && node --test … --test-reporter=./bin/
 * test-here.mjs … $f; node bin/test-here.mjs --verdict $?`. stwin — the runtime
 * that governs unattended work on this repository — classified that `npm test`
 * as `shell.run` / IRREVERSIBLE, so a participant could not run this
 * repository's suite without a human, and two stwin attack tests went red.
 * stwin was right to: the files handed to the runner came from a `$(…)`, a
 * module-path reporter is code loaded into the runner, and the LAST program —
 * a repository file — chose the exit status that is graded. Each is a
 * forged-PASS route stwin refuses on purpose, so the fix is this shape, not a
 * wider classifier. The shape stwin grades: an `&&`-chain of `node <tracked
 * file>` preambles (no arguments) ending in `node --test` with built-in
 * reporters and test-shaped files. test/npm-test-is-a-test-run-to-stwin.test.js
 * asks stwin's own classifier.
 *
 * What that shape cost, stated (rule 10):
 *   · exit 3 is gone. NOT_MEASURED is now exit 1, carried by the failing test
 *     named "NOT_MEASURED: …" — still never a pass, but the code no longer
 *     tells it apart from a red test; the failing-test list at the end does.
 *     Nothing can run after `node --test` in the shape stwin grades.
 *   · the last line is no longer this file's verdict sentence. The end of the
 *     run is node's own `spec` summary on stderr: the tallies, then
 *     "✖ failing tests:" with each failing test by name and `file:line`.
 *     The plan line (N selected, M desks left to `npm run test:desks`,
 *     K NOT_MEASURED) is printed first, before the run.
 *   · "the runner never started" and "non-zero with no named failure" are no
 *     longer sentences of this file: a failed build stops the `&&` chain and
 *     npm prints the build's error; a red run with `ℹ fail 0` is the build,
 *     the runner or the machine (check free disk: `df -h`).
 *
 * EXIT CODES:
 *   0  every file npm test selected ran, and passed, and nothing was
 *      NOT_MEASURED (the desks are never selected: they are `npm run test:desks`)
 *   1  a test that ran failed, or something was NOT_MEASURED (the failing-test
 *      list names which), or the build failed
 *   2  this runner refused: its manifest names a file that does not exist, an
 *      unknown prerequisite, there is nothing to run, or SELECTION_DIR is
 *      something this runner did not make
 *
 * The whole suite, prerequisites or not, is `npm run test:all` (the old
 * `npm test`, desks included). CI runs `npm run test:ci`, which this file does
 * not touch. test/npm-test-names-what-it-could-not-measure.test.js grades it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageDir } from "./packages.mjs";

export const EXIT = Object.freeze({ OK: 0, FAILED: 1, REFUSED: 2 });

/** The directory `npm test` hands to `node --test`, relative to the repository root (package.json names the same path, and .gitignore ignores it). */
export const SELECTION_DIR = ".npm-test";
/** What package.json hands `node --test`, and the glob the selection is made from (planHere reads exactly these files). */
export const SELECTION_GLOB = `${SELECTION_DIR}/*.test.js`;
export const SELECTED_FROM = "test/*.test.js";
/** The generated test that fails, naming every NOT_MEASURED file, when anything was not measured. */
export const NOT_MEASURED_ENTRY = "NOT_MEASURED-here.test.js";

/** Each prerequisite: how it is probed, and the one command that supplies it. */
export const PREREQUISITES = Object.freeze({
  morning: {
    what: "the morning worker in this repository (packages/morning, with its dependencies installed)",
    setup: "install the worker's dependencies: npm ci --prefix packages/morning   (morning is part of this repository since 2026-10-30 — bin/packages.mjs)",
    present: ({ root }) => existsSync(join(packageDir("morning", root), "package.json")) && existsSync(join(packageDir("morning", root), "node_modules")),
  },
  stwin: {
    what: "the stwin runtime in this repository (packages/stwin)",
    setup: "restore it: git checkout -- packages/stwin   (stwin is part of this repository since 2026-10-30 — bin/packages.mjs)",
    present: ({ root }) => existsSync(join(packageDir("stwin", root), "package.json")),
  },
  deno: {
    what: "deno 2 on PATH (several suites drive the real edge handlers through it, and one repeatability fixture runs `deno test`)",
    setup: "npm install -g deno@2   (or https://docs.deno.com/runtime/getting_started/installation/)",
    present: ({ env }) => {
      const r = spawnSync("deno", ["--version"], { env, encoding: "utf8", timeout: 30_000 });
      return r.status === 0 && /^deno \d/m.test(String(r.stdout));
    },
  },
  python: {
    what: "python3 (Python 3) on PATH (the unittest fixture of the verifier-key suite and the python repeatability fixtures run `python3 -m unittest`)",
    setup: "install Python 3 so `python3 --version` answers: sudo apt-get install -y python3 (Debian/Ubuntu), brew install python (macOS), or https://www.python.org/downloads/",
    present: ({ env }) => {
      const r = spawnSync("python3", ["--version"], { env, encoding: "utf8", timeout: 30_000 });
      // Python 3.3 and earlier print the version on stderr.
      return r.status === 0 && /^Python 3\.\d/m.test(`${r.stdout || ""}${r.stderr || ""}`);
    },
  },
});

/** test/desk-graders.txt, read the way `test:ci` reads it (`grep -vxFf`): every line that is not a comment. */
export function readDesks(text) {
  return String(text).split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

/**
 * The plan, pure. Throws (a refusal) on any input that would make this stop
 * being a selection rather than produce a wrong one: no files, a manifest entry
 * naming a file that is not on disk (a stale entry would quietly measure
 * nothing), a prerequisite nobody knows how to probe, or a `have` that does not
 * answer for one (rule 11: undefined is not "present").
 */
export function plan({ files, desks, requires, have }) {
  if (!Array.isArray(files) || files.length === 0) throw new Error("no test files to plan — the glob found nothing");
  const onDisk = new Set(files);
  for (const [file, needs] of Object.entries(requires || {})) {
    if (!onDisk.has(file)) throw new Error(`test/prerequisites.json names ${file}, which is not a test file on disk — remove the entry or restore the file`);
    if (!Array.isArray(needs) || needs.length === 0) throw new Error(`test/prerequisites.json gives ${file} no prerequisites — list them or remove the entry`);
    for (const n of needs) {
      if (!Object.hasOwn(PREREQUISITES, n)) throw new Error(`test/prerequisites.json names an unknown prerequisite ${JSON.stringify(n)} for ${file} (known: ${Object.keys(PREREQUISITES).join(", ")})`);
      if (typeof have?.[n] !== "boolean") throw new Error(`prerequisite ${n} was not probed — refusing to guess whether it is present`);
    }
  }
  const deskSet = new Set(desks || []);
  const run = [];
  const notMeasured = [];
  const skippedDesks = [];
  for (const f of files) {
    if (deskSet.has(f)) { skippedDesks.push(f); continue; }
    const missing = (requires?.[f] || []).filter((n) => have[n] !== true);
    if (missing.length) notMeasured.push({ file: f, missing });
    else run.push(f);
  }
  if (run.length === 0) throw new Error("nothing to run: every test file is a desk or NOT_MEASURED here");
  return { run, notMeasured, desks: skippedDesks };
}

/** The NOT_MEASURED block, grouped by what is missing, each with its setup command. */
export function notMeasuredReport(notMeasured) {
  if (!notMeasured.length) return "";
  const by = new Map();
  for (const { file, missing } of notMeasured) {
    const key = missing.join(" + ");
    if (!by.has(key)) by.set(key, { missing, files: [] });
    by.get(key).files.push(file);
  }
  const out = [`NOT_MEASURED here: ${notMeasured.length} test file(s) need what this machine does not have. They did not run, so they did not pass.`];
  for (const { missing, files } of by.values()) {
    out.push("");
    for (const m of missing) out.push(`  needs ${m}: ${PREREQUISITES[m].what}`, `    setup: ${PREREQUISITES[m].setup}`);
    for (const f of files) out.push(`    NOT_MEASURED  ${f}`);
  }
  out.push("", "  `npm run test:all` runs every file regardless; CI runs them all (`npm run test:ci`). See CONTRIBUTING.md.");
  return out.join("\n");
}

/** Read the tree and probe the machine, then plan. Throws a refusal. */
export function planHere(root, env = process.env) {
  const testDir = join(root, "test");
  const files = readdirSync(testDir).filter((f) => f.endsWith(".test.js")).sort().map((f) => `test/${f}`);
  const desks = existsSync(join(testDir, "desk-graders.txt")) ? readDesks(readFileSync(join(testDir, "desk-graders.txt"), "utf8")) : [];
  const manifest = JSON.parse(readFileSync(join(testDir, "prerequisites.json"), "utf8"));
  const needed = new Set(Object.values(manifest.requires || {}).flat());
  const have = {};
  for (const n of needed) have[n] = Object.hasOwn(PREREQUISITES, n) ? PREREQUISITES[n].present({ root, env }) === true : false;
  return plan({ files, desks, requires: manifest.requires, have });
}


/** The generated test file: one test that fails with the NOT_MEASURED block as its message. */
export function notMeasuredTest(notMeasured) {
  const title = `NOT_MEASURED: ${notMeasured.length} test file(s) did not run on this machine — not a pass (each is named below with the command that supplies what it needs)`;
  return [
    "// Written by bin/test-here.mjs for one run of `npm test`. Not a source file: .npm-test/ is rebuilt every run.",
    'import { test } from "node:test";',
    `test(${JSON.stringify(title)}, () => {`,
    `  throw new Error(${JSON.stringify(`\n${notMeasuredReport(notMeasured)}`)});`,
    "});",
    "",
  ].join("\n");
}

/**
 * Write the plan where `node --test` reads it: SELECTION_DIR, rebuilt from
 * nothing, holding a relative symlink per selected file and, when anything was
 * NOT_MEASURED, the generated failing test. Throws (a refusal) rather than
 * delete or write through anything this runner did not make: a SELECTION_DIR
 * that is a symlink or a file, or a test file that already has the generated
 * test's name.
 */
export function writeSelection(root, p) {
  const dir = join(root, SELECTION_DIR);
  let st = null;
  try { st = lstatSync(dir); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (st && !st.isDirectory()) {
    throw new Error(`${SELECTION_DIR} exists and is a ${st.isSymbolicLink() ? "symlink" : "file"}, not the directory this runner writes — remove it, then run again`);
  }
  if (p.run.includes(`test/${NOT_MEASURED_ENTRY}`) || p.notMeasured.some((n) => n.file === `test/${NOT_MEASURED_ENTRY}`)) {
    throw new Error(`test/${NOT_MEASURED_ENTRY} is a test file, and that is the name of the test this runner generates — rename the file`);
  }
  // Every entry from an earlier run goes: a file deleted since, or NOT_MEASURED
  // now, must not run because its link was left behind.
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const f of p.run) {
    if (!f.startsWith("test/") || f.slice(5).includes("/")) throw new Error(`refusing to select ${f}: npm test selects files directly in test/`);
    const name = f.slice(5);
    symlinkSync(join("..", "test", name), join(dir, name));
  }
  if (p.notMeasured.length) writeFileSync(join(dir, NOT_MEASURED_ENTRY), notMeasuredTest(p.notMeasured));
  return dir;
}

/**
 * `node bin/test-here.mjs` — no arguments, because stwin grades a preamble
 * only in that form (an argument after the file is shell.run): plan, say so on
 * stderr, write SELECTION_DIR, exit 0; or refuse, exit 2, and write nothing
 * `node --test` could run (the `&&` stops the chain).
 */
function main(argv) {
  const root = resolve(join(dirname(fileURLToPath(import.meta.url)), ".."));
  if (argv.length) {
    process.stderr.write(`usage: node bin/test-here.mjs   (no arguments; package.json \`test\` runs it before node --test ${SELECTION_DIR}/*.test.js)\n`);
    process.exit(EXIT.REFUSED);
  }
  let p;
  try {
    p = planHere(root);
    writeSelection(root, p);
  } catch (e) {
    // A refusal leaves no selection behind: a stale one must not be run by a
    // later `node --test` over the same directory.
    try {
      if (lstatSync(join(root, SELECTION_DIR)).isDirectory()) rmSync(join(root, SELECTION_DIR), { recursive: true, force: true });
    } catch { /* absent, or not ours: either way nothing of ours to remove */ }
    process.stderr.write(`npm test: refused — ${e.message}\n`);
    process.exit(EXIT.REFUSED);
  }
  const report = notMeasuredReport(p.notMeasured);
  process.stderr.write(`npm test: running ${p.run.length} test file(s); ${p.desks.length} department desk(s) left to \`npm run test:desks\`; ${p.notMeasured.length} NOT_MEASURED here.\n`);
  if (report) process.stderr.write(`\n${report}\n\n  The run below ends with a failing test named "NOT_MEASURED: …" listing them again: not a pass.\n\n`);
  process.exit(EXIT.OK);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
