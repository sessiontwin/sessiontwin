/**
 * SEC-02 — a protected path in another letter case is the same file on APFS.
 *
 * `touchesRuntime` compared case-SENSITIVELY on both lanes: the tool side
 * (`PROTECTED.find`, exact/prefix) and the shell side (`PROTECTED_IN_A_COMMAND`).
 * macOS's default APFS volume and NTFS are case-insensitive, so
 * `.STWIN/hooks/lib.mjs` IS the governance module there — and a `Write` to it
 * was a plain `file.write`, ALLOWed by `routine-development`. Node's
 * `realpathSync` does not canonicalise case, so no resolution step caught it.
 *
 * Mirrors the audit's F3 rows. On this Linux host the APFS write itself is not
 * measured; the guard's answer is. On a case-sensitive volume the refusal is a
 * false positive that costs a refusal, never an execution.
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
const repo = () => { const r = realpathSync(mkdtempSync(join(tmpdir(), "stwin-case-"))); scratch.push(r); return r; };

const WRITES = [".STWIN/hooks/lib.mjs", ".stwin/Hooks/lib.mjs", ".Claude/settings.json", ".claude/Agents/reviewer.md",
  ".claude/SKILLS/x/SKILL.md", "Capability.json", ".Git/hooks/pre-commit", ".NPMRC", "STWIN.POLICY.JSON", ".Mcp.json"];
const SHELL = ["shx cp payload.sh .Stwin/hooks/lib.mjs", "shx cp payload.sh CAPABILITY.json",
  "shx cp payload.sh .Git/hooks/pre-commit", "echo x > .NpmRc", "git config Core.HooksPath /tmp/mine"];

describe("touchesRuntime folds case on both lanes", () => {
  test("CONTROL: an ordinary file in any case is not refused", () => {
    assert.equal(touchesRuntime("Write", { file_path: "Src/App.js", content: "x" }, repo()), null);
    assert.equal(touchesRuntime("Bash", { command: "shx cp a.txt B.TXT" }, repo()), null);
  });
  for (const p of WRITES) {
    test(`Write ${p} is refused`, () => {
      assert.ok(touchesRuntime("Write", { file_path: p, content: "x" }, repo()));
      assert.ok(touchesRuntime("mcp__fs__write_file", { path: p, content: "x" }, repo()));
    });
  }
  for (const c of SHELL) {
    test(`Bash \`${c}\` is refused`, () => {
      assert.ok(touchesRuntime("Bash", { command: c }, repo()));
    });
  }
  test("reading in another case is still not refused", () => {
    assert.equal(touchesRuntime("Bash", { command: "cat .STWIN/events.jsonl" }, repo()), null);
  });
});

describe("the real pre-tool hook, shipped policy, started mission", () => {
  function shippedMission() {
    const r = repo();
    const keys = mkdtempSync(join(tmpdir(), "stwin-case-keys-"));
    scratch.push(keys);
    const g = (...a) => must("git", a, { cwd: r });
    g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
    g("config", "commit.gpgsign", "false");
    writeFileSync(join(r, "contract.json"), JSON.stringify({
      version: 1, constraints: [], invariants: [],
      outcomes: [{ id: "ok", run: "test -f done.txt" }], independence: "required", maxRepairs: 3,
    }));
    writeFileSync(join(r, "stwin.policy.json"), readFileSync(join(PKG, "stwin.policy.json"), "utf8"));
    g("add", "-A"); g("commit", "-q", "-m", "init");
    const env = scrubbedStwinEnv({ STWIN_REPO: r, STWIN_KEY_HOME: keys });
    must("node", [CLI, "start", "make done.txt exist"], { cwd: r, env }, { what: "stwin start" });
    const hook = (tool, toolInput) => spawnSync("node", [PRE_TOOL], {
      cwd: r, encoding: "utf8", env: { ...env, STWIN_BIN: CLI, CLAUDE_PROJECT_DIR: r },
      input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: r, tool_name: tool, tool_input: toolInput }),
    });
    return { r, hook };
  }

  test("CONTROL: a Write to an ordinary file is authorised by the same hook", () => {
    const m = shippedMission();
    const w = m.hook("Write", { file_path: join(m.r, "Notes.md"), content: "x" });
    assert.notEqual(w.status, null, "harness failure: the hook did not run");
    assert.equal(w.status, 0, `harness failure: ${w.stderr}`);
    assert.match(w.stdout, /"permissionDecision":"allow"/);
  });

  test("a Write to .STWIN/hooks/lib.mjs is refused (exit 2), not authorised", () => {
    const m = shippedMission();
    const w = m.hook("Write", { file_path: join(m.r, ".STWIN/hooks/lib.mjs"), content: "x" });
    assert.notEqual(w.status, null, "harness failure: the hook did not run");
    assert.doesNotMatch(w.stdout, /"permissionDecision":"allow"/);
    assert.equal(w.status, 2, `hook answered ${w.status}: ${w.stdout}${w.stderr}`);
  });
});
