/**
 * THE HEARTBEAT CHECK OPENS THE VERY JSON THAT SAYS `ok: false` — AND USED TO
 * IGNORE IT.
 *
 * MEASURED LIVE, 2026-08-31/09-01. `sessiontwin`'s own heartbeat read:
 *
 *   { "phase": "start", "ok": false, "consecutive_errors": 24, "cycles": 24 }
 *
 * — 24 cycles, 24 consecutive errors, never once succeeding — and `morning
 * doctor` against that same repo printed:
 *
 *   ✓ Worker heartbeat — last cycle 2m ago (2026-08-31T22:54:48.734Z) · phase start
 *
 * Green. `workerChecks`'s heartbeat check reads `at` and `phase` off the same
 * object and stops — `ok` and `consecutive_errors` sit right beside them,
 * unread. Same defect class as `codeAgeCheck`'s header: "the process is
 * alive" and "the process is running your fix" are different questions; here
 * it is "the process is cycling" and "the process is accomplishing anything".
 *
 * THE STANDING RULE, fed to this file input by input — the five named in the
 * task, each with its own `it()` below:
 *   1. `consecutive_errors: 24`, `ok: false` — must not be green.
 *   2. the field ABSENT from an older heartbeat — must be `unknown`, never a
 *      silent zero (a heartbeat with neither field looks nothing like a
 *      healthy one just because it also isn't a failing one).
 *   3. `ok: false` with `consecutive_errors: 0` — must not be green either;
 *      `ok` alone must be enough to fail it.
 *   4. a heartbeat whose `at` is fresh but whose run of failures is long —
 *      freshness must not outvote failure.
 *   5. an unreadable / never-written heartbeat file — unknown/warn, never pass.
 * Plus one CONTROL: a genuinely healthy heartbeat (`ok: true,
 * consecutive_errors: 0`, fresh, alive) must still be green — Rule 4, or this
 * file would just be pinning "always warn".
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MORNING_CREDENTIAL_STORE = "file";

/** Same shape watch-shift's suite uses: launchctl faked at its interface, real pid. */
function fakeLaunchctl({ pid = process.pid } = {}) {
  const loaded = new Map();
  const fn = (args) => {
    const [verb, arg1] = args;
    if (verb === "print") {
      const label = String(arg1).split("/").pop();
      return { ok: true, status: 0, stdout: `\tstate = running\n\tpid = ${pid}\n\tlabel = ${label}\n`, stderr: "" };
    }
    if (verb === "list") {
      return { ok: true, status: 0, stdout: `{\n\t"PID" = ${pid};\n\t"Label" = "${arg1}";\n};\n`, stderr: "" };
    }
    return { ok: false, status: 1, stdout: "", stderr: `unknown verb ${verb}\n` };
  };
  fn.loaded = loaded;
  return fn;
}

