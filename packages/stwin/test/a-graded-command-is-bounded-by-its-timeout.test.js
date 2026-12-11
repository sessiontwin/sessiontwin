// A graded command is bounded by its timeout — and leaves nothing behind.
//
// runCommand is the executor behind every predicate the verifier grades
// (verify.js runPredicate), every install step it runs first, and every
// `command_succeeds` probe (effects.js). It used to hand `timeout` to spawnSync
// and nothing else: no escalation past SIGTERM and no process group. At the
// timeout spawnSync SIGTERMs the child alone, closes its pipes, and then waits
// for the child to really exit, so
//
//   * a child that ignores SIGTERM ran on past its budget — the verdict the
//     customer is waiting for never arrived (arm 1);
//   * a grandchild sharing the child's stdout was never signalled: spawnSync
//     returned on time, and the grandchild ran on after the verdict (arm 2);
//   * a grandchild with no pipe at all (a backgrounded `sleep`, a test server
//     nobody stopped) outlived the verdict and the checkout it ran in (arm 3).
//
// Arm 2 deliberately does NOT ignore SIGTERM, so it isolates the grandchild:
// on main it returns in about 1 s and fails only on the survivor. It also
// fails a fix that merely escalates the child to SIGKILL, which kills the
// child and never the grandchild.
//
// Arm 4 is arm 3 with a grandchild that ignores SIGTERM: it holds the sweep to
// its SIGKILL, which no other arm reaches.
//
// Arms 5-7 pin the half the first version broke while bounding the timeout:
// WHERE the command runs. That version ran each command under a `node -e`
// supervisor whose own cwd was "/", and handed it the caller's cwd
// unresolved, so no cwd meant "/", a relative cwd meant ENOENT, and a
// `command_succeeds` probe of `ls package.json` on "." read FAILED for an
// effect that had landed (BACKLOG #51). spawnSync's meaning is the caller's
// directory; these arms hold runCommand to it, whatever shape the executor
// takes next.
//
// Each arm runs runCommand inside a DRIVER process, never in this one:
// runCommand is synchronous, so on a broken executor it would block this test
// runner's event loop and no node:test timeout could fire. The driver is a
// process-group leader with a hard deadline, and every pid a fixture writes is
// killed in after(), so a red run leaves no process behind.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const commandModule = pathToFileURL(join(here, "..", "src", "command.js")).href;
const effectsModule = pathToFileURL(join(here, "..", "src", "effects.js")).href;

const dir = mkdtempSync(join(tmpdir(), "stwin-bounded-command-"));
const pidFiles = [];
const drivers = [];

/** Signal 0: does this pid still exist? ESRCH means no; anything else, yes. */
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== "ESRCH"; }
}

/** A pid's death is observed after its parent (launchd here) reaps it. Poll briefly. */
async function goneWithin(pid, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !alive(pid);
}

