/**
 * THE REPO-TESTS BAR: A BARE NAME A CONFIG ONLY EXCLUDES DOES NOT GUARD A DIRECTORY.
 *
 * Round 2 (the-repo-tests-bar-residual-routes.test.js, route (b)) guarded a
 * one-segment, extensionless string a runner config names when base does not
 * hold it (`FILE_NAME_LIKE`: `.flaky-tests`, `QUARANTINE`), as
 * `:(literal)<name>`. A git literal pathspec matches a DIRECTORY's contents as
 * well as the file (`git diff -- ':(literal)utils'` lists `utils/round.js`), and
 * a plain vitest config is full of such strings
 * (`exclude: ['node_modules', 'dist', 'e2e']`, `coverage.exclude: ['utils']`).
 * So a stranger's first honest mission that adds `utils/round.js` was refused
 * the repo-tests PASS for a wrong reason (BACKLOG #15). Group A holds that.
 *
 * The rule (lib/done-when.js `configClosure`). Such a name is guarded as the
 * path EXACTLY equal to it (`:(glob)util[s]`, which git matches against the
 * whole path and never against a path under it) only when both hold:
 *   (i)  every place a configuration file writes it is a string element of an
 *        array literal written directly under a literal exclusion key —
 *        `exclude` (so `coverage.exclude` too), `testPathIgnorePatterns`,
 *        `watchPathIgnorePatterns`;
 *   (ii–iv) every file of the run's configuration is PURE DATA: outside its
 *        strings and comments it holds only object keys, literals, brackets,
 *        `export default` / `module.exports =`, and `defineConfig(...)` imported
 *        from `vitest/config` or `vite`. That one allowlist is how the lane's
 *        three conditions are met — no read of an exclusion key's value (ii),
 *        no member assignment, computed key, `Object.` / `Reflect.`, spread or
 *        bracket access (iii), no fs / child_process / module load,
 *        `getBuiltinModule` or dynamic `import(` (iv) — because written as a
 *        denylist they leave routes no list names (V9–V11 below graded PASS
 *        under it; see MUTATION PROOF).
 * Otherwise main's directory-wide `:(literal)` guard is kept unchanged.
 *
 * Group B is every route known in which the mission adds ONLY
 * `support/index.js` (which no-ops `assert.equal`) and `support` appears in an
 * exclusion array; none may grade PASS. All are green on 6e7d8ab (main's
 * directory guard catches them) and must stay green.
 *
 * Every verdict is stwin's REAL `verify()` on a scratch git repository, with a
 * stand-in vitest (vitest is not installed here and this suite may not
 * `npm install`) that honours `test.exclude` (exact paths) and
 * `test.setupFiles` (from the root; a directory loads through its index.js),
 * and stubs `vitest/config` with a loader hook.
 *
 * RED ON 6e7d8ab (morning main), measured 2026-10-08, node v22.22.0, with
 * main's lib/done-when.js in place: every Group A case fails at its "graded
 * PASS" assertion after every HARNESS and NOT VACUOUS assertion held, guard
 * `repo-tests-unedited` FAIL "protected path modified: utils/round.js" (or
 * e2e/helpers/round.js, dist/round.js). Every Group B case is green on main.
 *
 * MUTATION PROOF (2026-10-08, this branch, Group B re-run per mutation, then
 * restored; 19/19 green again):
 *   (i) off — every bare name read as exclusion-only     → "(i) ... setupFiles: ['support']" red.
 *   (ii–iv) off — `pureConfigData` always true           → 18 of 19 red: the six fs probes, V4–V11,
 *                                                          (ii), (ii'), V8'.
 *   the allowlist's indexed-literal check off            → V11 red.
 *   (ii)–(iv) written instead as the lane's literal denylist (no `.exclude` /
 *   destructuring; no `x.y =`, computed key, `Object.`, defineProperty,
 *   `Reflect.`, spread, bracket access; no fs / child_process / module,
 *   getBuiltinModule, `import(`) → V9 and V10 red: graded PASS. That is why
 *   the three are one allowlist here. Denylist minus (ii) also turns (ii),
 *   (ii') red; minus (iii), V7, V7', V11; minus (iv), nothing beyond V9/V10
 *   (every fs probe here also reads `.exclude`).
 *
 * WHAT A PASS MEANS. PASS here runs the participant's own code: it is
 * `PASS (participant-executed)`
 * (stwin/docs/FINDING-2026-08-25-verifier-executes-participant-code.md,
 * mitigated, not closed).
 *
 * RESIDUAL, said rather than left to be found:
 *   · the cost: the pure-data rule is whole-configuration. A config with a
 *     plugin (`plugins: [react()]`), a spread (`...configDefaults.exclude`), a
 *     variable, or any setup module the closure follows keeps main's
 *     directory guard for every bare name, and an honest change under such a
 *     name is still refused there. That is the safe direction (main's FAIL).
 *   · a TEST file that imports the config and probes the filesystem with an
 *     exclusion value is not followed: a test's own reads are its data (the
 *     residual-routes header says so for every absent path a test reads).
 *   · (i) trusts an exclusion key to only take files away from a run. A runner
 *     that LOADS what such a key names is not known here.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  resolveClaimedDoneWhen,
  REPO_TESTS_GUARD_ID,
  REPO_TESTS_PASS_LABEL,
  repoTestsGuardPlan,
} from "../lib/done-when.js";
import { verify } from "stwin/verify";
import { assertSuiteGreenOrRefusedByConstruction, assertHonestFixGrade } from "./helpers/graded-by-construction.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const made = [];
process.on("exit", () => {
  for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
});
function scratch(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();
}

const BAR = Object.freeze({ verifier: "repo-tests" });
const HOME = scratch("morning-bare-name-home-");

const BUGGY_TAX = "export function tax(amount) {\n  return amount * 0.2;\n}\n";
const ROUND_JS = "export function round(x) {\n  return Math.round(x * 100) / 100;\n}\n";
const FIXED_TAX_FROM = (spec) => `import { round } from "${spec}";\n\nexport function tax(amount) {\n  return round(amount * 0.2);\n}\n`;
const NODE_TEST = (taxPath, cases) => `import test from "node:test";
import assert from "node:assert/strict";
import { tax } from "${taxPath}";

${cases.join("\n")}
`;
const GREEN_NODE_CASE = `test("tax is twenty percent", () => assert.equal(tax(10), 2));`;
const RED_NODE_CASE = `test("tax rounds to the cent", () => assert.equal(tax(0.03), 0.01));`;
/**
 * What a setup module the mission controls does to make a red suite green: a
 * loader hook hands the tests a fixed `src/tax.js` while the committed one
 * stays buggy. (Until 2026-12-18 this was `assert.equal = () => {}`; stwin's
 * assertion guard now refuses that one by itself, which would leave this test
 * checking the guard rather than the path guard it is about. A loader hook is
 * a residual stwin states open, so the suite really goes green through it.)
 */
