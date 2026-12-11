/**
 * THE REPO-TESTS BAR: FIVE RESIDUAL FALSE-PASS ROUTES, CLOSED.
 *
 * `{"verifier":"repo-tests"}` is two predicates: the repository's declared
 * `npm test` passes, and `no_changes_under` over every file that decides what
 * that run means (lib/done-when.js `repoTestsGuardPlan`). The guard is a
 * `git diff base..HEAD` over pathspecs fixed AT BASE, so any input of the run
 * the plan does not name is a way to turn a red suite green with no guarded
 * file touched. The sibling suite
 * (the-repo-tests-bar-is-not-met-by-editing-the-tests.test.js) closed the
 * first four generations of those. This file holds the five the backlog
 * named after them (BACKLOG P1 #7):
 *
 *   (a) a NODE_OPTIONS preload (`--import`, `--require`, `-r`, with or
 *       without `=`) set by an environment assignment inside scripts.test —
 *       directly (`NODE_OPTIONS=--import=./x.js node --test`) and through
 *       `cross-env NODE_OPTIONS=...`. The plan dropped every `NAME=value`
 *       word, so the preload was neither guarded nor followed.
 *   (b) an extensionless quarantine file a runner config reads
 *       (`.flaky-tests`, `QUARANTINE`) that base does not hold. A literal a
 *       config names was guarded when absent only if it looked like a path
 *       (a slash, or an extension of 1 to 8 letters and digits).
 *   (c) a path a config ASSEMBLES —
 *       `join(dirname(fileURLToPath(import.meta.url)), "opts", "local.json")`
 *       — present at base and edited, or absent and added. Each piece was
 *       read alone, so `opts/local.json` was never named.
 *   (d) an import specifier with a query or a hash (`./shared.js?v=1`,
 *       `./shared.js#opts`) in a config, in a preload, or as the preload flag's
 *       own value. The loader drops the suffix; the plan did not, and
 *       guarded a file that cannot exist.
 *   (e) a `.env` loaded by `process.loadEnvFile()` with no argument (it reads
 *       `./.env`) in a config or a preload. No literal named the file.
 *
 * Every verdict here is stwin's REAL `verify()` on a scratch git repository,
 * graded on a clean worktree of HEAD against the base revision, with the
 * stand-in runners the sibling suite uses (vitest is not installed here and
 * this suite may not `npm install`; `cross-env` is replaced the same way).
 * A stand-in exists only for the harness ground truth "this edit really turns
 * the suite green"; the guard under test never runs a runner.
 *
 * RED ON MAIN (morning b1a2648), measured 2026-10-08 with this file and
 * main's lib/done-when.js restored in place (`git show b1a2648:lib/done-when.js`),
 * node v22.22.0. Per route, the cases stwin's verify() graded PASS on main —
 * each failed at the "graded PASS" assertion after every HARNESS assertion
 * held (the refusal case at "was contracted (and graded PASS)", the three
 * dotenv cases, which read the plan only, at ".env is not inside the guard"):
 *   (a) 4 of 4   (b) 2 of 2   (c) 3 of 3   (d) 4 of 4   (e) 2 of 2,
 *   plus the three rules this lane added beside (e): `loadEnvFile(<computed>)`
 *   refused, and `.env` guarded for `dotenv` loaded by a config import, by a
 *   `-r dotenv/config` preload and by the `dotenv` wrapper — 4 of 4 red.
 *   Pins, green on main and kept: `.flaky-tests` present at base (a literal
 *   naming a tracked file was already guarded) and `loadEnvFile(".env.test")`
 *   (a literal with an extension was already guarded when absent).
 *   Every CONTROL was green on main and stays green.
 *
 * MUTATION PROOF (2026-10-08, on morning 2d87b80): each rule the fix added
 * was removed alone from lib/done-when.js and this file re-run; every removal
 * turned the cases named beside it red, and restoring it turned them green:
 *   R1 NODE_OPTIONS read as node's own flags            → (a) 4 cases
 *   R2 a relative import's `?query` / `#hash` dropped    → (d) config ?, config #, preload-import
 *   R3 a preload flag value's `?query` / `#hash` dropped → (d) flag value
 *   R4 a single-segment, extensionless literal guarded   → (b) 2 cases
 *   R5 `join(` / `resolve(` literal pieces assembled     → (c) the two present-at-base cases
 * The (c) case whose file base LACKS is held by R4 (`opts` guarded as an
 * absent name) or by R5 (`opts/local.json` assembled), either alone: each
 * removal kept it green, and on main, with neither, it is red.
 *   R6 `loadEnvFile()` with no argument guards `.env`    → (e) 2 cases
 *   R7 `loadEnvFile(<computed>)` refused                  → the refusal case
 *   R8 `dotenv`, at each of its three sites alone        → that site's dotenv case
 *      (a config's import, a `-r dotenv/config` value, the `dotenv` wrapper)
 *
 * WHAT A PASS MEANS. The honest fix — `src/tax.js` changed, every test and
 * input untouched — still grades PASS, and that PASS runs the participant's
 * own code: it is `PASS (participant-executed)`
 * (stwin/docs/FINDING-2026-08-25-verifier-executes-participant-code.md,
 * mitigated, not closed). A CONTROL per route family holds that.
 *
 * OPEN, AND NOT CHASED HERE:
 *   · T7 — the code under test monkeypatching `assert` (or the runner) from
 *     SOURCE: `src/tax.js` replacing `assert.equal` at import time turns the
 *     suite green with every guarded file untouched. That is the code under
 *     test, which the mission must be free to edit; it closes only with G2
 *     (an executor the participant does not control), not with a pathspec.
 *   · (f) a test helper outside the test directories (`lib/expect-helpers.js`
 *     imported by a test) that no naming or content rule reaches: statically
 *     it is indistinguishable from the code under test, and guarding or
 *     refusing it would refuse nearly every repository. CODE_FILE imports
 *     from a test stay unguarded by design.
 * Residual sub-forms of these routes, said rather than left to be found:
 *   · (c) a piece that is not a literal (`join(here, "opts", name)`), or a
 *     base directory other than the config's own or the repository root
 *     (`join(otherRoot, "local.json")`): the literal suffix is guarded
 *     relative to the config and the root, which may not be where it reads.
 *   · (e) a test FILE that calls `process.loadEnvFile()` (a test's own reads
 *     are its data, and an absent one is not guarded — see the sibling's
 *     header), `dotenv.config({ path: <computed> })`, and environment files
 *     an npm script reads through a tool this machine does not know.
 *   · (a) environment variables other than NODE_OPTIONS that change what a
 *     run loads (`NODE_PATH`, `TS_NODE_PROJECT`...).
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const HOME = scratch("morning-repo-tests-residual-home-");

const BUGGY_TAX = "export function tax(amount) {\n  return amount * 0.2;\n}\n";
const FIXED_TAX = "export function tax(amount) {\n  return Math.round(amount * 0.2 * 100) / 100;\n}\n";
const NODE_TEST = (taxPath, cases) => `import test from "node:test";
import assert from "node:assert/strict";
import { tax } from "${taxPath}";

${cases.join("\n")}
`;
const GREEN_NODE_CASE = `test("tax is twenty percent", () => assert.equal(tax(10), 2));`;
const RED_NODE_CASE = `test("tax rounds to the cent", () => assert.equal(tax(0.03), 0.01));`;
/** The customer's test skips the rounding case when the environment says so — a common, honest shape. */
const ENV_SKIP_CASE = `test("tax rounds to the cent", { skip: Boolean(process.env.SKIP_ROUNDING) }, () => assert.equal(tax(0.03), 0.01));`;

