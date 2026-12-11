/**
 * SEC-01 round 3 — a compiler's or bundler's OUTPUT flag is an operand, and
 * gets the same treatment as a workspace utility's.
 *
 * `tsc --outDir .stwin/hook?`, `babel src -d .stwin`, `esbuild a.js --outdir=.`
 * all classified `build.run` (ALLOWed by the shipped `routine-development`),
 * and the tamper check scans the command TEXT: it cannot expand a glob, and an
 * output directory of `.` CONTAINS every protected path. An output target with
 * glob/escape characters, or that is / contains / aliases a protected path
 * (case-folded, realpath) is now `shell.run` — one human.
 *
 * Observable: `classifyShell(...).kind` — `build.run` on base, `shell.run`
 * after; and the real pre-tool hook's exit (0+allow on base, 2 after).
 * Controls: plain `tsc`, `tsc --outDir dist` and friends stay `build.run`.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, realpathSync, writeFileSync, readFileSync, mkdirSync, symlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { classifyShell } from "../../hooks/lib.mjs";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { must } from "../helpers/spawn.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, "..", "..");
const CLI = join(PKG, "bin", "stwin.js");
const PRE_TOOL = join(PKG, "hooks", "pre-tool.mjs");

const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

function tree() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "stwin-outflag-")));
  scratch.push(d);
  for (const p of [".stwin/hooks", ".git/hooks", ".claude/commands", "dist", "src", "sub"]) mkdirSync(join(d, p), { recursive: true });
  return d;
}

const ALLOWED = ["tsc", "tsc --outDir dist", "tsc --outDir=dist", "tsc -d", "tsc -p tsconfig.json", "tsc --noEmit",
  "babel src -d dist", "swc src -d dist", "rollup -c -d dist", "rollup -c -o dist/x.js", "webpack -o dist",
  "tsup --out-dir dist", "esbuild src/a.js --outfile=dist/a.js", "esbuild src/a.js --outdir=dist",
  "vite build", "vite build --outDir dist", "node-gyp rebuild", "tsc --outDir sub --rootDir ."];

const HIDDEN = [
  "tsc --outDir .stwin/hook?", "tsc --outDir .stwin/hooks", "tsc --outDir .st\\win/hooks", "tsc --outDir .stwin",
  "tsc --outDir .", "tsc --outDir .Stwin/hooks", "tsc --outDir=.stwin", "tsc --outFile .stwin/hooks/lib.mjs",
  "tsc --outDir .git/hook?", "tsc --outDir .claude/command?", "tsc --declarationDir .claude",
  "npx tsc --outDir .stwin/hook?",
  "rollup -c -d .stwin/hook?", "rollup -c -o .stwin/hooks/lib.mjs", "webpack -o .stwin/hook?",
  "webpack --output-path .stwin", "babel src -d .stwin/hook?", "babel src --out-dir .", "swc src -d .stwin/hook?",
  "esbuild src/a.js --outdir=.", "esbuild src/a.js --outfile=.stwin/hooks/lib.mjs", "tsup --out-dir .stwin/hook?",
  "tsup -d .", "node-gyp rebuild --directory=.stwin/hook?", "vite build --outDir .", "vite build --outDir .stwin",
  "tsc --outDir",
];

describe("classifyShell: an output target is an operand", () => {
  test("CONTROL: ordinary builds still classify build.run or test.run", () => {
    const d = tree();
    for (const c of ALLOWED) assert.notEqual(classifyShell(c, d).kind, "shell.run", c);
  });
  for (const c of HIDDEN) {
    test(`\`${c}\` is shell.run, not build.run`, () => {
      assert.equal(classifyShell(c, tree()).kind, "shell.run");
    });
  }
  test("an output directory that is a symlink to .stwin is resolved (realpath)", () => {
    const d = tree();
    symlinkSync(".stwin", join(d, "out"));
    assert.equal(classifyShell("tsc --outDir out", d).kind, "shell.run");
  });
});

describe("the real pre-tool hook, shipped policy, started mission", () => {
  function shippedMission() {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "stwin-outflag-gov-")));
    const keys = mkdtempSync(join(tmpdir(), "stwin-outflag-keys-"));
    scratch.push(repo, keys);
    const g = (...a) => must("git", a, { cwd: repo });
    g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
    g("config", "commit.gpgsign", "false");
    writeFileSync(join(repo, "contract.json"), JSON.stringify({
      version: 1, constraints: [], invariants: [],
      outcomes: [{ id: "ok", run: "test -f done.txt" }], independence: "required", maxRepairs: 3,
    }));
    writeFileSync(join(repo, "stwin.policy.json"), readFileSync(join(PKG, "stwin.policy.json"), "utf8"));
    g("add", "-A"); g("commit", "-q", "-m", "init");
    const env = scrubbedStwinEnv({ STWIN_REPO: repo, STWIN_KEY_HOME: keys });
    must("node", [CLI, "start", "make done.txt exist"], { cwd: repo, env }, { what: "stwin start" });
    return (command) => spawnSync("node", [PRE_TOOL], {
      cwd: repo, encoding: "utf8", env: { ...env, STWIN_BIN: CLI, CLAUDE_PROJECT_DIR: repo },
      input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: repo, tool_name: "Bash", tool_input: { command } }),
    });
  }
  test("CONTROL: `tsc --outDir dist` is authorised by the same hook", () => {
    const r = shippedMission()("tsc --outDir dist");
    assert.notEqual(r.status, null, "harness failure: the hook did not run");
    assert.equal(r.status, 0, `harness failure: ${r.stderr}`);
    assert.match(r.stdout, /"permissionDecision":"allow"/);
  });
  for (const c of ["tsc --outDir .stwin/hook?", "esbuild src/a.js --outdir=."]) {
    test(`\`${c}\` is never authorised unattended (exit 2)`, () => {
      const r = shippedMission()(c);
      assert.notEqual(r.status, null, "harness failure: the hook did not run");
      assert.doesNotMatch(r.stdout, /"permissionDecision":"allow"/);
      assert.equal(r.status, 2, `hook answered ${r.status}: ${r.stdout}${r.stderr}`);
    });
  }
});
