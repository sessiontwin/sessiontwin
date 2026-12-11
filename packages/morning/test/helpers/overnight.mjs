/**
 * Harness for §14 OVERNIGHT recovery — the scenarios a real unattended run hits
 * that the crash matrix does not: a second mission on the same repo, a provider
 * that hangs instead of failing, a cloud that goes away mid-run, a cancel.
 *
 * The crash matrix gives every machine a FRESH repo, which is what hid the worst
 * defect in this lane: nothing had ever asked one repo to run two missions.
 * `newFixtureMachine` therefore builds a repo the demo participant can really
 * work in, and `runWorker` runs the production watchOnce / runMission /
 * flushPendingCloud paths in a real child process against a real HTTP cloud.
 *
 * Rule 8: every process here is our own child, killed by pid. Nothing reaches
 * outside this process tree, and every temp dir this module creates is recorded
 * for the caller to remove.
 */
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { withParticipantEnv } from "./participant-env.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING = join(HERE, "..", "..");
export const WORKER = join(HERE, "crash-worker.mjs");

const created = [];

export function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  created.push(d);
  return d;
}

/** Remove every temp dir this module made. Call from `after()`. */
export function cleanupTempDirs() {
  for (const d of created.splice(0)) rmSync(d, { recursive: true, force: true });
}

/**
 * A worker machine with its own $HOME and a repo the demo participant can fix:
 * `src/math.py` has the zero-division bug, `tests/` proves it.
 */
export function newFixtureMachine(name) {
  const home = tempDir(`overnight-${name}-home-`);
  const repo = tempDir(`overnight-${name}-repo-`);
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "overnight@test.invalid"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Overnight Test"], { cwd: repo, stdio: "ignore" });
  execFileSync("cp", ["-R", join(MORNING, "demo/fixture/src"), join(MORNING, "demo/fixture/tests"), repo]);
  const brokenMath = readFileSync(join(repo, "src", "math.py"), "utf8");
  execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["commit", "-q", "-m", "fixture: divide() does not raise"], { cwd: repo, stdio: "ignore" });
  return { name, home, repo, brokenMath };
}

/** Put the zero-division bug back, so the contract is unsatisfied again. */
export function regress(machine) {
  writeFileSync(join(machine.repo, "src", "math.py"), machine.brokenMath);
  execFileSync("git", ["add", "-A"], { cwd: machine.repo, stdio: "ignore" });
  execFileSync("git", ["commit", "-q", "-m", "regression: divide() stops raising"], { cwd: machine.repo, stdio: "ignore" });
}

export function isFixed(machine) {
  return readFileSync(join(machine.repo, "src", "math.py"), "utf8").includes("raise ValueError");
}

/**
 * Run a real worker process to completion.
 *
 * `ran` is the rule-5 observable: a worker that never started and a worker that
 * misbehaved leave the same empty cloud, so every assertion below has to be able
 * to say HARNESS FAILURE rather than blame the product.
 *
 * @returns {Promise<{code:number|null, signal:string|null, trace:object[],
 *   result:object|null, ran:boolean, stdout:string, stderr:string, pid:number}>}
 */
