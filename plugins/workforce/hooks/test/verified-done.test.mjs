// Tests for hooks/verified-done.mjs. Run from the plugin root:
//   node --test hooks/test/*.test.mjs
// (The bare directory form `node --test hooks/test/` fails on Node 22.)
// Every test that spawns the hook asserts the hook process ran (exit code 0
// and its own stderr note) before asserting what it decided, so "the hook
// never started" cannot pass as "the hook allowed the stop".

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { failingTestNames, intSetting, detectTestCommand, testRootsFor, runTests, describeExit, stateFile } from '../verified-done.mjs';

const HOOKS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_ROOT = path.resolve(HOOKS_DIR, '..');
const SCRIPT = path.join(HOOKS_DIR, 'verified-done.mjs');

const created = [];
after(() => {
  // Delete only the directories this file created.
  for (const d of created) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(prefix) {
  // A space in the path on purpose: the hook must survive it.
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `vd ${prefix}-`));
  created.push(d);
  return d;
}

function write(dir, rel, text) {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return p;
}

// A node project whose suite writes a marker file each time it runs, so a
// test can tell "allowed because green" from "allowed because never ran".
function nodeProject({ failing = false, slow = false } = {}) {
  const dir = tmp('proj');
  write(dir, 'package.json', JSON.stringify({ name: 'fx', private: true, type: 'module', scripts: { test: 'node --test' } }));
  write(dir, 'src/add.js', 'export const add = (a, b) => a + b;\n');
  write(dir, 'test/add.test.js', `
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { add } from '../src/add.js';
fs.appendFileSync(${JSON.stringify(path.join(dir, 'ran.txt'))}, 'x');
${slow ? `fs.writeFileSync(${JSON.stringify(path.join(dir, 'pid.txt'))}, String(process.pid));
test('slow suite', async () => { await new Promise((r) => setTimeout(r, 60000)); });` : ''}
test('adds two small numbers', () => { assert.equal(add(1, 2), 3); });
test('adds negative numbers', () => { assert.equal(add(-1, -2), ${failing ? '-4' : '-3'}); });
test('adds zero', () => { assert.equal(add(0, 5), ${failing ? '6' : '5'}); });
`);
  return dir;
}

function transcript(dir, files) {
  const t = path.join(tmp('tx'), 'session.jsonl');
  const lines = [
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'fix it' } }),
    ...files.map((f) => JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: path.join(dir, f), old_string: 'a', new_string: 'b' } }] },
    })),
  ];
  fs.writeFileSync(t, lines.join('\n') + '\n');
  return t;
}

// runHook passes this process's environment through on purpose: under
// `node --test` it carries NODE_TEST_CONTEXT, which (if the hook let it reach
// the project's own `node --test`) turns a failing suite into exit 0. The
// failing-suite tests below therefore also guard that the hook strips it.
function runHook(input, env = {}) {
  const r = spawnSync(process.execPath, [SCRIPT], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA || tmp('data'), ...env },
  });
  // Harness check: the hook process must have run to completion.
  assert.equal(r.error, undefined, `harness failure: hook did not run: ${r.error}`);
  assert.equal(r.status, 0, `harness failure: hook exited ${r.status} signal ${r.signal}\n${r.stderr}`);
  assert.match(r.stderr, /verified-done: /, `harness failure: hook printed no note\n${r.stderr}`);
  const out = r.stdout.trim() ? JSON.parse(r.stdout) : null;
  return { out, stderr: r.stderr, ms: r.ms };
}

// A new edit to an already-edited file: its size changes, so the hook sees it
// as changed since the last stop. The suite stays red.
function editAgain(dir, rel = 'src/add.js') {
  fs.appendFileSync(path.join(dir, rel), `// edit ${Date.now()}\n`);
}

function stopInput(dir, tx, extra = {}) {
  return { session_id: `s-${path.basename(dir)}`, transcript_path: tx, cwd: dir, hook_event_name: 'Stop', stop_hook_active: false, ...extra };
}

test('failing tests block the stop and name the failing tests', () => {
  const dir = nodeProject({ failing: true });
  const tx = transcript(dir, ['src/add.js']);
  const { out } = runHook(stopInput(dir, tx));
  assert.ok(fs.existsSync(path.join(dir, 'ran.txt')), 'the suite did not run');
  assert.equal(out && out.decision, 'block');
  assert.match(out.reason, /adds negative numbers/);
  assert.match(out.reason, /adds zero/);
  assert.doesNotMatch(out.reason, /adds two small numbers/, 'a passing test was reported as failing');
  assert.match(out.reason, /npm test/);
});

