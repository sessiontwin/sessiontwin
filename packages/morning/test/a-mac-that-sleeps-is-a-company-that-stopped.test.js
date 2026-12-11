/**
 * A MAC THAT SLEEPS IS A COMPANY THAT STOPPED — AND CAFFEINATE IS NOT THE LID.
 *
 * Measured on a maintainer's Mac, 2026-08-16, from the live `morning watch` log:
 *
 *   ⟳ management tick driven from this machine — 2026-08-16T05:42:21.330Z
 *                                              → 2026-08-16T10:59:26.352Z
 *
 * 5h 17m in which the company did not think, because the machine slept. The
 * sibling suite (a-resumed-clock-is-not-a-clock-that-never-stopped) proves the
 * hole is REPORTED. Reporting a hole is not preventing one, and this suite is
 * the prevention — with the three ways prevention lies:
 *
 *   A TOOL THAT TAKES THE MACHINE WITHOUT ASKING. Default OFF, and it says so
 *   out loud on every acquire. A watch that silently stopped a founder's laptop
 *   sleeping in a bag would be a worse defect than the gap.
 *
 *   A GUARANTEE WE DO NOT HAVE (§38). `caffeinate -i` asserts against IDLE
 *   sleep. It does NOT beat a closed lid — on battery, clamshell sleeps the Mac
 *   whatever this process asserts. The operator line must say that in the same
 *   breath as the good news, and must never drift into "close the laptop",
 *   which THE-COMPANY forbids until it is true.
 *
 *   AN ASSERTION THAT OUTLIVES ITS REASON. Released on the last hold, on exit,
 *   on a stop signal we can safely attach to — and `-w <pid>` on the child so
 *   even SIGKILL, which runs none of our handlers, drops it.
 *
 * No test here spawns a real caffeinate: `spawnFn` is injected, and a child
 * that is never killed would keep THIS machine awake after the suite ends.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createStayAwake,
  stayAwakeRequested,
  stayAwakeSupport,
  STAY_AWAKE_ARGS,
  CAFFEINATE,
  LID_TRUTH,
} from "../lib/stay-awake.js";

process.env.MORNING_CREDENTIAL_STORE = "file";

const HERE = dirname(fileURLToPath(import.meta.url));
const WATCH_SRC = readFileSync(join(HERE, "../lib/watch.js"), "utf8");
const STAY_SRC = readFileSync(join(HERE, "../lib/stay-awake.js"), "utf8");

const WS = "ws_stay_awake";
const CAFF = "/usr/bin/caffeinate";

let home;
let prevHome;
const dirs = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "stay-awake-home-"));
  dirs.push(home);
  prevHome = process.env.HOME;
  process.env.HOME = home;
  mkdirSync(join(home, ".morning", "locks"), { recursive: true });
});

afterEach(() => {
  process.env.HOME = prevHome;
});

process.on("exit", () => {
  for (const d of dirs) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

/** A caffeinate that never existed: records how it was asked for, and whether
 *  it was killed. Rule 5 — every "it did not spawn" assertion below is paired
 *  with a case where this same fake DOES see a spawn. */
function fakeSpawner() {
  const spawns = [];
  const spawnFn = (bin, args, opts) => {
    const child = {
      pid: 40_000 + spawns.length,
      killed: [],
      handlers: {},
      kill(sig) { this.killed.push(sig); this.handlers.exit?.(0, sig); },
      on(ev, fn) { this.handlers[ev] = fn; },
    };
    spawns.push({ bin, args, opts, child });
    return child;
  };
  return { spawnFn, spawns, get last() { return spawns[spawns.length - 1]; } };
}

/** A process whose signal handlers can be inspected and fired without touching
 *  the real one (a stray `process.on("exit")` here would fire for real). */
function fakeProc(existing = {}) {
  const handlers = {};
  return {
    handlers,
    on(ev, fn) { (handlers[ev] ||= []).push(fn); },
    // A one-shot listener removes itself before it runs, as Node's does.
    once(ev, fn) {
      const w = (...args) => { handlers[ev] = handlers[ev].filter((f) => f !== w); fn(...args); };
      (handlers[ev] ||= []).push(w);
    },
    listenerCount(ev) { return existing[ev] || 0; },
    fire(ev, ...args) { for (const fn of [...(handlers[ev] || [])]) fn(...args); },
  };
}