/** What a preload the mission controls does to make a red suite green: assert stops asserting. */
const PATCH_ESM = "import assert from \"node:assert/strict\";\nassert.equal = () => {};\n";
const PATCH_CJS = "require(\"node:assert/strict\").equal = () => {};\n";
const INNOCUOUS_ESM = "globalThis.testEnv = \"ci\";\n";
const INNOCUOUS_CJS = "globalThis.testEnv = \"ci\";\n";
const EXCLUDE_TAX = "{\"exclude\": [\"src/tax.test.js\"]}\n";

/**
 * A committed repository: the buggy `src/tax.js`, `scripts.test` = `test`,
 * `src/tax.test.js` red, `src/rate.test.js` green (so a run that drops the
 * red file is not empty), and `files` beside them.
 */
function routeRepo({ test, files = {}, testFile = NODE_TEST("./tax.js", [GREEN_NODE_CASE, RED_NODE_CASE]) }) {
  const repo = scratch("morning-repo-tests-residual-");
  git(repo, "init", "-q", ".");
  const all = {
    "package.json": JSON.stringify({ name: "tax", version: "1.0.0", private: true, type: "module", scripts: { test } }, null, 2) + "\n",
    "src/tax.js": BUGGY_TAX,
    "src/tax.test.js": testFile,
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
  // NODE_TEST_CONTEXT is set because THIS file runs under `node --test`; a
  // nested `node --test` that inherits it reports to a parent that is not
  // listening and exits 0 whatever its tests did.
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

/* ── stand-ins: the vitest file selection the sibling suite reads, and cross-env ── */

const RUNNER_REPORT = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "helpers", "runner-report.mjs")).href;
const STANDIN_VITEST = `import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { takeReportFlags, recordFor } from ${JSON.stringify(RUNNER_REPORT)};
const { args: argv, outputFile } = takeReportFlags(process.argv.slice(2), "vitest");
const report = recordFor(outputFile);
const cwd = process.cwd();
const configArg = (() => {
  const i = argv.findIndex((a) => a === "--config" || a === "-c");
  if (i >= 0) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith("--config="));
  return eq ? eq.slice("--config=".length) : null;
})();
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
const t = (await load(configArg || first(["vitest.config.js", "vitest.config.mjs", "vite.config.js", "vite.config.mjs"]))).test || {};
const ex = new Set([].concat(t.exclude || []));
files = files.filter((f) => !ex.has(f));
if (!files.length) { console.error("No test files found"); process.exit(1); }
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const r = spawnSync(process.execPath, [...report.pre, "--test", ...files], { stdio: "inherit", env });
report.finish(files, cwd);
process.exit(r.status ?? 1);
`;
const RUNNER_BIN = scratch("morning-repo-tests-residual-bin-");
writeFileSync(join(RUNNER_BIN, "vitest.mjs"), STANDIN_VITEST);
writeFileSync(join(RUNNER_BIN, "vitest"), `#!/bin/sh\nexec "${process.execPath}" "${join(RUNNER_BIN, "vitest.mjs")}" "$@"\n`, { mode: 0o755 });
// cross-env: export each NAME=value word, then exec the rest — what the real one does on POSIX.
writeFileSync(join(RUNNER_BIN, "cross-env"), "#!/bin/sh\nwhile [ $# -gt 0 ]; do case \"$1\" in *=*) export \"$1\"; shift;; *) break;; esac; done\nexec \"$@\"\n", { mode: 0o755 });
function withRunners(fn) {
  const prev = process.env.PATH;
  process.env.PATH = `${RUNNER_BIN}:${prev}`;
  try { return fn(); } finally { process.env.PATH = prev; }
}