test('passing tests allow the stop, and the suite really ran', () => {
  const dir = nodeProject();
  const tx = transcript(dir, ['src/add.js']);
  const { out, stderr } = runHook(stopInput(dir, tx));
  assert.equal(fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8'), 'x', 'the suite did not run exactly once');
  assert.equal(out, null, `expected a silent allow, got ${JSON.stringify(out)}`);
  assert.match(stderr, /allow: .*npm test.* passed/);
});

test('a second stop with no new edits does not re-run a green suite', () => {
  const dir = nodeProject();
  const tx = transcript(dir, ['src/add.js']);
  const data = tmp('data');
  runHook(stopInput(dir, tx), { CLAUDE_PLUGIN_DATA: data });
  const { out, stderr } = runHook(stopInput(dir, tx), { CLAUDE_PLUGIN_DATA: data });
  assert.equal(out, null);
  assert.match(stderr, /already green/);
  assert.equal(fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8'), 'x', 'suite ran twice');
});

test('no test command: allows without running anything', () => {
  const dir = tmp('none');
  // A package.json without a test script, npm's placeholder script elsewhere,
  // and a Makefile whose only target would leave a marker if anything ran it.
  write(dir, 'package.json', JSON.stringify({ name: 'x', scripts: { build: 'touch built.txt' } }));
  write(dir, 'lib/package.json', JSON.stringify({ name: 'y', scripts: { test: 'echo "Error: no test specified" && exit 1' } }));
  write(dir, 'Makefile', 'build:\n\ttouch made.txt\n');
  write(dir, 'src/a.js', 'x\n');
  write(dir, 'lib/b.js', 'x\n');
  const tx = transcript(dir, ['src/a.js', 'lib/b.js']);
  const { out, stderr } = runHook(stopInput(dir, tx));
  assert.equal(out, null);
  assert.match(stderr, /skip: no test command detected/);
  assert.ok(!fs.existsSync(path.join(dir, 'built.txt')) && !fs.existsSync(path.join(dir, 'made.txt')), 'something ran');
});

test('no code edits: allows without running a failing suite', () => {
  const dir = nodeProject({ failing: true });
  const tx = transcript(dir, ['README.md']); // docs only
  const { out, stderr } = runHook(stopInput(dir, tx));
  assert.equal(out, null);
  assert.match(stderr, /skip: no test command detected for the edited files|skip: no file edits/);
  assert.ok(!fs.existsSync(path.join(dir, 'ran.txt')), 'the suite ran without code edits');
});

test('opt-out env var: allows a failing suite without running it', () => {
  const dir = nodeProject({ failing: true });
  const tx = transcript(dir, ['src/add.js']);
  const { out, stderr } = runHook(stopInput(dir, tx), { WORKFORCE_VERIFIED_DONE: '0' });
  assert.equal(out, null);
  assert.match(stderr, /skip: WORKFORCE_VERIFIED_DONE/);
  assert.ok(!fs.existsSync(path.join(dir, 'ran.txt')));
});

test('loop cap: blocks 3 consecutive times, then lets it stop with a "tests still failing" note', () => {
  const dir = nodeProject({ failing: true });
  const tx = transcript(dir, ['src/add.js']);
  const data = tmp('data');
  const env = { CLAUDE_PLUGIN_DATA: data };
  const r1 = runHook(stopInput(dir, tx, { stop_hook_active: false }), env).out;
  const r2 = runHook(stopInput(dir, tx, { stop_hook_active: true }), env).out;
  const r3 = runHook(stopInput(dir, tx, { stop_hook_active: true }), env).out;
  const r4 = runHook(stopInput(dir, tx, { stop_hook_active: true }), env).out;
  assert.deepEqual([r1, r2, r3].map((o) => o && o.decision), ['block', 'block', 'block']);
  assert.match(r1.reason, /block 1 of 3/);
  assert.match(r3.reason, /block 3 of 3/);
  assert.equal(r4.decision, undefined, 'the 4th consecutive stop must not be blocked');
  assert.match(r4.systemMessage, /tests still failing/);
  assert.match(r4.systemMessage, /adds negative numbers/);
  // A fresh stop (not caused by a stop hook) after a new edit starts a new
  // streak and blocks again.
  editAgain(dir);
  const r5 = runHook(stopInput(dir, tx, { stop_hook_active: false }), env).out;
  assert.equal(r5.decision, 'block');
  assert.match(r5.reason, /block 1 of 3/);
});

test('a stop not caused by a stop hook (stop_hook_active false) starts a fresh streak', () => {
  const dir = nodeProject({ failing: true });
  const tx = transcript(dir, ['src/add.js']);
  const env = { CLAUDE_PLUGIN_DATA: tmp('data') };
  const a = runHook(stopInput(dir, tx, { stop_hook_active: false }), env).out;
  const b = runHook(stopInput(dir, tx, { stop_hook_active: true }), env).out;
  editAgain(dir);
  const c = runHook(stopInput(dir, tx, { stop_hook_active: false }), env).out;
  assert.match(a.reason, /block 1 of 3/);
  assert.match(b.reason, /block 2 of 3/);
  assert.match(c.reason, /block 1 of 3/, 'a new user turn inherited the previous streak');
});

test('loop cap: a garbage MAX_BLOCKS value does not remove the cap', () => {
  const dir = nodeProject({ failing: true });
  const tx = transcript(dir, ['src/add.js']);
  const env = { CLAUDE_PLUGIN_DATA: tmp('data'), WORKFORCE_VERIFIED_DONE_MAX_BLOCKS: 'NaN' };
  const decisions = [];
  for (let i = 0; i < 4; i++) decisions.push(runHook(stopInput(dir, tx, { stop_hook_active: i > 0 }), env).out.decision);
  assert.deepEqual(decisions, ['block', 'block', 'block', undefined]);
});

test('timeout: a hung suite is killed and the stop is allowed with a NOT verified note', () => {
  const dir = nodeProject({ slow: true });
  const tx = transcript(dir, ['src/add.js']);
  const t0 = Date.now();
  const { out } = runHook(stopInput(dir, tx), { WORKFORCE_VERIFIED_DONE_TIMEOUT: '2' });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 20000, `hook took ${elapsed}ms with a 2s budget`);
  assert.ok(fs.existsSync(path.join(dir, 'ran.txt')), 'the suite never started, so the timeout was not exercised');
  assert.equal(out && out.decision, undefined);
  assert.match(out.systemMessage, /timed out after 2s/);
  assert.match(out.systemMessage, /NOT verified/);
  // The test process the hook started must be gone (killed by process group).
  const pid = Number(fs.readFileSync(path.join(dir, 'pid.txt'), 'utf8'));
  assert.ok(pid > 0);
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) {
    try { process.kill(pid, 0); spawnSync('sleep', ['0.1']); } catch { alive = false; }
  }
  assert.equal(alive, false, `test process ${pid} survived the timeout`);
});

