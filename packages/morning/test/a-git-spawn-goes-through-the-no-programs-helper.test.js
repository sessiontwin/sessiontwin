/**
 * EVERY GIT MORNING SPAWNS GOES THROUGH lib/git.js.
 *
 * Audit v2 (2026-10-20) F5: the no-programs overrides existed, at some call
 * sites. The defect was never the override; it was the call site that did not
 * use it. So the guard is over call sites: any spawn of git in lib/ or bin/
 * outside lib/git.js fails this test, naming the file and line.
 *
 * The scanner (test/helpers/git-spawn-scanner.mjs) is DEFAULT-DENY: a spawn
 * whose program it cannot evaluate, and a child_process reached or a spawner
 * used in a shape it does not follow, are findings too. Each one in lib/ or
 * bin/ that is not git must be named below, with the reason it is not, and an
 * entry that no longer matches anything fails (rule 11: an allowlist entry
 * that outlives its call site is a check that ceased to exist).
 *
 * RULE 13 — a gate nobody has watched refuse is not a gate. The scanner is run
 * first against the shapes a raw git spawn can take — including the nine the
 * verifier wrote on 2026-10-20 that the first, shape-matching scanner missed —
 * and must flag every one, and must NOT flag the near-misses. Only then is its
 * silence over lib/ and bin/ evidence.
 *
 * Out of reach, said rather than implied (the scanner's header has the list):
 * a module name built at run time, eval / new Function / vm, and git spawned
 * by another package morning imports (stwin's verify.js and graph.js, which
 * carry their own GIT_NO_PROGRAMS).
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { lexesCleanly, scanGitSpawns } from "./helpers/git-spawn-scanner.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = "lib/git.js";

/** The git spawns the scanner finds in `src`. */
export function rawGitSpawns(src) {
  return scanGitSpawns(src).filter((f) => f.kind === "git");
}

/**
 * Findings in lib/ and bin/ that are not git, each with the reason. Keyed
 * `<file> <kind> <expression or name>`.
 */
const NOT_GIT = {
  "lib/credential-store.js unresolved securityBinary(process.env)":
    "the macOS keychain CLI: /usr/bin/security (SEC-31), or `security` on PATH only under a temporary/test HOME — never git",
  "lib/executor-ready.js unresolved bin":
    "which() of a coding-agent CLI the participant adapter declares (claude, cursor-agent, …), run with --version or as the worker",
  "lib/stay-awake.js unresolved support.bin":
    "stayAwakeSupport()'s sleep-assertion binary (caffeinate), or null when unsupported",
  "lib/companion.js unfollowed spawnFn":
    "handed to startWatch({spawnFn}) in the same file, whose calls through spawnFn this scanner evaluates (they spawn node)",
};

/**
 * The raw git spawns that stay raw, each pinned by EXACT `file:line` and the
 * call's text, with why. Nothing else in lib/ or bin/ may spawn git outside
 * lib/git.js; a new raw spawn — in these files at another line too — is red,
 * and an entry whose line no longer holds that call is red (rule 11).
 *
 * WHY THESE FOUR STAY RAW (M7, 2026-10-21). lib/department/ is the grader
 * that travels: a byte-identical copy of sessiontwin's src/lib/ files of the
 * same names, held there by sessiontwin's
 * test/the-department-grader-morning-runs-is-this-one.test.js, which also
 * requires the three files to import only node builtins and each other.
 * Routing them through lib/git.js would break both — sessiontwin has no
 * lib/git.js to import, and the copy would no longer be the one the founder
 * is told about. The fix that removes them belongs in sessiontwin, not here.
 *
 * WHY THAT IS SAFE HERE — measured below, not read from the code: morning
 * reaches lib/department/ only through department-grade.js's
 * gradeDepartmentDeliverable, which runs every role check `travelling: true`
 * (trackedFiles returns before git is asked) and imports neither checkW3 nor
 * checkAll. "these spawns are unreachable from what morning runs" proves it
 * with a git on PATH that records every call, against a control that runs the
 * same four lines and watches it record them. If either half of that stops
 * holding, these entries are no longer justified and that test goes red.
 */
