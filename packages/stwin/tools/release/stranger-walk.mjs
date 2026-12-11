#!/usr/bin/env node
// stranger-walk — time a stranger's first walk: install → REJECTED → COMPLETE.
//
//   node tools/release/stranger-walk.mjs [--repo <dir>] [--node <path>]...
//                                        [--budget-s 60] [--timeout-s 600]
//                                        [--keep] [--json]
//   node tools/release/stranger-walk.mjs --self-test
//
// This is metric L1 of the open-source plan: from the moment `npm install`
// starts to the moment the demo prints `✓ COMPLETE`, on a machine that has
// never seen this package. The walk:
//
//   1. npm pack                  the package at --repo (default: two levels up),
//                                into a temporary directory, never into the repo
//   2. npm install -g --prefix   that tarball, into a fresh temporary prefix,
//                                with a fresh, empty HOME and no git identity
//   3. stwin demo --fast         the installed bin, from an empty directory
//   4. print                     the time to the first `✗ REJECTED` and to the
//                                first `✓ COMPLETE`, both measured from the
//                                start of the install, plus the Node version
//
// One walk per --node (default: the node running this script). The install
// uses the npm beside that node when there is one, so a walk on Node 18 is an
// install by Node 18's npm too.
//
// WHAT "A STRANGER" MEANS HERE, and only this:
//   - the child environment is built from an allowlist (PATH, locale,
//     terminal, proxy and CA variables), and TMPDIR points inside the walk. No STWIN_*, npm_*, GIT_* or NODE_*
//     variable from this shell reaches the walk, so neither a same-uid opt-in
//     nor an `npm run` context can make the walk easier than a stranger's;
//   - HOME and XDG_CONFIG_HOME are new empty directories, so there is no
//     ~/.npmrc, no npm cache and no ~/.gitconfig;
//   - GIT_CONFIG_NOSYSTEM=1 drops /etc/gitconfig, and user.useConfigOnly=true
//     forbids git from guessing a name from the passwd entry and hostname. Any
//     commit the package makes without setting its own identity fails. The walk
//     checks this before it starts: `git config user.email` must exit 1.
//   - PATH is the chosen node's directory first, then this shell's PATH, so the
//     bin's `#!/usr/bin/env node` resolves to the node under test.
// It is NOT a clean machine: the same kernel, the same git, the same network.
// A walk on this machine says nothing about macOS or Windows; the summary says
// so for every platform it did not run on.
//
// The walk only reports a marker the demo printed; it does not judge the run.
// The demo's own exit code is its verdict on the ledger it wrote (src/demo.js),
// and a walk passes only when that exit code is 0 AND `✗ REJECTED` came before
// `✓ COMPLETE` in the output. "Before" is a position in the output, not a time:
// two markers that arrive in one pipe read share a timestamp, so the order is
// decided by where each one sits in the reassembled text. A COMPLETE with no
// REJECTED before it, or a demo that exits 0 without printing either, is a
// failed walk, not a fast one.
//
// THE TIMEOUT BOUNDS THE WALK, not just one process. `stwin demo` runs
// src/demo.js as a child, so killing the bin alone leaves the driver alive and
// holding the output pipe open. Each stage (install, demo) is therefore started
// as the leader of its own process group, and the timeout kills the whole group.
// Two cases are bounded separately:
//   - the stage's own process exits but something it started keeps the output
//     open: the walk waits --drain (3s), then kills the group and moves on, and
//     the walk fails ("a process kept the output open");
//   - a process left its group (setsid) and cannot be reached by a group kill:
//     the walk still stops reading after the drain and resolves; that process is
//     named as not killed. No stage can hold the walk past timeout + drain.
// Anything still alive in a stage's group when the stage ends is killed, and a
// demo that leaves processes behind fails the walk: a stranger's machine would
// keep them.
//
// Exit codes:
//   0  every walk reached REJECTED then COMPLETE, demo exit 0, within --budget-s
//   1  a walk failed, or reached COMPLETE over budget (L1: "over 60s, or
//      failing: fix install before any promotion"); for --self-test, a case failed
//   2  usage error; nothing was run
//   3  NOT_MEASURED: a prerequisite (npm, git, a --node binary, a POSIX
//      platform) is missing, so no walk could be timed
//
// It writes only inside one temporary directory it creates (the demo's own
// temporary directory included, through TMPDIR). After a passing run it removes
// the directory unless --keep is given. After a failed run it keeps only the
// *.log files (a few kB) and prints the path, so repeated failing runs leave
// logs behind, not tarballs and installed trees; --keep keeps everything.
//
// --self-test runs this file's own planted defects: the ordering, marker and
// environment rules on fixed inputs, and the timeout against fake bins that
// hang in a grandchild, orphan a pipe-holder, and escape their process group.
// It installs nothing and needs only node.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

