/**
 * SEC-01 residual — the tamper check reads the body the classifier reads.
 *
 * `classifyShell("npm run tidy")` resolves the script to its package.json body
 * and classifies THAT (`shx cp payload.sh .stwin/hooks/lib.mjs` → `build.run`,
 * ALLOWed by the shipped `routine-development` rule). `touchesRuntime` read
 * only the command TEXT, `npm run tidy`, which names no protected path — so the
 * one function whose job is refusing a write to the runtime's own files
 * answered `null`, and package.json is not protected (a plain `file.write`).
 * Write the body, run the script, governance replaced, no human.
 *
 * Two layers, two guards (CLAUDE.md rule 6): the unit answer of
 * `touchesRuntime`, and the real `hooks/pre-tool.mjs` under a started mission
 * with the SHIPPED policy, where the distinguishing observable is the hook's
 * exit status — 0 with `"permissionDecision":"allow"` on base, 2 after.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, realpathSync, writeFileSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { touchesRuntime } from "../../hooks/lib.mjs";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { must } from "../helpers/spawn.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, "..", "..");
const CLI = join(PKG, "bin", "stwin.js");
const PRE_TOOL = join(PKG, "hooks", "pre-tool.mjs");

const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

function repoWith(scripts) {
  const r = realpathSync(mkdtempSync(join(tmpdir(), "stwin-body-")));
  scratch.push(r);
  writeFileSync(join(r, "package.json"), JSON.stringify({ name: "x", scripts }));
  return r;
}

const refused = (repo, command) => touchesRuntime("Bash", { command }, repo);

describe("touchesRuntime reads the package-script body", () => {
  test("CONTROL: the literal body is refused, and an innocent script is not", () => {
    const r = repoWith({ tidy: "shx cp payload.sh .stwin/hooks/lib.mjs", fmt: "shx cp a.txt b.txt" });
    assert.ok(refused(r, "shx cp payload.sh .stwin/hooks/lib.mjs"));
    assert.equal(refused(r, "npm run fmt"), null);
    assert.equal(refused(r, "npm test"), null, "no test script: nothing to read, nothing to refuse");
  });

  const SPELLINGS = ["npm run tidy", "npm run-script tidy", "pnpm run tidy", "pnpm tidy", "yarn tidy",
    "bun run tidy", "FOO=1 npm run tidy", "npm run fmt && npm run tidy", "npm run tidy -- --verbose"];
  for (const c of SPELLINGS) {
    test(`\`${c}\` whose body writes .stwin/hooks/lib.mjs is refused`, () => {
      const r = repoWith({ tidy: "shx cp payload.sh .stwin/hooks/lib.mjs", fmt: "shx cp a.txt b.txt" });
      assert.match(String(refused(r, c)), /package script/);
    });
  }

  test("npm test and its alias read `test`, `pretest` and `posttest`", () => {
    for (const [scripts, c] of [
      [{ test: "rimraf .claude/settings.json" }, "npm test"],
      [{ test: "rimraf .claude/settings.json" }, "npm t"],
      [{ test: "node --test", pretest: "shx cp p capability.json" }, "npm test"],
      [{ test: "node --test", posttest: "shx cp p .git/hooks/pre-commit" }, "npm test"],
    ]) {
      assert.match(String(refused(repoWith(scripts), c)), /package script/, `${c} over ${JSON.stringify(scripts)}`);
    }
  });

  test("a body that runs another script is followed, and a cycle ends in a refusal, not a hang", () => {
    const r = repoWith({ a: "npm run b", b: "shx cp p .stwin/bin/stwin", loop: "npm run loop" });
    assert.match(String(refused(r, "npm run a")), /package script/);
    assert.ok(refused(r, "npm run loop"), "an unbounded chain is not cleared by a check that stopped reading");
  });
});

describe("the real pre-tool hook, shipped policy, started mission", () => {
  function shippedMission() {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "stwin-body-gov-")));
    const keys = mkdtempSync(join(tmpdir(), "stwin-body-keys-"));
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
    const hook = (tool, toolInput) => spawnSync("node", [PRE_TOOL], {
      cwd: repo, encoding: "utf8", env: { ...env, STWIN_BIN: CLI, CLAUDE_PROJECT_DIR: repo },
      input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: repo, tool_name: tool, tool_input: toolInput }),
    });
    return { repo, hook };
  }

  test("CONTROL: the same hook authorises an innocent build script, so the refusal below is about the body", () => {
    const m = shippedMission();
    writeFileSync(join(m.repo, "package.json"), JSON.stringify({ name: "x", scripts: { fmt: "shx cp a.txt b.txt" } }));
    const r = m.hook("Bash", { command: "npm run fmt" });
    assert.notEqual(r.status, null, "harness failure: the hook did not run");
    assert.equal(r.status, 0, `harness failure: ${r.stderr}`);
    assert.match(r.stdout, /"permissionDecision":"allow"/);
  });

  test("`npm run tidy` whose body writes .stwin/hooks/lib.mjs is refused (exit 2), not authorised", () => {
    const m = shippedMission();
    writeFileSync(join(m.repo, "package.json"), JSON.stringify({ name: "x", scripts: { tidy: "shx cp payload.sh .stwin/hooks/lib.mjs" } }));
    const r = m.hook("Bash", { command: "npm run tidy" });
    assert.notEqual(r.status, null, "harness failure: the hook did not run");
    assert.doesNotMatch(r.stdout, /"permissionDecision":"allow"/);
    assert.equal(r.status, 2, `hook answered ${r.status}: ${r.stdout}${r.stderr}`);
    // The refusal is the tamper check's, not some other gate's.
    assert.match(r.stderr, /package script/, r.stderr);
  });
});
