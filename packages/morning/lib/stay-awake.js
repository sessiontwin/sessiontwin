/**
 * KEEPING THE COMPANY AWAKE — AND SAYING EXACTLY WHAT THAT BUYS.
 *
 * Measured on a maintainer's Mac, 2026-08-16, from the live `morning watch` log:
 *
 *   ⟳ management tick driven from this machine — 2026-08-16T05:42:21.330Z
 *                                              → 2026-08-16T10:59:26.352Z
 *
 * Five hours seventeen minutes with no tick, because the Mac slept. The worker
 * was not stopped and not broken — it was frozen. `managementGapMs` /
 * `isUnmanagedGap` made that hole visible (a resumed clock is not a clock that
 * never stopped), which is the §38 half of the problem. This file is the other
 * half: while the worker is on shift, ASK macOS not to idle-sleep.
 *
 * Three rules this file will not bend.
 *
 *   OPT-IN, ALWAYS. A tool that silently stops a founder's laptop from sleeping
 *   is a hostile tool — it costs their battery and heat in a bag. Default OFF.
 *   `--stay-awake` or MORNING_STAY_AWAKE=1, and it says on the console every
 *   time it takes the machine.
 *
 *   IT DOES NOT DEFEAT THE LID (§38). `caffeinate -i` asserts against IDLE
 *   sleep. Closing the lid is not idle sleep: on battery, clamshell sleeps this
 *   Mac regardless of any assertion this process can hold. So the operator line
 *   SAYS SO, in the same breath as the good news. What is bought is real — a
 *   watch left running on an open, untouched Mac keeps ticking instead of going
 *   dark at the idle timeout — and it is not "close the laptop", which the
 *   company is forbidden to claim until it is true.
 *
 *   IT CANNOT OUTLIVE THE WORKER. Two independent releases, neither trusting
 *   the other: this process kills the child when the last hold drops, on exit,
 *   and on a stop signal it is safe to attach to; AND the child is spawned with
 *   `-w <our pid>`, so even a SIGKILL — which runs none of our handlers — has
 *   caffeinate drop the assertion as soon as the kernel reaps us. A stay-awake
 *   that survives its reason is the bug that makes the tool untrustworthy.
 *
 * Nothing here can fail the watch loop. A missing binary, a refused spawn, a
 * child that dies: all of them log and continue. The company keeps working on a
 * Mac that might sleep, which is exactly where it was before this file existed.
 */
import { spawn } from "node:child_process";

import { which } from "./which.js";

/** The macOS program that holds the assertion. Not spawned by absolute path:
 *  `which` answers the same question the spawn will. */
export const CAFFEINATE = "caffeinate";

/** `-i` — idle system sleep, and nothing more.
 *
 *  Deliberately NOT `-d` (that keeps the SCREEN lit, which is battery the
 *  founder did not ask to spend on a background worker) and NOT `-s` (valid
 *  only on AC power, so it would make the honest sentence below conditional on
 *  a power state this process would then have to track and could still get
 *  wrong). One flag, one claim. */
export const STAY_AWAKE_ARGS = ["-i"];

/** Said on acquire, every time, with the good news and the limit together. */
export const LID_TRUTH =
  "closing the lid still sleeps this Mac — the company stops until you open it";

const OFF = new Set(["", "0", "false", "no", "off"]);

/**
 * Did the operator ASK for this? Env or flag; absent means no.
 *
 * `MORNING_STAY_AWAKE=0` is an answer, not an absence — a founder who turned it
 * off in a launchd plist must not have it turned back on by a stray flag.
 */
export function stayAwakeRequested({ env = process.env, argv = process.argv } = {}) {
  const raw = String(env?.MORNING_STAY_AWAKE ?? "").trim().toLowerCase();
  if (raw) return !OFF.has(raw);
  return Array.isArray(argv) && argv.includes("--stay-awake");
}

/**
 * CAN this machine be asked? Platform first, then the binary.
 *
 * Non-macOS is `unsupported`, never a silent no-op that lets a Linux operator
 * believe a box is being held awake.
 */
export function stayAwakeSupport({
  platform = process.platform,
  env = process.env,
  execPath = process.execPath,
  lookup = which,
} = {}) {
  if (platform !== "darwin") {
    return { supported: false, bin: null, reason: `not macOS (${platform}) — no sleep assertion to hold` };
  }
  const bin = lookup(CAFFEINATE, env, execPath);
  if (!bin) {
    return { supported: false, bin: null, reason: `${CAFFEINATE} not found on PATH` };
  }
  return { supported: true, bin, reason: null };
}

