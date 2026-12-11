// A participant that cannot start is not launched twelve times.
//
// Reproduced against a live model, on a real repository, with a revoked credential:
//
//     ▶ launch                 attempt 1 · claude-code
//     Failed to authenticate. API Error: 401 OAuth access token has been revoked.
//     · participant-finished   exit 1 · claude-code
//     · verdict-refused        verification failed · claude-code
//     … eleven more times …
//     ✗ abandon                launch cap reached (12)
//
// Twelve launches, twelve identical 401s, twelve clean-worktree verifications of a
// repository nobody had touched, and a final verdict — `launch cap reached` — that
// never mentions authentication. Every one of those launches is billed against a
// metered API, and the condition was fully diagnosable at attempt one.
//
// The observable that separates "it worked and failed" from "it could not start"
// is ledger movement, not a clock: a participant that exits nonzero having
// appended nothing did not attempt the work. Relaunching it is the same attempt,
// which is precisely what `distinct-strategy` refuses one layer up.
//
// Deliberately not an auth probe. There is no vendor-neutral way to ask a CLI
// whether it is authenticated, and a per-vendor table would be another thing to
// keep correct forever. "Exited nonzero and wrote nothing" needs no table.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, chmodSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startedMission } from "../helpers/mission.js";
import { failedToStart } from "../../src/supervise.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/** A participant that behaves exactly like `claude -p` with a dead credential:
 *  prints an error to stderr, touches nothing, exits 1, immediately. */
function deadCredentialParticipant(repo) {
  const p = join(repo, "dead-participant.js");
  writeFileSync(p,
    'process.stderr.write("Failed to authenticate. API Error: 401 OAuth access token has been revoked.\\n");\n' +
    "process.exit(1);\n");
  chmodSync(p, 0o755);
  return p;
}

