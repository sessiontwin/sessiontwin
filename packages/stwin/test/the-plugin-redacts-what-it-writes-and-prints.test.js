// THE PLUGIN REDACTS WHAT IT WRITES AND PRINTS.
//
// W2-C-1: a bar's stderr with a fake ghp_ token, $HOME and the temp work dir
// went verbatim into receipt details and onto the screen. W2-C-3: nothing on
// the receipt said it is local and unsigned. Observable: with a bar that prints
// a fake token, $HOME, its cwd and the project path, neither the ledger, nor
// the hook's stdout, nor check_now's text holds any of them; the summary says
// "local, unsigned".

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin");
const HOOK = join(PLUGIN, "hooks", "gate-hook.mjs");
const gate = await import(join(PLUGIN, "lib", "gate.mjs"));
const { callTool } = await import(join(PLUGIN, "mcp", "server.mjs"));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" }).trim();

// Built from parts at run time, so the tree carries no provider-shaped literal
// for check:tree-secrets to (rightly) refuse.
const j = (...p) => p.join("");
const TOKENS = [j("gh", "p_", "FAKEtok3n000abcdefABCDEF"), j("github", "_pat_", "11FAKEFAKE0_abcdefghij"), j("sk", "-ant-", "FAKEFAKEFAKE0000"), j("sk", "_live_", "FAKEFAKE00000"), j("AK", "IA", "FAKEFAKEFAKE0000"), j("ey", "JhbGciOiJIUzI1NiJ9.", "ey", "JzdWIiOiIxIn0.FAKEsignature00")];

function repo() {
  const dir = scratch("stwin-redact-");
  const files = {
    "package.json": JSON.stringify({ name: "p", type: "module", scripts: { test: "node check.js" } }),
    "check.js": `if (!process.env.STWIN_FIXED_MARK && !(await import("node:fs")).existsSync("fixed.txt")) {
  process.stderr.write("Error: login failed with ${TOKENS.join(" ")} for " + (process.env.HOME || "") + " cwd " + process.cwd() + " project " + ${JSON.stringify("PROJECT_DIR")} + "\\n");
  process.exit(1);
}\n`,
    ".stwin/done-when": "npm test\n",
  };
  for (const [rel, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), body.replace("PROJECT_DIR", dir)); }
  git(dir, "init", "-q"); git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t"); git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "base");
  return dir;
}

function hook(dir, payload, data) {
  const r = must(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: "s1", cwd: dir, ...payload }),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PLUGIN_DATA: data },
    timeout: 200_000,
  }, { what: `gate hook ${payload.hook_event_name}` });
  assert.match(r.stderr, /^stwin: /m, `harness failure — the hook printed no stwin line:\n${r.stderr}`);
  return { out: r.stdout, err: r.stderr };
}

function assertClean(label, text, dir) {
  for (const t of TOKENS) assert.ok(!text.includes(t), `${label} holds the token ${t}:\n${text}`);
  for (const p of new Set([dir, realpathSync(dir), os.tmpdir(), realpathSync(os.tmpdir()), process.env.HOME].filter((p) => p && p !== "/"))) {
    assert.ok(!text.includes(p), `${label} holds the path ${p}:\n${text}`);
  }
}

describe("a bar that prints secrets and paths", () => {
  test("the ledger, the hook's stdout and stderr, and check_now's text hold none of them", () => {
    const dir = repo();
    const data = scratch("stwin-redact-data-");
    hook(dir, { hook_event_name: "SessionStart", source: "startup" }, data);
    writeFileSync(join(dir, "new.txt"), "x\n");
    const { out, err } = hook(dir, { hook_event_name: "Stop", stop_hook_active: false }, data);
    const parsed = JSON.parse(out);
    assert.equal(parsed.decision, "block", out);
    assert.match(parsed.reason, /login failed with/, `harness failure — the bar's output is not in the reason, so the test shows nothing:\n${out}`);
    const ledger = readFileSync(join(dir, ".stwin", "receipts", "receipts.jsonl"), "utf8");
    assertClean("the ledger", ledger, dir);
    assert.match(ledger, /\[REDACTED\]/);
    assert.match(parsed.reason, /local, unsigned/);
    assertClean("the hook's stdout", out, dir);
    assertClean("the hook's stderr", err, dir);
    assert.ok(gate.readReceipts(dir).intact, "redaction broke the chain");

    const now = callTool("stwin_check_now", {}, { ...process.env, CLAUDE_PROJECT_DIR: dir, CLAUDE_PLUGIN_DATA: data });
    const t = now.content[0].text;
    assert.match(t, /login failed with/, `harness failure — check_now did not show the bar's output:\n${t}`);
    assertClean("check_now", t, dir);
    const list = callTool("stwin_list_receipts", {}, { ...process.env, CLAUDE_PROJECT_DIR: dir, CLAUDE_PLUGIN_DATA: data }).content[0].text;
    assert.match(list, /local and unsigned/);
  });
});