test('SubagentStop uses the subagent transcript and blocks on failing tests', () => {
  const dir = nodeProject({ failing: true });
  const tx = transcript(dir, ['src/add.js']);
  const { out } = runHook({
    session_id: 's-sub', transcript_path: '/nonexistent/main.jsonl', agent_transcript_path: tx, agent_id: 'a1',
    cwd: dir, hook_event_name: 'SubagentStop', stop_hook_active: false,
  });
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /adds zero/);
});

test('an unreadable main transcript is reported, not silently treated as "no changes"', () => {
  const dir = nodeProject({ failing: true });
  const { out } = runHook(stopInput(dir, path.join(dir, 'missing.jsonl')));
  assert.match(out.systemMessage, /could not read the session transcript/);
  assert.match(out.systemMessage, /NOT run/);
});

test('hook notes carry the "verified-done:" prefix exactly once', () => {
  const dir = nodeProject({ failing: true });
  const { stderr } = runHook(stopInput(dir, path.join(dir, 'missing.jsonl')));
  assert.match(stderr, /^verified-done: could not read the session transcript/m);
  assert.doesNotMatch(stderr, /verified-done: verified-done:/);
});

// A project whose suite prints ~3 MB, then fails. Two cases: the failing test
// is named after the first MB of output, or nothing is recognisable and only the real
// last line identifies the end of the output.
function noisyProject(tailLines) {
  const dir = tmp('noisy');
  write(dir, 'package.json', JSON.stringify({ name: 'nz', private: true, scripts: { test: 'node t.js' } }));
  write(dir, 't.js', `
const line = 'noise-line-' + 'x'.repeat(90) + '\\n';
for (let i = 0; i < 30000; i++) process.stdout.write('n' + i + ' ' + line);
process.stdout.write(${JSON.stringify(tailLines)});
process.exitCode = 1;
`);
  write(dir, 'src/a.js', 'export {};\n');
  return dir;
}

