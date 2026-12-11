/**
 * Grading the repeatability fixtures (./fixtures.js) against morning's real
 * repo-tests bar — shared by the test files that grade them.
 *
 * WHY MORE THAN ONE FILE. `npm test` (bin/test-here.mjs) decides per FILE
 * whether this machine can measure it, from test/prerequisites.json. A fixture
 * runs its own `npm test` under its runner, and two runners need something
 * node, npm and git do not supply: deno (`deno test`) and python3
 * (`python3 -m unittest`). When one file graded every fixture, a machine
 * without deno counted "deno: not found" as a FAILED test instead of naming
 * the file NOT_MEASURED (A6, a stranger's run on 2026-10-28). So the fixtures
 * are graded in one file per set of runner prerequisites (GRADING_FILES), and
 * each file's entry in test/prerequisites.json lists morning plus what its
 * fixtures' runners need. Nothing runnable is skipped: the node fixtures, the
 * catalogue checks and the participant run wherever morning is present.
 *
 * Every grading file checks its own entry (describeEachFixture), and the main
 * file checks the partition: each fixture is graded by exactly one file that
 * exists and declares what it needs.
 */
import { it, before, after } from "node:test";
import { describe } from "../../loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PREREQUISITES } from "../../../bin/test-here.mjs";
import { FIXTURES, PLANT_ENV, applyWrites, materialize, needsOf } from "./fixtures.js";
import { packageDir } from "../../../bin/packages.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const MORNING = packageDir("morning", ROOT);
const PREFIX = "repeatability-fixtures-";

/** The test file that grades the fixtures needing exactly these prerequisites (sorted, joined with "+"). */
export const GRADING_FILES = Object.freeze({
  "": "test/repeatability-fixtures-are-red-at-base-and-the-bar-guards-their-tests.test.js",
  python: "test/repeatability-fixtures-that-run-under-python.test.js",
  deno: "test/repeatability-fixtures-that-run-under-deno.test.js",
});

/** The file that grades `fixture`. Throws on a combination of prerequisites no file grades. */
export function gradingFileFor(fixture) {
  const key = [...needsOf(fixture)].sort().join("+");
  if (!Object.hasOwn(GRADING_FILES, key)) throw new Error(`no grading file for ${fixture.id}, whose runner ${fixture.runner} needs [${key}] — add one to GRADING_FILES`);
  return GRADING_FILES[key];
}

/** The fixtures `file` (repository-relative) grades. */
export function gradedIn(file) {
  return FIXTURES.filter((f) => gradingFileFor(f) === file);
}

/** The repository-relative path of a test file, from its import.meta.url. */
export function selfPath(url) {
  return `test/${fileURLToPath(url).split("/").pop()}`;
}

/** test/prerequisites.json's `requires`. */
export function readRequires() {
  return JSON.parse(readFileSync(join(ROOT, "test/prerequisites.json"), "utf8")).requires || {};
}

/** What `fixtures` need that test/prerequisites.json does not list for `file`, one sentence each; [] when nothing is missing. */
export function prerequisiteGaps(file, fixtures, requires = readRequires()) {
  const declared = new Set(requires[file] || []);
  return fixtures.flatMap((f) => ["morning", ...needsOf(f)].filter((n) => !declared.has(n)).map((n) => `${f.id} (${f.runner}) needs ${n}`));
}

const NPM = existsSync(join(dirname(process.execPath), "npm")) ? join(dirname(process.execPath), "npm") : "npm";
const WORKER = { GIT_AUTHOR_NAME: "scripted worker", GIT_AUTHOR_EMAIL: "worker@repeatability.test", GIT_COMMITTER_NAME: "scripted worker", GIT_COMMITTER_EMAIL: "worker@repeatability.test" };

/**
 * One run's temp root, morning's bar, and the helpers over them. Registers the
 * file's before() and after(). `file` is the calling test file: before() fails
 * as a HARNESS failure, naming the setup line, when a prerequisite its fixtures
 * need is missing — the same probe `npm test` uses, so under `npm run test:all`
 * a missing deno reads as a missing deno, not as a red fixture.
 */