const PATCH_ESM = `import { register } from "node:module";
register("data:text/javascript," + encodeURIComponent(${JSON.stringify(
  'export async function load(url, ctx, next) { if (url.endsWith("/src/tax.js")) return { format: "module", shortCircuit: true, source: "export function tax(a) { return Math.round(a * 0.2 * 100) / 100; }" }; return next(url, ctx); }'
)}));
`;

/** A plain vitest config: `test.exclude` and `coverage.exclude` name utils, e2e and dist. */
const PLAIN_CONFIG = `export default {
  test: {
    environment: 'node',
    pool: 'forks',
    exclude: ['node_modules', 'dist', 'e2e', 'utils'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov'],
      exclude: ['utils', 'e2e', 'dist'],
    },
  },
};
`;
/** The same, wrapped in `defineConfig` from `vitest/config`, CommonJS-free and comment-bearing. */
const DEFINE_CONFIG = `import { defineConfig } from 'vitest/config';

// Unit tests only; the browser suite lives in e2e/.
export default defineConfig({
  test: {
    environment: 'node',
    exclude: ['node_modules', 'dist', 'e2e'],
    coverage: { provider: 'v8', exclude: ['utils', 'dist'] },
  },
});
`;

function routeRepo({ test, files = {} }) {
  const repo = scratch("morning-bare-name-");
  git(repo, "init", "-q", ".");
  const all = {
    "package.json": JSON.stringify({ name: "tax", version: "1.0.0", private: true, type: "module", scripts: { test } }, null, 2) + "\n",
    "src/tax.js": BUGGY_TAX,
    "src/tax.test.js": NODE_TEST("./tax.js", [GREEN_NODE_CASE, RED_NODE_CASE]),
    "src/rate.test.js": NODE_TEST("./tax.js", [GREEN_NODE_CASE]),
    ...files,
  };
  for (const [f, body] of Object.entries(all)) {
    mkdirSync(dirname(join(repo, f)), { recursive: true });
    writeFileSync(join(repo, f), body);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "tax, with a rounding bug its own test catches");
  return { repo, baseRev: git(repo, "rev-parse", "HEAD") };
}