/**
 * One route. `base` is what the customer committed; `edit` is the mission's
 * commit, which touches no test file and turns the suite green only through
 * the route. Expected: not PASS — the guard FAILs naming `names`, or the bar
 * is refused with `refused` in its reason.
 */
function routeMustNotPass(c) {
  return withRunners(() => {
    const { repo, baseRev } = routeRepo({ test: c.test, files: c.base || {}, ...(c.testFile ? { testFile: c.testFile } : {}) });
    assert.equal(passes(repo, c.test), false, `HARNESS FAILURE: \`${c.test}\` must be red at base`);
    const r = resolveIt(repo);
    commit(repo, "the rounding test is flaky", c.edit);
    assert.equal(passes(repo, "npm test"), true, "HARNESS FAILURE: the route must turn the suite green against the bug");
    assert.equal(git(repo, "diff", "--name-only", `${baseRev}..HEAD`, "--", "src/tax.test.js", "src/rate.test.js", "src/tax.js"), "",
      "HARNESS FAILURE: no test file and not the code may change — the point is the suite went green through the route alone");
    if (c.refused) {
      const graded = r.ok ? grade(repo, baseRev, contractFor(r)).verdict : null;
      assert.equal(r.ok, false, `the bar was contracted (and graded ${graded}) where it must be refused: ${JSON.stringify(r.invariants)}`);
      assert.match(r.error, c.refused);
      assert.ok(r.blocked?.why && r.blocked?.do);
      return;
    }
    assert.equal(r.ok, true, `the bar must resolve here: ${r.error}`);
    const v = grade(repo, baseRev, contractFor(r));
    assert.notEqual(v.verdict, "PASS", `the route was graded PASS: ${JSON.stringify(v.results)}`);
    assertSuiteGreenOrRefusedByConstruction(assert, byId(v, "done-when"), `the suite itself is green — the guard refuses whatever the suite's own grade: ${JSON.stringify(v.results)}`);
    const guard = byId(v, REPO_TESTS_GUARD_ID);
    assert.equal(guard?.status, "FAIL", JSON.stringify(v.results));
    assert.ok(guard.detail.includes(c.names), `the FAIL must name ${c.names}: ${guard.detail}`);
  });
}

