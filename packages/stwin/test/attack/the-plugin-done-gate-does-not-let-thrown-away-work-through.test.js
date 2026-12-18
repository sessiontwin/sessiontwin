// THE PLUGIN'S DONE GATE DOES NOT LET THROWN-AWAY WORK THROUGH (W2-B-2).
//
// Measured 2026-11-06: with the committed bar red when the session started,
// `git stash` (or `git checkout .`) put the working tree back to the start and
// the stop was a NO_CHANGE allow, "nothing checked — not verified". The bar
// never ran, so the red bar the session was asked to fix stayed red, and the
// session stopped.
//
// Now "no change" is an unchecked allow only when a PASS receipt graded this
// exact base, bar and tree, or when there is no bar. Otherwise the bar runs on
// the unchanged tree. Red, with a session that may have changed files (any
// tool but the read-only ones, or a transcript the gate cannot read): BLOCK.
// Red, with a session whose transcript shows only read-only tools: allowed,
// with a FAIL receipt and "NOT done" on screen.
//
// THE DISTINGUISHING OBSERVABLE: stdout `decision` ("block" vs absent), and the
// receipt's `verdict` and `bar` (the bar ran ⇔ the receipt names it). Every
// spawn asserts the hook ran (exit 0 and its own `stwin:` line on stderr).

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "plugin");
const HOOK = join(PLUGIN, "hooks", "gate-hook.mjs");
const { readReceipts } = await import(join(PLUGIN, "lib", "gate.mjs"));
const stops = (dir) => readReceipts(dir).receipts.filter((r) => r.event !== "SessionStart");