function held({ enabled = true, spawner = fakeSpawner(), proc = fakeProc(), platform = "darwin", lookup = () => CAFF } = {}) {
  const lines = [];
  const s = createStayAwake({
    enabled,
    platform,
    lookup,
    spawnFn: spawner.spawnFn,
    pid: 1234,
    proc,
    log: (l) => lines.push(l),
  });
  return { s, lines, spawner, proc };
}

describe("opt-in, or it does not happen", () => {
  it("S1 nothing asked for is nothing held — the default takes no machine", () => {
    assert.equal(stayAwakeRequested({ env: {}, argv: ["node", "morning", "watch"] }), false);
    const h = held({ enabled: false });
    h.s.hold("on shift");
    assert.deepEqual(h.spawner.spawns, [], "default OFF must spawn nothing");
    assert.deepEqual(h.lines, [], "and must not even talk about it");
    assert.equal(h.s.state().holding, false);
  });

  it("S2 CONTROL — the same fake DOES see a spawn once it is asked for", () => {
    const h = held();
    h.s.hold("on shift");
    assert.equal(h.spawner.spawns.length, 1, "the harness can see a spawn when there is one");
    h.s.release("test over");
  });

  it("S3 the flag and the env both ask; neither is inferred from anything else", () => {
    assert.equal(stayAwakeRequested({ env: { MORNING_STAY_AWAKE: "1" }, argv: [] }), true);
    assert.equal(stayAwakeRequested({ env: {}, argv: ["morning", "watch", "--stay-awake"] }), true);
    assert.equal(stayAwakeRequested({ env: { MORNING_STAY_AWAKE: "true" }, argv: [] }), true);
    // A repo path or a goal that merely contains the word is not a request.
    assert.equal(stayAwakeRequested({ env: {}, argv: ["morning", "run", "make stay-awake work"] }), false);
  });

  it("S4 an explicit OFF beats a flag — a plist that says no is an answer", () => {
    assert.equal(
      stayAwakeRequested({ env: { MORNING_STAY_AWAKE: "0" }, argv: ["--stay-awake"] }),
      false,
    );
    for (const off of ["false", "no", "off", " OFF "]) {
      assert.equal(stayAwakeRequested({ env: { MORNING_STAY_AWAKE: off }, argv: ["--stay-awake"] }), false, off);
    }
  });
});