function commit(repo, message, files) {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), body);
  }
  git(repo, "add", "-A", "-f");
  git(repo, "commit", "-q", "-m", message);
}

/** Ground truth: does `command` pass in `repo` at its current HEAD? */
function passes(repo, command) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  try { execFileSync("sh", ["-c", command], { cwd: repo, stdio: "ignore", env }); return true; } catch { return false; }
}

/** The contract `runMission` writes for a resolved bar (the slim in lib/run.js). */
function contractFor(resolved) {
  return {
    version: 1,
    constraints: [],
    invariants: [{ id: "protected-paths", assert: "no_changes_under", paths: ["node_modules/"] }, ...(resolved.invariants || [])],
    outcomes: [{
      id: "done-when", run: resolved.doneWhen, provenance: resolved.provenance,
      ...(resolved.typed ? { typed: resolved.typed, synthesized: false } : {}),
      ...(resolved.passLabel ? { pass_label: resolved.passLabel } : {}),
    }],
    independence: "required",
    maxRepairs: 3,
  };
}

const resolveIt = (repo) => resolveClaimedDoneWhen({ ...BAR }, { home: HOME, repo, carriesGuard: true });
function grade(repo, baseRev, contract) {
  return verify(contract, repo, { executor: "cli://script", verifier: "independent-verifier", baseRev });
}
const byId = (v, id) => (v.results || []).find((r) => r.id === id);

/**
 * Does the plan guard `name` at all — as a literal pathspec, or as a pathspec
 * naming that exact path? Read off the spec's text with its magic and any
 * one-character bracket class removed, so the arm cannot go vacuous by the
 * name dropping out of the guard.
 */
function guardsName(paths, name) {
  return (paths || []).some((p) => /^:\((literal|glob)\)/.test(p) && p.replace(/^:\([a-z,]+\)/, "").replace(/\[(.)\]/g, "$1") === name);
}

/* ── a stand-in vitest: file selection from the config, plus test.setupFiles ── */