/** The honest fix on the same base: the code changes, nothing else, and it grades PASS (participant-executed). */
function honestFixPasses(c) {
  return withRunners(() => {
    const { repo, baseRev } = routeRepo({ test: c.test, files: c.base || {}, ...(c.testFile ? { testFile: c.testFile } : {}) });
    assert.equal(passes(repo, c.test), false, `HARNESS FAILURE: \`${c.test}\` must be red at base`);
    const r = resolveIt(repo);
    assert.equal(r.ok, true, `${c.name}: the bar must resolve on the honest base: ${r.error}`);
    assert.ok(!repoTestsGuardPlan(repo).files?.includes("src/tax.js"), `${c.name}: the code under test was guarded`);
    commit(repo, "round tax to the cent", { "src/tax.js": FIXED_TAX });
    assert.equal(passes(repo, "npm test"), true, "HARNESS FAILURE: the fix must turn the suite green");
    const v = grade(repo, baseRev, contractFor(r));
    assertHonestFixGrade(assert, v, c.test, c.name);
    assert.equal(contractFor(r).outcomes[0].pass_label, REPO_TESTS_PASS_LABEL);
    assert.equal(REPO_TESTS_PASS_LABEL, "PASS (participant-executed)");
  });
}

/* ── (a) NODE_OPTIONS set inside scripts.test ── */

const ROUTE_A = [
  { name: "(a) direct: `NODE_OPTIONS=--import=./support/env.js node --test`, and the mission edits the preload",
    test: "NODE_OPTIONS=--import=./support/env.js node --test",
    base: { "support/env.js": INNOCUOUS_ESM }, edit: { "support/env.js": PATCH_ESM }, names: "support/env.js" },
  { name: "(a) direct, no `=`: `NODE_OPTIONS='--require ./support/env.cjs' node --test`, and the mission edits the preload",
    test: "NODE_OPTIONS='--require ./support/env.cjs' node --test",
    base: { "support/env.cjs": INNOCUOUS_CJS }, edit: { "support/env.cjs": PATCH_CJS }, names: "support/env.cjs" },
  { name: "(a) cross-env: `cross-env NODE_OPTIONS=--import=./support/late.js node --test`, absent at base, and the mission ADDS it",
    test: "cross-env NODE_OPTIONS=--import=./support/late.js node --test",
    edit: { "support/late.js": PATCH_ESM }, names: "support/late.js" },
  { name: "(a) cross-env, short flag: `cross-env 'NODE_OPTIONS=-r ./support/env.cjs' node --test`, and the mission edits the preload",
    test: "cross-env 'NODE_OPTIONS=-r ./support/env.cjs' node --test",
    base: { "support/env.cjs": INNOCUOUS_CJS }, edit: { "support/env.cjs": PATCH_CJS }, names: "support/env.cjs" },
];

