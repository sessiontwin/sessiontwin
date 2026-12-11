#!/usr/bin/env node
// SessionTwin Workforce: verified-done Stop / SubagentStop hook.
//
// When this session (or subagent) edited code under a project that declares a
// test command, run that command before letting the agent stop. If it fails,
// block the stop and name the failing tests. Never loops forever, never runs
// anything when no test command is detected, makes no network calls itself,
// and is time-boxed (it stops waiting DRAIN_MS after the test command exits or
// is killed, even if a process that left the group still holds the output
// pipes). Zero dependencies.
//
// What it is NOT: an independent verifier. It runs the project's own tests in
// the same checkout the agent edited, so a test the agent weakened still
// counts as passing.
//
// Configuration (environment variables):
//   WORKFORCE_VERIFIED_DONE=0               opt out: allow every stop, run nothing
//   WORKFORCE_VERIFIED_DONE_TIMEOUT=300     seconds for the whole test run (1..840)
//   WORKFORCE_VERIFIED_DONE_MAX_BLOCKS=3    consecutive blocks before giving up (1..8)

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
// Edits to these files alone do not count as "changed code".
export const DOC_EXTENSIONS = new Set(['.md', '.mdx', '.markdown', '.txt', '.rst', '.adoc']);
export const DEFAULT_TIMEOUT_S = 300;
export const MAX_TIMEOUT_S = 840; // hooks.json gives the hook 900s; leave room to report
export const DEFAULT_MAX_BLOCKS = 3;
// Output kept from a test run: the first HEAD_CAP and the last TAIL_CAP characters.
// Failing names are parsed from both ends, and the "last lines" shown to the
// agent come from the real end of the output, never from the middle.
export const HEAD_CAP = 1024 * 1024;
export const TAIL_CAP = 1024 * 1024;
// After SIGTERM, how long the test process group gets before SIGKILL.
export const KILL_GRACE_MS = 2000;
// After the test command exits, how long to keep reading output still in the
// pipes before answering anyway.
export const DRAIN_MS = 1000;
const NPM_PLACEHOLDER = /no test specified/i;

// ---------- configuration ----------

export function intSetting(raw, def, min, max) {
  // A non-numeric, empty or out-of-range value falls back to the default
  // instead of silently becoming NaN (which would disable the cap or timeout).
  if (raw === undefined || raw === null || String(raw).trim() === '') return def;
  const n = Number(String(raw).trim());
  if (!Number.isFinite(n) || !Number.isInteger(n)) return def;
  return Math.min(max, Math.max(min, n));
}

export function isOptedOut(env) {
  const v = env.WORKFORCE_VERIFIED_DONE;
  if (v === undefined) return false;
  return ['0', 'false', 'off', 'no'].includes(String(v).trim().toLowerCase());
}

// ---------- transcript: which files did this session edit? ----------

export function editedFilesFromTranscript(file) {
  // Returns { ok, files } where ok=false means the transcript could not be read.
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { ok: false, files: [] };
  }
  const files = [];
  for (const line of text.split('\n')) {
    if (!line.includes('tool_use')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const content = entry && entry.message && entry.message.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!block || block.type !== 'tool_use' || !EDIT_TOOLS.has(block.name)) continue;
      const input = block.input || {};
      const p = input.file_path || input.notebook_path;
      if (typeof p === 'string' && p) files.push(p);
    }
  }
  return { ok: true, files };
}

export function transcriptsFor(input) {
  if (input.hook_event_name === 'SubagentStop') {
    return input.agent_transcript_path ? [input.agent_transcript_path] : [];
  }
  const list = [];
  if (input.transcript_path) {
    list.push(input.transcript_path);
    // Subagents of this session write their own transcripts next to it.
    const dir = input.transcript_path.replace(/\.jsonl$/, '') + path.sep + 'subagents';
    try {
      for (const f of fs.readdirSync(dir)) if (f.endsWith('.jsonl')) list.push(path.join(dir, f));
    } catch { /* no subagents */ }
  }
  return list;
}

// ---------- test command detection (small and explicit) ----------

function readText(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return null; }
}

