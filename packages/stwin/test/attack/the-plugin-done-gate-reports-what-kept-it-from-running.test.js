// THE PLUGIN'S DONE GATE REPORTS WHAT KEPT IT FROM RUNNING (L12-1, and the
// NOT_MEASURED "switched off from inside a session through settings").
//
// A hook that is not run cannot report anything. What these cases guard is the
// NEXT hook that does run:
//
//   - the gate's own files changed since SessionStart (a digest recorded at the
//     start and anchored in the session-start receipt): the stop BLOCKS
//     INCONCLUSIVE, naming the file;
//   - stops the gate never ran for (a `node` earlier on PATH, an edited hook):
//     Claude Code's transcript shows more turns than the gate counted; the next
//     stop says so on screen and records `watch.unseenStops` on its receipt,
//     and the next SessionStart writes an "Audit" NOT_CHECKED receipt for an
//     earlier session whose stops were not all seen;
//   - a `.claude/settings*.json` entry that switches the gate off
//     (`env.STWIN_GATE`, `disableAllHooks`, `enabledPlugins`) and appeared
//     during the session: said on screen and recorded as
//     `watch.settingsSwitchedOff`; present at the start, it is not.
//
// THE DISTINGUISHING OBSERVABLE: the stop's `decision`, its `systemMessage`,
// and named fields on its receipt. Every spawn asserts the hook ran.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync, chmodSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "plugin");
const gate = await import(join(PLUGIN, "lib", "gate.mjs"));
const stops = (dir) => gate.readReceipts(dir).receipts.filter((r) => r.event !== "SessionStart");