describe("what it actually asks the OS for", () => {
  it("S5 caffeinate -i -w <pid>: idle sleep only, and tied to this process", () => {
    const h = held();
    h.s.hold("on shift");
    const { bin, args } = h.spawner.last;
    assert.equal(bin, CAFF);
    assert.deepEqual(args, ["-i", "-w", "1234"]);
    // -d would keep the SCREEN lit; -s is AC-only and would make the honest
    // sentence conditional on a power state this process does not track.
    assert.equal(args.includes("-d"), false, "never hold the display awake");
    assert.equal(args.includes("-s"), false, "never assert something AC-only");
    // -w is the release that survives SIGKILL. Without it a stay-awake could
    // outlive the worker it exists for.
    assert.equal(args[args.length - 2], "-w");
    h.s.release("test over");
  });

  it("S6 THE §38 LINE — it says it is holding, and says the lid is not covered", () => {
    const h = held();
    h.s.hold("morning watch is on shift");
    const said = h.lines.join("\n");
    assert.match(said, /holding this Mac awake/, `never says it took the machine: ${said}`);
    assert.match(said, /caffeinate -i/);
    assert.match(said, /idle sleep only/);
    assert.match(said, new RegExp(LID_TRUTH.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(said, /closing the lid still sleeps this Mac/);
    // The forbidden claim, in every form THE-COMPANY names.
    assert.doesNotMatch(said, /close the laptop/i);
    assert.doesNotMatch(said, /walk away/i);
    assert.doesNotMatch(said, /never sleeps?\b/i);
    assert.doesNotMatch(said, /guarantee/i);
    h.s.release("test over");
  });
});

describe("it cannot outlive its reason", () => {
  it("S7 the last release kills the child; a nested hold does not", () => {
    const h = held();
    const outer = h.s.hold("on shift");
    const inner = h.s.hold("mission in flight");
    assert.equal(h.spawner.spawns.length, 1, "one machine, one assertion");
    inner("mission finished");
    assert.equal(h.spawner.last.child.killed.length, 0, "an inner release must not drop the outer hold");
    assert.equal(h.s.state().holding, true);
    outer("watch stopped");
    assert.deepEqual(h.spawner.last.child.killed, ["SIGTERM"], "the last hold releases promptly");
    assert.equal(h.s.state().holding, false);
  });

  it("S8 release() drops everything, and is safe to call twice", () => {
    const h = held();
    h.s.hold("on shift");
    h.s.hold("on shift");
    h.s.release("watch stopped");
    assert.deepEqual(h.spawner.last.child.killed, ["SIGTERM"]);
    h.s.release("watch stopped");
    assert.deepEqual(h.spawner.last.child.killed, ["SIGTERM"], "no second kill of a dead child");
    assert.match(h.lines.join("\n"), /released the stay-awake hold/);
  });

  it("S9 process exit releases it", () => {
    const h = held();
    h.s.hold("on shift");
    h.proc.fire("exit", 0);
    assert.deepEqual(h.spawner.last.child.killed, ["SIGTERM"], "an exiting worker must not leave the Mac held");
  });

  it("S10 SIGTERM releases it — where something else already handles the stop", () => {
    // bin/morning.js registers SIGINT/SIGTERM and aborts the loop; we add to
    // that, we do not replace it.
    const h = held({ proc: fakeProc({ SIGINT: 1, SIGTERM: 1 }) });
    h.s.hold("on shift");
    h.proc.fire("SIGTERM", "SIGTERM");
    assert.deepEqual(h.spawner.last.child.killed, ["SIGTERM"]);
  });

  it("S11 it never attaches to a signal NOBODY else handles — Ctrl+C must still stop the CLI", () => {
    // Attaching here would suppress Node's default termination and leave a
    // founder's Ctrl+C doing nothing. `-w <pid>` is the release on that path.
    const h = held({ proc: fakeProc({ SIGINT: 0, SIGTERM: 0 }) });
    h.s.hold("on shift");
    assert.equal(h.proc.handlers.SIGINT, undefined, "do not swallow an unhandled SIGINT");
    assert.equal(h.proc.handlers.SIGTERM, undefined);
    assert.ok(h.proc.handlers.exit?.length, "but exit is always ours to clean up on");
    assert.deepEqual(h.spawner.last.args.slice(-2), ["-w", "1234"], "and the kernel-level release is in place");
    h.s.release("test over");
  });
});

describe("it degrades, and never takes the watch down with it", () => {
  it("S12 no caffeinate on this machine: UNAVAILABLE, said once, and no crash", () => {
    const h = held({ lookup: () => null });
    assert.doesNotThrow(() => h.s.hold("on shift"));
    assert.doesNotThrow(() => h.s.hold("on shift"));
    assert.deepEqual(h.spawner.spawns, []);
    const said = h.lines.join("\n");
    assert.match(said, /UNAVAILABLE/);
    assert.match(said, /not found on PATH/);
    assert.equal(h.lines.length, 1, "said once, not four times a minute for a week");
    assert.equal(h.s.state().holding, false, "and it never claims to be holding");
  });

  it("S13 not macOS: stated as unsupported, never a silent no-op", () => {
    const s = stayAwakeSupport({ platform: "linux", lookup: () => "/usr/bin/caffeinate" });
    assert.equal(s.supported, false);
    assert.match(s.reason, /not macOS \(linux\)/);
    const h = held({ platform: "linux" });
    h.s.hold("on shift");
    assert.deepEqual(h.spawner.spawns, []);
    assert.match(h.lines.join("\n"), /UNAVAILABLE — not macOS \(linux\)/);
  });

  it("S14 a spawn that throws is logged and swallowed — the watch keeps watching", () => {
    const lines = [];
    const s = createStayAwake({
      enabled: true,
      platform: "darwin",
      lookup: () => CAFF,
      spawnFn: () => { throw new Error("EAGAIN: out of process slots"); },
      proc: fakeProc(),
      log: (l) => lines.push(l),
    });
    assert.doesNotThrow(() => s.hold("on shift"));
    assert.match(lines.join("\n"), /FAILED/);
    assert.match(lines.join("\n"), /EAGAIN/);
    assert.match(lines.join("\n"), /watching anyway/);
    assert.equal(s.state().holding, false);
    assert.match(String(s.state().error), /EAGAIN/);
  });

  it("S15 a child that dies under us says so, and does not pretend to be holding", () => {
    const h = held();
    h.s.hold("on shift");
    h.spawner.last.child.handlers.exit?.(1, null);
    assert.equal(h.s.state().holding, false, "a dead caffeinate is not a held machine");
    assert.match(h.lines.join("\n"), /ENDED early/);
  });
});

describe("the wiring — a mechanism no caller reaches is worth nothing", () => {
  it("S16 THE WIRING — the real watch loop holds while on shift and releases on the way out", async () => {
    const { watchLoop } = await import("../lib/watch.js?t=stay-awake-wire");
    const { saveCloudConfig } = await import("../lib/cloud.js?t=stay-awake-wire");
    const repo = mkdtempSync(join(tmpdir(), "stay-awake-repo-"));
    dirs.push(repo);
    saveCloudConfig({ workspace_id: WS, api_base: "https://cloud.invalid", token: "stwin_wire" });

    const h = held();
    let holdingMidLoop = null;
    const prevErr = console.error;
    console.error = () => {};
    try {
      await watchLoop({
        repo,
        cloud: false,
        once: true,
        rotateLog: () => ({ rotated: false }),
        stayAwake: h.s,
        managementTick: async () => {
          holdingMidLoop = h.s.state().holding;
          return { state: "not_stale" };
        },
      });
    } finally {
      console.error = prevErr;
    }

    assert.equal(h.spawner.spawns.length, 1, "the loop asked for exactly one assertion");
    assert.equal(holdingMidLoop, true, "the machine was held WHILE the worker was working");
    assert.equal(h.s.state().holding, false, "and let go the moment the loop returned");
    assert.deepEqual(h.spawner.last.child.killed, ["SIGTERM"]);
  });

  it("S17 the loop's default is OFF — an unasked watch spawns nothing", async () => {
    // The default reads the operator's env/argv and nothing else.
    assert.equal(stayAwakeRequested({ env: process.env, argv: process.argv }), false,
      "this suite must not be running with stay-awake requested");
    assert.match(WATCH_SRC, /stayAwake \|\|= createStayAwake\(\{ enabled: stayAwakeRequested\(\) \}\)/);
    // ORDER MATTERS: launchd inherits no shell profile, so the decision must be
    // read AFTER the service env file is folded in — otherwise an installed
    // worker could never be opted in at all.
    assert.ok(
      WATCH_SRC.indexOf("stayAwake ||= createStayAwake")
        > WATCH_SRC.indexOf("  applyMorningServiceEnv();"),
      "the opt-in is decided before ~/.morning/sessiontwin-service.env is read",
    );
  });

  it("S18 MUTATION — remove the hold or the release from the loop and this goes red", () => {
    assert.match(WATCH_SRC, /stayAwake\.hold\(/, "nothing acquires the assertion");
    assert.match(WATCH_SRC, /stayAwake\.release\(/, "nothing releases it");
    // The release must sit in the same cleanup as the repo lock: every exit
    // from the loop runs it, including the crash and abort paths.
    const cleanup = WATCH_SRC.slice(
      WATCH_SRC.indexOf("const cleanup = () => {"),
      WATCH_SRC.indexOf("let cycles = 0;"),
    );
    assert.match(cleanup, /releaseWatchLock\(repo\)/);
    assert.match(cleanup, /stayAwake\.release/);
  });

  it("S19 MUTATION — the flags and the lid sentence are not quietly widened", () => {
    assert.deepEqual(STAY_AWAKE_ARGS, ["-i"]);
    assert.equal(CAFFEINATE, "caffeinate");
    assert.match(LID_TRUTH, /closing the lid still sleeps this Mac/);
    assert.match(STAY_SRC, /"-w", String\(pid\)/, "the SIGKILL-proof release is gone");
    assert.doesNotMatch(STAY_SRC, /"-s"/, "-s is AC-only and would make the claim conditional");
  });
});