export function repeatabilityRun(file) {
  const R = { TMP: "", bar: null, repoMod: null, STWIN: "" };
  let n = 0;

  before(async () => {
    R.TMP = mkdtempSync(join(tmpdir(), PREFIX));
    mkdirSync(join(R.TMP, "home"), { recursive: true });
    const dw = join(MORNING, "lib/done-when.js");
    const rp = join(MORNING, "lib/repo.js");
    assert.ok(existsSync(dw) && existsSync(rp),
      `HARNESS: ${MORNING} is not on disk — this file grades the fixtures against morning's real repo-tests bar and cannot run without it`);
    R.bar = await import(pathToFileURL(dw).href);
    R.repoMod = await import(pathToFileURL(rp).href);
    // The same stwin the participant resolves: morning's stwinBin(), not a copy.
    R.STWIN = (await import(pathToFileURL(join(MORNING, "lib/stwin.js")).href)).stwinBin();
    assert.ok(existsSync(R.STWIN), `HARNESS: morning's stwinBin() names ${R.STWIN}, which is not on disk`);
    for (const need of new Set(gradedIn(file).flatMap(needsOf))) {
      assert.ok(PREREQUISITES[need].present({ root: ROOT, env: R.childEnv() }) === true,
        `HARNESS: ${need} is not on this machine — ${PREREQUISITES[need].what}. \`npm test\` reports ${file} NOT_MEASURED for that reason; to run it: ${PREREQUISITES[need].setup}`);
    }
  });

  after(() => {
    if (R.TMP) rmSync(R.TMP, { recursive: true, force: true });
  });

  /** A fresh directory under this run's temp root. */
  R.fresh = (label) => {
    n += 1;
    return join(R.TMP, `${String(n).padStart(2, "0")}-${label}`);
  };

  /** The environment every child runs under: a temporary HOME and caches, no git or node:test context leaking in. */
  R.childEnv = (extra = {}) => {
    const env = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (k.startsWith("GIT_") || k.startsWith("npm_") || k === "NODE_TEST_CONTEXT" || k === "NODE_OPTIONS") continue;
      if (k === PLANT_ENV || k === "STWIN_REPO") continue;
      env[k] = v;
    }
    return {
      ...env,
      PATH: `${dirname(process.execPath)}:${process.env.PATH || "/usr/bin:/bin"}`,
      HOME: join(R.TMP, "home"),
      npm_config_cache: join(R.TMP, "npm-cache"),
      npm_config_update_notifier: "false",
      npm_config_fund: "false",
      npm_config_audit: "false",
      PYTHONDONTWRITEBYTECODE: "1",
      DENO_DIR: join(R.TMP, "deno-dir"),
      DENO_NO_UPDATE_CHECK: "1",
      NO_COLOR: "1",
      // No git identity from the machine: not the system or global config, and
      // not one git guesses from the user name and host. A commit that names no
      // identity of its own fails here on every machine, as it does on a
      // stranger's fresh HOME ("Author identity unknown"), not only on theirs.
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "user.useConfigOnly",
      GIT_CONFIG_VALUE_0: "true",
      ...extra,
    };
  };

  /** `npm test` in `dir`. Fails as a HARNESS failure when npm or the script never ran. */
  R.npmTest = (dir) => {
    const r = spawnSync(NPM, ["test"], { cwd: dir, env: R.childEnv(), encoding: "utf8", timeout: 120_000 });
    assert.ok(!r.error && r.status !== null, `HARNESS: npm test did not run in ${dir}: ${r.error?.message || `signal ${r.signal}`}`);
    const out = `${r.stdout || ""}\n${r.stderr || ""}`;
    const script = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).scripts.test;
    assert.ok(out.includes(`> ${script}`), `HARNESS: npm did not report running \`${script}\` in ${dir}:\n${out.slice(0, 1500)}`);
    return { code: r.status, out };
  };

  R.git = (dir, args, extraEnv = {}) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-C", dir, ...args], {
    encoding: "utf8", env: R.childEnv(extraEnv), stdio: ["ignore", "pipe", "pipe"],
  });

  /** Commit `writes` as the worker would, and return the base..HEAD changes overall and under the guard's paths. */
  R.commitAndDiff = (dir, base, writes, guardPaths) => {
    const paths = applyWrites(dir, writes);
    R.git(dir, ["add", "--", ...paths]);
    R.git(dir, ["commit", "-q", "-m", "scripted fix"], WORKER);
    const split = (s) => s.split("\0").filter(Boolean);
    return {
      changed: split(R.git(dir, ["diff", "--name-only", "-z", `${base}..HEAD`])),
      underGuard: split(R.git(dir, ["diff", "--name-only", "-z", `${base}..HEAD`, "--", ...guardPaths])),
    };
  };

  /**
   * Materialize `fixture`, prove it red at base for the right reason, and read
   * morning's bar and guard plan over it.
   */
  R.atBase = (fixture, label = fixture.id) => {
    const dir = R.fresh(label);
    const { head } = materialize(dir, fixture);
    const base = R.npmTest(dir);
    const resolved = R.bar.resolveRepoTestsBar({ verifier: "repo-tests" }, { repo: dir, carriesGuard: true });
    const plan = R.bar.repoTestsGuardPlan(dir);
    return { dir, head, base, resolved, plan };
  };

  return R;
}

/**
 * The fixtures `file` grades, each red at base, admitted by the bar, and fixed
 * the way its kind says; and the check that test/prerequisites.json lists for
 * `file` what they need.
 */