export function detectTestCommand(dir) {
  const pkgText = readText(path.join(dir, 'package.json'));
  if (pkgText !== null) {
    try {
      const pkg = JSON.parse(pkgText);
      const t = pkg && pkg.scripts && pkg.scripts.test;
      if (typeof t === 'string' && t.trim() && !NPM_PLACEHOLDER.test(t)) {
        return { kind: 'npm', cmd: 'npm', args: ['test'], label: 'npm test' };
      }
    } catch { /* unparseable package.json: not a declaration */ }
  }
  const pyproject = readText(path.join(dir, 'pyproject.toml'));
  const setupCfg = readText(path.join(dir, 'setup.cfg'));
  const toxIni = readText(path.join(dir, 'tox.ini'));
  if (
    fs.existsSync(path.join(dir, 'pytest.ini')) ||
    (pyproject && /^\[tool\.pytest\.ini_options\]/m.test(pyproject)) ||
    (setupCfg && /^\[tool:pytest\]/m.test(setupCfg)) ||
    (toxIni && /^\[pytest\]/m.test(toxIni))
  ) {
    return { kind: 'pytest', cmd: 'python3', args: ['-m', 'pytest', '-q', '-rf'], label: 'python3 -m pytest -q -rf' };
  }
  if (fs.existsSync(path.join(dir, 'go.mod'))) {
    return { kind: 'go', cmd: 'go', args: ['test', './...'], label: 'go test ./...' };
  }
  if (fs.existsSync(path.join(dir, 'Cargo.toml'))) {
    return { kind: 'cargo', cmd: 'cargo', args: ['test', '--offline'], label: 'cargo test --offline' };
  }
  for (const name of ['GNUmakefile', 'makefile', 'Makefile']) {
    const mk = readText(path.join(dir, name));
    if (mk !== null && /^test\s*:(?!=)/m.test(mk)) {
      return { kind: 'make', cmd: 'make', args: ['test'], label: 'make test' };
    }
  }
  return null;
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// For each edited code file under the session root, the nearest directory
// (walking up, never above the root) that declares a test command.
export function testRootsFor(files, sessionRoot) {
  const roots = new Map();
  const given = path.resolve(sessionRoot);
  const root = realPath(given);
  for (const f0 of files) {
    // A relative path is relative to the project directory as given.
    const f = realPath(path.resolve(given, f0));
    if (!isInside(f, root)) continue;
    if (DOC_EXTENSIONS.has(path.extname(f).toLowerCase())) continue;
    let dir = path.dirname(f);
    while (isInside(dir, root)) {
      const det = detectTestCommand(dir);
      if (det) {
        if (!roots.has(dir)) roots.set(dir, { dir, det, files: new Set() });
        roots.get(dir).files.add(f);
        break;
      }
      if (dir === root) break;
      dir = path.dirname(dir);
    }
  }
  return [...roots.values()];
}

export function fingerprint(files) {
  const h = createHash('sha256');
  for (const f of [...files].sort()) {
    let st = 'missing';
    try { const s = fs.statSync(f); st = `${s.size}:${s.mtimeMs}`; } catch { /* deleted */ }
    h.update(`${f}\0${st}\n`);
  }
  return h.digest('hex').slice(0, 16);
}

// ---------- running tests ----------

export function runTests(det, cwd, timeoutMs, extraEnv = {}) {
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      CI: 'true',
      // Keep package managers offline. The hook itself makes no network calls;
      // it cannot stop a test suite that opens sockets on its own.
      npm_config_offline: 'true',
      GOPROXY: 'off',
      CARGO_NET_OFFLINE: 'true',
      PIP_NO_INDEX: '1',
      ...extraEnv,
    };
    // Inherited from a parent `node --test`, this makes a child `node --test`
    // report through the parent's channel and exit 0 even when tests fail:
    // the check would silently stop being a check.
    delete env.NODE_TEST_CONTEXT;
    let head = '';
    let tailBuf = '';
    let total = 0;
    const collected = () => {
      const omitted = total - head.length - tailBuf.length;
      return omitted > 0 ? `${head}\n[... ${omitted} characters of output omitted ...]\n${tailBuf}` : head + tailBuf;
    };
    let child;
    try {
      child = spawn(det.cmd, det.args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ status: 'not-run', error: String(e && e.message || e), output: '' });
      return;
    }
    const append = (s) => {
      total += s.length;
      if (head.length < HEAD_CAP) {
        const room = HEAD_CAP - head.length;
        head += s.slice(0, room);
        s = s.slice(room);
      }
      if (s) {
        tailBuf += s;
        if (tailBuf.length > 2 * TAIL_CAP) tailBuf = tailBuf.slice(-TAIL_CAP);
      }
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    let timedOut = false;
    let settled = false;
    let killTimer = null;
    let drainTimer = null;
    let exitInfo = null;
    const killGroup = (sig) => {
      // Kill only our own child's process group, by pid.
      try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch { /* gone */ } }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      killTimer = setTimeout(() => killGroup('SIGKILL'), KILL_GRACE_MS);
    }, timeoutMs);
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status: 'not-run', error: e.code === 'ENOENT' ? `${det.cmd} not found` : String(e.message), output: collected() });
    });
    // 'close' waits for every holder of the output pipes. A process that left
    // the group (setsid, a daemon) can hold them open for as long as it lives,
    // which would make the time box a lie. So once the direct child has
    // exited, wait only DRAIN_MS for the pipes, then stop reading and answer.
    child.on('exit', (code, signal) => {
      exitInfo = { code, signal };
      drainTimer = setTimeout(() => finish(code, signal), DRAIN_MS);
    });
    child.on('close', (code, signal) => finish(exitInfo ? exitInfo.code : code, exitInfo ? exitInfo.signal : signal));
    function finish(code, signal) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (drainTimer) clearTimeout(drainTimer);
      try { child.stdout.destroy(); } catch { /* closed */ }
      try { child.stderr.destroy(); } catch { /* closed */ }
      // tailBuf may hold up to 2 * TAIL_CAP; trim it to the real tail.
      if (tailBuf.length > TAIL_CAP) tailBuf = tailBuf.slice(-TAIL_CAP);
      const out = collected();
      if (timedOut) {
        killGroup('SIGKILL'); // stragglers in the group
        if (killTimer) clearTimeout(killTimer);
        resolve({ status: 'timeout', code, signal, output: out });
        return;
      }
      if (code === 0) return resolve({ status: 'pass', code, output: out });
      if (code === 127) return resolve({ status: 'not-run', error: `${det.label}: command not found (exit 127)`, output: out });
      if (det.kind === 'pytest' && /No module named pytest/.test(out)) {
        return resolve({ status: 'not-run', error: 'pytest is not installed', output: out });
      }
      // Exit 5 is "collected no tests": nothing was checked, so it is not a pass.
      if (det.kind === 'pytest' && code === 5) return resolve({ status: 'not-run', error: 'pytest collected no tests (exit 5)', output: out });
      resolve({ status: 'fail', code, signal, output: out });
    }
  });
}