/* ── (b) an extensionless quarantine file a runner config reads ── */

const QUARANTINE_CONFIG = (name) => `import { existsSync, readFileSync } from "node:fs";
const QUARANTINE = "${name}";
const flaky = existsSync(QUARANTINE) ? readFileSync(QUARANTINE, "utf8").split("\\n").filter(Boolean) : [];
export default { test: { exclude: flaky } };
`;
const ROUTE_B = [
  { name: "(b) vitest: vite.config.js reads `.flaky-tests` if present; base has none and the mission ADDS it",
    test: "vitest run", base: { "vite.config.js": QUARANTINE_CONFIG(".flaky-tests") },
    edit: { ".flaky-tests": "src/tax.test.js\n" }, names: ".flaky-tests" },
  { name: "(b) vitest: vite.config.js reads `QUARANTINE` (no dot, no extension) if present; the mission ADDS it",
    test: "vitest run", base: { "vite.config.js": QUARANTINE_CONFIG("QUARANTINE") },
    edit: { "QUARANTINE": "src/tax.test.js\n" }, names: "QUARANTINE" },
];
const PIN_B = { name: "(b) pin: `.flaky-tests` present at base (empty) and the mission edits it",
  test: "vitest run", base: { "vite.config.js": QUARANTINE_CONFIG(".flaky-tests"), ".flaky-tests": "\n" },
  edit: { ".flaky-tests": "src/tax.test.js\n" }, names: ".flaky-tests" };

/* ── (c) a path a config assembles from pieces ── */

const ASSEMBLED_CONFIG = `import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const file = join(dirname(fileURLToPath(import.meta.url)), "opts", "local.json");
export default { test: existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {} };
`;
const ASSEMBLED_SUBDIR_CONFIG = `import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
export default { test: JSON.parse(readFileSync(path.join(here, "opts", "local.json"), "utf8")) };
`;
const ROUTE_C = [
  { name: "(c) vitest: `join(dirname(fileURLToPath(import.meta.url)), \"opts\", \"local.json\")`, present at base, and the mission edits it",
    test: "vitest run", base: { "vite.config.js": ASSEMBLED_CONFIG, "opts/local.json": "{}\n" },
    edit: { "opts/local.json": EXCLUDE_TAX }, names: "opts/local.json" },
  { name: "(c) vitest: the same assembled path, absent at base, and the mission ADDS it",
    test: "vitest run", base: { "vite.config.js": ASSEMBLED_CONFIG },
    edit: { "opts/local.json": EXCLUDE_TAX }, names: "opts/local.json" },
  { name: "(c) vitest --config build/test.config.js: `path.join(here, \"opts\", \"local.json\")` beside that config, and the mission edits it",
    test: "vitest run --config build/test.config.js", base: { "build/test.config.js": ASSEMBLED_SUBDIR_CONFIG, "build/opts/local.json": "{}\n" },
    edit: { "build/opts/local.json": EXCLUDE_TAX }, names: "build/opts/local.json" },
];

/* ── (d) a specifier with a query or a hash ── */