test('huge output: a failing test named past the retained head is still found', () => {
  const dir = noisyProject('not ok 1 - late failure past the cap\n');
  const { out } = runHook(stopInput(dir, transcript(dir, ['src/a.js'])));
  assert.equal(out && out.decision, 'block');
  assert.match(out.reason, /failing: late failure past the cap/);
});

test('huge output: with no recognisable names, the shown lines are the real end of the output', () => {
  const dir = noisyProject('FINAL-LINE-MARKER-7731\n');
  const { out } = runHook(stopInput(dir, transcript(dir, ['src/a.js'])));
  assert.equal(out && out.decision, 'block');
  assert.match(out.reason, /no test names recognised/);
  assert.match(out.reason, /FINAL-LINE-MARKER-7731/);
  assert.match(out.reason, /n29999 /, 'shown lines are not from the end of the output');
});

test('graceful kill: on timeout the test process group gets SIGTERM before SIGKILL', async () => {
  const dir = tmp('term');
  const marker = path.join(dir, 'got-sigterm.txt');
  const det = {
    kind: 'x', label: 'sh trap', cmd: 'sh',
    args: ['-c', `trap 'echo yes > "$1"; exit 0' TERM; while :; do sleep 0.1; done`, 'sh', marker],
  };
  const res = await runTests(det, dir, 600);
  assert.equal(res.status, 'timeout');
  assert.ok(fs.existsSync(marker), 'the test process never received SIGTERM (it was only SIGKILLed)');
});

test('a suite killed by a signal is blocked with the signal named, not "exited null"', () => {
  const dir = tmp('sig');
  write(dir, 'package.json', JSON.stringify({ name: 'sg', private: true, scripts: { test: 'kill -9 $$' } }));
  write(dir, 'src/a.js', 'export {};\n');
  const { out } = runHook(stopInput(dir, transcript(dir, ['src/a.js'])));
  assert.equal(out && out.decision, 'block');
  assert.match(out.reason, /was killed by SIGKILL/);
  assert.doesNotMatch(out.reason, /exited null/);
});

test('exit description names a signal instead of "exited null"', () => {
  assert.equal(describeExit(1, null), 'exited 1');
  assert.match(describeExit(null, 'SIGKILL'), /SIGKILL/);
  assert.doesNotMatch(describeExit(null, 'SIGKILL'), /null/);
  assert.doesNotMatch(describeExit(null, null), /null/);
});

test('hooks.json registers this script for Stop and SubagentStop, and the registered command works', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(HOOKS_DIR, 'hooks.json'), 'utf8'));
  for (const ev of ['Stop', 'SubagentStop']) {
    const cmds = (cfg.hooks[ev] || []).flatMap((g) => g.hooks.map((h) => h.command));
    assert.equal(cmds.length, 1, `${ev} must have exactly one command`);
    assert.match(cmds[0], /\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/verified-done\.mjs/);
    const timeout = cfg.hooks[ev][0].hooks[0].timeout;
    assert.ok(timeout > 840, `${ev} hook timeout ${timeout}s must exceed the script's max budget`);
    // Run the registered command string through a shell, as Claude Code does.
    const dir = nodeProject({ failing: true });
    const tx = transcript(dir, ['src/add.js']);
    const r = spawnSync('sh', ['-c', cmds[0]], {
      input: JSON.stringify(ev === 'Stop' ? stopInput(dir, tx) : { ...stopInput(dir, tx), hook_event_name: 'SubagentStop', agent_transcript_path: tx, agent_id: 'x' }),
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, CLAUDE_PLUGIN_DATA: tmp('data') },
    });
    assert.equal(r.status, 0, `registered command failed: ${r.stderr}`);
    assert.equal(JSON.parse(r.stdout).decision, 'block');
  }
});