describe("a heartbeat with a failing run of cycles is not a pass", () => {
  let home;
  let prevHome;
  let lc;
  const madeRepos = [];

  before(() => {
    home = mkdtempSync(join(tmpdir(), "morning-hb-home-"));
    prevHome = process.env.HOME;
    process.env.HOME = home;
    // A worker process the kernel genuinely agrees exists — this test proves
    // the heartbeat-content branch, never the running/dead branch, which is
    // pinned in a-worker-that-is-not-running-must-not-report-that-it-is.
    lc = fakeLaunchctl({ pid: process.pid });
  });

  after(() => {
    process.env.HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
    for (const r of madeRepos.splice(0)) rmSync(r, { recursive: true, force: true });
  });

  // A FRESH repo per call — `watchHeartbeatPath` is keyed by repo, and a
  // shared repo across `it()`s let one test's leftover heartbeat file answer
  // a LATER test's "no heartbeat" case. Measured while proving this file:
  // under the pre-fix code that leftover silently passed INPUT 5 for the
  // wrong reason — the exact kind of harness gap Rule 5 exists to catch.
  async function heartbeatCheck(payload) {
    const { watchHeartbeatPath, workerChecks } = await import(`../lib/watch.js?t=${Date.now()}-${Math.random()}`);
    const repo = mkdtempSync(join(tmpdir(), "morning-hb-repo-"));
    madeRepos.push(repo);
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    mkdirSync(join(home, ".morning", "watch"), { recursive: true });
    if (payload !== undefined) {
      writeFileSync(watchHeartbeatPath(repo), `${JSON.stringify(payload)}\n`);
    }
    const checks = workerChecks(repo, { launchctl: lc, platform: "darwin" });
    return checks.find((c) => c.name === "Worker heartbeat");
  }

  it("INPUT 1 — consecutive_errors: 24, ok: false — must not be green", async () => {
    const beat = await heartbeatCheck({
      pid: process.pid,
      at: new Date().toISOString(),
      phase: "start",
      ok: false,
      consecutive_errors: 24,
      cycles: 24,
    });
    assert.equal(beat.ok, false, "24 consecutive failures must never read as healthy");
    assert.equal(beat.state, "warn");
    assert.match(beat.detail, /24 consecutive cycle/);
    assert.match(beat.detail, /not accomplishing anything/);
  });

  it("INPUT 2 — the field ABSENT from an older heartbeat — UNKNOWN, not a silent zero", async () => {
    const beat = await heartbeatCheck({
      // No `ok`, no `consecutive_errors` — the shape a pre-fix heartbeat has.
      pid: process.pid,
      at: new Date().toISOString(),
      phase: "idle",
      cycles: 4,
    });
    assert.equal(beat.ok, false, "absent must not silently read as zero failures");
    assert.equal(beat.state, "warn");
    assert.match(beat.detail, /UNKNOWN whether the worker is accomplishing anything/);
    // It must NOT claim to know a failure count it was never given.
    assert.doesNotMatch(beat.detail, /0 consecutive errors/);
  });

  it("INPUT 3 — ok: false with consecutive_errors: 0 — must not be green either", async () => {
    // The boundary case: the counter had not yet incremented (or was reset)
    // on the very cycle that reported failure. `ok` alone must be enough.
    const beat = await heartbeatCheck({
      pid: process.pid,
      at: new Date().toISOString(),
      phase: "claim",
      ok: false,
      consecutive_errors: 0,
    });
    assert.equal(beat.ok, false, "ok:false must fail the check even at consecutive_errors: 0");
    assert.equal(beat.state, "warn");
    assert.match(beat.detail, /ok: false/);
  });

  it("INPUT 4 — a FRESH heartbeat with a long run of failures — freshness must not outvote failure", async () => {
    const beat = await heartbeatCheck({
      pid: process.pid,
      at: new Date().toISOString(), // fresh — seconds old, would pass staleness alone
      phase: "start",
      ok: false,
      consecutive_errors: 9,
    });
    assert.equal(beat.ok, false, "a fresh timestamp must not launder a failing run into a pass");
    assert.equal(beat.state, "warn");
    assert.match(beat.detail, /9 consecutive cycle/);
  });

  it("INPUT 5 — no heartbeat has ever been written — unknown/warn, never pass", async () => {
    const beat = await heartbeatCheck(undefined);
    assert.equal(beat.ok, false);
    // `running: true` (this pid) with no beat at all → warn, per the existing
    // "never recorded a completed cycle" branch — still never a pass.
    assert.equal(beat.state, "warn");
  });

  it("CONTROL — a genuinely healthy heartbeat is still green (Rule 4)", async () => {
    const beat = await heartbeatCheck({
      pid: process.pid,
      at: new Date().toISOString(),
      phase: "idle",
      ok: true,
      consecutive_errors: 0,
      cycles: 40,
    });
    assert.equal(beat.ok, true, "a healthy worker must still read as healthy");
    assert.equal(beat.state, "pass");
    assert.match(beat.detail, /0 consecutive errors/);
  });

  /* MEASURED LIVE 2026-09-03 — see watch.js's `idle_other_repos` branch and
   * a-worker-that-refuses-in-silence-is-a-frozen-screen.test.js's
   * "another repository's queue is not this worker's failure" describe
   * block. A worker correctly scoped to its own repo, with nothing of its
   * own queued and another repo's backlog visible, must not read amber —
   * `morning doctor` calls exactly the function under test here
   * (`workerChecks`, via `lib/doctor.js`'s `worker` check), never the CLI. */
  it("a worker idle only because OTHER repos have queued work is not amber", async () => {
    const beat = await heartbeatCheck({
      pid: process.pid,
      at: new Date().toISOString(),
      phase: "idle_other_repos",
      empty: true,
      ok: true,
      consecutive_errors: 0,
      cycles: 12,
    });
    assert.equal(beat.ok, true, "nothing-to-claim-here is not this worker's failure");
    assert.equal(beat.state, "pass", "must not be amber/warn");
    assert.match(beat.detail, /phase idle_other_repos/);
    assert.match(beat.detail, /0 consecutive errors/);
  });
});