// ---------- failing test names ----------

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

export function failingTestNames(output) {
  const text = String(output || '').replace(ANSI, '').replace(/\r/g, '');
  const names = [];
  const add = (n) => {
    n = String(n || '').trim();
    if (n && n.length < 300 && !names.includes(n)) names.push(n);
  };
  for (const line of text.split('\n')) {
    let m;
    // node:test TAP and other TAP producers: "not ok 3 - name" (skip "# TODO"/"# SKIP")
    if ((m = /^\s*not ok \d+ - (.+?)(\s+#\s*(TODO|SKIP).*)?$/i.exec(line)) && !m[2]) { add(m[1]); continue; }
    // node:test spec reporter: "✖ name (1.23ms)"
    if ((m = /^\s*✖ (.+?)(?: \([\d.]+m?s\))?$/.exec(line))) {
      if (!/^failing tests:?$/i.test(m[1].trim())) add(m[1]);
      continue;
    }
    // pytest -rf: "FAILED tests/test_x.py::test_name - AssertionError"
    if ((m = /^FAILED (\S+)/.exec(line))) { add(m[1]); continue; }
    // go test: "--- FAIL: TestName (0.00s)"
    if ((m = /^\s*--- FAIL: (\S+)/.exec(line))) { add(m[1]); continue; }
    // cargo test: "test module::name ... FAILED"
    if ((m = /^test (\S+) \.\.\. FAILED$/.exec(line))) { add(m[1]); continue; }
    // jest: "  ● Suite › name"
    if ((m = /^\s*● (.+›.+)$/.exec(line))) { add(m[1]); continue; }
    // vitest: " FAIL  file > name" / " × name"
    if ((m = /^\s*FAIL\s+(\S.*>.*)$/.exec(line))) { add(m[1]); continue; }
    if ((m = /^\s*× (.+?)(?: \d+ms)?$/.exec(line))) { add(m[1]); continue; }
  }
  return names;
}

export function describeExit(code, signal) {
  if (code === null || code === undefined) return signal ? `was killed by ${signal}` : 'ended without an exit code';
  return `exited ${code}`;
}

function tail(output, lines = 15, chars = 1500) {
  const t = String(output || '').replace(ANSI, '').trimEnd().split('\n').slice(-lines).join('\n');
  return t.length > chars ? t.slice(-chars) : t;
}

// ---------- state (consecutive blocks, last green fingerprint) ----------

function stateDir(env) {
  return env.CLAUDE_PLUGIN_DATA
    ? path.join(env.CLAUDE_PLUGIN_DATA, 'verified-done')
    : path.join(os.tmpdir(), 'workforce-verified-done');
}

// One file per session AND per scope (main, or one subagent), so two
// subagents stopping at the same moment cannot overwrite each other's count.
export function stateFile(env, sessionId, scope = 'main') {
  const safe = (s, n) => String(s).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, n);
  return path.join(stateDir(env), `${safe(sessionId || 'no-session', 120)}__${safe(scope, 80)}.json`);
}

function loadState(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { blocks: Number.isInteger(s.blocks) ? s.blocks : 0, green: s.green || {}, last: s.last || {} };
  } catch {
    return { blocks: 0, green: {}, last: {} };
  }
}

// Returns true only when the state was written AND reads back as written.
// The block count lives here: a count that was not stored is a loop cap that
// does not exist, so callers must not block when this returns false.
// (Claude Code's own cap of consecutive stop-hook continuations resets every
// time Claude calls a tool, so it is no backstop for a hook that makes Claude
// go and fix code.)
function saveState(file, state) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
    return loadState(file).blocks === state.blocks;
  } catch {
    return false;
  }
}

