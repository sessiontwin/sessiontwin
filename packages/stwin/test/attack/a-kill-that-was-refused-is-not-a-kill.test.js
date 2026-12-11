// A kill the runtime could not perform must never be recorded as one it did.
//
// Found 2026-08-21 by audit. Under participant isolation the participant runs as
// a foreign uid (`stwin-agent`, uid 502 on the machine where this was measured)
// and the supervisor does not, so `kill(2)` returns EPERM. `supervise.js` was
//
//     try { child.kill("SIGKILL"); } catch {}
//     ending = { reason, code: null, signal: "SIGKILL", moved };
//
// — the refusal was swallowed and the ledger asserted a death that had not
// happened. Measured at the time: ten orphaned participants, uid 502, reparented
// to pid 1, alive 23 minutes, none killable by the account the supervisor runs
// as. The per-launch ceiling — the guarantee that makes an unattended night
// survivable — was decorative, and the evidence trail said it had held.
//
// These tests fail against that version and pass against the fix.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Supervisor, endingOf } from "../../src/supervise.js";
import { renderLaunchResult } from "../../src/observe.js";
import { Log } from "../../src/log.js";
import { scratch } from "../helpers/scratch.js";

const TIMED_OUT_BUT_ALIVE = {
  reason: "timeout",
  code: null,
  signal: null,
  durationMs: 3_600_000,
  kill_refused: "EPERM",
  orphan_pid: 60551,
};

describe("a kill that was refused is not a kill", () => {
  test("the ledger phrase says NOT KILLED, and never claims the ceiling held", () => {
    const phrase = endingOf(TIMED_OUT_BUT_ALIVE);

    assert.match(phrase, /NOT KILLED/);
    // The exact words the old code produced for this same input. If either
    // appears, something downstream can still read this as a stopped process.
    assert.doesNotMatch(phrase, /killed at its per-launch ceiling/);
    assert.doesNotMatch(phrase, /^TIMEOUT after/);
  });

  test("the phrase carries the pid, because by morning nothing else holds it", () => {
    assert.match(endingOf(TIMED_OUT_BUT_ALIVE), /60551/);
  });

  test("an ordinary timeout is untouched — this must not fire on the normal path", () => {
    const normal = { reason: "timeout", code: null, signal: "SIGKILL", durationMs: 3_600_000 };
    assert.match(endingOf(normal), /killed at its per-launch ceiling/);
    assert.doesNotMatch(endingOf(normal), /NOT KILLED/);
  });

  test("a clean exit is untouched", () => {
    assert.equal(endingOf({ reason: "exit", code: 0, signal: null }), "exit 0");
  });

  test("the one-line summary does not say TIMEOUT and stop there", () => {
    const line = renderLaunchResult({ ...TIMED_OUT_BUT_ALIVE, durationMs: 3_600_000 });
    assert.match(line, /NOT KILLED/);
    assert.match(line, /still running as pid 60551/);
  });

  test("stop() reports a refusal instead of swallowing it", () => {
    const repo = scratch("stwin-killrefused-");
    const sup = new Supervisor({ log: new Log(repo), repo });

    // Exactly what Node hands back for a cross-uid kill: the call throws and the
    // process is still there afterwards.
    sup.child = {
      pid: 60551,
      kill() {
        const err = new Error("kill EPERM");
        err.code = "EPERM";
        throw err;
      },
    };

    const r = sup.stop();
    assert.equal(r.killed, false, "a refused kill must not report success");
    assert.equal(r.pid, 60551);
    assert.equal(r.why, "EPERM");
  });

  test("stop() still reports success when the signal is accepted", () => {
    const repo = scratch("stwin-killok-");
    const sup = new Supervisor({ log: new Log(repo), repo });
    sup.child = { pid: 1234, kill: () => true };

    assert.deepEqual(sup.stop(), { killed: true, pid: 1234 });
  });

  test("stop() with no participant is not a refusal", () => {
    const repo = scratch("stwin-killnone-");
    const sup = new Supervisor({ log: new Log(repo), repo });

    const r = sup.stop();
    assert.equal(r.killed, false);
    assert.equal(r.pid, null);
  });
});