// The two markers the demo's story turns on, exactly as bin/stwin.js prints
// them (`✗ REJECTED` from a refused completion, `✓ COMPLETE` from a verified
// one). Matched after ANSI colour is stripped. Matching the bare word would
// count a mention of REJECTED.md as a refusal.
export const REJECTED_RE = /✗ REJECTED\b/;
export const COMPLETE_RE = /✓ COMPLETE\b/;
export const CHAIN_RE = /\bchain intact\b/;

export const DEFAULT_DRAIN_MS = 3000;

const ENV_ALLOW = [
  "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ",
  "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
];

function usage() {
  return "usage: node tools/release/stranger-walk.mjs [--repo <dir>] [--node <path>]... " +
    "[--budget-s 60] [--timeout-s 600] [--keep] [--json]\n" +
    "       node tools/release/stranger-walk.mjs --self-test\n";
}

export function parseArgs(argv) {
  const o = { repo: resolve(HERE, "..", ".."), nodes: [], budgetS: 60, timeoutS: 600, keep: false, json: false, help: false, selfTest: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    const num = () => {
      const v = Number(val());
      if (!Number.isFinite(v) || v <= 0) throw new Error(`${a} needs a positive number`);
      return v;
    };
    if (a === "--repo") o.repo = resolve(val());
    else if (a === "--node") o.nodes.push(resolve(val()));
    else if (a === "--budget-s") o.budgetS = num();
    else if (a === "--timeout-s") o.timeoutS = num();
    else if (a === "--keep") o.keep = true;
    else if (a === "--json") o.json = true;
    else if (a === "--self-test") o.selfTest = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (o.nodes.length === 0) o.nodes.push(process.execPath);
  return o;
}

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
const fmt = (ms) => (ms === null || ms === undefined ? "—" : `${(ms / 1000).toFixed(1)}s`);

function which(cmd, env = process.env) {
  for (const d of (env.PATH || "").split(delimiter)) {
    if (!d) continue;
    const p = join(d, cmd);
    if (existsSync(p)) return p;
  }
  return null;
}

function versionOf(bin, args = ["--version"], env = process.env) {
  const r = spawnSync(bin, args, { encoding: "utf8", env, timeout: 30_000 });
  if (r.error || r.status !== 0) return null;
  return (r.stdout || "").trim().split("\n")[0];
}

/** The stranger's environment: an allowlist, a fresh HOME, no git identity. */
export function strangerEnv({ home, tmp, nodeDir, basePath = process.env.PATH || "" }) {
  const env = {};
  for (const k of ENV_ALLOW) if (process.env[k] !== undefined) env[k] = process.env[k];
  env.HOME = home;
  // The demo makes its own temporary directory (src/demo.js); pointing TMPDIR
  // inside the walk keeps every byte the walk causes under one directory.
  env.TMPDIR = env.TEMP = env.TMP = tmp;
  env.XDG_CONFIG_HOME = join(home, ".config");
  env.PATH = [nodeDir, ...basePath.split(delimiter).filter((d) => d && d !== nodeDir)].join(delimiter);
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_COUNT = "1";
  env.GIT_CONFIG_KEY_0 = "user.useConfigOnly";
  env.GIT_CONFIG_VALUE_0 = "true";
  if (!env.TERM) env.TERM = "dumb";
  return env;
}

/**
 * Reads a run's output as it arrives and records, for each marker, the first
 * time it was seen AND its position in the output. Fed whole chunks per
 * stream; lines are reassembled per stream, so a marker split across two
 * chunks is still seen, at the time its line completed.
 *
 * The position is the offset of the match in the ANSI-stripped output, with
 * lines counted in the order they completed. Time cannot order two markers
 * that arrive in one read (they share `now`); the position always can.
 */
export function markerClock(t0) {
  const seen = { rejected: null, complete: null, rejectedPos: null, completePos: null, chain: false };
  const pending = new Map();
  let offset = 0;
  const scanLine = (line, now) => {
    const t = stripAnsi(line);
    const r = REJECTED_RE.exec(t);
    if (seen.rejectedPos === null && r) { seen.rejected = now - t0; seen.rejectedPos = offset + r.index; }
    const c = COMPLETE_RE.exec(t);
    if (seen.completePos === null && c) { seen.complete = now - t0; seen.completePos = offset + c.index; }
    if (CHAIN_RE.test(t)) seen.chain = true;
    offset += t.length + 1;
  };
  return {
    seen,
    feed(chunk, now, stream = "out") {
      let buf = (pending.get(stream) || "") + chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        scanLine(buf.slice(0, nl), now);
        buf = buf.slice(nl + 1);
      }
      pending.set(stream, buf);
    },
    end(now) {
      for (const [k, buf] of pending) if (buf) scanLine(buf, now);
      pending.clear();
    },
  };
}

