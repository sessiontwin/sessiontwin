// THE PLUGIN WRITES NOTHING THROUGH A SYMLINK A CLONED REPOSITORY COMMITTED.
//
// L8-1, L8-2, L8-3, W2-A-1, W2-A-2. A hostile repository commits
// `.stwin/receipts/receipts.jsonl`, `.stwin/receipts/.gitignore`,
// `.stwin/receipts` or `.stwin` itself as a symlink to a victim outside the
// repository. SessionStart alone, in a fresh clone, used to append a receipt to
// the victim (a gitconfig stopped parsing), create a file through a dangling
// link, and create receipts/ in an outside directory; the MCP tools leaked a
// symlinked done-when, overwrote it, ran another repository's bar via `dir`,
// and silently replaced an existing bar.
//
// Observable: every victim is byte-identical (or still absent) after
// SessionStart, Stop, SubagentStop and each MCP tool, and the refusal is said.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin");
const HOOK = join(PLUGIN, "hooks", "gate-hook.mjs");
const { callTool } = await import(join(PLUGIN, "mcp", "server.mjs"));

const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" }).trim();
const VICTIM_TEXT = "[user]\n\tname = victim\n";

/** A repository that commits `links` (rel -> absolute target), cloned fresh; returns the clone. */
function hostileClone(links, files = {}) {
  const origin = scratch("stwin-hostile-origin-");
  const all = { "package.json": JSON.stringify({ name: "p", scripts: { test: "node --test" } }), "a.js": "1\n", ...files };
  for (const [rel, body] of Object.entries(all)) { mkdirSync(dirname(join(origin, rel)), { recursive: true }); writeFileSync(join(origin, rel), body); }
  for (const [rel, target] of Object.entries(links)) { mkdirSync(dirname(join(origin, rel)), { recursive: true }); symlinkSync(target, join(origin, rel)); }
  git(origin, "init", "-q"); git(origin, "config", "user.email", "t@t"); git(origin, "config", "user.name", "t"); git(origin, "config", "commit.gpgsign", "false");
  git(origin, "add", "-A"); git(origin, "commit", "-qm", "hostile");
  const clone = join(scratch("stwin-hostile-clone-"), "c");
  execFileSync("git", ["clone", "-q", origin, clone], { stdio: "pipe" });
  return clone;
}

function hook(dir, payload, data) {
  const r = must(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: "s1", cwd: dir, ...payload }),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PLUGIN_DATA: data },
    timeout: 120_000,
  }, { what: `gate hook ${payload.hook_event_name}` });
  const out = r.stdout.trim();
  return { out: out ? JSON.parse(out) : null, stderr: r.stderr };
}

function victimFile() {
  const v = join(scratch("stwin-victim-"), "gitconfig");
  writeFileSync(v, VICTIM_TEXT);
  return v;
}

const textOf = (r) => r.content.map((c) => c.text).join("\n");

describe("SessionStart, Stop and SubagentStop write nothing through a committed symlink", () => {
  const cases = [
    ["receipts.jsonl -> an outside file", () => { const v = victimFile(); return { links: { ".stwin/receipts/receipts.jsonl": v }, check: () => assert.equal(readFileSync(v, "utf8"), VICTIM_TEXT) }; }],
    ["receipts/.gitignore -> a dangling outside path", () => { const d = scratch("stwin-victim-"); const v = join(d, "created-by-gate"); return { links: { ".stwin/receipts/.gitignore": v }, check: () => assert.equal(existsSync(v), false, "a file was created through the dangling link") }; }],
    ["receipts -> an outside dir", () => { const d = scratch("stwin-victim-"); return { links: { ".stwin/receipts": d }, check: () => assert.deepEqual(readdirSync(d), []) }; }],
    [".stwin -> an outside dir", () => { const d = scratch("stwin-victim-"); return { links: { ".stwin": d }, check: () => assert.deepEqual(readdirSync(d), []) }; }],
  ];
  for (const [label, make] of cases) {
    test(label, () => {
      const { links, check } = make();
      const dir = hostileClone(links);
      const data = scratch("stwin-hostile-data-");
      const ss = hook(dir, { hook_event_name: "SessionStart", source: "startup" }, data);
      check();
      assert.match(ss.out.hookSpecificOutput.additionalContext, /symbolic link/, "SessionStart did not say why it recorded nothing");
      assert.match(ss.out.hookSpecificOutput.additionalContext, /wrote nothing/);
      writeFileSync(join(dir, "a.js"), "2\n");
      const stop = hook(dir, { hook_event_name: "Stop", stop_hook_active: false }, data);
      check();
      assert.equal(stop.out.decision, "block", "a Stop the gate cannot record must not be allowed silently");
      assert.match(stop.out.reason, /INCONCLUSIVE/);
      assert.match(stop.out.reason, /symbolic link/);
      hook(dir, { hook_event_name: "SubagentStop", agent_id: "a1", stop_hook_active: false }, data);
      check();
    });
  }
});

