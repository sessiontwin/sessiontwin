// THE PLUGIN SAYS WHAT IT DID NOT CHECK, AND WHICH BAR IS IN FORCE.
//
// Three verifier findings on 2276f7a3 (non-blocking), each a place the plugin
// was quiet or misleading where it should have been plain:
//
//   1. A SubagentStop with no, or an unreadable, agent_transcript_path was
//      skipped on stderr only. Observable: stdout was EMPTY and no receipt was
//      written; now stdout carries a systemMessage and a NOT_CHECKED receipt
//      says "not verified".
//   2. stwin_read_bar led with the bar committed at HEAD. The bar in force is
//      the one in the session's BASE; a different bar committed at HEAD later
//      is not. Observable: the first line names the base's bar as in force.
//   3. The gate's own detection offered bars its verifier never accepts
//      (`python3 -m pytest -q -rf`, `cargo test --offline`, `make test`), so a
//      project relying on detection was INCONCLUSIVE at every stop. Observable:
//      every detected bar is on the verifier's allowlist (exam.js allowlisted()).

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin");
const HOOK = join(PLUGIN, "hooks", "gate-hook.mjs");
const gate = await import(join(PLUGIN, "lib", "gate.mjs"));
const { callTool } = await import(join(PLUGIN, "mcp", "server.mjs"));
const { allowlisted, unreadPart } = await import(join(PLUGIN, "vendor", "stwin", "src", "exam.js"));

const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe", encoding: "utf8" }).trim();

function repoWith(files) {
  const dir = scratch("stwin-said-");
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t"); git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "base");
  return dir;
}

const NODE_PROJECT = {
  "package.json": JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } }),
  "add.js": "export const add = (a, b) => a + b;\n",
  "test/add.test.js": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../add.js";\ntest("adds", () => assert.equal(add(2, 3), 5));\n',
  ".stwin/done-when": "npm test\n",
};

function hook(dir, payload, data) {
  const r = must(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: "s1", cwd: dir, ...payload }),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PLUGIN_DATA: data },
    timeout: 120_000,
  }, { what: `gate hook ${payload.hook_event_name}` });
  assert.match(r.stderr, /^stwin: /m, `harness failure — the hook printed no stwin line, so it may not have run:\n${r.stderr}`);
  const out = r.stdout.trim();
  return out ? JSON.parse(out) : null;
}

describe("a SubagentStop the gate cannot read is said, not skipped silently", () => {
  for (const [label, extra] of [["no agent_transcript_path", {}], ["an agent_transcript_path that does not exist", { agent_transcript_path: "/nonexistent/stwin/agent.jsonl" }]]) {
    test(`${label}: a systemMessage on stdout and a NOT_CHECKED receipt that says 'not verified'`, () => {
      const dir = repoWith(NODE_PROJECT);
      const data = scratch("stwin-said-data-");
      hook(dir, { hook_event_name: "SessionStart", source: "startup" }, data);
      writeFileSync(join(dir, "add.js"), "export const add = (a, b) => a - b;\n");
      const out = hook(dir, { hook_event_name: "SubagentStop", agent_id: "a1", stop_hook_active: false, ...extra }, data);
      assert.notEqual(out, null, "stdout was EMPTY: the skipped subagent was said on stderr only");
      assert.match(out.systemMessage || "", /not checked/i);
      assert.match(out.systemMessage || "", /not verified/i);
      const last = gate.readReceipts(dir).receipts.at(-1);
      assert.equal(last?.event, "SubagentStop", `no SubagentStop receipt: ${JSON.stringify(last)}`);
      assert.equal(last.verdict, "NOT_CHECKED");
      assert.match(last.reason, /^not verified/);
      assert.equal(last.scope, "agent:a1");
    });
  }
});

describe("stwin_read_bar leads with the bar in force for the session", () => {
  test("a different bar committed at HEAD after the session started is named second, as NOT in force", () => {
    const dir = repoWith(NODE_PROJECT);
    const data = scratch("stwin-said-data-");
    hook(dir, { hook_event_name: "SessionStart", source: "startup" }, data);
    writeFileSync(join(dir, ".stwin", "done-when"), "node --test\n");
    git(dir, "commit", "-qam", "model: another bar");
    const r = callTool("stwin_read_bar", { dir }, { CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: dir });
    const text = r.content.map((c) => c.text).join("\n");
    const first = text.split("\n")[0];
    assert.match(first, /in force/i, `the first line does not name the bar in force:\n${text}`);
    assert.match(first, /`npm test`/, `the first line is not the session base's bar:\n${text}`);
    assert.doesNotMatch(first, /node --test/);
    assert.match(text, /`node --test`[^\n]*NOT in force/);
  });

  test("with no session recorded, it says no bar is in force yet and shows the committed bar", () => {
    const dir = repoWith(NODE_PROJECT);
    const r = callTool("stwin_read_bar", { dir }, { CLAUDE_PLUGIN_DATA: scratch("stwin-said-data-"), CLAUDE_PROJECT_DIR: dir });
    const text = r.content.map((c) => c.text).join("\n");
    assert.match(text, /no session/i);
    assert.match(text, /Committed bar: `npm test`/);
  });
});

describe("every bar the gate detects is one its verifier accepts, and can grade PASS", () => {
  const cases = {
    "package.json scripts.test": { "package.json": JSON.stringify({ name: "p", scripts: { test: "node --test" } }) },
    "pytest.ini": { "pytest.ini": "[pytest]\n" },
    "pyproject.toml [tool.pytest.ini_options]": { "pyproject.toml": "[tool.pytest.ini_options]\n" },
    "go.mod": { "go.mod": "module x\n" },
    "Cargo.toml": { "Cargo.toml": "[package]\nname = \"x\"\n" },
    "a Makefile with a test target": { "Makefile": "test:\n\techo ok\n" },
  };
  for (const [label, files] of Object.entries(cases)) {
    test(label, () => {
      const dir = repoWith(files);
      const bar = gate.readBar(dir, git(dir, "rev-parse", "HEAD"));
      if (!bar.command) {
        // Detecting nothing is honest; the reason must say how to set a bar.
        assert.match(bar.why, /\.stwin\/done-when/, `no bar and no way forward: ${bar.why}`);
        return;
      }
      const baseScripts = files["package.json"] ? JSON.parse(files["package.json"]).scripts : null;
      const a = allowlisted({ run: bar.command }, { baseScripts });
      assert.equal(a.ok, true, `the gate detected \`${bar.command}\`, which its own verifier refuses: ${a.why}`);
      // GO1: an accepted bar nothing reads is INCONCLUSIVE at every stop.
      assert.equal(unreadPart(a), null, `the gate detected \`${bar.command}\`, which its own verifier can never grade PASS`);
    });
  }
});
