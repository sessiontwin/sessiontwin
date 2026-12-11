// Two ways a launch has to be able to end that had no mechanism at all.
//
// TIMEOUT. `stallMs` measures LEDGER MOVEMENT, and a participant that appends
// an event every minute for nine hours never stalls. Nothing bounded ONE launch
// — the next ceiling was the mission's whole wall-clock budget, eight hours
// later. And a launch the runtime kills must be recorded as a kill: a timeout
// that reads as an ordinary exit is a timeout reported as a pass by everything
// downstream (rule 7).
//
// CANCELLATION. `Supervisor.stop()` killed the current child and `morning`
// carries an `AbortController`; both are IN-PROCESS signals. The operator who
// needs to stop an unattended mission is, by construction, not sitting at the
// process running it — that is the entire premise of driving a tool remotely.
// So the last test in this file spawns a REAL `stwin run` as a separate OS
// process and stops it from this one. Anything less proves nothing about the
// property being claimed.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { Supervisor, endingOf, failedToStart } from "../../src/supervise.js";
import { ParticipantRegistry } from "../../src/participant.js";
import { transition } from "../../src/lifecycle.js";
import { declareBudget } from "../../src/budget.js";
import { requestCancel, cancelRequested, clearCancel } from "../../src/cancel.js";
import { transcriptDir } from "../../src/observe.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const AGENT = join(HERE, "..", "fixtures", "agent-cli.js");
const CLI = join(HERE, "..", "..", "bin", "stwin.js");

const CONTRACT = { outcomes: [{ id: "work-exists", run: "grep -q done work.txt" }], invariants: [], maxRepairs: 1 };
const POLICY = { defaults: { unclassified: "REQUIRE_APPROVAL" },
                 rules: [{ id: "routine", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }] };

const ADAPTER = (repo, mode) => ({
  id: "agent", command: "node", args: [AGENT, "-p", "${BRIEF}"], brief: "arg", result: "claude-json",
  env: { STWIN_AGENT_MODE: mode, STWIN_KEY_HOME: join(repo, ".keys"), STWIN_BIN: CLI },
});

function scaffold({ mode = "wedge" } = {}) {
  const repo = scratch("stwin-stop-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) {
    must("git", a, { cwd: repo, stdio: "ignore" });
  }
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "mi_STOP", goal: "be stoppable",
    contract: CONTRACT, policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "1h" }),
  });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "agent", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "agent" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  const registry = new ParticipantRegistry([ADAPTER(repo, mode)]);
  return { repo, log, registry, adapter: registry.get("agent") };
}