test('failing test names are parsed from pytest, go, cargo, jest and node spec output', () => {
  assert.deepEqual(failingTestNames('FAILED tests/test_a.py::test_one - AssertionError: x\nFAILED tests/test_a.py::test_two'), ['tests/test_a.py::test_one', 'tests/test_a.py::test_two']);
  assert.deepEqual(failingTestNames('--- FAIL: TestParse (0.00s)\n    --- FAIL: TestParse/empty (0.00s)\nok other'), ['TestParse', 'TestParse/empty']);
  assert.deepEqual(failingTestNames('test tests::adds ... ok\ntest tests::subs ... FAILED'), ['tests::subs']);
  assert.deepEqual(failingTestNames('  ● Totals › applies tax after discount\n'), ['Totals › applies tax after discount']);
  assert.deepEqual(failingTestNames('\x1b[31m✖ adds zero (1.2ms)\x1b[39m\n✔ adds one (0.1ms)'), ['adds zero']);
  assert.deepEqual(failingTestNames('not ok 1 - skipped one # SKIP\nnot ok 2 - real one'), ['real one']);
});

test('settings: NaN, empty and out-of-range values fall back or clamp, never disappear', () => {
  assert.equal(intSetting(undefined, 300, 1, 840), 300);
  assert.equal(intSetting('', 300, 1, 840), 300);
  assert.equal(intSetting('NaN', 300, 1, 840), 300);
  assert.equal(intSetting('abc', 3, 1, 8), 3);
  assert.equal(intSetting('0', 3, 1, 8), 1);
  assert.equal(intSetting('99999', 300, 1, 840), 840);
  assert.equal(intSetting('12', 300, 1, 840), 12);
});

test('detection: pytest, go, cargo and make markers; nearest root wins', () => {
  const d = tmp('det');
  write(d, 'py/pyproject.toml', '[project]\nname="x"\n\n[tool.pytest.ini_options]\naddopts="-q"\n');
  write(d, 'go/go.mod', 'module x\n');
  write(d, 'rs/Cargo.toml', '[package]\nname="x"\n');
  write(d, 'mk/Makefile', 'VAR := 1\ntest:\n\tfalse\n');
  write(d, 'mk2/Makefile', 'test := nope\n');
  assert.equal(detectTestCommand(path.join(d, 'py')).kind, 'pytest');
  assert.equal(detectTestCommand(path.join(d, 'go')).kind, 'go');
  assert.equal(detectTestCommand(path.join(d, 'rs')).kind, 'cargo');
  assert.equal(detectTestCommand(path.join(d, 'mk')).kind, 'make');
  assert.equal(detectTestCommand(path.join(d, 'mk2')), null, 'a variable named test is not a target');
  write(d, 'Makefile', 'test:\n\ttrue\n');
  write(d, 'go/pkg/a.go', 'package a\n');
  const roots = testRootsFor([path.join(d, 'go/pkg/a.go'), '/elsewhere/x.js'], d);
  assert.deepEqual(roots.map((r) => [path.relative(d, r.dir), r.det.kind]), [['go', 'go']]);
});

// ---------- guards for the defects found in verification (A to D) ----------

// A test command that starts a process in a new session (outside the hook's
// process group) which inherits stdout/stderr and lives 30s. Portable: node's
// detached spawn calls setsid(). The escaped pid is written down so the test
// can kill exactly that process afterwards, and nothing else.
function escapingCommand(dir, then) {
  const pidFile = path.join(dir, 'escaped.pid');
  const js = `const c=require('child_process').spawn('sleep',['30'],{detached:true,stdio:['ignore',1,2]});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(c.pid));c.unref();`;
  return { pidFile, det: { kind: 'x', label: 'escape', cmd: 'sh', args: ['-c', `"$0" -e "$1"; ${then}`, process.execPath, js] } };
}