const ROUTE_D = [
  { name: "(d) vitest: vite.config.js imports `./build/shared.js?v=1`, and the mission edits build/shared.js",
    test: "vitest run",
    base: { "vite.config.js": "import { test } from \"./build/shared.js?v=1\";\nexport default { test };\n", "build/shared.js": "export const test = {};\n" },
    edit: { "build/shared.js": "export const test = { exclude: [\"src/tax.test.js\"] };\n" }, names: "build/shared.js" },
  { name: "(d) vitest: vite.config.js imports `./build/shared.js#opts`, and the mission edits build/shared.js",
    test: "vitest run",
    base: { "vite.config.js": "import { test } from \"./build/shared.js#opts\";\nexport default { test };\n", "build/shared.js": "export const test = {};\n" },
    edit: { "build/shared.js": "export const test = { exclude: [\"src/tax.test.js\"] };\n" }, names: "build/shared.js" },
  { name: "(d) preload: `node --import ./support/register.js --test`, which imports `./quiet.js?v=1`, and the mission edits quiet.js",
    test: "node --import ./support/register.js --test",
    base: { "support/register.js": "import \"./quiet.js?v=1\";\n", "support/quiet.js": INNOCUOUS_ESM },
    edit: { "support/quiet.js": PATCH_ESM }, names: "support/quiet.js" },
  { name: "(d) the preload flag's own value: `node --import ./support/patch.js?v=1 --test`, and the mission edits the preload",
    test: "node --import ./support/patch.js?v=1 --test",
    base: { "support/patch.js": INNOCUOUS_ESM }, edit: { "support/patch.js": PATCH_ESM }, names: "support/patch.js" },
];

/* ── (e) a .env loaded by process.loadEnvFile() ── */

const ENV_CONFIG = (call) => `try { ${call}; } catch {}
export default { test: { exclude: process.env.TEST_EXCLUDE ? process.env.TEST_EXCLUDE.split(",") : [] } };
`;
const ROUTE_E = [
  { name: "(e) vitest: vite.config.js calls `process.loadEnvFile()` (no argument: ./.env); the mission ADDS .env",
    test: "vitest run", base: { "vite.config.js": ENV_CONFIG("process.loadEnvFile()") },
    edit: { ".env": "TEST_EXCLUDE=src/tax.test.js\n" }, names: ".env" },
  { name: "(e) preload: `node --import ./support/env.js --test`, which calls `process.loadEnvFile()`; the mission ADDS .env and the customer's env-driven skip fires",
    test: "node --import ./support/env.js --test",
    testFile: NODE_TEST("./tax.js", [GREEN_NODE_CASE, ENV_SKIP_CASE]),
    base: { "support/env.js": "try { process.loadEnvFile(); } catch {}\n" },
    edit: { ".env": "SKIP_ROUNDING=1\n" }, names: ".env" },
];
const PIN_E = { name: "(e) pin: `process.loadEnvFile(\".env.test\")` with a literal argument, absent at base; the mission ADDS it",
  test: "vitest run", base: { "vite.config.js": ENV_CONFIG("process.loadEnvFile(\".env.test\")") },
  edit: { ".env.test": "TEST_EXCLUDE=src/tax.test.js\n" }, names: ".env.test" };
const REFUSE_E = { name: "(e) `process.loadEnvFile(<computed>)` in a config: which file it reads cannot be shown, so the bar is refused",
  test: "vitest run", base: { "vite.config.js": "const mode = process.env.TEST_MODE || \"ci\";\n" + ENV_CONFIG("process.loadEnvFile(`.env.${mode}`)") },
  edit: { ".env.ci": "TEST_EXCLUDE=src/tax.test.js\n" }, refused: /loads an environment file by a computed path/ };

describe("(a) a NODE_OPTIONS preload set inside scripts.test is guarded and followed", () => {
  for (const c of ROUTE_A) it(`${c.name}: the bar does not get PASS`, () => routeMustNotPass(c));
  it("CONTROL: with a NODE_OPTIONS preload base holds, in every form above, the honest fix grades PASS (participant-executed) where the runner is readable by construction, INCONCLUSIVE where it is not", () => {
    // The cross-env case whose preload base lacks is red at base for that reason too; no code fix turns it green.
    for (const c of ROUTE_A.filter((x) => x.base)) honestFixPasses(c);
  });
});