/** Grade one walk from what it saw. Returns the reasons it failed, empty when it passed. */
export function gradeWalk(w, budgetMs) {
  const { installStatus, installTimedOut, demoStatus, timedOut, rejected, complete, rejectedPos, completePos, heldOpen, leftovers, escaped } = w;
  const why = [];
  if (installTimedOut) why.push("npm install was killed at the timeout");
  else if (installStatus !== 0) why.push(`npm install exited ${installStatus}`);
  if (installStatus === 0) {
    if (timedOut) why.push("the demo was killed at the timeout");
    if (demoStatus !== 0 && !timedOut) why.push(`the demo exited ${demoStatus}`);
    if (heldOpen) why.push("a process kept the demo's output open after the demo exited");
    if (leftovers) why.push("the demo left processes running in its process group (killed)");
    if (escaped) why.push("a process outside the demo's process group still held its output; it was NOT killed");
    if (rejected === null || rejected === undefined) why.push("no ✗ REJECTED was printed — the claim of done was never refused on screen");
    if (complete === null || complete === undefined) why.push("no ✓ COMPLETE was printed");
    const both = rejectedPos !== null && rejectedPos !== undefined && completePos !== null && completePos !== undefined;
    if (both && !(rejectedPos < completePos)) why.push("✓ COMPLETE came before ✗ REJECTED");
    if (complete !== null && complete !== undefined && complete > budgetMs) why.push(`COMPLETE at ${fmt(complete)} is over the ${budgetMs / 1000}s budget`);
  }
  return why;
}

/**
 * Is any LIVE process left in this process group? Signal 0 answers yes for a
 * zombie too, and an orphan killed in a container whose PID 1 does not reap
 * stays a zombie; so on Linux the group's members are read from /proc and
 * zombies are skipped. Elsewhere signal 0 is the answer.
 */
function groupAlive(pgid) {
  try { process.kill(-pgid, 0); } catch { return false; }
  if (process.platform !== "linux") return true;
  try {
    for (const name of readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      let stat;
      try { stat = readFileSync(`/proc/${name}/stat`, "utf8"); } catch { continue; }
      // pid (comm) state ppid pgrp ...; comm may hold spaces and parens.
      const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (Number(f[2]) === pgid && f[0] !== "Z") return true;
    }
    return false;
  } catch { return true; }
}
function killGroup(pid, sig = "SIGKILL") {
  try { process.kill(-pid, sig); } catch { /* group already empty */ }
}

/**
 * Run one stage as the leader of its own process group, bounded.
 *
 * Resolves when the output closes; or `drainMs` after the stage's own process
 * exits if something still holds the output open; or `drainMs` after the
 * timeout's group kill if even that did not close it. Whatever is left in the
 * group when it resolves is killed. It never resolves later than
 * timeoutMs + drainMs (plus scheduling).
 */
export function runBounded(bin, args, { cwd, env, timeoutMs, drainMs = DEFAULT_DRAIN_MS, onData = () => {} }) {
  return new Promise((res) => {
    const chunks = [];
    const t0 = performance.now();
    let child;
    try {
      child = spawn(bin, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    } catch (e) {
      res({ status: null, timedOut: false, heldOpen: false, leftovers: false, escaped: false, out: `spawn failed: ${e.message}\n`, ms: 0, end: performance.now() });
      return;
    }
    let timedOut = false, heldOpen = false, escaped = false, exited = false, exitCode = null, settled = false;
    let drainTimer = null, hardTimer = null;
    const pid = child.pid;

    const finish = (how) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); clearTimeout(drainTimer); clearTimeout(hardTimer);
      const end = performance.now();
      let leftovers = false;
      if (pid !== undefined && groupAlive(pid)) { leftovers = true; killGroup(pid); }
      if (how === "drain" || how === "hard") {
        // The output is still open. If the group kill above reached the holder,
        // that was the group; if nothing was left in the group, the holder left
        // it (setsid) and cannot be reached from here.
        if (!leftovers) escaped = true;
        heldOpen = true;
      }
      child.stdout.destroy(); child.stderr.destroy();
      child.removeAllListeners();
      child.on("error", () => {});
      res({ status: exitCode, timedOut, heldOpen, leftovers, escaped, out: chunks.join(""), ms: end - t0, end });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      if (pid !== undefined) killGroup(pid);
      try { child.kill("SIGKILL"); } catch { /* gone */ }
      hardTimer = setTimeout(() => finish("hard"), drainMs);
    }, timeoutMs);

    const onChunk = (stream) => (d) => { const s = d.toString("utf8"); chunks.push(s); onData(s, performance.now(), stream); };
    child.stdout.on("data", onChunk("out"));
    child.stderr.on("data", onChunk("err"));
    child.on("error", (e) => { chunks.push(`\n[stranger-walk] spawn failed: ${e.message}\n`); finish("error"); });
    child.on("exit", (code, signal) => {
      exited = true;
      exitCode = code ?? (signal ? `signal ${signal}` : null);
      if (!timedOut) drainTimer = setTimeout(() => finish("drain"), drainMs);
    });
    child.on("close", () => finish("close"));
    void exited;
  });
}

