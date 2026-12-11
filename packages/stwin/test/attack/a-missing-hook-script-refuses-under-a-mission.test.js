/**
 * SEC-19 — the installed PreToolUse command fails CLOSED when the hook cannot run.
 *
 * Claude Code blocks a tool call only on hook exit 2; any other non-zero exit is
 * a non-blocking error and the call proceeds. The installed command was
 * `"node" "$CLAUDE_PROJECT_DIR/.stwin/hooks/pre-tool.mjs"`, so if the script
 * vanished mid-mission node exited 1 and every later tool call ran ungoverned.
 * `governed()` checks the files exist at launch; nothing checked them after.
 *
 * Driven through the command line exactly as `stwin hooks install` writes it,
 * run by `/bin/sh` the way the vendor runs a hook command. The observable is
 * that command's exit status: 1 on base, 2 after.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, unlinkSync, renameSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { must } from "../helpers/spawn.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "..", "bin", "stwin.js");

const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

function installed({ mission, prefix = "stwin-failclosed-" } = {}) {
  // A space in the path, because the night run was once broken by exactly that.
  const parent = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(parent);
  const d = join(parent, "a repo");
  mkdirSync(d);
  const g = (...a) => must("git", a, { cwd: d });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  writeFileSync(join(d, "f.txt"), "x"); g("add", "-A"); g("commit", "-q", "-m", "i");
  const env = scrubbedStwinEnv({ STWIN_REPO: d });
  must("node", [CLI, "hooks", "install", "--claude"], { cwd: d, env }, { what: "stwin hooks install" });
  if (mission) writeFileSync(join(d, ".stwin", "events.jsonl"), JSON.stringify({ seq: 1, type: "MissionStarted" }) + "\n");
  const settings = JSON.parse(readFileSync(join(d, ".claude", "settings.json"), "utf8"));
  const pre = settings.hooks.PreToolUse.flatMap((g2) => g2.hooks.map((h) => h.command))
    .filter((c) => c.includes(".stwin/hooks/pre-tool.mjs"));
  const run = () => spawnSync("/bin/sh", ["-c", pre[0]], {
    cwd: d, encoding: "utf8",
    env: { ...env, CLAUDE_PROJECT_DIR: d },
    input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: d, tool_name: "Read", tool_input: { file_path: join(d, "f.txt") } }),
  });
  return { d, pre, settings, run };
}

describe("a missing hook script refuses under a mission", () => {
  test("exactly one stwin PreToolUse entry is installed", () => {
    assert.equal(installed().pre.length, 1);
  });

  test("CONTROL: with the script present the command runs it and lets an inert Read through (exit 0)", () => {
    const m = installed({ mission: true });
    const r = m.run();
    assert.notEqual(r.status, null, "harness failure: sh did not exit");
    assert.equal(r.status, 0, `harness failure: ${r.stderr}`);
  });

  test("script deleted mid-mission: the installed command exits 2 (block), not 1 (proceed)", () => {
    const m = installed({ mission: true });
    unlinkSync(join(m.d, ".stwin", "hooks", "pre-tool.mjs"));
    const r = m.run();
    assert.notEqual(r.status, null, "harness failure: sh did not exit");
    assert.match(r.stderr, /Cannot find module|MODULE_NOT_FOUND/, "harness: node really failed to load the hook");
    assert.equal(r.status, 2, `exit ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /under a mission/);
  });

  test("the module the hook imports missing mid-mission: exit 2", () => {
    const m = installed({ mission: true });
    renameSync(join(m.d, ".stwin", "hooks", "lib.mjs"), join(m.d, ".stwin", "hooks", "lib.mjs.gone"));
    const r = m.run();
    assert.equal(r.status, 2, `exit ${r.status}: ${r.stderr}`);
  });

  test("no mission: a missing script is still a non-blocking error, so a hooked repo is not locked out", () => {
    const m = installed({ mission: false });
    unlinkSync(join(m.d, ".stwin", "hooks", "pre-tool.mjs"));
    const r = m.run();
    assert.notEqual(r.status, null);
    assert.notEqual(r.status, 2);
    assert.notEqual(r.status, 0, "the failure is still reported, just not as a block");
  });

  test("re-installing over an old fail-open entry replaces it rather than adding a second governor", () => {
    const m = installed();
    // The exact line every install before SEC-19 wrote.
    const legacy = `"node" "$CLAUDE_PROJECT_DIR/.stwin/hooks/pre-tool.mjs"`;
    m.settings.hooks.PreToolUse = [{ matcher: ".*", hooks: [{ type: "command", command: legacy, timeout: 30 }] }];
    writeFileSync(join(m.d, ".claude", "settings.json"), JSON.stringify(m.settings));
    must("node", [CLI, "hooks", "install", "--claude"], { cwd: m.d, env: scrubbedStwinEnv({ STWIN_REPO: m.d }) }, { what: "re-install" });
    const after2 = JSON.parse(readFileSync(join(m.d, ".claude", "settings.json"), "utf8"));
    const cmds = after2.hooks.PreToolUse.flatMap((g2) => g2.hooks.map((h) => h.command));
    assert.equal(cmds.filter((c) => c.includes(".stwin/hooks/pre-tool.mjs")).length, 1, JSON.stringify(cmds));
    assert.ok(!cmds.includes(legacy), "the fail-open line survived the re-install");
  });
});
