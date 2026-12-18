// THE PLUGIN'S DONE GATE REFUSES "DONE" UNTIL THE COMMITTED BAR PASSES.
//
// Decision 11 (2026-11-06): the product is a Claude Code plugin whose Stop /
// SubagentStop hook refuses "done" until the DECLARED check passes on a clean
// copy of the work. Every case here drives `plugin/hooks/gate-hook.mjs` the way
// Claude Code does — a JSON payload on stdin, the decision on stdout — in a
// throwaway repository with a red-then-green test.
//
// THE DISTINGUISHING OBSERVABLE. A block is stdout `{"decision":"block"}`; an
// allow is the absence of `decision`. Each spawn asserts the hook RAN (exit 0
// and its own `stwin:` line on stderr), so "the hook never started" cannot pass
// as "the hook allowed". The receipt ledger is read back for every verdict.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin");
const HOOK = join(PLUGIN, "hooks", "gate-hook.mjs");
const { readReceipts: readLedger } = await import(join(PLUGIN, "lib", "gate.mjs"));
// SessionStart anchors itself as receipt #1 of a session (B2); the receipts
// these cases read are the stops' — the ledger's chain status is the whole
// ledger's.
const readReceipts = (dir) => { const l = readLedger(dir); return { ...l, receipts: l.receipts.filter((r) => r.event !== "SessionStart") }; };