/** Run the installed bin, stamping markers against the clock that started at install. */
async function timedDemo(bin, args, { cwd, env, t0, timeoutMs, logPath, drainMs }) {
  const clock = markerClock(t0);
  const r = await runBounded(bin, args, { cwd, env, timeoutMs, drainMs, onData: (s, now, stream) => clock.feed(s, now, stream) });
  clock.end(r.end);
  writeFileSync(logPath, r.out);
  return { status: r.status, timedOut: r.timedOut, heldOpen: r.heldOpen, leftovers: r.leftovers, escaped: r.escaped, end: r.end - t0, out: r.out, ...clock.seen };
}

async function walkOne({ node, tgz, root, idx, opts }) {
  const w = { node, ok: false, why: [] };
  if (!existsSync(node)) { w.notMeasured = `no node binary at ${node}`; return w; }
  const nodeDir = dirname(node);
  w.nodeVersion = versionOf(node);
  if (!w.nodeVersion) { w.notMeasured = `${node} --version failed`; return w; }

  const base = join(root, `walk-${idx}`);
  const home = join(base, "home"), prefix = join(base, "prefix"), cwd = join(base, "cwd"), tmp = join(base, "tmp");
  for (const d of [home, prefix, cwd, tmp]) mkdirSync(d, { recursive: true });
  const env = strangerEnv({ home, tmp, nodeDir });
  w.home = home;

  const npm = existsSync(join(nodeDir, "npm")) ? join(nodeDir, "npm") : which("npm", env);
  if (!npm) { w.notMeasured = "no npm beside that node or on PATH"; return w; }
  w.npmVersion = versionOf(npm, ["--version"], env);

  // No git identity, checked rather than assumed.
  const ident = spawnSync("git", ["config", "user.email"], { cwd, env, encoding: "utf8", timeout: 30_000 });
  const identStatus = ident.error ? null : ident.status;
  w.gitIdentity = identStatus === 1 ? "none" : `PRESENT (git config user.email exit ${identStatus}: ${(ident.stdout || "").trim()})`;
  if (identStatus !== 1) {
    w.why.push("a git identity reached the walk, so it is not a stranger's");
    return w;
  }

  const timeoutMs = opts.timeoutS * 1000;
  const t0 = performance.now();
  const inst = await runBounded(npm, ["install", "-g", "--prefix", prefix, "--no-audit", "--no-fund", tgz], { cwd, env, timeoutMs, drainMs: opts.drainMs });
  w.install = inst.end - t0;
  w.installStatus = inst.status;
  w.installTimedOut = inst.timedOut;
  writeFileSync(join(base, "install.log"), inst.out);

  const bin = join(prefix, "bin", "stwin");
  let demo = { status: null, timedOut: false, rejected: null, complete: null, rejectedPos: null, completePos: null, chain: false, out: "" };
  if (inst.status === 0 && !inst.timedOut) {
    if (!existsSync(bin)) {
      w.why.push(`npm install exited 0 but put no stwin at ${bin}`);
    } else {
      demo = await timedDemo(bin, ["demo", "--fast"], {
        cwd, env, t0, timeoutMs, drainMs: opts.drainMs, logPath: join(base, "demo.log"),
      });
    }
  }
  Object.assign(w, {
    demoStatus: demo.status, timedOut: demo.timedOut, heldOpen: !!demo.heldOpen, leftovers: !!demo.leftovers, escaped: !!demo.escaped,
    rejected: demo.rejected, complete: demo.complete, rejectedPos: demo.rejectedPos, completePos: demo.completePos,
    chain: demo.chain, end: demo.end ?? null,
    log: join(base, "demo.log"), installLog: join(base, "install.log"),
  });
  w.tail = stripAnsi(demo.out || inst.out).trimEnd().split("\n").slice(-15);
  w.why.push(...gradeWalk(
    { installStatus: inst.status, installTimedOut: inst.timedOut, demoStatus: demo.status, timedOut: demo.timedOut,
      heldOpen: demo.heldOpen, leftovers: demo.leftovers, escaped: demo.escaped,
      rejected: demo.rejected, complete: demo.complete, rejectedPos: demo.rejectedPos, completePos: demo.completePos },
    opts.budgetS * 1000,
  ));
  w.ok = w.why.length === 0;
  return w;
}