const RAW_GIT_ALLOWED = {
  "lib/department/department-standard.js:233":
    'execFileSync("git", ["ls-files"], { cwd: r, encoding: "utf8" }).split("\\n")) {',
  "lib/department/writer-standard.js:223":
    'execFileSync("git", ["rev-parse", "--show-toplevel"],',
  "lib/department/writer-standard.js:226":
    'execFileSync("git", ["rev-parse", "--show-toplevel"],',
  "lib/department/writer-standard.js:396":
    'execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\\n")) {',
};

function sources() {
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = join(d, e.name);
    if (e.isDirectory()) return walk(p);
    return /\.(m|c)?js$/.test(e.name) ? [p] : [];
  });
  return [...walk(join(ROOT, "lib")), ...walk(join(ROOT, "bin"))];
}

describe("the scanner refuses every shape a raw git spawn can take (rule 13)", () => {
  const MUST_FLAG = {
    "named import": `import { execFileSync } from "node:child_process";\nexecFileSync("git", ["status"]);`,
    "aliased import": `import { spawnSync as run } from "child_process";\nrun('git', ["log"]);`,
    "namespace import": `import * as cp from "node:child_process";\ncp.spawnSync("git", []);`,
    "default import": `import cp from "node:child_process";\ncp.execFileSync("git", []);`,
    "require, destructured": `const { execFile: ef } = require("child_process");\nef("git", []);`,
    "require, namespace": `const cp = require("node:child_process");\ncp.spawn("git", []);`,
    "require, inline": `require("child_process").execSync("git status --porcelain");`,
    "dynamic import": `const { spawnSync } = await import("node:child_process");\nspawnSync("git", []);`,
    "split across lines": `import { execFileSync } from "node:child_process";\nexecFileSync(\n  "git",\n  ["status"],\n);`,
    "template literal": "import { spawn } from \"node:child_process\";\nspawn(`git`, []);",
    "absolute path": `import { spawnSync } from "node:child_process";\nspawnSync("/usr/bin/git", []);`,
    "shell string": `import { execSync } from "node:child_process";\nexecSync("git rev-parse HEAD");`,
    "constant": `import { execFileSync } from "node:child_process";\nconst GIT = "git";\nexecFileSync(GIT, ["log"]);`,
    // The nine the verifier wrote against the first scanner (2026-10-20), where they are git:
    "sh -c": `import { spawnSync } from "node:child_process";\nspawnSync("sh", ["-c", "git status --porcelain"]);`,
    "shell: true, git not first": `import { spawnSync } from "node:child_process";\nspawnSync("cd /x && git status", { shell: true });`,
    "exec, git not first": `import { execSync } from "node:child_process";\nexecSync("cd /x && git log -1");`,
    "destructured from a namespace binding": `import * as cp from "node:child_process";\nconst { execFileSync } = cp;\nexecFileSync("git", []);`,
    "createRequire bound as require": `import { createRequire } from "node:module";\nconst require = createRequire(import.meta.url);\nconst { spawnSync } = require("child_process");\nspawnSync("git", []);`,
    "an env fallback": `import { spawnSync } from "node:child_process";\nspawnSync(process.env.GIT_BIN || "git", ["status"]);`,
    "a concatenation": `import { spawnSync } from "node:child_process";\nspawnSync("gi" + "t", ["status"]);`,
    "an object member": `import { spawnSync } from "node:child_process";\nconst TOOLS = Object.freeze({ vcs: "git" });\nspawnSync(TOOLS.vcs, ["status"]);`,
    "process.getBuiltinModule": `const cp = process.getBuiltinModule("node:child_process");\ncp.spawnSync("git", []);`,
    // And more of the same family.
    "a spawner alias": `import { spawnSync } from "node:child_process";\nconst run = spawnSync;\nrun("git", []);`,
    "an injected spawner's default": `import { spawnSync } from "node:child_process";\nexport function f({ run = spawnSync } = {}) { return run("git", ["status"]); }`,
    "an exec wrapper": `import { spawnSync } from "node:child_process";\nspawnSync("env", ["GIT_DIR=x", "git", "status"]);`,
    "a reassigned binding": `import { spawnSync } from "node:child_process";\nlet p = "gh";\np = "git";\nspawnSync(p, []);`,
    "a ternary": `import { spawnSync } from "node:child_process";\nspawnSync(win ? "git.exe" : "git", []);`,
    "an interpolated template": "import { spawnSync } from \"node:child_process\";\nconst dir = \"/usr/bin\";\nspawnSync(`${dir}/git`, []);",
    "which() of git": `import { spawnSync } from "node:child_process";\nconst bin = which("git");\nspawnSync(bin, ["status"]);`,
    "a default export destructured": `const { default: cp } = await import("node:child_process");\ncp.spawnSync("git", []);`,
    "a wrapper with options before git": `import { spawnSync } from "node:child_process";\nspawnSync("sudo", ["-u", "bob", "git", "status"]);`,
    "a shell wrapper with a numeric option": `import { execSync } from "node:child_process";\nexecSync("nice -n 5 git log");`,
  };
  for (const [shape, src] of Object.entries(MUST_FLAG)) {
    it(`flags: ${shape}`, () => {
      assert.equal(rawGitSpawns(src).length, 1, `the scanner did not see a raw git spawn written as ${shape}:\n${src}\nfound: ${JSON.stringify(scanGitSpawns(src))}`);
    });
  }

  /** Shapes it cannot evaluate or follow: not called git, but never silent either. */
  const MUST_REFUSE = {
    "createRequire under another name": `import { createRequire } from "node:module";\nconst req = createRequire(import.meta.url);\nreq("child_process").spawnSync("git", []);`,
    "import().then": `import("node:child_process").then((cp) => cp.spawnSync("git", []));`,
    "getBuiltinModule of a computed name": `const m = "child_process";\nprocess.getBuiltinModule(m).spawnSync("git", []);`,
    "a re-export": `export { spawnSync } from "node:child_process";`,
    "a spawner passed as a value": `import { spawnSync } from "node:child_process";\nrunWith(spawnSync, "git");`,
    ".call": `import { spawnSync } from "node:child_process";\nspawnSync.call(null, "git", []);`,
    "a computed namespace member": `import * as cp from "node:child_process";\ncp["spawn" + "Sync"]("git", []);`,
    "a parameter as the program": `import { spawnSync } from "node:child_process";\nexport function f(bin) { return spawnSync(bin, []); }`,
    "a shell command from a parameter": `import { execSync } from "node:child_process";\nexport function f(cmd) { return execSync(cmd); }`,
    "a shell script from a parameter": `import { spawnSync } from "node:child_process";\nexport function f(s) { return spawnSync("sh", ["-c", s]); }`,
  };
  for (const [shape, src] of Object.entries(MUST_REFUSE)) {
    it(`refuses to be silent: ${shape}`, () => {
      const found = scanGitSpawns(src);
      assert.ok(found.length >= 1 && found.every((f) => ["git", "unresolved", "unfollowed"].includes(f.kind)),
        `the scanner said nothing about ${shape}, which it cannot read:\n${src}\nfound: ${JSON.stringify(found)}`);
    });
  }

  it("the lex check refuses a file it could not read (else its \"clean\" would prove nothing)", () => {
    assert.equal(lexesCleanly("const a = `unterminated ${b};\n"), false, "an unterminated template lexed as clean");
    assert.equal(lexesCleanly("f(a, [b);\n"), false, "a crossed bracket lexed as clean");
    assert.equal(lexesCleanly("const a = `x ${f(\"}\")} y`;\nconst re = /[`]/;\n"), true, "HARNESS: a clean file did not lex as clean");
  });

  const MUST_NOT_FLAG = {
    "gh": `import { spawnSync } from "node:child_process";\nspawnSync("gh", ["pr"]);`,
    "a which() lookup": `import { spawnSync } from "node:child_process";\nconst at = which("git");`,
    "a regex exec": `import { spawnSync } from "node:child_process";\n/git/.exec("git");`,
    "a git-prefixed program": `import { spawnSync } from "node:child_process";\nspawnSync("git-lfs", []);`,
    "no child_process binding": `function execFileSync() {}\nexecFileSync("git", []);`,
    "node itself": `import { spawnSync } from "node:child_process";\nspawnSync(process.execPath, ["x.js", "git"]);`,
    "a git spawn in a comment": `import { spawnSync } from "node:child_process";\n// spawnSync("git", ["status"]) used to be here\n/* execSync("git log") */\nspawnSync("gh", []);`,
    "a git spawn in a string": `import { spawnSync } from "node:child_process";\nthrow new Error('spawnSync("git") is not how morning runs git');`,
    "a shell command that is not git": `import { execSync } from "node:child_process";\nexecSync("npm test");`,
    "sh -c that is not git": `import { spawnSync } from "node:child_process";\nspawnSync("sh", ["-c", "npm test -- --grep git"]);`,
    "a wrapper whose arguments are not git": `import { spawn } from "node:child_process";\nspawn("caffeinate", ["-w", String(process.pid)]);`,
    "which() of another program": `import { spawnSync } from "node:child_process";\nconst bin = which("claude");\nspawnSync(bin, ["-p"]);`,
    "a regex literal with quotes and parens": `import { spawnSync } from "node:child_process";\nconst re = /["'(]git\\b/;\nspawnSync("gh", [re.source]);`,
    "a constant that is not git": `import { spawnSync } from "node:child_process";\nconst GH = "gh";\nspawnSync(GH, ["pr"]);`,
  };
  for (const [shape, src] of Object.entries(MUST_NOT_FLAG)) {
    it(`does not flag: ${shape}`, () => {
      assert.deepEqual(scanGitSpawns(src), [], `the scanner flagged ${shape}, which is not a git spawn`);
    });
  }
});