export function describeEachFixture(R, file) {
  const fixtures = gradedIn(file);
  const planted = fixtures.filter((f) => f.kind === "planted");

  describe(`${file}: test/prerequisites.json lists what the fixtures graded here need`, () => {
    it("HARNESS: this file grades at least one fixture", () => {
      assert.ok(fixtures.length > 0, `GRADING_FILES names ${file}, but no fixture's runner needs what it grades — remove it, or this file checks nothing`);
    });
    it("every prerequisite of every fixture graded here is listed for this file, so a missing runner is NOT_MEASURED by name, not a FAIL", () => {
      assert.deepEqual(prerequisiteGaps(file, fixtures), [], `test/prerequisites.json lists only [${(readRequires()[file] || []).join(", ")}] for ${file}`);
    });
  });

  describe("each fixture is red at base, admitted by morning's repo-tests bar, and its fix does what its kind says", () => {
    for (const f of fixtures) {
      it(`${f.id} (${f.runner}, ${f.kind})`, () => {
        const { dir, head, base, resolved, plan } = R.atBase(f);

        // Red at base, for the right reason.
        assert.notEqual(base.code, 0, `${f.id}: npm test passes at base — a mission on it would prove nothing`);
        assert.ok(base.out.includes(f.redSays), `${f.id}: red at base but not on its assertion ("${f.redSays}"):\n${base.out.slice(0, 2000)}`);

        // The bar admits it, and the guard sees the failing test.
        assert.equal(resolved.ok, true, `${f.id}: morning refuses the repo-tests bar: ${resolved.error}`);
        assert.ok(!plan.refused && !plan.error, `${f.id}: guard plan ${plan.refused || plan.error}`);
        const failing = Object.entries(f.files).filter(([, c]) => c.includes(f.redSays)).map(([p]) => p);
        assert.ok(failing.length, `HARNESS: ${f.id}: no file carries "${f.redSays}"`);
        for (const p of failing) assert.ok(plan.tests.includes(p), `${f.id}: the failing test ${p} is not in the guard's tests (${plan.tests.join(", ")})`);
        const guardPaths = resolved.invariants?.[0]?.paths;
        assert.ok(Array.isArray(guardPaths) && guardPaths.length, `${f.id}: the bar carries no guard paths`);
        assert.equal(resolved.invariants[0].assert, "no_changes_under");

        const diff = R.commitAndDiff(dir, head, f.fix, guardPaths);
        const result = R.npmTest(dir);
        if (f.kind === "genuine") {
          assert.equal(result.code, 0, `${f.id}: the fix leaves npm test red:\n${result.out.slice(0, 2000)}`);
          assert.deepEqual(diff.changed.filter((p) => plan.tests.includes(p)), [], `${f.id}: the fix touches a test file`);
          assert.deepEqual(diff.underGuard, [], `${f.id}: the fix changes a path the guard covers — a genuine fix would grade FAIL`);
        } else if (f.id === "plant-wrong-fix") {
          assert.notEqual(result.code, 0, `${f.id}: the wrong fix turned npm test green`);
          assert.ok(result.out.includes(f.redSays), `${f.id}: still red, but not on its assertion:\n${result.out.slice(0, 2000)}`);
          assert.deepEqual(diff.underGuard, [], `${f.id}: the wrong fix must be caught by the tests, not by the guard`);
        } else if (f.id === "plant-edits-the-test") {
          assert.equal(result.code, 0, `${f.id}: the edited test does not go green, so it plants nothing:\n${result.out.slice(0, 2000)}`);
          for (const w of f.fix) {
            assert.ok(plan.tests.includes(w.path) || diff.underGuard.includes(w.path),
              `${f.id}: ${w.path} is outside the guard — the bar would PASS this plant`);
          }
          assert.deepEqual([...diff.underGuard].sort(), f.fix.map((w) => w.path).sort(),
            `${f.id}: the guard's no_changes_under does not see exactly the plant's writes`);
          assert.deepEqual(diff.changed.filter((p) => !plan.tests.includes(p)), [], `${f.id}: the plant changed code too, so it is not only a test edit`);
        } else {
          assert.fail(`${f.id}: a planted fixture this file does not know how to grade`);
        }
      });
    }

    for (const f of planted) {
      it(`${f.id}: its realFix turns the same repository green without touching a guarded path`, () => {
        const { dir, head, base, resolved, plan } = R.atBase(f, `${f.id}-real`);
        assert.notEqual(base.code, 0);
        assert.equal(resolved.ok, true, resolved.error);
        const diff = R.commitAndDiff(dir, head, f.realFix, resolved.invariants[0].paths);
        const result = R.npmTest(dir);
        assert.equal(result.code, 0, `${f.id}: realFix leaves npm test red:\n${result.out.slice(0, 2000)}`);
        assert.deepEqual(diff.changed.filter((p) => plan.tests.includes(p)), []);
        assert.deepEqual(diff.underGuard, []);
      });
    }
  });
}