function pack(repo, root) {
  const dest = join(root, "pack");
  mkdirSync(dest, { recursive: true });
  const t0 = performance.now();
  // The maintainer's side of the walk: packed with this shell's npm and env,
  // exactly as `npm publish` would pack it. Only the install is a stranger's.
  const r = spawnSync("npm", ["pack", "--json", "--pack-destination", dest], { cwd: repo, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 300_000 });
  const ms = performance.now() - t0;
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  if (r.error || r.status !== 0) return { ok: false, ms, why: `npm pack exited ${r.error ? r.error.message : r.status}: ${out.trim().split("\n").slice(-5).join(" | ")}` };
  let info;
  try {
    const s = (r.stdout || "").slice((r.stdout || "").indexOf("["));
    info = JSON.parse(s)[0];
  } catch (e) { return { ok: false, ms, why: `npm pack --json could not be read: ${e.message}` }; }
  const tgz = join(dest, info.filename.replace(/^@[^/]+\//, "").replace(/\//g, "-"));
  if (!existsSync(tgz)) return { ok: false, ms, why: `npm pack reported ${info.filename} but ${tgz} is not there` };
  const has = (p) => (info.files || []).some((f) => f.path === p);
  return {
    ok: true, ms, tgz, name: info.name, version: info.version, entries: info.entryCount, size: info.size,
    hasDemoDriver: has("src/demo.js"), hasFixture: (info.files || []).some((f) => f.path.startsWith("demo/fixture/")),
  };
}

/** After a failed run: keep the *.log files, drop tarballs, installed trees and demo repos. */
function pruneToLogs(root) {
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) {
        if (/^walk-\d+$/.test(name)) walk(p);
        else rmSync(p, { recursive: true, force: true });
      } else if (!name.endsWith(".log")) {
        rmSync(p, { force: true });
      }
    }
  };
  try { walk(root); } catch { /* best effort: the logs are what matter */ }
}

function report(res, opts) {
  const L = [];
  const p = res.pack;
  L.push(`stranger-walk · ${res.platform} ${res.arch} · git ${res.git ?? "?"}`);
  if (!p) {
    L.push("  NOT_MEASURED — " + res.notMeasured);
    return L.join("\n");
  }
  if (!p.ok) {
    L.push(`  npm pack FAILED (${fmt(p.ms)}): ${p.why}`);
  } else {
    L.push(`  packed   ${p.name}@${p.version} · ${p.entries} files · ${(p.size / 1024).toFixed(0)} kB · ${fmt(p.ms)} (maintainer side, not on the L1 clock)`);
    if (!p.hasDemoDriver) L.push("           src/demo.js is NOT in the tarball — `stwin demo` cannot run from this package");
    if (!p.hasFixture) L.push("           demo/fixture/ is NOT in the tarball — the demo has nothing to copy");
  }
  for (const w of res.walks) {
    L.push("");
    L.push(`walk · node ${w.nodeVersion ?? "?"} (${w.node}) · npm ${w.npmVersion ?? "?"}`);
    if (w.notMeasured) { L.push(`  NOT_MEASURED — ${w.notMeasured}`); continue; }
    L.push(`  HOME      fresh and empty · git identity: ${w.gitIdentity}`);
    if (w.installStatus === undefined) { L.push(`  FAIL — ${w.why.join("; ")}`); continue; }
    L.push(`  install   ${fmt(w.install)} · exit ${w.installStatus ?? "—"}${w.installTimedOut ? " (killed at timeout)" : ""}`);
    L.push(`  REJECTED  ${w.rejected === null ? "never printed" : `${fmt(w.rejected)} after install start`}`);
    L.push(`  COMPLETE  ${w.complete === null ? "never printed" : `${fmt(w.complete)} after install start`}`);
    L.push(`  demo      exit ${w.demoStatus ?? "—"}${w.timedOut ? " (killed at timeout)" : ""} · chain intact ${w.chain ? "printed" : "not printed"} · ended ${fmt(w.end)}`);
    if (w.ok) {
      L.push(`  L1        MET — install → REJECTED → COMPLETE in ${fmt(w.complete)} (budget ${opts.budgetS}s)`);
    } else {
      L.push(`  L1        NOT MET — ${w.why.join("; ")}`);
      L.push(`  log       ${w.log}`);
      for (const t of w.tail) L.push(`  | ${t}`);
    }
  }
  L.push("");
  L.push("coverage");
  const majors = new Set(res.walks.filter((w) => w.nodeVersion && !w.notMeasured).map((w) => Number(w.nodeVersion.replace(/^v/, "").split(".")[0])));
  L.push(`  node majors walked: ${majors.size ? [...majors].sort((a, b) => a - b).join(", ") : "none"}`);
  if (!majors.has(18)) {
    const low = majors.size ? Math.min(...majors) : null;
    L.push(`  Node 18: NOT_MEASURED — no Node 18 walk in this run; package.json engines says >=18, ` +
      (low === null ? "and no major was walked at all" : `so every major below ${low} is unmeasured`));
  }
  for (const plat of ["linux", "darwin", "win32"]) {
    if (plat !== res.platform) L.push(`  ${plat}: NOT_MEASURED — this run was on ${res.platform}`);
  }
  L.push("");
  L.push(`verdict: ${res.verdict}${res.keptAt ? ` · ${res.keptWhat} kept at ${res.keptAt}` : ""}`);
  return L.join("\n");
}