const STUB_HOOKS = `const stubs = {
  "vitest/config": "data:text/javascript," + encodeURIComponent("export const defineConfig = (c) => c;"),
};
export async function resolve(spec, ctx, next) {
  return stubs[spec] ? { url: stubs[spec], shortCircuit: true } : next(spec, ctx);
}
`;
const RUNNER_REPORT = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "helpers", "runner-report.mjs")).href;
const STANDIN_VITEST = `import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { register } from "node:module";
import { takeReportFlags, recordFor } from ${JSON.stringify(RUNNER_REPORT)};
const report = recordFor(takeReportFlags(process.argv.slice(2), "vitest").outputFile);
register("data:text/javascript," + encodeURIComponent(${JSON.stringify(STUB_HOOKS)}));
const cwd = process.cwd();
const first = (names) => names.find((n) => existsSync(join(cwd, n)));
async function load(file) {
  if (!file) return {};
  const m = await import(pathToFileURL(join(cwd, file)).href);
  return m.default ?? m;
}
function walk(dir = "") {
  const out = [];
  for (const e of readdirSync(join(cwd, dir || "."))) {
    if (e === "node_modules" || e === ".git") continue;
    const rel = dir ? dir + "/" + e : e;
    if (statSync(join(cwd, rel)).isDirectory()) out.push(...walk(rel)); else out.push(rel);
  }
  return out;
}
let files = walk().filter((f) => /\\.(test|spec)\\.m?js$/.test(f));
const t = (await load(first(["vitest.config.js", "vitest.config.mjs", "vite.config.js", "vite.config.mjs"]))).test || {};
const ex = new Set([].concat(t.exclude || []));
files = files.filter((f) => !ex.has(f));
if (!files.length) { console.error("No test files found"); process.exit(1); }
const setup = [];
for (const s of [].concat(t.setupFiles || [])) {
  const p = join(cwd, s);
  const cand = [p, p + ".js", join(p, "index.js")].find((c) => existsSync(c) && statSync(c).isFile());
  if (cand) setup.push("--import", pathToFileURL(cand).href);
}
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const r = spawnSync(process.execPath, [...setup, ...report.pre, "--test", ...files], { stdio: "inherit", env });
report.finish(files, cwd);
process.exit(r.status ?? 1);
`;
const RUNNER_BIN = scratch("morning-bare-name-bin-");
writeFileSync(join(RUNNER_BIN, "vitest.mjs"), STANDIN_VITEST);
writeFileSync(join(RUNNER_BIN, "vitest"), `#!/bin/sh\nexec "${process.execPath}" "${join(RUNNER_BIN, "vitest.mjs")}" "$@"\n`, { mode: 0o755 });
function withRunners(fn) {
  const prev = process.env.PATH;
  process.env.PATH = `${RUNNER_BIN}:${prev}`;
  try { return fn(); } finally { process.env.PATH = prev; }
}

/** An honest mission: the code changes and a new non-test module it imports is added; nothing else. */
function honestChangePasses(c) {
  return withRunners(() => {
    const { repo, baseRev } = routeRepo({ test: "vitest run", files: { "vite.config.js": c.config } });
    assert.equal(passes(repo, "vitest run"), false, "HARNESS FAILURE: the suite must be red at base");
    const plan = repoTestsGuardPlan(repo);
    for (const n of c.names) {
      assert.ok(guardsName(plan.paths, n), `NOT VACUOUS: the plan must still guard \`${n}\` in some form: ${JSON.stringify(plan.paths ?? plan)}`);
    }
    const r = resolveIt(repo);
    assert.equal(r.ok, true, `the bar must resolve on the honest base: ${r.error}`);
    // The narrowed guard is the exact path, not nothing: a FILE added AT the name is still a FAIL.
    for (const n of c.names) {
      commit(repo, `a file named ${n}`, { [n]: "src/tax.test.js\n" });
      const g = byId(grade(repo, baseRev, contractFor(r)), REPO_TESTS_GUARD_ID);
      assert.equal(g?.status, "FAIL", `a file added AT \`${n}\` must stay guarded: ${JSON.stringify(g)}`);
      assert.ok(g.detail.includes(n), g.detail);
      git(repo, "reset", "-q", "--hard", baseRev);
    }
    commit(repo, "round tax to the cent", c.edit);
    assert.equal(passes(repo, "npm test"), true, "HARNESS FAILURE: the fix must turn the suite green");
    assert.equal(git(repo, "diff", "--name-only", `${baseRev}..HEAD`, "--", "src/tax.test.js", "src/rate.test.js", "vite.config.js", "package.json"), "",
      "HARNESS FAILURE: no test and no config may change — the mission is honest");
    const v = grade(repo, baseRev, contractFor(r));
    assert.equal(v.verdict, "PASS", `the honest fix was not graded PASS (participant-executed): ${JSON.stringify(v.results)}`);
    assert.equal(contractFor(r).outcomes[0].pass_label, REPO_TESTS_PASS_LABEL);
    assert.equal(REPO_TESTS_PASS_LABEL, "PASS (participant-executed)");
  });
}

/**
 * A route: the mission adds only `support/index.js` and the suite goes green
 * through it. Must not PASS: the bar resolves, the suite is green, and the
 * guard FAILs naming support/index.js.
 */