function readPid(file) {
  if (!existsSync(file)) return null;
  const n = Number(readFileSync(file, "utf8").trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

after(() => {
  // Every process this file caused to exist: the drivers' groups, then every
  // pid a fixture wrote down. Only our own pids — nothing else is touched.
  for (const pid of drivers) { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } }
  for (const f of pidFiles) {
    const pid = readPid(f);
    if (pid && alive(pid)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
  }
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Run `runCommand(<node> <fixture>, { timeoutMs })` in a driver process.
 * Resolves with the driver's JSON report, or `{ hung: true }` when the driver
 * had not returned by `deadlineMs` (it is then killed with its whole group).
 */
function driveRunCommand(fixture, { timeoutMs, deadlineMs = 15_000 }) {
  const driver = join(dir, `driver-${drivers.length}.mjs`);
  writeFileSync(driver, `
    import { runCommand } from ${JSON.stringify(commandModule)};
    const started = Date.now();
    const out = runCommand(${JSON.stringify(`'${process.execPath}' '${fixture}'`)},
      { cwd: ${JSON.stringify(dir)}, timeoutMs: ${timeoutMs} });
    const r = out.result || {};
    process.stdout.write(JSON.stringify({
      elapsedMs: Date.now() - started, refused: out.refused, status: r.status,
      signal: r.signal, code: r.error ? r.error.code : null, stdout: r.stdout,
    }));
  `);
  return new Promise((resolveP) => {
    const child = spawn(process.execPath, [driver], { detached: true, stdio: ["ignore", "pipe", "pipe"] });
    drivers.push(child.pid);
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
      resolveP({ hung: true, stderr: err });
    }, deadlineMs);
    child.on("close", () => {
      clearTimeout(timer);
      try { resolveP(JSON.parse(out)); } catch { resolveP({ hung: false, unparsed: out, stderr: err }); }
    });
  });
}

function fixture(name, body) {
  const p = join(dir, name);
  writeFileSync(p, body);
  return p;
}

test("a child that ignores SIGTERM is still stopped soon after its timeout", async () => {
  const pidFile = join(dir, "stubborn.pid");
  pidFiles.push(pidFile);
  const f = fixture("stubborn.cjs", `
    require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
    process.on("SIGTERM", () => {});
    setInterval(() => {}, 1000);
    setTimeout(() => process.exit(0), 60_000);   // self-bound: a red run cannot leave it forever
  `);

  const r = await driveRunCommand(f, { timeoutMs: 1000 });

  assert.notEqual(r.hung, true,
    "runCommand did not return within 15 s of a 1 s timeout: the child ignored SIGTERM and nothing escalated");
  assert.equal(r.refused, null);
  assert.ok(r.elapsedMs < 5000, `runCommand returned ${r.elapsedMs} ms after a 1000 ms timeout; the bound is 5000 ms`);
  assert.equal(r.code, "ETIMEDOUT", "a timed-out command must say ETIMEDOUT");
  assert.equal(r.status, null, "a timed-out command must not carry an exit status a caller could read as a result");
  const pid = readPid(pidFile);
  assert.ok(pid, "the fixture wrote its pid");
  assert.ok(await goneWithin(pid, 2000), `the timed-out child ${pid} is still running after runCommand returned`);
});

test("a grandchild sharing the output pipe does not outlive a timed-out command", async () => {
  const pidFile = join(dir, "pipe-grandchild.pid");
  pidFiles.push(pidFile);
  // The child dies on SIGTERM like any ordinary program; only its grandchild,
  // which shares its stdout, is left for the executor to stop.
  const f = fixture("pipe-holder.cjs", `
    const { spawn } = require("child_process");
    const g = spawn("/bin/sleep", ["30"], { stdio: "inherit" });
    require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
    setInterval(() => {}, 1000);
    setTimeout(() => process.exit(0), 60_000);
  `);

  const r = await driveRunCommand(f, { timeoutMs: 1000 });

  assert.notEqual(r.hung, true,
    "runCommand did not return within 15 s of a 1 s timeout for a child that does not ignore SIGTERM");
  assert.ok(r.elapsedMs < 5000, `runCommand returned ${r.elapsedMs} ms after a 1000 ms timeout; the bound is 5000 ms`);
  assert.equal(r.code, "ETIMEDOUT");
  const gpid = readPid(pidFile);
  assert.ok(gpid, "the fixture wrote its grandchild's pid");
  assert.ok(await goneWithin(gpid, 2000), `grandchild ${gpid} (sleep) survived runCommand's return`);
});

test("a grandchild left running by a command that exited does not outlive the verdict", async () => {
  const pidFile = join(dir, "orphan-grandchild.pid");
  pidFiles.push(pidFile);
  const f = fixture("orphaner.cjs", `
    const { spawn } = require("child_process");
    const g = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
    require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
    g.unref();
    process.stdout.write("done\\n");
  `);

  const r = await driveRunCommand(f, { timeoutMs: 10_000 });

  assert.notEqual(r.hung, true, "runCommand did not return for a command that exits at once");
  assert.equal(r.code, null, "the command itself exited cleanly");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "done\n", "the command's own output is still delivered");
  const gpid = readPid(pidFile);
  assert.ok(gpid, "the fixture wrote its grandchild's pid");
  assert.ok(await goneWithin(gpid, 2000), `grandchild ${gpid} (sleep) survived the command that started it`);
});

test("a grandchild that ignores SIGTERM is still killed after the grace", async () => {
  // Arm 3 with a stubborn grandchild: the sweep's SIGTERM is not enough, so
  // only its SIGKILL stops this one. The grandchild writes its pid only AFTER
  // its handler is installed, and the command waits for that file, so the
  // SIGTERM cannot win a race against the handler and pass this arm by luck.
  const pidFile = join(dir, "stubborn-grandchild.pid");
  pidFiles.push(pidFile);
  const f = fixture("stubborn-orphaner.cjs", `
    const { spawn } = require("child_process");
    const fs = require("fs");
    const g = spawn(process.execPath, ["-e", \`
      process.on("SIGTERM", () => {});
      require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      setTimeout(() => process.exit(0), 60_000);
    \`], { stdio: "ignore" });
    g.unref();
    const until = Date.now() + 10_000;
    (function wait() {
      if (fs.existsSync(${JSON.stringify(pidFile)}) || Date.now() > until) { process.stdout.write("done\\n"); return; }
      setTimeout(wait, 20);
    })();
  `);

  const r = await driveRunCommand(f, { timeoutMs: 20_000 });

  assert.notEqual(r.hung, true, "runCommand did not return for a command that exits once its grandchild is up");
  assert.equal(r.code, null, "the command itself exited cleanly");
  assert.equal(r.status, 0);
  const gpid = readPid(pidFile);
  assert.ok(gpid, "the grandchild wrote its pid");
  assert.ok(await goneWithin(gpid, 4000),
    `grandchild ${gpid} ignored SIGTERM and survived the verdict: the sweep never escalated to SIGKILL`);
});

/**
 * Run `body` (an ES module that writes one JSON line to stdout) as a driver
 * process whose OWN cwd is `cwd`. Same group-and-deadline discipline as
 * driveRunCommand, so a hanging executor cannot block this runner.
 */
function driveIn(cwd, body, { deadlineMs = 15_000 } = {}) {
  const driver = join(dir, `driver-${drivers.length}.mjs`);
  writeFileSync(driver, body);
  return new Promise((resolveP) => {
    const child = spawn(process.execPath, [driver], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    drivers.push(child.pid);
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
      resolveP({ hung: true, stderr: err });
    }, deadlineMs);
    child.on("close", () => {
      clearTimeout(timer);
      try { resolveP(JSON.parse(out)); } catch { resolveP({ unparsed: out, stderr: err }); }
    });
  });
}