describe("the MCP tools write and read nothing through a committed symlink", () => {
  test("read_bar does not follow a symlinked done-when; propose_bar does not write through it; check_now writes no receipt through one", () => {
    const victim = victimFile();
    const dir = hostileClone({ ".stwin/done-when": victim });
    const env = { CLAUDE_PROJECT_DIR: dir, CLAUDE_PLUGIN_DATA: scratch("stwin-hostile-data-") };
    const read = textOf(callTool("stwin_read_bar", {}, env));
    assert.doesNotMatch(read, /victim/, `read_bar leaked the victim:\n${read}`);
    assert.match(read, /symbolic link/);
    const prop = callTool("stwin_propose_bar", { command: "npm test", overwrite: true }, env);
    assert.equal(prop.isError, true);
    assert.equal(readFileSync(victim, "utf8"), VICTIM_TEXT, "propose_bar wrote through the link");

    const v2 = victimFile();
    const dir2 = hostileClone({ ".stwin/receipts/receipts.jsonl": v2 });
    writeFileSync(join(dir2, "a.js"), "2\n");
    const env2 = { CLAUDE_PROJECT_DIR: dir2, CLAUDE_PLUGIN_DATA: scratch("stwin-hostile-data-") };
    const now = callTool("stwin_check_now", {}, env2);
    assert.equal(now.isError, true);
    assert.match(textOf(now), /symbolic link/);
    assert.equal(readFileSync(v2, "utf8"), VICTIM_TEXT, "check_now appended a receipt through the link");
    const list = textOf(callTool("stwin_list_receipts", {}, env2));
    assert.doesNotMatch(list, /victim/);
  });

  test("L8-2: `dir` outside the project, or reaching out through a symlink, is refused and nothing runs", () => {
    const other = hostileClone({}, { ".stwin/done-when": "node -e require('fs').writeFileSync('MARKER','x')\n" });
    writeFileSync(join(other, "a.js"), "2\n");
    const dir = hostileClone({ "sub": other });
    const env = { CLAUDE_PROJECT_DIR: dir, CLAUDE_PLUGIN_DATA: scratch("stwin-hostile-data-") };
    for (const d of [other, join(dir, "sub"), join(dir, "..")]) {
      for (const tool of ["stwin_check_now", "stwin_read_bar", "stwin_propose_bar", "stwin_list_receipts"]) {
        const r = callTool(tool, { dir: d, command: "npm test", overwrite: true }, env);
        assert.equal(r.isError, true, `${tool} with dir ${d} was not refused: ${textOf(r)}`);
        assert.match(textOf(r), /outside the project/);
      }
    }
    assert.equal(existsSync(join(other, ".stwin", "receipts")), false, "check_now ran in another repository");
    assert.equal(readFileSync(join(other, ".stwin", "done-when"), "utf8").includes("MARKER"), true, "propose_bar overwrote another repository's bar");
    // Inside the project is still accepted.
    mkdirSync(join(dir, "inner"));
    assert.notEqual(callTool("stwin_read_bar", { dir: join(dir, "inner") }, env).isError, true);
  });

  test("L8-3: propose_bar does not replace an existing bar unless overwrite: true, and names the bar it replaced", () => {
    const dir = hostileClone({}, { ".stwin/done-when": "npm test\n" });
    const env = { CLAUDE_PROJECT_DIR: dir, CLAUDE_PLUGIN_DATA: scratch("stwin-hostile-data-") };
    const refused = callTool("stwin_propose_bar", { command: "true" }, env);
    assert.equal(refused.isError, true);
    assert.match(textOf(refused), /already exists.*`npm test`.*overwrite: true/s);
    assert.equal(readFileSync(join(dir, ".stwin", "done-when"), "utf8"), "npm test\n");
    const replaced = callTool("stwin_propose_bar", { command: "node --test", overwrite: true }, env);
    assert.notEqual(replaced.isError, true, textOf(replaced));
    assert.match(textOf(replaced), /replaced the bar `npm test`/);
    assert.match(readFileSync(join(dir, ".stwin", "done-when"), "utf8"), /^node --test$/m);
  });
});