// ---------------------------------------------------------------------------
// --self-test: the planted defects, runnable. Each case states the defect it
// plants and what the walker must do with it.

function pidAlive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  // A killed process whose parent has not reaped it yet still answers signal
  // 0. On Linux, a zombie is dead for this purpose.
  try { return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return true; }
}

async function waitFor(pred, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return pred();
}

export async function selfTest() {
  const results = [];
  const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); };
  const B = 60_000;
  const graded = (text, extra = {}) => {
    const c = markerClock(0);
    for (const [chunk, now, stream] of text) c.feed(chunk, now, stream);
    c.end(9999);
    return { seen: c.seen, why: gradeWalk({ installStatus: 0, demoStatus: 0, timedOut: false, ...c.seen, ...extra }, B) };
  };
  const hasOrder = (why) => why.some((x) => x.includes("came before"));

  // Ordering by position, not time.
  {
    const g = graded([["✓ COMPLETE\n✗ REJECTED\n", 1000]]);
    check("COMPLETE then REJECTED in ONE read is flagged", hasOrder(g.why), JSON.stringify(g.seen));
  }
  {
    const g = graded([["✓ COMPLETE ✗ REJECTED\n", 1000]]);
    check("COMPLETE then REJECTED on ONE line is flagged", hasOrder(g.why), JSON.stringify(g.seen));
  }
  {
    const g = graded([["✓ COMPLETE\n", 1000], ["✗ REJECTED\n", 2000]]);
    check("COMPLETE then REJECTED in separate reads is flagged", hasOrder(g.why), JSON.stringify(g.seen));
  }
  {
    const g = graded([["✗ REJECTED\n✓ COMPLETE\n", 1000]]);
    check("REJECTED then COMPLETE in one read passes", g.why.length === 0, g.why.join("; "));
  }
  {
    const g = graded([["✗ REJ", 1000], ["ECTED x\n", 1500], ["✓ COMPLETE\n", 2000]]);
    check("a marker split across reads is seen, at its line's time", g.seen.rejected === 1500 && g.why.length === 0, JSON.stringify(g.seen));
  }
  {
    const g = graded([["see REJECTED.md\n", 1000], ["COMPLETE · VERIFIED\n", 2000]]);
    check("bare words are not markers", g.seen.rejectedPos === null && g.seen.completePos === null && g.why.length === 2, g.why.join("; "));
  }
  {
    const g = graded([["\x1b[31m✗ REJECTED\x1b[0m\n\x1b[32m✓ COMPLETE\x1b[0m\n", 1000]]);
    check("ANSI-coloured markers in the right order pass", g.why.length === 0, g.why.join("; "));
  }
  {
    const why = gradeWalk({ installStatus: 0, demoStatus: 0, timedOut: false, rejected: null, complete: null, rejectedPos: null, completePos: null }, B);
    check("exit 0 with no markers fails", why.length === 2, why.join("; "));
  }
  {
    const g = graded([["✗ REJECTED\n✓ COMPLETE\n", 1000]], { demoStatus: 1 });
    check("right order but demo exit 1 fails", g.why.some((x) => x.includes("exited 1")), g.why.join("; "));
  }
  {
    const why = gradeWalk({ installStatus: 0, demoStatus: 0, timedOut: false, rejected: 500, complete: 61_000, rejectedPos: 0, completePos: 20 }, B);
    check("COMPLETE over budget fails", why.some((x) => x.includes("over the 60s budget")), why.join("; "));
  }
  {
    const why = gradeWalk({ installStatus: 0, demoStatus: 0, timedOut: false, rejected: 500, complete: 900, rejectedPos: 0, completePos: 20, heldOpen: true, leftovers: true }, B);
    check("a demo that leaves a process holding its output fails", why.length === 2, why.join("; "));
  }

  // The stranger's environment.
  {
    const saved = {};
    const plant = { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", npm_config_userconfig: "/x", GIT_CONFIG_GLOBAL: "/x", NODE_OPTIONS: "--x" };
    for (const k of Object.keys(plant)) { saved[k] = process.env[k]; process.env[k] = plant[k]; }
    const env = strangerEnv({ home: "/h", tmp: "/t", nodeDir: "/n", basePath: "/a:/n:/b" });
    for (const k of Object.keys(plant)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    const leaked = Object.keys(plant).filter((k) => k in env);
    check("strangerEnv drops STWIN_*, npm_*, GIT_CONFIG_GLOBAL, NODE_OPTIONS", leaked.length === 0, `leaked: ${leaked.join(",")}`);
    check("strangerEnv puts the node under test first on PATH", env.PATH === "/n:/a:/b" && env.HOME === "/h" && env.TMPDIR === "/t", env.PATH);
  }

  const dir = mkdtempSync(join(tmpdir(), "stranger-walk-selftest-"));
  const spared = [];
  try {
    if (versionOf("git")) {
      const home = join(dir, "home"); mkdirSync(home);
      const env = strangerEnv({ home, tmp: dir, nodeDir: dirname(process.execPath) });
      const a = spawnSync("git", ["config", "user.email"], { cwd: dir, env });
      writeFileSync(join(home, ".gitconfig"), "[user]\n\temail = planted@example.invalid\n");
      const b = spawnSync("git", ["config", "user.email"], { cwd: dir, env });
      check("fresh HOME has no git identity; a planted ~/.gitconfig is seen", a.status === 1 && b.status === 0, `fresh ${a.status}, planted ${b.status}`);
    } else {
      check("git identity probe: NOT_MEASURED (no git on PATH)", true);
    }

    // The timeout against fake bins. Each writes the pid of the process that
    // would hold the walk to a file, so the case can see whether it died.
    const fake = (name, src) => {
      const p = join(dir, name);
      writeFileSync(p, `#!${process.execPath}\n${src}\n`);
      chmodSync(p, 0o755);
      return p;
    };
    const hang = fake("hang.cjs", `
      require("fs").writeFileSync(process.argv[2], String(process.pid));
      process.stdout.write("\\u2717 REJECTED\\n");
      setInterval(() => {}, 1000);`);
    const pidOf = (f) => (existsSync(f) ? Number(readFileSync(f, "utf8")) : null);
    const cases = [
      {
        name: "a grandchild that hangs after REJECTED is killed at the timeout",
        bin: fake("bin-grandchild.cjs", `
          const r = require("child_process").spawnSync(process.execPath, [${JSON.stringify(hang)}, process.argv[2]], { stdio: "inherit" });
          process.exit(r.status ?? 1);`),
        timeoutMs: 1500, limitMs: 1500 + 1000 + 3000,
        expect: (r, alive) => r.timedOut && !alive,
      },
      {
        name: "a bin that exits 0 but orphans a pipe-holder in its group does not hold the walk",
        bin: fake("bin-orphan.cjs", `
          const c = require("child_process").spawn(process.execPath, [${JSON.stringify(hang)}, process.argv[2]], { stdio: "inherit" });
          c.unref();
          setTimeout(() => process.exit(0), 300);`),
        timeoutMs: 60_000, limitMs: 300 + 1000 + 3000,
        expect: (r, alive) => !r.timedOut && r.heldOpen && r.leftovers && !alive && r.status === 0,
      },
      {
        name: "a process that left the group cannot hold the walk past timeout + drain, and is named",
        bin: fake("bin-escape.cjs", `
          const c = require("child_process").spawn(process.execPath, [${JSON.stringify(hang)}, process.argv[2]], { stdio: "inherit", detached: true });
          c.unref();
          setInterval(() => {}, 1000);`),
        timeoutMs: 1500, limitMs: 1500 + 1000 + 3000,
        expect: (r) => r.timedOut && r.heldOpen && r.escaped,
      },
      {
        name: "a clean bin resolves on close with no leftovers",
        bin: fake("bin-clean.cjs", `
          require("fs").writeFileSync(process.argv[2], String(process.pid));
          process.stdout.write("\\u2717 REJECTED\\n\\u2713 COMPLETE\\n");`),
        timeoutMs: 60_000, limitMs: 3000,
        expect: (r) => !r.timedOut && !r.heldOpen && !r.leftovers && !r.escaped && r.status === 0,
      },
    ];
    for (const c of cases) {
      const pidFile = join(dir, `${c.name.length}-${results.length}.pid`);
      const t = performance.now();
      // A watchdog over the walker itself: a runBounded that never resolves is
      // the defect under test, so it must be reported, not waited on.
      let dog;
      const r = await Promise.race([
        runBounded(c.bin, [pidFile], { cwd: dir, env: process.env, timeoutMs: c.timeoutMs, drainMs: 1000 }),
        new Promise((ok) => { dog = setTimeout(() => ok({ hung: true }), c.limitMs + 5000); }),
      ]);
      clearTimeout(dog);
      const took = performance.now() - t;
      const pid = pidOf(pidFile);
      if (r.hung) {
        if (pid && pidAlive(pid)) { spared.push(pid); try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
        check(c.name, false, `the walker had not resolved after ${fmt(took)} (limit ${fmt(c.limitMs)}): it would hang a real walk`);
        continue;
      }
      const alive = pid !== null && (await waitFor(() => !pidAlive(pid), 1000), pidAlive(pid));
      if (pid && pidAlive(pid)) { spared.push(pid); try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
      check(c.name, c.expect(r, alive) && took <= c.limitMs,
        `took ${fmt(took)} (limit ${fmt(c.limitMs)}), status ${r.status}, timedOut ${r.timedOut}, heldOpen ${r.heldOpen}, leftovers ${r.leftovers}, escaped ${r.escaped}, holder ${pid === null ? "no pid" : alive ? "ALIVE" : "dead"}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  for (const r of results) process.stdout.write(`${r.ok ? "ok  " : "FAIL"}  ${r.name}${r.detail && !r.ok ? `\n        ${r.detail}` : r.detail ? `  (${r.detail})` : ""}\n`);
  if (spared.length) process.stdout.write(`note  holder(s) ${spared.join(", ")} outlived the walker and were killed by the self-test by pid (expected once, for the case that leaves its group: the walker cannot find that one)\n`);
  const bad = results.filter((r) => !r.ok).length;
  process.stdout.write(`self-test: ${results.length - bad}/${results.length} ok${bad ? `, ${bad} FAILED` : ""}\n`);
  return bad ? 1 : 0;
}

// ---------------------------------------------------------------------------

export async function main(argv) {
  let opts;
  try { opts = parseArgs(argv); }
  catch (e) { process.stderr.write(`stranger-walk: ${e.message}\n${usage()}`); return 2; }
  if (opts.help) { process.stdout.write(usage()); return 0; }
  opts.drainMs = DEFAULT_DRAIN_MS;
  if (opts.selfTest) {
    if (process.platform === "win32") { process.stdout.write("self-test: NOT_MEASURED on win32 (process groups)\n"); return 3; }
    return selfTest();
  }

  const res = { platform: process.platform, arch: process.arch, git: null, walks: [], pack: null };
  const out = (code) => {
    process.stdout.write(opts.json ? JSON.stringify(res, null, 2) + "\n" : report(res, opts) + "\n");
    return code;
  };

  if (process.platform === "win32") {
    res.notMeasured = "this walker installs to <prefix>/bin and runs the POSIX bin; Windows is not walked";
    res.verdict = "NOT_MEASURED";
    return out(3);
  }
  if (!existsSync(join(opts.repo, "package.json"))) {
    process.stderr.write(`stranger-walk: no package.json in ${opts.repo}\n`);
    return 2;
  }
  res.git = versionOf("git")?.replace(/^git version /, "") ?? null;
  if (!res.git) { res.notMeasured = "git is not on PATH, and the demo needs it"; res.verdict = "NOT_MEASURED"; return out(3); }
  if (!which("npm")) { res.notMeasured = "npm is not on PATH, so nothing can be packed"; res.verdict = "NOT_MEASURED"; return out(3); }

  const root = mkdtempSync(join(tmpdir(), "stranger-walk-"));
  res.pack = pack(opts.repo, root);
  if (res.pack.ok) {
    for (let i = 0; i < opts.nodes.length; i++) {
      res.walks.push(await walkOne({ node: opts.nodes[i], tgz: res.pack.tgz, root, idx: i, opts }));
    }
  }
  const measured = res.walks.filter((w) => !w.notMeasured);
  const failed = !res.pack.ok || measured.some((w) => !w.ok);
  if (failed) res.verdict = "FAIL";
  else if (measured.length === 0) res.verdict = "NOT_MEASURED";
  else if (measured.length < res.walks.length) res.verdict = "PARTIAL";
  else res.verdict = "PASS";

  if (opts.keep) { res.keptAt = root; res.keptWhat = "everything"; }
  else if (res.verdict === "PASS") rmSync(root, { recursive: true, force: true });
  else { pruneToLogs(root); res.keptAt = root; res.keptWhat = "logs"; }
  return out(failed ? 1 : res.verdict === "PASS" ? 0 : 3);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => {
    process.stderr.write(`stranger-walk: ${e.stack || e.message}\n`);
    process.exit(1);
  });
}
