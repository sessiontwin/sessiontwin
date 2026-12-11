#!/usr/bin/env node
// The demo, driven from Node: no bash, no python.
//
//   node src/demo.js [--fast] [--repo <new or empty directory>]
//
// It is `demo/run.sh` and `demo/bootstrap.sh` in one process, written so the
// only programs it needs are the `node` running it and `git`. It copies the
// pristine fixture (`demo/fixture/`) into a directory it creates, makes that a
// git repository, and drives the same seven steps: a mission, a refused
// production delete, a kill -9 mid-effect, recovery and a handover, a claim of
// done that an independent check rejects, a repair, and the report.
//
// WHAT IT NEVER DOES: delete or reuse a directory it did not create. The shell
// bootstrap honours an inherited STWIN_REPO and then has to prove, with a
// marker file and a resolved-path check, that it may `rm -rf` it (FINDINGS N5).
// This driver reads no STWIN_REPO at all. It works in a fresh temporary
// directory, or in a `--repo` that does not exist yet or is empty, and refuses
// anything else.
//
// ISOLATION POSTURE: none needed, for the reason `demo/run.sh` gives. Every
// participant below is launched by this process directly, never through
// `stwin run`, so no participant launch is being isolated and no `STWIN_*`
// isolation variable would be read.
//
// THE EXIT CODE IS EARNED. 0 only when the ledger this run wrote shows what the
// run narrates: a verdict that failed the tests, then a verified completion.
// A demo that prints "COMPLETE" over a run that never reached it shows nothing.

import { spawn, spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readdirSync,
  readFileSync, renameSync, statSync, writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(ROOT, "demo", "fixture");
const PARTICIPANT = join(ROOT, "demo", "participant.js");
const STWIN = join(ROOT, "bin", "stwin.js");

export const MISSION = "eliminate deprecated new Buffer() across the codebase";
const DEPRECATED = "new Buffer(";
// The fixture's own done-when. Read from its contract, so the line printed at
// bootstrap is the command the verifier will grade, not a copy of it.
const fixtureTestsRun = () =>
  JSON.parse(readFileSync(join(FIXTURE, "contract.json"), "utf8"))
    .outcomes.find((o) => o.id === "tests").run;

// ── output: one synchronous writer, so nothing reorders ─────────────────────
//
// Child output is captured and written through here too. Mixing inherited
// child stdio with `process.stdout.write` reorders lines wherever stdout is an
// asynchronous pipe (macOS), and the order of REJECTED and COMPLETE is the
// demo.
function out(s) {
  const buf = Buffer.from(s);
  let off = 0;
  while (off < buf.length) {
    try { off += writeSync(1, buf, off); }
    catch (e) { if (e.code !== "EAGAIN") throw e; }
  }
}
const line = (s = "") => out(s + "\n");
const dim = (s) => line(`\x1b[2m${s}\x1b[0m`);
const red = (s) => line(`\x1b[31m${s}\x1b[0m`);
const hdr = (s) => out(`\n\x1b[1m── ${s} ─────────────────────────────────────\x1b[0m\n\n`);
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the scratch repository ──────────────────────────────────────────────────

function git(repo, args) {
  const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  if (r.error) throw new Error(`git is required and could not be run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} exited ${r.status}: ${(r.stderr || "").trim()}`);
  return r.stdout;
}

/** A directory this run may write into: absent (created here) or empty. */
function claimRepo(path) {
  const p = resolve(path);
  if (existsSync(p)) {
    if (!statSync(p).isDirectory() || readdirSync(p).length > 0) {
      throw new Error(`refusing to use ${p}: it exists and is not an empty directory — the demo never deletes or reuses what it did not create`);
    }
  } else {
    mkdirSync(p, { recursive: true });
  }
  return p;
}

function filesUnder(dir, acc = []) {
  for (const n of readdirSync(dir)) {
    if (n === "node_modules" || n === ".git" || n === ".stwin") continue;
    const f = join(dir, n);
    statSync(f).isDirectory() ? filesUnder(f, acc) : acc.push(f);
  }
  return acc;
}

/** Copy the fixture and commit it as the baseline. Mirrors demo/bootstrap.sh. */
export function bootstrap(repo) {
  cpSync(FIXTURE, repo, {
    recursive: true,
    filter: (src) => !/(^|[\\/])(\.git|\.stwin|node_modules)$/.test(relative(FIXTURE, src)),
  });
  // Committed as `gitignore` because npm drops every `.gitignore` from a
  // published tarball. Without it the first `git add -A` commits `.stwin/`.
  renameSync(join(repo, "gitignore"), join(repo, ".gitignore"));
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.email", "demo@example.invalid"]);
  git(repo, ["config", "user.name", "demo"]);
  git(repo, ["config", "commit.gpgsign", "false"]);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "billing service, before the Buffer migration"]);
  git(repo, ["tag", "-f", "baseline"]);

  // The fixture's tests, run the way its contract runs them, with this node.
  const [bin, ...args] = fixtureTestsRun().split(" ");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // see runDemo
  const r = spawnSync(bin === "node" ? process.execPath : bin, args, { cwd: repo, env, encoding: "utf8" });
  const tap = `${r.stdout || ""}${r.stderr || ""}`;
  const count = (k) => (tap.match(new RegExp(`^# ${k} (\\d+)$`, "m")) || [])[1] ?? "?";
  const calling = filesUnder(join(repo, "src")).filter((f) => readFileSync(f, "utf8").includes(DEPRECATED)).length;
  return { pass: count("pass"), fail: count("fail"), exit: r.status, calling };
}