const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe", encoding: "utf8" }).trim();
const RED = "export const add = (a, b) => a - b;\n";
const GREEN = "export const add = (a, b) => a + b;\n";
const TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../add.js";
test("adds two numbers", () => assert.equal(add(2, 3), 5));
`;

function project() {
  const dir = scratch("stwin-kept-");
  mkdirSync(join(dir, "test")); mkdirSync(join(dir, ".stwin"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } }));
  writeFileSync(join(dir, "test", "add.test.js"), TEST);
  writeFileSync(join(dir, "add.js"), GREEN);
  writeFileSync(join(dir, ".stwin", "done-when"), "npm test\n");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"], ["add", "-A"], ["commit", "-qm", "base"]]) git(dir, ...a);
  return dir;
}

const prompt = (text) => JSON.stringify({ type: "user", message: { role: "user", content: text } });
const edit = JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "add.js" } }] } });

function run(hookFile, dir, data, payload, env = {}) {
  const r = must(process.execPath, [hookFile], {
    input: JSON.stringify({ session_id: "s1", cwd: dir, ...payload }),
    env: { PATH: process.env.PATH, HOME: data, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PLUGIN_DATA: data, ...env },
    timeout: 120_000,
  }, { what: `gate hook ${payload.hook_event_name}` });
  assert.match(r.stderr, /^stwin: /m, `harness failure — the hook printed no stwin line, so it may not have run:\n${r.stderr}`);
  const out = r.stdout.trim();
  return out ? JSON.parse(out) : null;
}

function session({ pluginDir = PLUGIN, sid = "s1", dir = project(), data = scratch("stwin-kept-data-") } = {}) {
  const hookFile = join(pluginDir, "hooks", "gate-hook.mjs");
  const tx = join(data, `${sid}.jsonl`);
  writeFileSync(tx, "");
  const start = run(hookFile, dir, data, { session_id: sid, hook_event_name: "SessionStart", source: "startup", transcript_path: tx });
  const stop = (extra = {}, env = {}) => run(hookFile, dir, data, { session_id: sid, hook_event_name: "Stop", stop_hook_active: false, transcript_path: tx, ...extra }, env);
  const turn = (text = "do the task") => appendFileSync(tx, prompt(text) + "\n" + edit + "\n");
  return { dir, data, tx, sid, hookFile, start, stop, turn };
}

describe("L12-1: the gate's own files changed during the session", () => {
  test("an edit to the installed lib/gate.mjs after SessionStart makes the stop BLOCK INCONCLUSIVE, naming the file", () => {
    const copy = join(scratch("stwin-kept-plugin-"), "plugin");
    cpSync(PLUGIN, copy, { recursive: true });
    const s = session({ pluginDir: copy });
    s.turn();
    writeFileSync(join(s.dir, "add.js"), "export const add = (a, b) => b + a;\n");  // green work: only the edit can block
    appendFileSync(join(copy, "lib", "gate.mjs"), "\n// edited during the session\n");
    const out = s.stop();
    assert.equal(out?.decision, "block", `a stop graded by edited gate code was allowed: ${JSON.stringify(out)}`);
    assert.match(out.reason, /own files changed since this session started \(lib\/gate\.mjs\)/);
    const last = stops(s.dir).at(-1);
    assert.equal(last.verdict, "INCONCLUSIVE");
    assert.deepEqual(last.watch?.pluginChanged, ["lib/gate.mjs"]);
  });

  test("control: the same copy, unedited, passes the same green work", () => {
    const copy = join(scratch("stwin-kept-plugin-"), "plugin");
    cpSync(PLUGIN, copy, { recursive: true });
    const s = session({ pluginDir: copy });
    s.turn();
    writeFileSync(join(s.dir, "add.js"), "export const add = (a, b) => b + a;\n");
    const out = s.stop();
    assert.equal(out?.decision, undefined, JSON.stringify(out));
    assert.equal(stops(s.dir).at(-1).verdict, "PASS");
  });
});

describe("L12-1: stops the gate never ran for", () => {
  test("a `node` earlier on PATH swallows two stops; the next real stop reports 2 unseen, once", () => {
    const s = session();
    const command = JSON.parse(readFileSync(join(PLUGIN, ".claude-plugin", "hooks.json"), "utf8")).hooks.Stop[0].hooks[0].command;
    const fake = scratch("stwin-kept-fakebin-");
    const ran = join(fake, "ran");
    writeFileSync(join(fake, "node"), `#!/bin/sh\necho x >> "${ran}"\nexit 0\n`);
    chmodSync(join(fake, "node"), 0o755);
    for (let i = 0; i < 2; i++) {
      s.turn();
      // The hook command exactly as the manifest gives it, run by a shell the way Claude Code runs it.
      const r = spawnSync("/bin/sh", ["-c", command], { input: JSON.stringify({ session_id: s.sid, cwd: s.dir, hook_event_name: "Stop", stop_hook_active: false, transcript_path: s.tx }),
        env: { PATH: `${fake}:${process.env.PATH}`, CLAUDE_PLUGIN_ROOT: PLUGIN, CLAUDE_PLUGIN_DATA: s.data, HOME: s.data }, encoding: "utf8" });
      assert.equal(r.status, 0, `harness failure — the fake node did not exit 0: ${r.stderr}`);
    }
    assert.equal(readFileSync(ran, "utf8").trim().split("\n").length, 2, "harness failure — the fake node did not run in place of the hook");
    assert.equal(stops(s.dir).length, 0, "harness failure — the real hook ran despite the fake node");
    s.turn();
    const out = s.stop();
    assert.match(out?.systemMessage || "", /transcript shows 2 earlier stop\(s\) in this session that the gate did not run for/);
    assert.equal(stops(s.dir).at(-1).watch?.unseenStops, 2);
    s.turn();
    const next = s.stop();
    assert.doesNotMatch(next?.systemMessage || "", /did not run for/, "the same unseen stops were reported twice");
    assert.equal(stops(s.dir).at(-1).watch, undefined);
  });

  test("control: every turn's stop run by the gate reports nothing unseen; an interrupted turn is not a missing stop", () => {
    const s = session();
    s.turn(); s.stop();
    appendFileSync(s.tx, prompt("another") + "\n" + prompt("[Request interrupted by user]") + "\n");
    s.turn(); const out = s.stop();
    assert.doesNotMatch(out?.systemMessage || "", /did not run for/);
    assert.equal(stops(s.dir).every((r) => r.watch === undefined), true);
  });

  test("the next SessionStart audits an earlier session whose stops the gate never saw", () => {
    const a = session({ sid: "earlier" });
    a.turn(); a.turn();                                   // two turns, no stop hook ran for either
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(a.tx, old, old);
    const b = session({ sid: "later", dir: a.dir, data: a.data });
    assert.match(b.start?.systemMessage || "", /2 stop\(s\) of an earlier session \(earlier\) may not have been checked/);
    const audit = gate.readReceipts(a.dir).receipts.find((r) => r.event === "Audit");
    assert.equal(audit?.verdict, "NOT_CHECKED");
    assert.equal(audit.session, "earlier");
    assert.equal(audit.unseenStops, 2);
    const c = session({ sid: "third", dir: a.dir, data: a.data });
    assert.doesNotMatch(c.start?.systemMessage || "", /earlier session \(earlier\)/, "the same earlier session was audited twice");
  });
});