export function runWorker(machine, cloud, {
  mode = "watch-once",
  crashAt = "",
  exitAt = "",
  timeoutMs = 120_000,
  env = {},
} = {}) {
  return new Promise((resolve, reject) => {
    // `withParticipantEnv` decides which OS user the participant becomes. Without
    // it the child inherits the operator's ambient environment, stwin auto-detects
    // `stwin-agent`, and every worker below dies at uid 502 with `Cannot find
    // module` before the fixture it was given runs a single line. See
    // ./participant-env.mjs.
    const child = spawn(process.execPath, [WORKER], {
      env: withParticipantEnv({
        CRASH_HOME: machine.home,
        CRASH_REPO: machine.repo,
        CRASH_API: cloud.apiBase,
        CRASH_TOKEN: cloud.token,
        CRASH_AT: crashAt,
        EXIT_AT: exitAt,
        CRASH_MODE: mode,
        ...env,
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const pid = child.pid;
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const timer = setTimeout(() => {
      // Our own child, by pid (rule 8). Never a pattern match.
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      reject(new Error(`worker ${machine.name} (pid ${pid}) exceeded ${timeoutMs}ms\n${out}\n${err}`));
    }, timeoutMs);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const trace = out
        .split("\n")
        .filter((l) => l.startsWith("##"))
        .map((l) => { try { return JSON.parse(l.slice(2)); } catch { return null; } })
        .filter(Boolean);
      resolve({
        code,
        signal,
        pid,
        trace,
        stdout: out,
        stderr: err,
        result: trace.find((t) => t.result)?.result ?? null,
        crashedAt: trace.find((t) => t.crash)?.crash ?? null,
        killed: signal === "SIGKILL",
        // The worker reached the cloud at least once: it really ran.
        ran: trace.some((t) => t.wire) || Boolean(trace.find((t) => t.result)),
      });
    });
  });
}

/**
 * A real process that holds the repo's watch lock until the caller kills it.
 *
 * Returned so the caller can `kill("SIGKILL")` it BY PID (rule 8) — nothing here
 * reaches outside this process tree.
 */
export function startLockHolder(machine, cloud) {
  const child = spawn(process.execPath, [WORKER], {
    env: withParticipantEnv({
      CRASH_HOME: machine.home,
      CRASH_REPO: machine.repo,
      CRASH_API: cloud.apiBase,
      CRASH_TOKEN: cloud.token,
      CRASH_MODE: "lock-hold",
    }),
    stdio: ["ignore", "pipe", "ignore"],
  });
  return new Promise((resolve, reject) => {
    let seen = "";
    const t = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      reject(new Error(`HARNESS FAILURE: lock holder never took the lock\n${seen}`));
    }, 20_000);
    child.stdout.on("data", (d) => {
      seen += d;
      if (seen.includes('"held"')) {
        clearTimeout(t);
        resolve(child);
      }
    });
    child.once("exit", (code) => {
      clearTimeout(t);
      reject(new Error(`HARNESS FAILURE: lock holder exited (${code}) before holding\n${seen}`));
    });
  });
}

/** Fail with HARNESS FAILURE wording when the child never ran (rule 5). */
export function mustHaveRun(run, assert, what = "worker") {
  assert.ok(
    run.ran,
    `HARNESS FAILURE: the ${what} never reached the cloud — this says nothing about the product.\n`
    + `exit=${run.code} signal=${run.signal}\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`,
  );
}

/**
 * The stwin ledger this repo actually holds, with the body normalised to `data`.
 *
 * stwin writes `payload`; `mapEventToStep` reads `data || payload || ev`. Reading
 * only one spelling here would make a test pass because a field was absent,
 * which is the shape rule 4 warns about.
 */
export function ledger(machine) {
  try {
    return readFileSync(join(machine.repo, ".stwin", "events.jsonl"), "utf8")
      .split("\n").filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean)
      .map((e) => ({ ...e, data: e.data ?? e.payload ?? {} }));
  } catch {
    return [];
  }
}

/**
 * Write a participant script that fails the way a provider fails, and return its
 * path. Every one of these self-terminates on a backstop timer so no child can
 * outlive the suite even if a kill is missed (rule 8).
 */
export function writeParticipant(dir, name, body) {
  const p = join(dir, `${name}.mjs`);
  writeFileSync(p, `#!/usr/bin/env node\n${body}\n`, { mode: 0o700 });
  return p;
}

export const PARTICIPANTS = {
  /** Exits non-zero having done nothing. "The provider failed." */
  exitsNonZero: `
    console.log("provider: refusing to work");
    process.exit(3);
  `,
  /** Never exits, never writes to the ledger. "We could not tell." */
  hangs: `
    console.log("provider: thinking");
    // Backstop so this can never outlive the suite even if a kill is missed.
    setTimeout(() => process.exit(9), 90_000);
    setInterval(() => {}, 1000);
  `,
  /** Prints a plausible-looking result object that is not valid JSON. */
  malformedResult: `
    console.log('{"type":"result","session_id":"not-a-uuid","total_cost_usd":');
    console.log("provider: truncated mid-object");
    process.exit(0);
  `,
};