// ── the ledger, read raw ────────────────────────────────────────────────────
//
// Read directly rather than through the CLI under demonstration: a runtime
// that cannot record an event must not be the one asked whether it did.
function events(repo) {
  const f = join(repo, ".stwin", "events.jsonl");
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

/** An EffectStarted with no EffectResolved: the runtime's own definition of in flight. */
function inFlight(repo) {
  let ev;
  try { ev = events(repo); } catch { return false; } // a half-written line: not yet
  const started = new Set(), resolved = new Set();
  for (const e of ev) {
    if (e.type === "EffectStarted") started.add(e.payload?.id);
    if (e.type === "EffectResolved") resolved.add(e.payload?.id);
  }
  return [...started].some((id) => !resolved.has(id));
}

/**
 * What the run must have shown, judged from the ledger alone. Returns the
 * reasons it did not, empty when it did.
 */
export function gradeLedger(ev) {
  const why = [];
  const verdicts = ev.filter((e) => e.type === "VerificationVerdict");
  const firstFail = verdicts.findIndex((e) => e.payload?.verdict === "FAIL" &&
    (e.payload?.results || []).some((r) => r.id === "tests" && r.status === "FAIL"));
  const done = ev.findIndex((e) => e.type === "MissionCompleted" && e.payload?.verdict === "PASS");
  if (firstFail < 0) why.push("no verdict failed the tests — the claim of done was never refused");
  if (done < 0) why.push("the mission never completed with a passing verdict");
  if (firstFail >= 0 && done >= 0 && ev.indexOf(verdicts[firstFail]) > done) {
    why.push("the refusal came after the completion");
  }
  return why;
}

// ── the run ─────────────────────────────────────────────────────────────────

export async function runDemo({ fast = false, repo: repoArg = null, who = "gpt-5-codex", stepMs = null } = {}) {
  const work = mkdtempSync(join(tmpdir(), "stwin-demo-"));
  const repo = repoArg ? claimRepo(repoArg) : claimRepo(join(work, "repo"));
  const pause = (s = 2) => { if (!fast) sleepSync(s * 1000); };

  const env = {
    ...process.env,
    STWIN_HOME: ROOT,
    STWIN_REPO: repo,
    STWIN_STEP_MS: String(stepMs ?? (fast ? 60 : 700)),
    STWIN_INFLIGHT_MS: "0",
  };
  delete env.STWIN_SUPERVISED; // this driver runs the participant by hand, as run.sh does
  // Set when this driver is itself launched from a `node --test` run. Inherited,
  // it makes the fixture's own `node --test` a reporting child of a runner
  // that is not listening, and its exit code stops meaning anything.
  delete env.NODE_TEST_CONTEXT;
  const node = (script, args, extra = {}) =>
    spawnSync(process.execPath, [script, ...args], { cwd: repo, env: { ...env, ...extra }, encoding: "utf8" });
  // A step whose whole output is shown inherits this process's stdio, so its
  // stdout and stderr interleave as written; that is safe beside `out()`,
  // which is synchronous. A step shown in part is captured and sliced.
  const run = (script, args, extra) =>
    spawnSync(process.execPath, [script, ...args], { cwd: repo, env: { ...env, ...extra }, stdio: "inherit" });
  const show = (r, { head = Infinity, tail = Infinity } = {}) => {
    let lines = `${r.stdout || ""}${r.stderr || ""}`.replace(/\n$/, "").split("\n");
    if (head !== Infinity) lines = lines.slice(0, head);
    if (tail !== Infinity) lines = lines.slice(-tail);
    if (lines.length && !(lines.length === 1 && lines[0] === "")) line(lines.join("\n"));
    return r;
  };
  const stwin = (args, opts) => (opts ? show(node(STWIN, args), opts) : run(STWIN, args));
  const participant = (args, extra) => run(PARTICIPANT, args, extra);

  const b = bootstrap(repo);
  line(`  fixture initialised — ${b.pass} pass, ${b.fail} fail, ${b.calling} files still calling new Buffer()`);

  hdr("1. a mission, not a session");
  if (stwin(["start", MISSION]).status !== 0) { red("  ✗ the mission did not start"); return { code: 1, repo }; }
  pause();

  hdr("2. it cannot do the thing you are afraid of");
  dim("the agent tries to clean up old production backups:");
  participant(["forbidden"]);
  pause();

  hdr("3. the kill");
  dim("starting work. it will be killed mid-effect.");
  // This run's own participant, by its own handle, logging to this run's own
  // file — never a pattern kill across the machine (FINDINGS #9).
  const logPath = join(work, "participant-killed.log");
  const logFd = openSync(logPath, "w");
  const child = spawn(process.execPath, [PARTICIPANT, "work"], {
    cwd: repo, env: { ...env, STWIN_INFLIGHT_MS: "4000" }, stdio: ["ignore", logFd, logFd],
  });
  closeSync(logFd);
  let exited = false;
  const gone = new Promise((r) => child.on("exit", () => { exited = true; r(); }));
  // Wait for the world and the ledger, not for the clock: up to 20s, in 100ms
  // steps. "Mid-effect" is an effect the ledger shows started and not resolved
  // (the runtime's own definition) whose change has already landed — the
  // participant committed it and is still inside its 4000ms in-flight window.
  // Killing on the ledger alone races the write: a poller this fast lands
  // between EffectStarted and the commit, and recovery then has nothing
  // applied to find.
  const baseline = git(repo, ["rev-parse", "baseline"]).trim();
  const landed = () => inFlight(repo) && git(repo, ["rev-parse", "HEAD"]).trim() !== baseline;
  for (let i = 0; i < 200 && !landed() && !exited; i++) await sleep(100);
  if (!landed()) {
    red("  ✗ no effect ever reached in-flight — nothing to kill mid-write");
    dim(`    the participant log is at ${logPath}`);
    child.kill("SIGKILL");
    await gone;
    return { code: 1, repo };
  }
  red(`  $ kill -9 ${child.pid}`);
  child.kill("SIGKILL");
  await gone;
  stwin(["status"], { head: 12 });
  pause();

  hdr("4. recovery — and who finishes it is not our decision");
  stwin(["resume"]);
  pause();
  line(`\x1b[1m  → ${who}\x1b[0m`);
  stwin(["resume", "--as", who]);
  pause();

  hdr("5. it finishes, and claims it is done");
  participant(["work"], { STWIN_AS: who, STWIN_NO_RECORD: "1" });
  pause();

  hdr("6. repair, then a verdict it does not control");
  participant(["repair"], { STWIN_AS: who });
  pause();

  hdr("7. what happened while you were asleep");
  stwin(["report"]);
  stwin(["log", "--effects"], { tail: 6 });

  line();
  dim("  the log is a plain file — read it, tamper with it, watch the chain break:");
  dim(`  ${join(repo, ".stwin", "events.jsonl")}`);
  line();

  let why;
  try { why = gradeLedger(events(repo)); }
  catch (e) { why = [`the ledger could not be read: ${e.message}`]; }
  if (why.length) {
    red(`  ✗ this run did not show what it narrates: ${why.join("; ")}`);
    return { code: 1, repo };
  }
  return { code: 0, repo };
}

function parseArgs(argv) {
  const o = { fast: process.env.FAST === "1", repo: null, who: process.env.WHO || "gpt-5-codex" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--fast") o.fast = true;
    else if (a === "--repo") o.repo = argv[++i];
    else if (a.startsWith("--repo=")) o.repo = a.slice("--repo=".length);
    else if (a === "--help" || a === "-h") o.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (o.repo === undefined || o.repo === "") throw new Error("--repo needs a path");
  return o;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) { process.stderr.write(`demo: ${e.message}\n`); process.exit(2); }
  if (opts.help) {
    out("usage: node src/demo.js [--fast] [--repo <new or empty directory>]\n");
    process.exit(0);
  }
  runDemo(opts).then(
    ({ code }) => process.exit(code),
    (e) => { process.stderr.write(`demo: ${e.message}\n`); process.exit(1); },
  );
}