const sup = (s, over = {}) => new Supervisor({
  log: s.log, repo: s.repo, registry: s.registry, failover: ["agent"],
  pollMs: 25, stallMs: 3_600_000, maxLaunches: 1, maxWaitMs: 200, stdio: "ignore", ...over,
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe("a launch that outlives its ceiling is killed, and says so", () => {
  test("a busy-but-endless launch is stopped by the timeout, not by the stall watchdog", { timeout: 30_000 }, async (t) => {
    // `stallMs` is set to an hour on purpose. If the stall watchdog could reach
    // this the test would pass with the timeout deleted — the two bounds must
    // be distinguishable or only one of them is really here.
    const s = scaffold({ mode: "wedge" });
    const sv = sup(s, { launchTimeoutMs: 700, stallMs: 3_600_000 });
    // The test owns the kill, so that REMOVING the ceiling produces a NAMED
    // failure instead of a hang. Without this the wedged child holds the event
    // loop open, `node --test` never exits, and the verdict on a broken timeout
    // is "the suite stopped responding" — which is not a verdict (rule 4).
    t.after(() => sv.stop());
    const t0 = Date.now();
    const r = await sv.runOnce(s.adapter);
    const elapsed = Date.now() - t0;

    assert.equal(r.reason, "timeout", `a launch past its ceiling reported "${r.reason}"`);
    assert.ok(elapsed < 30_000, `the timeout did not fire — the launch ran ${elapsed}ms`);

    // R5: the participant really did start, or this proves nothing about a
    // timeout. A fixture that failed to launch also "does not finish".
    assert.ok(existsSync(transcriptDir(s.repo)) && readdirSync(transcriptDir(s.repo)).length === 1,
      "harness failure: no transcript, so the participant may never have run");
    assert.match(readFileSync(join(transcriptDir(s.repo), readdirSync(transcriptDir(s.repo))[0]), "utf8"),
      /starting cold/, "harness failure: the wedge fixture never produced output");
  });

  test("a timeout is never reported as a pass", { timeout: 30_000 }, async (t) => {
    const s = scaffold({ mode: "wedge" });
    const sv = sup(s, { launchTimeoutMs: 700 });
    t.after(() => sv.stop());
    const r = await sv.runOnce(s.adapter);

    // THE DISTINGUISHING OBSERVABLE. Both call sites used to read
    // `reason === "stall" ? "stalled" : \`exit ${code}\`` — so a killed launch
    // would have been written to the ledger as `exit null`: a process that chose
    // to stop, with no code and no signal, indistinguishable at a glance from a
    // clean handover.
    assert.match(endingOf(r), /TIMEOUT/, "a killed launch is described as an exit");
    assert.doesNotMatch(endingOf(r), /^exit /);
    assert.equal(r.code, null);
    assert.equal(r.signal, "SIGKILL");

    // And none of the "it finished fine" paths may claim it.
    assert.equal(failedToStart(r), false, "a timeout was classified as a failure to START");
    assert.notEqual(r.inert, true, "a killed launch was called inert — an inert launch is a CLEAN one");

    const rec = s.log.read().filter((e) => e.type === "ParticipantLaunchResult");
    assert.equal(rec.length, 1, "a timed-out launch left no record");
    assert.equal(rec[0].payload.reason, "timeout");
    assert.equal(rec[0].payload.exitCode, null);

    const decided = s.log.read().filter((e) => e.type === "SupervisorDecision" && e.payload.action === "kill-timeout");
    assert.equal(decided.length, 1, "the supervisor killed a launch without recording why");
    assert.match(decided[0].payload.reason, /ceiling/);
  });

  test("a timeout that cannot be a number is refused at construction", () => {
    // R11: `elapsed > NaN` is false forever, which does not FAIL the ceiling —
    // it deletes it, and a wedged launch runs until the wall-clock budget dies
    // eight hours later.
    const s = scaffold();
    for (const bad of [NaN, 0, -1, "600"]) {
      assert.throws(() => sup(s, { launchTimeoutMs: bad }), /launchTimeoutMs/,
        `launchTimeoutMs: ${String(bad)} was accepted — the ceiling would cease to exist`);
    }
    // Infinity is a legal answer and means "no per-launch ceiling" — the old
    // behaviour, stated rather than reached by accident.
    assert.doesNotThrow(() => sup(s, { launchTimeoutMs: Infinity }));

    // The same question for the transcript cap, and it is a SEPARATE guard:
    // `TranscriptSink` also refuses these, but it is constructed inside
    // `runOnce`, so its throw lands mid-mission with the lease already held.
    for (const bad of [NaN, 0, -1, "4096", Infinity]) {
      assert.throws(() => sup(s, { transcriptBytes: bad }), /transcriptBytes/,
        `transcriptBytes: ${String(bad)} built a supervisor that cannot bound what it stores`);
    }
  });

  test("the CLI wires the ceiling — the flag is not decoration", () => {
    // Rule 6: the unit above proves the Supervisor honours a ceiling. It cannot
    // see a CLI that never passes one. Two layers, two guards.
    const body = readFileSync(CLI, "utf8");
    assert.match(body, /launchTimeoutMs:\s*numericFlag\(argv, flag, "launch-timeout-ms"/,
      "stwin run builds a Supervisor without passing the launch ceiling");
    const r = must("node", [CLI, "--help"], { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } },
      { what: "stwin --help" });
    assert.match(r.stdout, /--launch-timeout-ms/, "the ceiling cannot be set by anyone reading --help");
  });
});

describe("a mission can be stopped from a machine that is not running it", () => {
  test("presence is the check — an unreadable cancel is still a cancel", () => {
    // The only unsafe direction here is a supervisor that keeps a runaway
    // mission alive because it could not PARSE the note asking it to stop.
    const repo = scratch("stwin-cancel-");
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    assert.equal(cancelRequested(repo).requested, false);

    writeFileSync(join(repo, ".stwin", "cancel.json"), "{ this is not json");
    assert.equal(cancelRequested(repo).requested, true,
      "a half-written cancel file was read as no cancel at all");

    clearCancel(repo);
    assert.equal(cancelRequested(repo).requested, false, "a cleared cancel still reads as pending");
    // Idempotent: clearing what is not there is not an error.
    assert.doesNotThrow(() => clearCancel(repo));
  });

  test("the supervisor stops a running launch when the file appears mid-flight", { timeout: 30_000 }, async (t) => {
    const s = scaffold({ mode: "wedge" });
    const sv = sup(s, { stallMs: 3_600_000, launchTimeoutMs: 60_000 });
    t.after(() => sv.stop());

    // Written by a DIFFERENT caller than the one running the loop — the same
    // shape the CLI has, without the process boundary the last test adds.
    const pending = (async () => { await sleep(400); requestCancel(s.repo, { reason: "stop it" }); })();
    const r = await sv.runOnce(s.adapter);
    await pending;

    assert.equal(r.reason, "cancelled", `a cancelled launch reported "${r.reason}"`);
    assert.match(endingOf(r), /cancelled/);
    const decided = s.log.read().filter((e) => e.type === "SupervisorDecision" && e.payload.action === "cancel");
    assert.equal(decided.length, 1, "the launch was killed without the reason being recorded");
    assert.match(decided[0].payload.reason, /stop it/, "the operator's reason was not carried");
  });

  test("a cancel between launches is honoured too, not only during one", async () => {
    // A cancel that only worked while a child happened to be alive would
    // silently do nothing for most of a night — the supervisor spends real time
    // verifying, settling decisions and waiting on humans with no child at all.
    const s = scaffold({ mode: "report" });
    requestCancel(s.repo, { reason: "before anything launched" });
    const out = await sup(s).run();

    assert.equal(out.phase, "ABANDONED", `a cancelled mission ended ${out.phase}`);
    assert.match(out.reason, /before anything launched/);
    assert.equal(out.launches, 0, "a cancelled mission launched a participant anyway");
    assert.equal(s.log.read().filter((e) => e.type === "MissionCancelled").length, 1,
      "the mission stopped without recording that it was cancelled");
    assert.equal(fold(s.log.read()).phase, "ABANDONED");
  });

  test("stwin run clears a stale cancel — stop now does not mean never again", () => {
    // The cost of "presence is the check" is that the file outlives the run it
    // stopped. If nothing cleared it, one cancel would make the repository
    // permanently unrunnable.
    const body = readFileSync(CLI, "utf8");
    assert.match(body, /clearCancel\(REPO\)/, "stwin run never clears a previous cancellation");
    // And the Supervisor must NOT be the thing that clears it: a process that
    // can erase its own stop signal cannot be stopped.
    assert.doesNotMatch(readFileSync(join(HERE, "..", "..", "src", "supervise.js"), "utf8"), /clearCancel/,
      "the supervisor can erase the signal that stops it");
  });

  // ── THE ONE THAT PROVES THE PROPERTY ──────────────────────────────────────
  //
  // Everything above runs the supervisor inside this process, so an in-process
  // flag would satisfy all of it. This spawns a real `stwin run` as a separate
  // OS process and stops it from this one, with no shared memory, no signal and
  // no handle — which is the actual claim: the operator is somewhere else.
  test("a real `stwin run` in another process is stopped by `stwin cancel` in this one", { timeout: 120_000 }, async (t) => {
    const s = scaffold({ mode: "wedge" });
    // The adapter has to reach the child process, so it goes through
    // `participants.json` — the same file a real operator would use.
    writeFileSync(join(s.repo, "participants.json"),
      JSON.stringify({ participants: [ADAPTER(s.repo, "wedge")] }, null, 2));

    const env = scrubbedStwinEnv({ STWIN_REPO: s.repo, STWIN_KEY_HOME: join(s.repo, ".keys") });
    const run = spawn("node", [CLI, "run", "--failover", "agent", "--stall-ms", "3600000",
                               "--launch-timeout-ms", "3600000", "--poll-ms", "50"],
                      { cwd: s.repo, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    run.stdout.on("data", (b) => { out += b; });
    run.stderr.on("data", (b) => { out += b; });

    const done = new Promise((resolve) => run.on("exit", (code, signal) => resolve({ code, signal })));
    // Never leave a child behind if an assertion throws (rule 8: kill your own
    // child, by pid, and only your own).
    t.after(() => { try { run.kill("SIGKILL"); } catch { /* already gone */ } });

    // Wait until the WEDGED PARTICIPANT is really running. Asserting on a
    // process that never started would make this test pass hardest when the
    // product was most broken (rule 5).
    const dir = transcriptDir(s.repo);
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (existsSync(dir) && readdirSync(dir).length &&
          readFileSync(join(dir, readdirSync(dir)[0]), "utf8").includes("starting cold")) break;
      await sleep(100);
    }
    assert.ok(existsSync(dir) && readdirSync(dir).length,
      `harness failure: no participant ever launched in the child process.\n${out}`);

    // From HERE — a different pid, holding no lease and no handle on that run.
    const cancel = must("node", [CLI, "cancel", "--reason", "the operator went home"],
      { cwd: s.repo, encoding: "utf8", env }, { what: "stwin cancel" });
    assert.match(cancel.stdout, /cancellation requested/);

    const ended = await Promise.race([done, sleep(30_000).then(() => null)]);
    assert.ok(ended, `the run was never stopped by an out-of-process cancel.\n${out}`);
    assert.equal(ended.code, 7, `a cancelled run exited ${ended.code} (${ended.signal})\n${out}`);

    // The mission says WHY it stopped, on its own ledger, in the operator's
    // words — a stop nothing recorded is a stop nobody can audit.
    const events = readFileSync(join(s.repo, ".stwin", "events.jsonl"), "utf8")
      .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const cancelled = events.filter((e) => e.type === "MissionCancelled");
    assert.equal(cancelled.length, 1, `the run stopped without recording a cancellation.\n${out}`);
    assert.match(cancelled[0].payload.reason, /the operator went home/);
    assert.equal(fold(events).phase, "ABANDONED");

    // And the wedged participant is gone, not orphaned.
    const died = events.filter((e) => e.type === "ParticipantDied");
    assert.ok(died.length >= 1, "the wedged participant was never recorded as dead");
    assert.match(died.at(-1).payload.reason, /cancelled/);
  });
});