// ---------- paths ----------

// Resolve symlinks, so that a project directory reached through a link and an
// edit recorded at the real path (or the other way round) are compared as the
// same place. A path that does not exist (a deleted file) resolves through its
// nearest existing ancestor.
export function realPath(p) {
  const abs = path.resolve(p);
  const rest = [];
  let cur = abs;
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...rest);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      rest.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

// ---------- decision ----------

// Returns { output: object|null, note: string } where output is the JSON the
// hook prints to stdout (null = allow silently) and note goes to stderr.
export async function decide(input, env = process.env) {
  if (isOptedOut(env)) return { output: null, note: 'skip: WORKFORCE_VERIFIED_DONE disables this hook' };
  const event = input.hook_event_name || 'Stop';
  const scope = event === 'SubagentStop' ? `agent:${input.agent_id || 'unknown'}` : 'main';
  const timeoutS = intSetting(env.WORKFORCE_VERIFIED_DONE_TIMEOUT, DEFAULT_TIMEOUT_S, 1, MAX_TIMEOUT_S);
  const maxBlocks = intSetting(env.WORKFORCE_VERIFIED_DONE_MAX_BLOCKS, DEFAULT_MAX_BLOCKS, 1, 8);
  const sessionRoot = env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const realRoot = realPath(sessionRoot);
  // A stop that a stop hook caused (the agent is being made to fix things)
  // versus the first stop of a new turn.
  const continued = Boolean(input.stop_hook_active);

  const sFile = stateFile(env, input.session_id, scope);
  const state = loadState(sFile);
  // A stop that was not caused by a stop hook starts a fresh streak.
  if (!continued) state.blocks = 0;
  const streak = state.blocks;

  // Which files did this agent edit?
  const transcripts = transcriptsFor(input);
  let files = [];
  let readable = false;
  for (const t of transcripts) {
    const r = editedFilesFromTranscript(t);
    if (r.ok) { readable = true; files = files.concat(r.files); }
  }
  if (!readable && event === 'SubagentStop') {
    // Claude Code also fires SubagentStop for its own internal agents, which
    // may have no transcript of their own. Nothing to verify there.
    saveState(sFile, state);
    return { output: null, note: 'skip: subagent transcript not readable' };
  }
  if (!readable) {
    saveState(sFile, state);
    const msg = 'verified-done: could not read the session transcript, so it could not tell whether code changed. Tests were NOT run; this stop is unverified.';
    return { output: { systemMessage: msg }, note: msg };
  }

  const roots = testRootsFor(files, sessionRoot);
  if (roots.length === 0) {
    saveState(sFile, state);
    const why = files.length === 0 ? 'no file edits in this session' : 'no test command detected for the edited files';
    return { output: null, note: `skip: ${why}` };
  }

  const deadline = Date.now() + timeoutS * 1000;
  const failures = [];
  const notes = [];
  for (const r of roots) {
    const fp = fingerprint(r.files);
    const rel = path.relative(realRoot, r.dir) || '.';
    if (state.green[r.dir] === fp) { notes.push(`${rel}: already green for these edits`); continue; }
    // The transcript holds the whole session. At the first stop of a new turn,
    // a root whose edited files have not changed since this agent's last stop
    // was already checked then (red at the cap, timed out, could not run):
    // this turn edited nothing there, so there is nothing new to check.
    const last = state.last[r.dir];
    if (!continued && last && last.fp === fp) {
      notes.push(`${rel}: no edits since this agent's last stop (tests then: ${last.outcome}); skipped`);
      continue;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      state.last[r.dir] = { fp, outcome: 'not run, time budget used up' };
      notes.push(`${rel}: not run, time budget used up; NOT verified`);
      continue;
    }
    const res = await runTests(r.det, r.dir, remaining);
    state.last[r.dir] = { fp, outcome: res.status === 'not-run' ? 'could not run' : res.status };
    if (res.status === 'pass') {
      state.green[r.dir] = fp;
      notes.push(`${rel}: \`${r.det.label}\` passed`);
    } else if (res.status === 'fail') {
      delete state.green[r.dir];
      failures.push({ rel, det: r.det, code: res.code, signal: res.signal, names: failingTestNames(res.output), output: res.output });
    } else if (res.status === 'timeout') {
      notes.push(`${rel}: \`${r.det.label}\` timed out after ${timeoutS}s and was stopped; NOT verified`);
    } else {
      notes.push(`${rel}: \`${r.det.label}\` could not run (${res.error}); NOT verified`);
    }
  }

  const unverified = notes.filter((n) => /NOT verified/.test(n));
  if (failures.length === 0) {
    state.blocks = 0;
    saveState(sFile, state);
    if (unverified.length) {
      const msg = `verified-done: ${unverified.join('; ')}.`;
      return { output: { systemMessage: msg }, note: msg };
    }
    return { output: null, note: `allow: ${notes.join('; ')}` };
  }

  const summary = failures.map((f) => {
    const shown = f.names.slice(0, 10);
    const more = f.names.length > shown.length ? ` (+${f.names.length - shown.length} more)` : '';
    const what = shown.length
      ? `failing: ${shown.join('; ')}${more}`
      : `no test names recognised; last lines:\n${tail(f.output)}`;
    return `${f.rel}: \`${f.det.label}\` ${describeExit(f.code, f.signal)}, ${what}`;
  }).join('\n');

  if (streak >= maxBlocks) {
    state.blocks = 0;
    saveState(sFile, state);
    const msg = `verified-done: tests still failing after ${maxBlocks} blocked stops; letting the agent stop. Do not treat this work as done.\n${summary}`;
    return { output: { systemMessage: msg }, note: msg };
  }

  state.blocks = streak + 1;
  if (!saveState(sFile, state)) {
    // Refuse loudly rather than block without a cap: a block that could not
    // be counted would be followed by another "block 1", forever.
    const msg =
      `verified-done: tests FAIL, but the hook could not record its block count (state file ${sFile} could not be written and read back), ` +
      `so it cannot cap its blocks and is not blocking. Do not treat this work as done.\n${summary}`;
    return { output: { systemMessage: msg }, note: msg };
  }
  const reason =
    `verified-done (block ${streak + 1} of ${maxBlocks}): you changed code and the project's tests fail.\n${summary}\n` +
    'Fix the code (or the test, if the test is what is wrong and you say why) and run the tests yourself before finishing.';
  return { output: { decision: 'block', reason }, note: `block ${streak + 1}/${maxBlocks}` };
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  let input;
  try {
    input = JSON.parse(await readStdin() || '{}');
  } catch (e) {
    // Malformed input: say so loudly, but do not trap the agent.
    process.stdout.write(JSON.stringify({ systemMessage: `verified-done: unreadable hook input (${e.message}); tests were NOT run.` }) + '\n');
    process.stderr.write('verified-done: unreadable hook input\n');
    return;
  }
  const { output, note } = await decide(input, process.env);
  if (note) process.stderr.write(/^verified-done:/.test(note) ? `${note}\n` : `verified-done: ${note}\n`);
  if (output) process.stdout.write(JSON.stringify(output) + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    () => process.exit(0),
    (e) => {
      process.stdout.write(JSON.stringify({ systemMessage: `verified-done: internal error (${e && e.message}); tests were NOT verified.` }) + '\n');
      process.exit(0);
    },
  );
}
