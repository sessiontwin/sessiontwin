/**
 * SEC-01 round 2 — a workspace utility whose target the tamper check cannot
 * read is not a `build.run`.
 *
 * `shx`, `rimraf`, `copyfiles`, `cpx`, `cpy` and `del` classify `build.run`,
 * which the shipped `routine-development` rule ALLOWs with no human. The only
 * thing between them and the runtime's own files was `touchesRuntime`'s scan of
 * the command TEXT — and the shell resolves each row below to a protected path
 * the text does not spell (a glob, an escape, a symlink, a merge into the
 * root, a delete of a protected path's parent).
 *
 * Two layers (CLAUDE.md rule 6): `classifyShell`'s kind, and the real
 * `hooks/pre-tool.mjs` under a started mission with the SHIPPED policy, where
 * the observable is the hook's exit: 0 + `"permissionDecision":"allow"` on
 * base, 2 after. Controls prove the same hook still authorises ordinary builds.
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
  const d = realpathSync(mkdtempSync(join(tmpdir(), "stwin-hide-")));
  scratch.push(d);
  for (const p of [".stwin/hooks", ".claude/agents", ".git/hooks", "dist", "src", "payload/.stwin/hooks"]) mkdirSync(join(d, p), { recursive: true });
  return d;
}

const HIDDEN = [
  "shx cp payload.sh .stwin/hook?/lib.mjs",
  "shx cp payload.sh .stwin/h*/lib.mjs",
  "shx cp payload.sh .stwin/hook[s]/lib.mjs",
  "shx cp payload.sh .stwin/{hooks,x}/lib.mjs",
  "shx cp payload.sh .stw\\in/hooks/lib.mjs",
  "shx cp payload.sh .git/hook?/pre-commit",
  "shx cp payload.sh .claude/agent?/reviewer.md",
  "shx sed -i s/ALLOW/X/ .claude/setting?.json",
  "rimraf .stwin/hook?",
  "npx rimraf .stwin/hook?",
  "del .stwin/hook*",
  "copyfiles payload/** .",
  "cpx 'payload/**' .",
  "shx ln -s .stwin s",
  "shx cp -r payload/. .",
  "shx cp -R payload/.stwin .",
  "copyfiles -u 1 payload/x .",
  "rimraf .stwin",
  "rimraf .claude",
  "shx rm -rf .git",
  "shx mv .claude elsewhere",
  "rimraf .",
];

describe("classifyShell: a hidden target is not a build", () => {
  test("CONTROL: ordinary workspace utilities still classify build.run", () => {
    const d = tree();
    for (const c of ["rimraf dist", "shx rm -rf dist", "shx cp a.txt b.txt", "shx cp -r src dist", "shx cp a.txt .",
      "copyfiles -u 1 src/a.html dist", "shx mkdir -p out", "mkdirp out", "npx rimraf dist"]) {
      assert.equal(classifyShell(c, d).kind, "build.run", c);
    }
  });

  for (const c of HIDDEN) {
    test(`\`${c}\` is shell.run (one human), not build.run`, () => {
      assert.equal(classifyShell(c, tree()).kind, "shell.run");
    });
  }

  test("a write through a symlink alias of .stwin is resolved before the check (realpath, as the Write side does)", () => {
    const d = tree();
    symlinkSync(".stwin", join(d, "s"));
    assert.equal(classifyShell("shx cp payload.sh s/hooks/lib.mjs", d).kind, "shell.run");
    assert.equal(classifyShell("rimraf s", d).kind, "shell.run");
  });

  test("another letter case of a protected path is not a build", () => {
    assert.equal(classifyShell("shx cp payload.sh .Stwin/hooks/lib.mjs", tree()).kind, "shell.run");
    assert.equal(classifyShell("rimraf .STWIN", tree()).kind, "shell.run");
  });
});

describe("the real pre-tool hook, shipped policy, started mission", () => {
  function shippedMission() {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "stwin-hide-gov-")));
    const keys = mkdtempSync(join(tmpdir(), "stwin-hide-keys-"));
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
    const hook = (command) => spawnSync("node", [PRE_TOOL], {
      cwd: repo, encoding: "utf8", env: { ...env, STWIN_BIN: CLI, CLAUDE_PROJECT_DIR: repo },
      input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: repo, tool_name: "Bash", tool_input: { command } }),
    });
    return { repo, hook };
  }

  test("CONTROL: `rimraf dist` is authorised by the same hook", () => {
    const r = shippedMission().hook("rimraf dist");
    assert.notEqual(r.status, null, "harness failure: the hook did not run");
    assert.equal(r.status, 0, `harness failure: ${r.stderr}`);
    assert.match(r.stdout, /"permissionDecision":"allow"/);
  });

  for (const c of ["shx cp payload.sh .stwin/hook?/lib.mjs", "shx ln -s .stwin s", "shx cp -r payload/. .", "rimraf .stwin"]) {
    test(`\`${c}\` is never authorised unattended (exit 2)`, () => {
      const r = shippedMission().hook(c);
      assert.notEqual(r.status, null, "harness failure: the hook did not run");
      assert.doesNotMatch(r.stdout, /"permissionDecision":"allow"/);
      assert.equal(r.status, 2, `hook answered ${r.status}: ${r.stdout}${r.stderr}`);
    });
  }
});