describe("no git spawn in lib/ or bin/ bypasses lib/git.js", () => {
  it("lib/git.js exists and is the module the call sites import", () => {
    assert.ok(existsSync(join(ROOT, HELPER)), `${HELPER} is missing — there is no helper for the call sites to go through`);
    const helper = readFileSync(join(ROOT, HELPER), "utf8");
    assert.ok(rawGitSpawns(helper).length > 0, `HARNESS: the scanner sees no git spawn even in ${HELPER}, so its silence elsewhere proves nothing`);
  });

  /** Every finding in lib/ and bin/: [{rel, hit, key}]. */
  function findings() {
    const files = sources();
    assert.ok(files.length > 20, `HARNESS: only ${files.length} source files found under lib/ and bin/`);
    const unlexed = files.filter((f) => !lexesCleanly(readFileSync(f, "utf8"))).map((f) => relative(ROOT, f));
    assert.deepEqual(unlexed, [], "HARNESS: the scanner could not lex these files, so its silence over them proves nothing");
    return files.flatMap((f) => {
      const rel = relative(ROOT, f).split("\\").join("/");
      return scanGitSpawns(readFileSync(f, "utf8")).map((hit) => ({ rel, hit, key: `${rel} ${hit.kind} ${hit.expr ?? hit.name ?? ""}` }));
    });
  }

  /** True when `hit` at `rel` is exactly the call RAW_GIT_ALLOWED pins there. */
  const allowed = (rel, hit) => RAW_GIT_ALLOWED[`${rel}:${hit.line}`] === hit.text;

  it("every other file spawns git only through the helper", () => {
    const offenders = findings()
      .filter(({ rel, hit }) => hit.kind === "git" && rel !== HELPER && !allowed(rel, hit))
      .map(({ rel, hit }) => `${rel}:${hit.line}  ${hit.text}`);
    assert.deepEqual(offenders, [],
      `raw git spawns that bypass ${HELPER} (and so run whatever core.fsmonitor, hooks, filters or gpg.program the repository names):\n  ${offenders.join("\n  ")}`);
  });

  it("every RAW_GIT_ALLOWED entry still names the exact call at its exact line (else it is a check that ceased to exist)", () => {
    assert.ok(Object.keys(RAW_GIT_ALLOWED).length > 0, "HARNESS: the allowlist is empty, so this test checks nothing");
    const live = new Set(findings().filter(({ rel, hit }) => hit.kind === "git" && allowed(rel, hit)).map(({ rel, hit }) => `${rel}:${hit.line}`));
    const stale = Object.keys(RAW_GIT_ALLOWED).filter((k) => !live.has(k));
    assert.deepEqual(stale, [], `RAW_GIT_ALLOWED entries that no longer match their call (moved, changed or gone — re-justify or delete): ${stale.join(", ")}`);
  });

  it("the allowlist is a gate: a new raw spawn in an allowlisted file, or the same call at another line, is still an offender", () => {
    const [key, text] = Object.entries(RAW_GIT_ALLOWED)[0];
    const [rel, line] = [key.slice(0, key.lastIndexOf(":")), Number(key.slice(key.lastIndexOf(":") + 1))];
    assert.equal(allowed(rel, { line, text }), true, "HARNESS: the pinned entry itself is not allowed");
    assert.equal(allowed(rel, { line: line + 1, text }), false, "the same call one line lower is allowed — the pin is not by line");
    assert.equal(allowed(rel, { line, text: 'execFileSync("git", ["status"])' }), false, "another call at the pinned line is allowed — the pin is not by text");
    assert.equal(allowed("lib/run.js", { line, text }), false, "the pinned call in another file is allowed — the pin is not by file");
  });

  it("every spawn the scanner cannot read is named, with the reason it is not git — and every name still matches one", () => {
    const all = findings().filter(({ hit }) => hit.kind !== "git");
    const unnamed = all.filter(({ key }) => !Object.hasOwn(NOT_GIT, key))
      .map(({ rel, hit, key }) => `${rel}:${hit.line}  [${key}] ${hit.why} — ${hit.text}`);
    assert.deepEqual(unnamed, [],
      `spawns this guard cannot see the program of — route a git spawn through ${HELPER}, or name the entry in NOT_GIT with why it is not git:\n  ${unnamed.join("\n  ")}`);
    const live = new Set(all.map(({ key }) => key));
    const stale = Object.keys(NOT_GIT).filter((k) => !live.has(k));
    assert.deepEqual(stale, [], `NOT_GIT entries that match nothing any more (delete them): ${stale.join(", ")}`);
  });
});