/**
 * A hold on the machine's wakefulness, reference-counted.
 *
 * Counted rather than boolean so "release promptly" survives more than one
 * caller: the loop holds while it is on shift, and a future in-flight-mission
 * hold can nest inside it without the inner release dropping the outer one.
 * The child is spawned on the first hold and killed on the last release.
 */
export function createStayAwake({
  enabled = false,
  platform = process.platform,
  env = process.env,
  execPath = process.execPath,
  lookup = which,
  /* Injected so a test never spawns a real, long-lived caffeinate. */
  spawnFn = spawn,
  pid = process.pid,
  log = (line) => console.error(line),
  proc = process,
} = {}) {
  const support = enabled
    ? stayAwakeSupport({ platform, env, execPath, lookup })
    : { supported: false, bin: null, reason: "not requested" };

  let holds = 0;
  let child = null;
  let installed = false;
  let saidUnavailable = false;
  /** Set when a spawn threw or the child died under us. Honest state, and the
   *  reason we do not respawn in a loop against a broken binary. */
  let failure = null;

  const holding = () => Boolean(child);

  function state() {
    return {
      requested: enabled,
      supported: support.supported,
      holding: holding(),
      holds,
      pid: child?.pid ?? null,
      bin: support.bin,
      reason: support.reason,
      error: failure,
    };
  }

  /* Release on the way out, without breaking the way out.
   *
   * `exit` is unconditional. The SIGNALS are attached only where something else
   * is ALREADY handling them (bin/morning.js aborts the watch on SIGINT and
   * SIGTERM). Attaching where nothing is would suppress Node's default
   * termination and leave a founder's Ctrl+C doing nothing — a worse bug than
   * the one this file fixes. Where we do not attach, the `-w <pid>` on the
   * child is the release: the kernel reaps us, caffeinate sees it, assertion
   * gone.
   *
   * `once`, like bin's own handler (F165): a persistent listener outlived bin's
   * one-shot stop and swallowed every later Ctrl+C — this same bug, one
   * signal later. */
  function install() {
    if (installed) return;
    installed = true;
    proc.on("exit", () => stop("watch exited"));
    for (const sig of ["SIGINT", "SIGTERM"]) {
      if (proc.listenerCount(sig) > 0) proc.once(sig, () => stop(`worker stopped (${sig})`));
    }
  }

  function start(reason) {
    if (child) return;
    try {
      /* `-w <pid>`: the assertion cannot outlive this process even if this
       * process is killed in a way that runs none of the code above. */
      const c = spawnFn(support.bin, [...STAY_AWAKE_ARGS, "-w", String(pid)], {
        stdio: "ignore",
        detached: false,
      });
      child = c;
      failure = null;
      c.on?.("error", (err) => {
        failure = err?.message || String(err);
        child = null;
        log(`  ☕ stay-awake FAILED — ${failure}; this Mac may idle-sleep and the company will stop with it`);
      });
      c.on?.("exit", () => {
        if (child === c) {
          child = null;
          if (holds > 0) {
            log("  ☕ stay-awake ENDED early — caffeinate is gone; this Mac may idle-sleep again");
          }
        }
      });
      log(`  ☕ holding this Mac awake (${CAFFEINATE} -i, pid ${c?.pid ?? "?"}) — ${reason}`);
      log(`     idle sleep only · ${LID_TRUTH}`);
    } catch (err) {
      failure = err?.message || String(err);
      child = null;
      log(`  ☕ stay-awake FAILED — could not start ${CAFFEINATE}: ${failure}; watching anyway`);
    }
  }

  function stop(reason) {
    const c = child;
    child = null;
    if (!c) return;
    try {
      c.kill("SIGTERM");
    } catch {
      /* Already gone; `-w` covers the rest. */
    }
    log(`  ☕ released the stay-awake hold — ${reason}; this Mac may idle-sleep again`);
  }

  return {
    state,
    /** Take (or share) the hold. Returns a release for this hold only. */
    hold(reason = "morning watch is on shift") {
      if (!enabled) return () => {};
      if (!support.supported) {
        if (!saidUnavailable) {
          saidUnavailable = true;
          log(`  ☕ stay-awake UNAVAILABLE — ${support.reason}; nothing is holding this machine awake`);
        }
        return () => {};
      }
      if (failure) return () => {};
      holds += 1;
      install();
      start(reason);
      let done = false;
      return (why = "work finished") => {
        if (done) return;
        done = true;
        holds = Math.max(0, holds - 1);
        if (holds === 0) stop(why);
      };
    },
    /** Drop every hold now — the loop's `finally`, and the signal paths. */
    release(reason = "watch stopped") {
      holds = 0;
      stop(reason);
    },
  };
}