/** A caller's working directory, with a subdirectory and a package.json in it. */
function callerDir(name) {
  const d = join(dir, name);
  mkdirSync(join(d, "sub"), { recursive: true });
  writeFileSync(join(d, "package.json"), "{}\n");
  return d;
}

function pwdDriver(opts) {
  return `
    import { runCommand } from ${JSON.stringify(commandModule)};
    const out = runCommand("pwd", ${opts});
    const r = out.result || {};
    process.stdout.write(JSON.stringify({ refused: out.refused, status: r.status,
      code: r.error ? r.error.code : null, stdout: r.stdout == null ? null : String(r.stdout) }));
  `;
}

test("a command given no cwd runs in the caller's directory", async () => {
  const caller = callerDir("caller-nocwd");
  const r = await driveIn(caller, pwdDriver("{}"));
  assert.notEqual(r.hung, true, "runCommand('pwd', {}) did not return");
  assert.equal(r.code, null, `runCommand('pwd', {}) failed: ${r.code}`);
  assert.equal(r.status, 0);
  assert.equal(realpathSync(String(r.stdout).trim()), realpathSync(caller),
    `runCommand('pwd', {}) ran in ${JSON.stringify(r.stdout)}; spawnSync's meaning is the caller's directory ${caller}`);
});

test("a relative cwd resolves against the caller's directory", async () => {
  const caller = callerDir("caller-relcwd");
  const r = await driveIn(caller, pwdDriver(`{ cwd: "sub" }`));
  assert.notEqual(r.hung, true, "runCommand('pwd', {cwd:'sub'}) did not return");
  assert.equal(r.code, null,
    `runCommand('pwd', {cwd:'sub'}) failed ${r.code}: the relative cwd was resolved somewhere other than the caller's directory`);
  assert.equal(r.status, 0);
  assert.equal(realpathSync(String(r.stdout).trim()), realpathSync(join(caller, "sub")));
});

test("a command_succeeds probe on '.' reads a landed effect as COMMITTED", async () => {
  // bin/stwin.js passes REPO = process.cwd() and probes with it; a relative "."
  // is how a landed effect is checked from inside the repository.
  const caller = callerDir("caller-probe");
  const r = await driveIn(caller, `
    import { probe } from ${JSON.stringify(effectsModule)};
    const out = probe({ kind: "shell.run", probe: { type: "command_succeeds", command: "ls package.json" } }, ".");
    process.stdout.write(JSON.stringify(out));
  `);
  assert.notEqual(r.hung, true, "probe did not return");
  assert.equal(r.outcome, "COMMITTED",
    `probe of \`ls package.json\` on "." in a directory that has one read ${r.outcome}: ${r.evidence}`);
});