/**
 * THE JUSTIFICATION FOR RAW_GIT_ALLOWED, MEASURED (M7, 2026-10-21).
 *
 * Every RAW_GIT_ALLOWED entry is in lib/department/, and is allowed only
 * because morning never runs it. Two halves, both of which must hold:
 *
 *   1. what morning can reach — outside lib/department/, nothing in lib/ or
 *      bin/ imports anything but department-grade.js, and the only function
 *      department-grade.js exports is gradeDepartmentDeliverable;
 *   2. that function asks git nothing — every known department is graded with
 *      a `git` first on PATH that records each call and then runs the real one.
 *
 * The control runs the four allowlisted lines through the same PATH (a role
 * run without `travelling`, and checkW3) and must watch the recorder fill:
 * without it, an empty record could mean the recorder was never on PATH.
 * The distinguishing observable is the record file — empty under the grade,
 * naming `ls-files` and `rev-parse --show-toplevel` under the control.
 */
describe("the allowlisted raw spawns are unreachable from what morning runs", () => {
  const DEPT = join(ROOT, "lib", "department");

  it("outside lib/department/, lib/ and bin/ import only department-grade.js, which exports one function", async () => {
    const reached = [];
    for (const f of sources()) {
      if (f.startsWith(DEPT + "/")) continue;
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["'`]([^"'`]+)["'`]/g)) {
        if (!m[1].startsWith(".")) continue;
        const target = join(dirname(f), m[1]);
        if (target === DEPT || target.startsWith(DEPT + "/")) reached.push(`${relative(ROOT, f)} → ${relative(ROOT, target)}`);
      }
    }
    assert.ok(reached.length > 0, "HARNESS: no import of lib/department/ found at all — typed-verifier.js imports department-grade.js, so the scan read nothing");
    const other = reached.filter((r) => !r.endsWith("lib/department/department-grade.js"));
    assert.deepEqual(other, [], `morning imports lib/department/ past department-grade.js, so the raw spawns RAW_GIT_ALLOWED excuses may be reachable:\n  ${other.join("\n  ")}`);
    const grade = await import(pathToFileURL(join(DEPT, "department-grade.js")).href);
    const fns = Object.keys(grade).filter((k) => typeof grade[k] === "function");
    assert.deepEqual(fns, ["gradeDepartmentDeliverable"], "department-grade.js exports another function — prove it asks git nothing, here, before allowing its raw spawns");
  });

  it("grading every department asks git nothing, where the control asks it at all four allowlisted lines", async () => {
    const { gradeDepartmentDeliverable } = await import(pathToFileURL(join(DEPT, "department-grade.js")).href);
    const { KNOWN_DEPARTMENTS, renderCompliantSample, runRole } = await import(pathToFileURL(join(DEPT, "department-standard.js")).href);
    const { checkW3 } = await import(pathToFileURL(join(DEPT, "writer-standard.js")).href);
    const realGit = (process.env.PATH || "").split(":").map((d) => join(d, "git")).find((p) => existsSync(p));
    assert.ok(realGit, "HARNESS: no git on PATH to record calls to");

    const root = mkdtempSync(join(tmpdir(), "m7-reach-"));
    const savedPath = process.env.PATH;
    try {
      const record = join(root, "git-calls.log");
      const shim = join(root, "bin");
      mkdirSync(shim);
      writeFileSync(join(shim, "git"), `#!/bin/sh\necho "git $*" >> '${record}'\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
      const repo = join(root, "repo");
      mkdirSync(join(repo, "docs"), { recursive: true });
      mkdirSync(join(repo, "test"), { recursive: true });
      writeFileSync(join(repo, "test", "x.test.js"), "\n");
      writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
      const texts = {};
      for (const d of KNOWN_DEPARTMENTS) {
        texts[d] = renderCompliantSample(d, { date: "2026-10-21", command: "npm test", graderRel: "test/x.test.js" });
        writeFileSync(join(repo, "docs", `${d}.md`), texts[d]);
      }
      const gitArgs = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgSign=false"];
      execFileSync(realGit, ["init", "-q"], { cwd: repo });
      execFileSync(realGit, ["add", "-A"], { cwd: repo });
      execFileSync(realGit, [...gitArgs, "commit", "-qm", "base"], { cwd: repo });

      process.env.PATH = `${shim}:${savedPath}`;
      writeFileSync(record, "");
      const graded = KNOWN_DEPARTMENTS.map((d) => [d, gradeDepartmentDeliverable({ department: d, path: `docs/${d}.md`, root: repo, sources: repo })]);
      const unrun = graded.filter(([, r]) => r.refused || r.missing || r.checks.length < 5).map(([d, r]) => `${d}: ${r.refused || (r.missing ? "missing" : `${r.checks.length} checks`)}`);
      assert.ok(KNOWN_DEPARTMENTS.length >= 10, `HARNESS: only ${KNOWN_DEPARTMENTS.length} departments known`);
      assert.deepEqual(unrun, [], "HARNESS: a department was not actually graded, so its silence proves nothing");
      assert.equal(readFileSync(record, "utf8").trim(), "", "gradeDepartmentDeliverable spawned git — the raw spawns RAW_GIT_ALLOWED excuses are reachable from morning");

      // Control: the same lines, reached the way morning never reaches them.
      for (const d of KNOWN_DEPARTMENTS) runRole(d, texts[d], { root: repo, maxBytes: 4000 });
      const roleCalls = readFileSync(record, "utf8");
      assert.match(roleCalls, /^git ls-files$/m, `HARNESS: a role run without travelling did not reach department-standard.js's \`git ls-files\` through the recorder:\n${roleCalls}`);
      writeFileSync(record, "");
      checkW3(texts[KNOWN_DEPARTMENTS[0]], repo);
      const w3Calls = readFileSync(record, "utf8").split("\n").filter(Boolean);
      assert.equal(w3Calls.filter((l) => l === "git rev-parse --show-toplevel").length, 2, `HARNESS: checkW3 did not reach writer-standard.js's two \`rev-parse\` calls through the recorder:\n${w3Calls.join("\n")}`);
      assert.ok(w3Calls.includes("git ls-files"), `HARNESS: checkW3 did not reach writer-standard.js's \`git ls-files\` through the recorder:\n${w3Calls.join("\n")}`);
    } finally {
      process.env.PATH = savedPath;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