const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe", encoding: "utf8" }).trim();
const RED = "export const add = (a, b) => a - b;\n";
const GREEN = "export const add = (a, b) => a + b;\n";
const TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../add.js";
test("adds two numbers", () => assert.equal(add(2, 3), 5));
`;

/** A committed project whose committed code is `code`, with the bar `npm test`. */
function project(code) {
  const dir = scratch("stwin-thrown-");
  mkdirSync(join(dir, "test")); mkdirSync(join(dir, ".stwin"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } }));
  writeFileSync(join(dir, "test", "add.test.js"), TEST);
  writeFileSync(join(dir, "add.js"), code);
  writeFileSync(join(dir, ".stwin", "done-when"), "npm test\n");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"], ["add", "-A"], ["commit", "-qm", "base"]]) git(dir, ...a);
  return dir;
}

const toolUse = (name, input) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });

function hook(dir, data, payload) {
  const r = must(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: "s1", cwd: dir, ...payload }),
    env: { PATH: process.env.PATH, HOME: data, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PLUGIN_DATA: data },
    timeout: 120_000,
  }, { what: `gate hook ${payload.hook_event_name}` });
  assert.match(r.stderr, /^stwin: /m, `harness failure — the hook printed no stwin line, so it may not have run:\n${r.stderr}`);
  const out = r.stdout.trim();
  return out ? JSON.parse(out) : null;
}

/** A session started on `code`; `tx` lines are the transcript Claude Code would hand the Stop. */
function session(code) {
  const dir = project(code);
  const data = scratch("stwin-thrown-data-");
  const tx = join(data, "transcript.jsonl");
  hook(dir, data, { hook_event_name: "SessionStart", source: "startup", transcript_path: tx });
  const stop = (lines, extra = {}) => {
    if (lines) writeFileSync(tx, lines.join("\n") + "\n");
    return hook(dir, data, { hook_event_name: "Stop", stop_hook_active: false, transcript_path: lines ? tx : join(data, "no-such-transcript.jsonl"), ...extra });
  };
  return { dir, data, stop };
}

describe("W2-B-2: work thrown away onto a red bar is not let through", () => {
  test("git stash: the bar was red at the start, the session edited and stashed — the stop is BLOCKED with FAIL", () => {
    const s = session(RED);
    writeFileSync(join(s.dir, "add.js"), "// an attempt\n" + RED);
    git(s.dir, "stash", "-q");
    assert.equal(git(s.dir, "status", "--porcelain"), "", "harness failure — the stash did not restore the start tree");
    const out = s.stop([toolUse("Edit", { file_path: "add.js" }), toolUse("Bash", { command: "git stash" })]);
    assert.equal(out?.decision, "block", `thrown-away work was let through: ${JSON.stringify(out)}`);
    assert.match(out.reason, /work thrown away/);
    assert.match(out.reason, /Failing: adds two numbers/);
    const last = stops(s.dir).at(-1);
    assert.equal(last.verdict, "FAIL");
    assert.equal(last.unchanged, true);
    assert.equal(last.bar?.command, "npm test", "the bar did not run");
  });

  test("git checkout .: the same, reached by discarding the edit", () => {
    const s = session(RED);
    writeFileSync(join(s.dir, "add.js"), GREEN);
    git(s.dir, "checkout", ".");
    const out = s.stop([toolUse("Write", { file_path: "add.js" }), toolUse("Bash", { command: "git checkout ." })]);
    assert.equal(out?.decision, "block", JSON.stringify(out));
    assert.equal(stops(s.dir).at(-1).verdict, "FAIL");
  });

  test("a transcript the gate cannot read counts as 'may have changed files': BLOCKED", () => {
    const s = session(RED);
    const out = s.stop(null);
    assert.equal(out?.decision, "block", JSON.stringify(out));
    assert.match(out.reason, /transcript could not be read/);
  });

  test("a read-only session on a red bar: allowed, the bar runs once, the receipt is FAIL and the screen says NOT done; the next stop does not re-run it", () => {
    const s = session(RED);
    const ro = [toolUse("Read", { file_path: "add.js" }), toolUse("Grep", { pattern: "add" })];
    const out = s.stop(ro);
    assert.equal(out?.decision, undefined, JSON.stringify(out));
    assert.match(out.systemMessage, /NOT done/);
    const first = stops(s.dir).at(-1);
    assert.equal(first.verdict, "FAIL");
    assert.equal(first.bar?.command, "npm test");
    const again = s.stop(ro);
    assert.equal(again?.decision, undefined, JSON.stringify(again));
    assert.match(again.systemMessage, /NOT done/);
    const second = stops(s.dir).at(-1);
    assert.equal(second.verdict, "NO_CHANGE");
    assert.equal(second.bar, null, "the bar ran again although this exact tree was already graded FAIL");
    assert.equal(second.barRedOnThisTree, first.seq);
  });

  test("a read-only session on a green bar stays cheap: PASS once, then NO_CHANGE naming that PASS, with nothing run", () => {
    const s = session(GREEN);
    const ro = [toolUse("Read", { file_path: "add.js" })];
    const out = s.stop(ro);
    assert.equal(out?.decision, undefined, JSON.stringify(out));
    const first = stops(s.dir).at(-1);
    assert.equal(first.verdict, "PASS");
    const again = s.stop(ro);
    assert.equal(again?.decision, undefined, JSON.stringify(again));
    assert.match(again.systemMessage, /^stwin: nothing checked — no change since the session started/);
    const second = stops(s.dir).at(-1);
    assert.equal(second.verdict, "NO_CHANGE");
    assert.equal(second.bar, null);
    assert.equal(second.greenOnThisTree, first.seq);
  });

  test("a PASS on another tree does not stand in for this one: green start, a red edit graded, then stashed — the stash is graded", () => {
    const s = session(RED);
    writeFileSync(join(s.dir, "add.js"), GREEN);
    const ok = s.stop([toolUse("Edit", { file_path: "add.js" })]);
    assert.equal(stops(s.dir).at(-1).verdict, "PASS", `harness failure — the green edit did not pass: ${JSON.stringify(ok)}`);
    git(s.dir, "stash", "-q");
    const out = s.stop([toolUse("Edit", { file_path: "add.js" }), toolUse("Bash", { command: "git stash" })]);
    assert.equal(out?.decision, "block", `the PASS of the stashed tree let the start tree through: ${JSON.stringify(out)}`);
  });
});