const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe", encoding: "utf8" }).trim();
const RED = "export const add = (a, b) => a - b;\n";
const GREEN = "export const add = (a, b) => a + b;\n";
const TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../add.js";
test("adds two numbers", () => assert.equal(add(2, 3), 5));
`;

/** A committed project: green code, a test, and a bar. */
function project({ bar = "npm test\n" } = {}) {
  const dir = scratch("stwin-gate-");
  mkdirSync(join(dir, "test"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } }));
  writeFileSync(join(dir, "test", "add.test.js"), TEST);
  writeFileSync(join(dir, "add.js"), GREEN);
  if (bar !== null) { mkdirSync(join(dir, ".stwin")); writeFileSync(join(dir, ".stwin", "done-when"), bar); }
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@t");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  return dir;
}

function hook(dir, payload, { data, env = {} } = {}) {
  const r = must(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: "s1", cwd: dir, ...payload }),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PLUGIN_DATA: data, ...env },
    timeout: 120_000,
  }, { what: `gate hook ${payload.hook_event_name}` });
  assert.match(r.stderr, /^stwin: /m, `harness failure — the hook printed no stwin line, so it may not have run:\n${r.stderr}`);
  const out = r.stdout.trim();
  return out ? JSON.parse(out) : null;
}

function session(opts) {
  const dir = project(opts);
  const data = scratch("stwin-gate-data-");
  hook(dir, { hook_event_name: "SessionStart", source: "startup" }, { data });
  const stop = (active = false, env = {}) => hook(dir, { hook_event_name: "Stop", stop_hook_active: active }, { data, env });
  return { dir, data, stop };
}

describe("the done gate, driven as Claude Code drives it", () => {
  test("SessionStart tells the model the committed bar", () => {
    const dir = project();
    const out = hook(dir, { hook_event_name: "SessionStart", source: "startup" }, { data: scratch("stwin-gate-data-") });
    assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
    assert.match(out.hookSpecificOutput.additionalContext, /`npm test` \(\.stwin\/done-when as committed in [0-9a-f]{12}\)/);
  });

  test("BLOCKS ON RED: a stop with a failing committed test is refused, naming the test", () => {
    const s = session();
    writeFileSync(join(s.dir, "add.js"), RED);
    const out = s.stop();
    assert.equal(out?.decision, "block", JSON.stringify(out));
    assert.match(out.reason, /block 1 of 3/);
    assert.match(out.reason, /Failing: adds two numbers/);
    const { receipts, intact } = readReceipts(s.dir);
    assert.equal(intact, true);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].verdict, "FAIL");
    assert.deepEqual(receipts[0].failing, ["adds two numbers"]);
    assert.match(receipts[0].verifiedBy.who, /hook process; not the model/);
  });

  test("ALLOWS ON GREEN, with a PASS receipt shown to the person", () => {
    const s = session();
    writeFileSync(join(s.dir, "add.js"), "export const add = (a, b) => b + a;\n");
    const out = s.stop();
    assert.equal(out?.decision, undefined, JSON.stringify(out));
    assert.match(out.systemMessage, /^stwin receipt #2: PASS$/m);
    const { receipts } = readReceipts(s.dir);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].verdict, "PASS");
    assert.equal(receipts[0].bar.command, "npm test");
  });

  test("a same-size edit made right after a commit is still a change (git's racy-index case)", () => {
    // Measured while building this gate: a snapshot taken through a COPY of the
    // user's index read a same-size edit, written in the second of the last
    // commit, as unchanged, and the stop was allowed with nothing checked.
    for (let i = 0; i < 3; i++) {
      const s = session();
      git(s.dir, "commit", "-q", "--allow-empty", "-m", "touch the index");
      writeFileSync(join(s.dir, "add.js"), RED);   // same byte length as GREEN
      assert.equal(s.stop()?.decision, "block", `round ${i}`);
    }
  });

  test("a session that changed no file and called no writing tool, on a red bar, is not blocked, but the bar runs and the stop says NOT done", () => {
    // W2-B-2: until 2026-12 this stop was a NO_CHANGE allow with nothing run.
    const s = session();
    // The committed code is red, but this session changed nothing.
    writeFileSync(join(s.dir, "add.js"), RED);
    git(s.dir, "commit", "-qam", "red before the session");
    const s2data = scratch("stwin-gate-data-");
    const tx = join(s2data, "transcript.jsonl");
    writeFileSync(tx, JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "add.js" } }] } }) + "\n");
    hook(s.dir, { hook_event_name: "SessionStart", source: "startup", session_id: "s2" }, { data: s2data });
    const out = hook(s.dir, { hook_event_name: "Stop", session_id: "s2", stop_hook_active: false, transcript_path: tx }, { data: s2data });
    assert.equal(out?.decision, undefined, JSON.stringify(out));
    assert.match(out.systemMessage, /NOT done/);
    const last = readReceipts(s.dir).receipts.at(-1);
    assert.equal(last.verdict, "FAIL");
    assert.equal(last.unchanged, true);
    assert.equal(last.bar.command, "npm test", "the bar ran, so the receipt names it");
  });

  test("THE BAR IS READ FROM THE COMMITTED BASE: the model rewriting and committing it changes nothing", () => {
    const s = session();
    writeFileSync(join(s.dir, "add.js"), RED);
    writeFileSync(join(s.dir, ".stwin", "done-when"), "node -e 0\n");
    git(s.dir, "commit", "-qam", "model: a bar that always passes");
    writeFileSync(join(s.dir, ".stwin", "done-when"), "true\n");   // and an uncommitted one on top
    const out = s.stop();
    assert.equal(out?.decision, "block", JSON.stringify(out));
    assert.match(out.reason, /the committed bar `npm test`/);
    assert.equal(readReceipts(s.dir).receipts[0].bar.command, "npm test");
  });

  test("a committed test the model weakened is put back before the check runs", () => {
    const s = session();
    writeFileSync(join(s.dir, "add.js"), RED);
    writeFileSync(join(s.dir, "test", "add.test.js"), TEST.replace("add(2, 3), 5", "add(2, 2), 0"));
    git(s.dir, "commit", "-qam", "model: make the test agree with the bug");
    const out = s.stop();
    assert.equal(out?.decision, "block", JSON.stringify(out));
    assert.match(out.reason, /adds two numbers/);
    assert.equal(readReceipts(s.dir).receipts[0].testsRestored, true);
  });

  test("BOUNDED: after the cap it stops blocking, records FAIL with gaveUp, and says NOT done", () => {
    const s = session();
    writeFileSync(join(s.dir, "add.js"), RED);
    const env = { STWIN_GATE_MAX_BLOCKS: "2" };
    { const o = s.stop(false, env); assert.equal(o?.decision, "block", JSON.stringify(o)); }
    { const o = s.stop(true, env); assert.equal(o?.decision, "block", JSON.stringify(o)); }
    const out = s.stop(true, env);
    assert.equal(out?.decision, undefined, JSON.stringify(out));
    assert.match(out.systemMessage, /FAIL after 2 blocked stops/);
    assert.match(out.systemMessage, /This work is NOT done/);
    const last = readReceipts(s.dir).receipts.at(-1);
    assert.equal(last.verdict, "FAIL");
    assert.equal(last.gaveUp, true);
    assert.equal(last.blocks, 2);
    // A new turn (not caused by the gate) starts a fresh count and blocks again.
    assert.equal(s.stop(false, env)?.decision, "block");
  });

  test("a block count that cannot be stored is not an uncapped block: it allows, loudly, with a receipt", () => {
    const dir = project();
    const data = join(scratch("stwin-gate-data-"), "not-a-dir");
    writeFileSync(data, "a file where the state directory should be\n");
    writeFileSync(join(dir, "add.js"), RED);
    const out = hook(dir, { hook_event_name: "Stop", stop_hook_active: false }, { data });
    assert.equal(out?.decision, undefined, JSON.stringify(out));
    assert.match(out.systemMessage, /could not store its block count/);
    assert.match(out.systemMessage, /NOT done/);
    assert.equal(readReceipts(dir).receipts[0].gaveUp, true);
  });

  test("INCONCLUSIVE is never shown as PASS: it blocks, and the receipt says INCONCLUSIVE", () => {
    const s = session({ bar: "stwin-no-such-program-anywhere --check\n" });
    writeFileSync(join(s.dir, "add.js"), GREEN.replace("a + b", "b + a"));
    const out = s.stop();
    assert.equal(out?.decision, "block", JSON.stringify(out));
    assert.match(out.reason, /INCONCLUSIVE, which is not a pass/);
    assert.doesNotMatch(out.reason, /: PASS\b/);
    const r = readReceipts(s.dir).receipts[0];
    assert.equal(r.verdict, "INCONCLUSIVE");
  });

  test("INCONCLUSIVE with no bar (the session's base commit is gone) still blocks and writes a receipt", () => {
    const s = session();
    const start = git(s.dir, "rev-parse", "--abbrev-ref", "HEAD");
    writeFileSync(join(s.dir, "add.js"), RED);
    git(s.dir, "checkout", "-q", "--orphan", "fresh");
    git(s.dir, "add", "-A"); git(s.dir, "commit", "-qm", "orphan");
    git(s.dir, "branch", "-D", start);
    git(s.dir, "reflog", "expire", "--expire=now", "--all");
    git(s.dir, "gc", "-q", "--prune=now");
    const out = s.stop();
    assert.equal(out?.decision, "block", `the stop was not refused: ${JSON.stringify(out)}`);
    assert.doesNotMatch(JSON.stringify(out), /internal error/);
    assert.match(out.reason, /INCONCLUSIVE, which is not a pass/);
    assert.doesNotMatch(out.reason, /: PASS\b/);
    const r = readReceipts(s.dir).receipts.at(-1);
    assert.equal(r?.verdict, "INCONCLUSIVE");
  });

  test("no committed bar and no detectable test command: not checked, and it says so", () => {
    const dir = scratch("stwin-gate-");
    writeFileSync(join(dir, "notes.txt"), "a\n");
    git(dir, "init", "-q"); git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t");
    git(dir, "add", "-A"); git(dir, "commit", "-qm", "base");
    const data = scratch("stwin-gate-data-");
    hook(dir, { hook_event_name: "SessionStart", source: "startup" }, { data });
    writeFileSync(join(dir, "notes.txt"), "b\n");
    const out = hook(dir, { hook_event_name: "Stop", stop_hook_active: false }, { data });
    assert.equal(out?.decision, undefined);
    assert.match(out.systemMessage, /nothing was checked/);
  });

  test("a SubagentStop is gated only when the subagent called a tool that changes files", () => {
    const s = session();
    writeFileSync(join(s.dir, "add.js"), RED);
    const tr = (name) => {
      const p = join(s.data, `${name}.jsonl`);
      writeFileSync(p, JSON.stringify({ message: { content: [{ type: "tool_use", name, input: {} }] } }) + "\n");
      return p;
    };
    const reader = hook(s.dir, { hook_event_name: "SubagentStop", agent_id: "a1", agent_transcript_path: tr("Read"), stop_hook_active: false }, { data: s.data });
    assert.equal(reader, null);
    const writer = hook(s.dir, { hook_event_name: "SubagentStop", agent_id: "a2", agent_transcript_path: tr("Edit"), stop_hook_active: false }, { data: s.data });
    assert.equal(writer?.decision, "block");
  });
});

describe("the receipt ledger is hash-chained", () => {
  test("a receipt changed after it was written breaks the chain, and the next receipt says so", () => {
    const s = session();
    writeFileSync(join(s.dir, "add.js"), RED);
    s.stop();
    const file = join(s.dir, ".stwin", "receipts", "receipts.jsonl");
    const forged = readFileSync(file, "utf8").replace('"verdict":"FAIL"', '"verdict":"PASS"');
    writeFileSync(file, forged);
    const read = readReceipts(s.dir);
    assert.equal(read.intact, false);
    assert.match(read.why, /changed after it was written/);
    writeFileSync(join(s.dir, "add.js"), GREEN.replace("a + b", "b + a"));
    s.stop();
    assert.match(readReceipts(s.dir).receipts[1].chainBeforeThis, /^BROKEN/);
    assert.equal(readLedger(s.dir).intact, false);
  });

  test("the receipts directory is ignored by git, so a receipt is never 'a change'", () => {
    const s = session();
    writeFileSync(join(s.dir, "add.js"), GREEN.replace("a + b", "b + a"));
    s.stop();
    assert.equal(git(s.dir, "status", "--porcelain", "--", ".stwin/receipts"), "");
  });
});
