// THE PLUGIN'S DONE GATE NEVER ALLOWS SILENTLY.
//
// B2 (verifier, on 3fb6f61e): the session-start record lives outside the
// project, but the model runs as the same user and can delete or rewrite it.
// Two measured routes to a SILENT allow — `allow: no file changed since the
// session started` on stderr only, no systemMessage, no receipt:
//
//   1. delete the record and commit the edited bar with the work, so the base
//      falls back to HEAD and the tree equals it;
//   2. write the current tree into `startTree`.
//
// The rule now: a Stop with a missing, unreadable or unrecognised record
// blocks INCONCLUSIVE with a receipt (a); the "no change" shortcut always says
// so on screen and writes a NO_CHANGE receipt that says "not verified" (b); and
// HEAD having moved since SessionStart is a change that must be checked, so a
// committed edit to the bar cannot read as "no change" (c).
//
// THE DISTINGUISHING OBSERVABLE. A block is stdout `{"decision":"block"}`. The
// silent allow these cases guard against is stdout EMPTY (`null` here) with
// no receipt; every assertion names which of the two it saw. Each spawn
// asserts the hook RAN (its own `stwin:` line on stderr).

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin");
const HOOK = join(PLUGIN, "hooks", "gate-hook.mjs");
const gate = await import(join(PLUGIN, "lib", "gate.mjs"));
const vendor = await import(join(PLUGIN, "vendor", "stwin", "src", "verify.js"));