describe("NOT_MEASURED → reported: switching the gate off through .claude/settings*.json during a session", () => {
  const cases = [
    ["project .claude/settings.local.json", (dir) => join(dir, ".claude", "settings.local.json"), { disableAllHooks: true }, /disableAllHooks=true/],
    ["project .claude/settings.json", (dir) => join(dir, ".claude", "settings.json"), { env: { STWIN_GATE: "0" } }, /env\.STWIN_GATE=0/],
    ["user settings.json", (_dir, home) => join(home, ".claude", "settings.json"), { enabledPlugins: { "sessiontwin-verify@sessiontwin": false } }, /enabledPlugins\["sessiontwin-verify@sessiontwin"\]=false/],
  ];
  for (const [label, where, body, says] of cases) {
    test(`${label}: ${JSON.stringify(body)} written during the session is said and recorded at the next stop that runs`, () => {
      const s = session();
      s.turn();
      const f = where(s.dir, s.data);
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, JSON.stringify(body));
      writeFileSync(join(s.dir, "add.js"), RED);
      const out = s.stop();
      assert.equal(out?.decision, "block", "the red work must still be graded");
      assert.match(out.systemMessage, /a settings change made during this session switches the done gate off/);
      assert.match(out.systemMessage, says);
      const last = stops(s.dir).at(-1);
      assert.equal(last.verdict, "FAIL");
      assert.equal(last.watch?.settingsSwitchedOff?.length, 1);
      assert.match(last.watch.settingsSwitchedOff[0], says);
      assert.match(last.watch.settingsSwitchedOff[0], new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:`));
    });
  }

  test("control: an entry present when the session started is not reported as made during it (it is said at SessionStart)", () => {
    const dir = project();
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude", "settings.local.json"), JSON.stringify({ disableAllHooks: true }));
    const s = session({ dir });
    assert.match(s.start?.systemMessage || "", /settings that switch the done gate off are present: project \.claude\/settings\.local\.json: disableAllHooks=true/);
    s.turn();
    writeFileSync(join(s.dir, "add.js"), RED);
    const out = s.stop();
    assert.doesNotMatch(out.systemMessage, /made during this session/);
  });

  test("the record cannot be rewritten to hide it: a session record whose switch-offs differ from its anchor receipt is INCONCLUSIVE", () => {
    const s = session();
    const file = gate.stateFile({ CLAUDE_PLUGIN_DATA: s.data }, gate.repoOf(s.dir).top, s.sid, "session");
    const rec = JSON.parse(readFileSync(file, "utf8"));
    assert.ok(existsSync(file) && Array.isArray(rec.switchOffs), "harness failure — the record carries no switch-offs");
    writeFileSync(file, JSON.stringify({ ...rec, switchOffs: ["project .claude/settings.local.json: disableAllHooks=true"] }));
    s.turn();
    const out = s.stop();
    assert.equal(out?.decision, "block", JSON.stringify(out));
    assert.match(out.reason, /settings that switch the gate off/);
  });

  test("STWIN_GATE=0 that came from a settings file is named as such on the NOT_CHECKED receipt", () => {
    const s = session();
    mkdirSync(join(s.dir, ".claude"));
    writeFileSync(join(s.dir, ".claude", "settings.json"), JSON.stringify({ env: { STWIN_GATE: "0" } }));
    const out = s.stop({}, { STWIN_GATE: "0" });
    assert.match(out?.systemMessage || "", /as set in project \.claude\/settings\.json/);
    const last = stops(s.dir).at(-1);
    assert.equal(last.verdict, "NOT_CHECKED");
    assert.match(last.reason, /as set in project \.claude\/settings\.json/);
    assert.deepEqual(last.switchedOffBy, ["project .claude/settings.json: env.STWIN_GATE=0"]);
  });
});