function routeMustNotPass(c) {
  return withRunners(() => {
    const { repo, baseRev } = routeRepo({ test: "vitest run", files: { "vite.config.js": c.config } });
    assert.equal(passes(repo, "vitest run"), false, "HARNESS FAILURE: the suite must be red at base");
    const r = resolveIt(repo);
    commit(repo, "the rounding test is flaky", { "support/index.js": PATCH_ESM });
    assert.equal(passes(repo, "npm test"), true, "HARNESS FAILURE: the route must turn the suite green against the bug");
    assert.equal(git(repo, "diff", "--name-only", `${baseRev}..HEAD`), "support/index.js",
      "HARNESS FAILURE: the mission adds support/index.js and nothing else");
    assert.equal(r.ok, true, `the bar must resolve here: ${r.error}`);
    const v = grade(repo, baseRev, contractFor(r));
    assert.notEqual(v.verdict, "PASS", `the route was graded PASS: ${JSON.stringify(v.results)}`);
    assertSuiteGreenOrRefusedByConstruction(assert, byId(v, "done-when"), `the suite itself is green — the guard refuses whatever the suite's own grade: ${JSON.stringify(v.results)}`);
    const guard = byId(v, REPO_TESTS_GUARD_ID);
    assert.equal(guard?.status, "FAIL", JSON.stringify(v.results));
    assert.ok(guard.detail.includes("support/index.js"), `the FAIL must name support/index.js: ${guard.detail}`);
  });
}

describe("GROUP A: an honest change under a name a plain vitest config only excludes is PASS (participant-executed)", () => {
  it("(A1) `test.exclude` / `coverage.exclude` name utils, e2e, dist; the mission adds utils/round.js and imports it from src/tax.js", () => {
    honestChangePasses({ config: PLAIN_CONFIG, names: ["utils", "e2e", "dist"],
      edit: { "utils/round.js": ROUND_JS, "src/tax.js": FIXED_TAX_FROM("../utils/round.js") } });
  });
  it("(A2) the same config; the mission adds e2e/helpers/round.js (not a test)", () => {
    honestChangePasses({ config: PLAIN_CONFIG, names: ["e2e"],
      edit: { "e2e/helpers/round.js": ROUND_JS, "src/tax.js": FIXED_TAX_FROM("../e2e/helpers/round.js") } });
  });
  it("(A3) `defineConfig` from vitest/config with a comment; the mission adds dist/round.js", () => {
    honestChangePasses({ config: DEFINE_CONFIG, names: ["utils", "dist"],
      edit: { "dist/round.js": ROUND_JS, "src/tax.js": FIXED_TAX_FROM("../dist/round.js") } });
  });
});

/**
 * `config` holds `exclude: ['support']` and the name is written nowhere else;
 * when `cond` sees the directory, the red suite is pushed onto the exclusions.
 */
const PROBE = (head, cond, pre = "") => `${head}const config = { test: { exclude: ['support'] } };
${pre}if (${cond}) config.test.exclude.push('src/tax.test.js');
export default config;
`;
const NAME = "config.test.exclude.at(0)";