describe("a participant that cannot start is not relaunched", () => {
  test("two futile launches stop the mission, not twelve", () => {
    const m = startedMission({ prefix: "stwin-futile-", goal: "work that never begins" });
    try {
      const script = deadCredentialParticipant(m.repo);
      const r = m.cli("run", "--failover", "script", "--script", script, "--stall-ms", "10000");

      // R5: the CLI must actually have run and reached the supervisor. A `run`
      // that died on startup also produces few launches, and would make this
      // test pass with the guard absent.
      const out = r.stdout + r.stderr;
      assert.match(out, /launch/, `stwin run never launched anything — harness failure:\n${out}`);

      // The distinguishing observable. Broken build: 12. Fixed build: 2.
      const launches = m.events().filter(
        (e) => e.type === "SupervisorDecision" && e.payload?.action === "launch").length;
      assert.equal(launches, 2,
        `a participant that exits 1 without recording work was launched ${launches} times; ` +
        "the default futile limit is 2");

      // And the mission must say why, in the ledger, naming the participant and
      // the exit code — `launch cap reached` was true and told the operator
      // nothing about what to fix.
      const abandon = m.events().find(
        (e) => e.type === "SupervisorDecision" && e.payload?.action === "abandon");
      assert.ok(abandon, "the mission stopped without recording an abandon decision");
      assert.match(abandon.payload.reason, /exited 1 without recording any work/,
        `the abandon reason does not name the cause: ${abandon.payload.reason}`);
      assert.doesNotMatch(abandon.payload.reason, /launch cap/,
        "the launch cap is the wrong reason for a participant that cannot start");

      assert.equal(m.events().at(-1)?.payload?.to || "", "ABANDONED",
        "the mission must settle in ABANDONED");
    } finally { m.cleanup(); }
  });

  test("a participant that records work is not counted as futile, even when it exits 1", () => {
    // The guard must distinguish "could not start" from "tried and failed". A
    // participant that proposes an effect and then dies has attempted the work;
    // stopping after two of those would break the repair loop, which is the
    // product.
    const m = startedMission({ prefix: "stwin-futile-control-", goal: "work that begins and fails" });
    try {
      const script = join(m.repo, "working-participant.js");
      writeFileSync(script,
        // `stwin record` appends to the ledger — the participant did something —
        // and then the process exits nonzero.
        'const { execFileSync } = require("node:child_process");\n' +
        'try {\n' +
        `  execFileSync(process.execPath, [${JSON.stringify(CLI)}, "record", "assumption",\n` +
        '    JSON.stringify({ text: "tried" })], { cwd: process.env.STWIN_REPO, stdio: "ignore" });\n' +
        '} catch {}\n' +
        "process.exit(1);\n");

      const r = m.cli("run", "--failover", "script", "--script", script,
        "--stall-ms", "10000", "--max-launches", "4");
      const out = r.stdout + r.stderr;
      assert.match(out, /launch/, `stwin run never launched anything — harness failure:\n${out}`);

      const launches = m.events().filter(
        (e) => e.type === "SupervisorDecision" && e.payload?.action === "launch").length;
      // It must get past 2 — the futile counter has to reset on ledger movement.
      // The cap of 4 is what stops it, and that is the correct reason here.
      assert.ok(launches > 2,
        `a participant that recorded work was treated as unable to start (${launches} launches); ` +
        "the futile counter must reset on ledger movement");

      const abandon = m.events().find(
        (e) => e.type === "SupervisorDecision" && e.payload?.action === "abandon");
      assert.doesNotMatch(abandon?.payload?.reason || "", /without recording any work/,
        "a participant that appended events was wrongly classified as unable to start");
    } finally { m.cleanup(); }
  });

  test("a participant killed by a signal is not classified as unable to start", () => {
    // `code !== 0` is true for `code: null`, which is what a signal death
    // reports — so the loose form counts the kill -9 in the headline demo as a
    // startup failure, and two of them abandon the mission this runtime exists
    // to recover from. The condition must read the exit *code*, not its absence.
    // Imported, not restated: a test that reimplements the predicate agrees
    // with its own copy no matter what the supervisor actually does.
    const killedBySignal = { reason: "exit", code: null, signal: "SIGKILL", moved: false };

    assert.equal(failedToStart(killedBySignal), false,
      "a SIGKILLed participant was classified as unable to start");
    assert.equal(failedToStart({ reason: "exit", code: 1, signal: null, moved: false }), true,
      "a participant that exited 1 on its own must still be classified as unable to start");
    assert.equal(failedToStart({ reason: "stall", code: null, signal: null, moved: false }), false,
      "a stall is handled by the stall path, not this one");
    assert.equal(failedToStart({ reason: "exit", code: 0, signal: null, moved: false }), false,
      "a clean exit is a handover");
  });

  test("a supervised participant killed by a signal before it records anything is still retried", () => {
    // The end-to-end half of the test above. An independent mutation run pointed
    // out that the loose predicate was killed only by the unit assertion — no
    // test drove a real supervised signal death with `moved: false`, which is the
    // one situation where the loose form actually costs a mission.
    //
    // The participant SIGKILLs itself, which is indistinguishable to the
    // supervisor from an OOM kill or a container stop landing in the agent's
    // first seconds: `reason: "exit"`, `code: null`, `signal: "SIGKILL"`, and
    // nothing appended. Under the loose predicate two of these abandon the
    // mission. Under the correct one it keeps trying until the launch cap.
    const m = startedMission({ prefix: "stwin-signal-death-", goal: "die before doing anything" });
    try {
      const script = join(m.repo, "sigkill-participant.js");
      writeFileSync(script, 'process.kill(process.pid, "SIGKILL");\n');

      const r = m.cli("run", "--failover", "script", "--script", script,
        "--stall-ms", "10000", "--max-launches", "4");
      const out = r.stdout + r.stderr;
      assert.match(out, /launch/, `stwin run never launched anything — harness failure:\n${out}`);

      const launches = m.events().filter(
        (e) => e.type === "SupervisorDecision" && e.payload?.action === "launch").length;
      assert.equal(launches, 4,
        `a participant killed by a signal was treated as unable to start after ${launches} ` +
        "launches; a signal death is the crash path, and the launch cap is what bounds it");

      const abandon = m.events().find(
        (e) => e.type === "SupervisorDecision" && e.payload?.action === "abandon");
      assert.match(abandon?.payload?.reason || "", /launch cap/,
        `a signal death must stop on the launch cap, not the futile guard: ` +
        `${abandon?.payload?.reason}`);
    } finally { m.cleanup(); }
  });

  test("a futile limit that is not a positive integer is refused, not carried", async () => {
    // R11: `futile >= NaN` is false forever — the check would cease to exist
    // rather than fail. That is how `20-r` removed the launch cap.
    const { Supervisor } = await import("../../src/supervise.js");
    // `undefined` is absent from this list deliberately: it is what "no flag was
    // given" looks like, and it must reach the default of 2 rather than throw.
    for (const bad of [NaN, 0, -1, 1.5, "2", null]) {
      assert.throws(
        () => new Supervisor({ log: {}, repo: "/tmp", futileLimit: bad }),
        /futileLimit must be a positive integer/,
        `futileLimit ${String(bad)} was accepted — a limit that cannot bind is not a limit`);
    }
  });
});
