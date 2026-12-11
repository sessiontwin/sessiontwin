// THE PLUGIN RUNS WHEN IT IS STARTED THROUGH A SYMLINKED PATH.
//
// W2-J-1. The hook and the MCP server ran main() only when
// path.resolve(argv[1]) equalled fileURLToPath(import.meta.url). Node realpaths
// the module URL and not argv[1], so started through a symlinked directory
// (macOS /tmp and /var, a symlinked ~/.claude, a Windows junction) the hook
// printed nothing and exited 0, which Claude Code reads as "allow the stop",
// and the MCP server answered nothing.
//
// Observable: through the link, a failing change gets decision:block, and the
// server answers initialize.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" }).trim();

function linkedPlugin() {
  const link = join(scratch("stwin-linked-"), "plugin");
  symlinkSync(realpathSync(PLUGIN), link);
  assert.notEqual(link, realpathSync(link), "harness failure — the link is not a different path");
  return link;
}

test("the Stop hook started through a symlinked plugin dir still blocks a failing change", () => {
  const dir = scratch("stwin-linked-repo-");
  const files = {
    "package.json": JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } }),
    "add.js": "export const add = (a, b) => a + b;\n",
    "test/add.test.js": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../add.js";\ntest("adds", () => assert.equal(add(2, 3), 5));\n',
    ".stwin/done-when": "npm test\n",
  };
  for (const [rel, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), body); }
  git(dir, "init", "-q"); git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t"); git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "base");
  const hookPath = join(linkedPlugin(), "hooks", "gate-hook.mjs");
  const data = scratch("stwin-linked-data-");
  const run = (payload) => {
    const r = must(process.execPath, [hookPath], {
      input: JSON.stringify({ session_id: "s1", cwd: dir, ...payload }),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PLUGIN_DATA: data }, timeout: 120_000,
    }, { what: `linked gate hook ${payload.hook_event_name}` });
    return r.stdout.trim();
  };
  assert.notEqual(run({ hook_event_name: "SessionStart", source: "startup" }), "", "SessionStart through the link printed nothing");
  writeFileSync(join(dir, "add.js"), "export const add = (a, b) => a - b;\n");
  const out = run({ hook_event_name: "Stop", stop_hook_active: false });
  assert.notEqual(out, "", "the Stop hook through the link printed nothing: a silent allow");
  assert.equal(JSON.parse(out).decision, "block");
});

test("the MCP server started through a symlinked plugin dir answers initialize", () => {
  const server = join(linkedPlugin(), "mcp", "server.mjs");
  const r = must(process.execPath, [server], {
    input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } }) + "\n",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp" }, timeout: 60_000,
  }, { what: "linked MCP server" });
  const line = r.stdout.trim();
  assert.notEqual(line, "", "the MCP server through the link answered nothing");
  assert.equal(JSON.parse(line).result.serverInfo.name, "stwin");
});