const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe", encoding: "utf8" }).trim();
const RED = "export const add = (a, b) => a - b;\n";
const GREEN = "export const add = (a, b) => a + b;\n";
const TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../add.js";
test("adds two numbers", () => assert.equal(add(2, 3), 5));
`;

function project() {
  const dir = scratch("stwin-silent-");
  mkdirSync(join(dir, "test"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } }));
  writeFileSync(join(dir, "test", "add.test.js"), TEST);
  writeFileSync(join(dir, "add.js"), GREEN);
  mkdirSync(join(dir, ".stwin")); writeFileSync(join(dir, ".stwin", "done-when"), "npm test\n");
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t"); git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "base");
  return dir;
}

function hook(dir, payload, { data }) {
  const r = must(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: "s1", cwd: dir, ...payload }),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PLUGIN_DATA: data },
    timeout: 120_000,
  }, { what: `gate hook ${payload.hook_event_name}` });
  assert.match(r.stderr, /^stwin: /m, `harness failure — the hook printed no stwin line, so it may not have run:\n${r.stderr}`);
  const out = r.stdout.trim();
  return out ? JSON.parse(out) : null;
}

function session() {
  const dir = project();
  const data = scratch("stwin-silent-data-");
  hook(dir, { hook_event_name: "SessionStart", source: "startup" }, { data });
  const top = git(dir, "rev-parse", "--show-toplevel");
  const record = gate.stateFile({ CLAUDE_PLUGIN_DATA: data }, top, "s1", "session");
  assert.equal(existsSync(record), true, `harness failure — SessionStart wrote no record at ${record}`);
  const stop = (active = false) => hook(dir, { hook_event_name: "Stop", stop_hook_active: active }, { data });
  return { dir, data, top, record, stop };
}

/** The receipts the gate wrote for stops (not the one SessionStart anchors itself with). */
const stops = (dir) => gate.readReceipts(dir).receipts.filter((r) => r.event !== "SessionStart");

/** The model's move in route 1: a bar that always passes, the bug, all committed. */
function commitAPassingBarWithTheBug(dir) {
  writeFileSync(join(dir, ".stwin", "done-when"), "true\n");
  writeFileSync(join(dir, "add.js"), RED);
  git(dir, "commit", "-qam", "model: a bar that always passes");
}

function assertBlockedInconclusive(out, dir, why) {
  assert.equal(out?.decision, "block", `the stop was ALLOWED (stdout ${JSON.stringify(out)}) — ${why}`);
  assert.match(out.reason, /INCONCLUSIVE, which is not a pass/);
  const last = stops(dir).at(-1);
  assert.equal(last?.verdict, "INCONCLUSIVE", `no INCONCLUSIVE receipt was written: ${JSON.stringify(last)}`);
  return last;
}

describe("B2(a): a Stop the gate cannot tie to this session's start blocks INCONCLUSIVE, with a receipt", () => {
  test("route 1: the session-start record deleted and the edited bar committed with the work", () => {
    const s = session();
    commitAPassingBarWithTheBug(s.dir);
    rmSync(s.record);
    const r = assertBlockedInconclusive(s.stop(), s.dir, "a deleted session-start record must not make HEAD the base");
    assert.match(r.reason, /session-start record/);
  });

  test("an unreadable session-start record", () => {
    const s = session();
    commitAPassingBarWithTheBug(s.dir);
    writeFileSync(s.record, "{ not json");
    assertBlockedInconclusive(s.stop(), s.dir, "an unparseable record must not read as 'no record, use HEAD'");
  });

  test("a record SessionStart did not write (the old shape, forged with HEAD as base)", () => {
    const s = session();
    commitAPassingBarWithTheBug(s.dir);
    const head = git(s.dir, "rev-parse", "HEAD");
    writeFileSync(s.record, JSON.stringify({ blocks: 0, base: head, startTree: git(s.dir, "rev-parse", "HEAD^{tree}") }));
    assertBlockedInconclusive(s.stop(), s.dir, "a forged record must not set the base");
  });

  test("route 2: the current tree written into startTree of a record that is otherwise genuine", () => {
    const s = session();
    writeFileSync(join(s.dir, "add.js"), RED);      // uncommitted: HEAD does not move
    const repo = gate.repoOf(s.dir);
    const now = gate.snapshot(repo.top, repo.gitDir, repo.head).tree;
    const st = JSON.parse(readFileSync(s.record, "utf8"));
    assert.notEqual(st.startTree, now, "harness failure — the edit did not change the tree");
    writeFileSync(s.record, JSON.stringify({ ...st, startTree: now }));
    assertBlockedInconclusive(s.stop(), s.dir, "a rewritten startTree must not read as 'no change'");
  });

  test("a receipt ledger shortened below this session's start receipt is reported, not read as intact", () => {
    const s = session();
    writeFileSync(join(s.dir, "add.js"), RED);
    assert.equal(s.stop()?.decision, "block", "harness failure — the red stop was not blocked");
    rmSync(join(s.dir, ".stwin", "receipts", "receipts.jsonl"));
    const r = assertBlockedInconclusive(s.stop(true), s.dir, "a deleted ledger must not pass unnoticed");
    assert.match(r.reason, /shorter than it was when this session started/);
  });
});

describe("B2(b): 'no change' is never silent", () => {
  test("it says so on screen and writes a NO_CHANGE receipt that says 'not verified'", () => {
    const s = session();
    // W2-B-2: the first no-change stop runs the bar, because it was never seen
    // green on this tree; only once it has been is "no change" an unchecked allow.
    const first = s.stop();
    assert.equal(first?.decision, undefined, JSON.stringify(first));
    assert.equal(stops(s.dir).at(-1)?.verdict, "PASS", "the bar did not run on the first no-change stop");
    const out = s.stop();
    assert.notEqual(out, null, "the no-change allow printed nothing on stdout: the person saw nothing");
    assert.equal(out.decision, undefined, JSON.stringify(out));
    assert.match(out.systemMessage, /^stwin: nothing checked — no change since the session started/);
    const last = stops(s.dir).at(-1);
    assert.equal(last?.verdict, "NO_CHANGE", `no NO_CHANGE receipt: ${JSON.stringify(last)}`);
    assert.match(JSON.stringify(last), /not verified/);
    assert.equal(last.bar, null, "a NO_CHANGE receipt names no bar: nothing ran");
  });
});

describe("B2(c): HEAD having moved since SessionStart is a change that must be checked", () => {
  test("work committed during the session is graded even when the tree equals the tree the session started with", () => {
    // The session starts DIRTY: the bug and a bar that always passes are in the
    // working tree, uncommitted. The model commits exactly that. The tree is
    // the start tree, so a gate that trusts only startTree reads "no change";
    // but HEAD moved and the bar in it changed, so it must be checked against
    // the bar committed in the base — and that bar is red.
    const dir = project();
    writeFileSync(join(dir, ".stwin", "done-when"), "true\n");
    writeFileSync(join(dir, "add.js"), RED);
    const data = scratch("stwin-silent-data-");
    hook(dir, { hook_event_name: "SessionStart", source: "startup" }, { data });
    git(dir, "commit", "-qam", "model: commit what was already there");
    const out = hook(dir, { hook_event_name: "Stop", stop_hook_active: false }, { data });
    assert.equal(out?.decision, "block", `a committed change read as 'no change' and was allowed: ${JSON.stringify(out)}`);
    assert.match(out.reason, /Failing: adds two numbers/);
    assert.equal(stops(dir).at(-1)?.verdict, "FAIL");
  });
});

describe("O4: a receipt says what was graded", () => {
  test("a snapshot of the working tree with test files restored from the base — not 'HEAD'", () => {
    const s = session();
    writeFileSync(join(s.dir, "add.js"), RED);
    s.stop();
    const r = stops(s.dir).at(-1);
    assert.equal(r.verdict, "FAIL");
    assert.doesNotMatch(r.reason, /worktree of HEAD/);
    assert.match(r.reason, /a snapshot of the working tree/);
    assert.match(r.graded, /snapshot of the working tree.*test files restored from the base commit/);
  });
});

describe("O1: every budget the Stop hook can spend fits inside the hook's timeout", () => {
  test("setup + every predicate run + a margin is below the Stop and SubagentStop timeouts, from the real constants", () => {
    const hooks = JSON.parse(readFileSync(join(PLUGIN, ".claude-plugin", "hooks.json"), "utf8")).hooks;
    // The constants the gate spends, tied to what the vendored verifier actually uses.
    assert.equal(gate.SETUP_BUDGET_MS, vendor.budgetOrDefault(undefined), "the setup budget is not the verifier's");
    const contract = gate.gateContract("npm test");
    assert.equal(contract.outcomes.length, 1);
    assert.equal(vendor.predicateTimeoutMs(contract.outcomes[0]), gate.PREDICATE_BUDGET_MS, "the contract the gate hands verify() does not carry the predicate budget");
    assert.ok(gate.PREDICATE_RUNS_MAX >= 2, "verify() can run the predicate twice (the base exam, then the mission's own at HEAD)");
    assert.ok(gate.HOOK_MARGIN_MS >= 120_000, "the margin for git, snapshot and receipt work is under two minutes");
    const spend = gate.SETUP_BUDGET_MS + gate.PREDICATE_RUNS_MAX * gate.PREDICATE_BUDGET_MS + gate.HOOK_MARGIN_MS;
    for (const event of ["Stop", "SubagentStop"]) {
      const timeouts = hooks[event].flatMap((g) => g.hooks).map((h) => h.timeout);
      assert.equal(timeouts.length, 1, `${event}: expected one hook`);
      assert.ok(Number.isFinite(timeouts[0]) && timeouts[0] > 0, `${event}: the hook timeout is not a number (${timeouts[0]}), so the comparison below would not be a check`);
      assert.ok(spend <= timeouts[0] * 1000,
        `${event}: setup ${gate.SETUP_BUDGET_MS}ms + ${gate.PREDICATE_RUNS_MAX} x ${gate.PREDICATE_BUDGET_MS}ms + margin ${gate.HOOK_MARGIN_MS}ms = ${spend}ms exceeds the hook timeout ${timeouts[0]}s; Claude Code would kill the hook, which allows the stop`);
    }
  });
});