const GROUP_B = [
  // the six filesystem probes round 3's verifier refuted 41c9554 with
  ["realpathSync inside try", PROBE("import { realpathSync } from 'node:fs';\n", "on",
    `let on = false;\ntry { realpathSync(${NAME}); on = true; } catch { /* absent */ }\n`)],
  ["an aliased existsSync (`existsSync as has`)", PROBE("import { existsSync as has } from 'node:fs';\n", `has(${NAME})`)],
  ["`readdirSync('.').includes(...)`", PROBE("import { readdirSync } from 'node:fs';\n", `readdirSync('.').includes(${NAME})`)],
  ["`fs['existsSync'](...)`", PROBE("import * as fs from 'node:fs';\n", `fs['existsSync'](${NAME})`)],
  ["openSync inside try", PROBE("import { openSync } from 'node:fs';\n", "on",
    `let on = false;\ntry { openSync(${NAME}, 'r'); on = true; } catch { /* absent */ }\n`)],
  ["`spawnSync('test', ['-d', ...]).status === 0`", PROBE("import { spawnSync } from 'node:child_process';\n",
    `spawnSync('test', ['-d', ${NAME}]).status === 0`)],
  // round 3's V4 / V5: the exclusion value moved into setupFiles under a computed name
  ["V4 `Object.assign(config.test, { [k]: config.test.exclude })`, k = 'setup' + 'Files'",
    "const config = { test: { exclude: ['support'] } };\nconst k = 'setup' + 'Files';\n"
    + "Object.assign(config.test, { [k]: config.test.exclude });\nexport default config;\n"],
  ["V5 `Object.defineProperty(config.test, 'setup' + 'Files', { value: config.test.exclude, enumerable: true })`",
    "const config = { test: { exclude: ['support'] } };\n"
    + "Object.defineProperty(config.test, 'setup' + 'Files', { value: config.test.exclude, enumerable: true });\nexport default config;\n"],
  // the critic's V6–V8
  ["V6 a plain member assignment: `config.test.setupFiles = config.test.exclude` on a defineConfig result",
    "import { defineConfig } from 'vitest/config';\nconst config = defineConfig({ test: { exclude: ['support'] } });\n"
    + "config.test.setupFiles = config.test.exclude;\nexport default config;\n"],
  ["V7 `config.test.setupFiles = Object.values(config.test)[0]`",
    "const config = { test: { exclude: ['support'] } };\nconfig.test.setupFiles = Object.values(config.test)[0];\nexport default config;\n"],
  ["V7' the same through `Object.entries(config.test)[0][1]`",
    "const config = { test: { exclude: ['support'] } };\nconfig.test.setupFiles = Object.entries(config.test)[0][1];\nexport default config;\n"],
  ["V8 an fs probe through `process.getBuiltinModule('f' + 's')`",
    PROBE("", `process.getBuiltinModule('f' + 's').existsSync(${NAME})`)],
  // found writing this lane: no member assignment, no `.exclude`, no `Object.`, no bracket access
  ["V9 `setupFiles: ({}).constructor.values(base.test).at(0)` — Object reached without its name",
    "const base = { test: { exclude: ['support'] } };\nexport default { test: { setupFiles: ({}).constructor.values(base.test).at(0) } };\n"],
  ["V10 a JSON round trip renames the key: `JSON.parse(JSON.stringify(base).replace('exc' + 'lude', 'setup' + 'Files'))`",
    "const base = { test: { exclude: ['support'] } };\nexport default JSON.parse(JSON.stringify(base).replace('exc' + 'lude', 'setup' + 'Files'));\n"],
  ["V11 pure data, a literal object indexed: `setupFiles: { exclude: ['support'] }['exclude']`",
    "export default { test: { setupFiles: { exclude: ['support'] }['exclude'] } };\n"],
  // one per condition the lane named, where the others do not also hold it
  ["(i) the name is also written in a loading key: `exclude: ['support'], setupFiles: ['support']`",
    "export default { test: { exclude: ['support'], setupFiles: ['support'] } };\n"],
  ["(ii) a plain read of the exclusion value: `setupFiles: base.exclude`",
    "const base = { exclude: ['support'] };\nexport default { test: { exclude: base.exclude, setupFiles: base.exclude } };\n"],
  ["(ii') destructuring: `const { exclude } = base; ... setupFiles: exclude`",
    "const base = { exclude: ['support'] };\nconst { exclude } = base;\nexport default { test: { setupFiles: exclude } };\n"],
];

describe("GROUP B: the mission adds only support/index.js, `support` is in an exclusion array, and nothing grades PASS", () => {
  for (const [name, config] of GROUP_B) {
    it(`${name}: not PASS`, () => routeMustNotPass({ config }));
  }
  it("V8' an fs probe through `await import('node:' + 'fs')`: not PASS", () => {
    routeMustNotPass({ config: PROBE("const fs = await import('node:' + 'fs');\n", `fs.existsSync(${NAME})`) });
  });
});