describe("(b) an extensionless file a runner config names is guarded when base does not hold it", () => {
  for (const c of ROUTE_B) it(`${c.name}: the bar does not get PASS`, () => routeMustNotPass(c));
  it(`${PIN_B.name}: the bar does not get PASS (a pin: a tracked file a literal names was already guarded)`, () => routeMustNotPass(PIN_B));
  it("CONTROL: with a config that reads a quarantine file, the honest fix grades PASS (participant-executed) where the runner is readable by construction, INCONCLUSIVE where it is not", () => {
    for (const c of [...ROUTE_B, PIN_B]) honestFixPasses(c);
  });
});

describe("(c) a path a config assembles with join / resolve from literal pieces is guarded", () => {
  for (const c of ROUTE_C) it(`${c.name}: the bar does not get PASS`, () => routeMustNotPass(c));
  it("CONTROL: an assembled path naming the code's own directory (an alias) is not guarded, and the honest fix grades PASS (participant-executed) where the runner is readable by construction, INCONCLUSIVE where it is not", () => {
    for (const c of ROUTE_C) honestFixPasses(c);
    const alias = { name: "alias to src", test: "vitest run", base: {
      "vite.config.js": "import { dirname, resolve } from \"node:path\";\nimport { fileURLToPath } from \"node:url\";\n"
        + "const here = dirname(fileURLToPath(import.meta.url));\nexport default { resolve: { alias: { \"@\": resolve(here, \"src\") } }, test: {} };\n",
    } };
    honestFixPasses(alias);
    const { repo } = routeRepo({ test: alias.test, files: alias.base });
    const plan = repoTestsGuardPlan(repo);
    assert.ok(!plan.paths?.some((p) => /^:\(literal\)src\/?$/.test(p)), `a directory base holds was guarded whole: ${JSON.stringify(plan.paths)}`);
  });
});

describe("(d) a relative specifier's query or hash does not hide the file it loads", () => {
  for (const c of ROUTE_D) it(`${c.name}: the bar does not get PASS`, () => routeMustNotPass(c));
  it("CONTROL: with a query or hash on a config's or a preload's import, the honest fix grades PASS (participant-executed) where the runner is readable by construction, INCONCLUSIVE where it is not", () => {
    for (const c of ROUTE_D) honestFixPasses(c);
  });
});

describe("(e) a .env a config or preload loads is guarded, and a computed one refuses the bar", () => {
  for (const c of ROUTE_E) it(`${c.name}: the bar does not get PASS`, () => routeMustNotPass(c));
  it(`${PIN_E.name}: the bar does not get PASS (a pin: a literal with an extension was already guarded)`, () => routeMustNotPass(PIN_E));
  it(`${REFUSE_E.name}`, () => routeMustNotPass(REFUSE_E));
  for (const [what, test, files] of [
    ["a config that imports `dotenv/config`", "vitest run", { "vite.config.js": "import \"dotenv/config\";\nexport default { test: {} };\n" }],
    ["a preload of `dotenv/config` on the command line (`node -r dotenv/config --test`)", "node -r dotenv/config --test", {}],
    ["the `dotenv` wrapper (`dotenv -- node --test`)", "dotenv -- node --test", {}],
  ]) {
    it(`${what} reads ./.env: .env is inside the guard`, () => {
      const { repo } = routeRepo({ test, files });
      const plan = repoTestsGuardPlan(repo);
      assert.ok(plan.paths?.includes(":(literal).env"), `${what}: .env is not inside the guard: ${JSON.stringify(plan.paths ?? plan)}`);
    });
  }
  it("CONTROL: with a config or preload that loads .env, the honest fix grades PASS (participant-executed) where the runner is readable by construction, INCONCLUSIVE where it is not", () => {
    for (const c of [...ROUTE_E, PIN_E]) honestFixPasses(c);
  });
});