function killEscaped(pidFile) {
  try { process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL'); } catch { /* already gone */ }
}

test('time box: a process that left the group and holds the output pipes cannot hold the hook past its budget', async () => {
  const dir = tmp('escape');
  const { pidFile, det } = escapingCommand(dir, 'sleep 1000');
  const t0 = Date.now();
  try {
    const res = await runTests(det, dir, 1500);
    const elapsed = Date.now() - t0;
    assert.ok(fs.existsSync(pidFile), 'harness failure: the escaping process never started');
    assert.equal(res.status, 'timeout');
    assert.ok(elapsed < 10000, `runTests took ${elapsed}ms with a 1.5s budget (the escaped process held it)`);
  } finally { killEscaped(pidFile); }
});

test('a command that exits while an escaped process holds the pipes is answered promptly with its real exit', async () => {
  const dir = tmp('escape2');
  const { pidFile, det } = escapingCommand(dir, 'echo "not ok 1 - escaped suite"; exit 1');
  const t0 = Date.now();
  try {
    const res = await runTests(det, dir, 60000);
    const elapsed = Date.now() - t0;
    assert.ok(fs.existsSync(pidFile), 'harness failure: the escaping process never started');
    assert.equal(res.status, 'fail');
    assert.equal(res.code, 1);
    assert.match(res.output, /not ok 1 - escaped suite/);
    assert.ok(elapsed < 10000, `runTests took ${elapsed}ms for a command that exited at once`);
  } finally { killEscaped(pidFile); }
});

test('loop cap: when the block count cannot be stored, the hook does not block (no uncapped blocks), and says tests fail', () => {
  const dir = nodeProject({ failing: true });
  const tx = transcript(dir, ['src/add.js']);
  // CLAUDE_PLUGIN_DATA is a file, so the state directory cannot be created.
  const data = path.join(tmp('ro'), 'not-a-dir');
  fs.writeFileSync(data, 'a file');
  const outs = [];
  for (let i = 0; i < 4; i++) outs.push(runHook(stopInput(dir, tx, { stop_hook_active: i > 0 }), { CLAUDE_PLUGIN_DATA: data }).out);
  assert.ok(fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8').length >= 1, 'the suite did not run');
  for (const o of outs) {
    assert.equal(o && o.decision, undefined, `blocked with no stored count: ${JSON.stringify(o)}`);
    assert.match(o.systemMessage, /tests FAIL/);
    assert.match(o.systemMessage, /could not record its block count/);
    assert.match(o.systemMessage, /adds negative numbers/);
  }
});

test('a later turn that edits nothing does not re-run a suite that ended red at the cap', () => {
  const dir = nodeProject({ failing: true });
  const tx = transcript(dir, ['src/add.js']);
  const env = { CLAUDE_PLUGIN_DATA: tmp('data') };
  const turn1 = [];
  for (let i = 0; i < 4; i++) turn1.push(runHook(stopInput(dir, tx, { stop_hook_active: i > 0 }), env).out);
  assert.deepEqual(turn1.map((o) => o && o.decision), ['block', 'block', 'block', undefined]);
  const runsAfterTurn1 = fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8').length;
  assert.equal(runsAfterTurn1, 4, 'harness: turn 1 should have run the suite 4 times');
  // Turn 2: a question, no edits. Same session transcript, unchanged files.
  const { out, stderr } = runHook(stopInput(dir, tx, { stop_hook_active: false }), env);
  assert.equal(out, null, `a turn with no edits was blocked or flagged: ${JSON.stringify(out)}`);
  assert.match(stderr, /no edits since this agent's last stop \(tests then: fail\)/);
  assert.equal(fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8').length, 4, 'the suite ran again for a turn with no edits');
  // Turn 3 edits again: the suite runs and blocks again.
  editAgain(dir);
  const t3 = runHook(stopInput(dir, tx, { stop_hook_active: false }), env).out;
  assert.equal(t3 && t3.decision, 'block');
  assert.match(t3.reason, /block 1 of 3/);
});

test('a later turn that edits nothing does not spend the time budget again on a suite that timed out', () => {
  const dir = nodeProject({ slow: true });
  const tx = transcript(dir, ['src/add.js']);
  const env = { CLAUDE_PLUGIN_DATA: tmp('data'), WORKFORCE_VERIFIED_DONE_TIMEOUT: '2' };
  const first = runHook(stopInput(dir, tx), env).out;
  assert.match(first.systemMessage, /timed out after 2s/);
  assert.equal(fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8'), 'x', 'harness: the suite should have started once');
  const t0 = Date.now();
  const { out, stderr } = runHook(stopInput(dir, tx, { stop_hook_active: false }), env);
  assert.equal(out, null);
  assert.match(stderr, /no edits since this agent's last stop \(tests then: timeout\)/);
  assert.equal(fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8'), 'x', 'the timed-out suite was started again for a turn with no edits');
  assert.ok(Date.now() - t0 < 1900, 'the second stop spent the time budget again');
});

test('a symlinked project directory is resolved: edits at the real path (or via the link) still run the tests', () => {
  for (const via of ['link-root', 'link-file']) {
    const real = nodeProject({ failing: true });
    const link = path.join(tmp('link'), 'link to proj');
    fs.symlinkSync(real, link);
    const projectDir = via === 'link-root' ? link : real;
    const editedAt = via === 'link-root' ? real : link;
    const tx = transcript(editedAt, ['src/add.js']);
    const { out, stderr } = runHook(stopInput(projectDir, tx, { cwd: projectDir }), { CLAUDE_PROJECT_DIR: projectDir });
    assert.doesNotMatch(stderr, /no test command detected/, `${via}: the symlink hid the edit`);
    assert.equal(out && out.decision, 'block', `${via}: ${JSON.stringify(out)}`);
    assert.match(out.reason, /adds zero/);
  }
});

test('pytest exit 5 ("collected no tests") is reported as not verified, not as a pass', async () => {
  const res = await runTests({ kind: 'pytest', label: 'pytest', cmd: 'sh', args: ['-c', 'echo "no tests ran"; exit 5'] }, tmp('py5'), 10000);
  assert.equal(res.status, 'not-run');
  assert.match(res.error, /collected no tests/);
});

test('block counts are stored per subagent, so two subagents stopping at once cannot overwrite each other', () => {
  const env = { CLAUDE_PLUGIN_DATA: '/x' };
  const files = new Set(['main', 'agent:a1', 'agent:a2'].map((s) => stateFile(env, 'sess', s)));
  assert.equal(files.size, 3);
});

// A state file that can be written but not read back (here: created mode 000
// under umask 0777) would make every stop look like the first: "block 1 of 3"
// forever. Needs a non-root user, since root reads any file; as root the test
// drops to uid 65534 with setpriv, and skips (visibly) if it cannot.
const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0;
const HAS_SETPRIV = spawnSync('setpriv', ['--version']).status === 0;
test('loop cap: a state file that is written but cannot be read back does not give an uncapped block', { skip: IS_ROOT && !HAS_SETPRIV ? 'running as root without setpriv' : false }, () => {
  const base = tmp('readback');
  fs.chmodSync(base, 0o777);
  const proj = path.join(base, 'proj');
  write(proj, 'package.json', JSON.stringify({ name: 'rb', private: true, scripts: { test: 'node -e "process.exit(1)"' } }));
  write(proj, 'src/a.js', 'x\n');
  const tx = transcript(proj, ['src/a.js']);
  fs.chmodSync(path.dirname(tx), 0o755);
  fs.chmodSync(tx, 0o644);
  const hook = path.join(base, 'verified-done.mjs');
  fs.copyFileSync(SCRIPT, hook);
  const data = path.join(base, 'data');
  fs.mkdirSync(path.join(data, 'verified-done'), { recursive: true });
  for (const p of [proj, path.join(proj, 'src'), data, path.join(data, 'verified-done')]) fs.chmodSync(p, 0o777);
  const shCmd = `umask 0777; exec "${process.execPath}" "${hook}"`;
  const outs = [];
  for (let i = 0; i < 4; i++) {
    const args = IS_ROOT ? ['--reuid=65534', '--regid=65534', '--clear-groups', 'sh', '-c', shCmd] : ['-c', shCmd];
    const r = spawnSync(IS_ROOT ? 'setpriv' : 'sh', args, {
      input: JSON.stringify(stopInput(proj, tx, { stop_hook_active: i > 0, session_id: 'rb' })),
      encoding: 'utf8', timeout: 60000,
      env: { PATH: process.env.PATH, HOME: base, CLAUDE_PLUGIN_DATA: data },
    });
    assert.equal(r.status, 0, `harness failure: hook exited ${r.status}\n${r.stderr}`);
    assert.match(r.stderr, /verified-done: /, `harness failure: hook printed no note\n${r.stderr}`);
    outs.push(JSON.parse(r.stdout));
  }
  assert.ok(fs.readdirSync(path.join(data, 'verified-done')).some((f) => f.endsWith('.json')), 'harness failure: the hook never wrote a state file');
  for (const o of outs) {
    assert.equal(o.decision, undefined, `blocked although the count could not be read back: ${JSON.stringify(o)}`);
    assert.match(o.systemMessage, /could not record its block count/);
  }
});
