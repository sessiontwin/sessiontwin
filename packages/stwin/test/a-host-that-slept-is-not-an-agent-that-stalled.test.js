/**
 * THE SUPERVISOR KILLED ITS OWN PARTICIPANT FOR SOMETHING THE KERNEL DID.
 *
 * Every ceiling in `stopReasonFor` is `Date.now()`. When macOS suspends the
 * machine — and `pmset -g custom` on the founder's Mac says `sleep 1` on AC as
 * well as battery — the poll loop resumes hours later, `now - lastMove` is
 * enormous, and the supervisor concludes the agent stalled. It kills it, and the
 * morning report records the wrong cause: work lost AND the wrong reason
 * written down, which is the worse half.
 *
 * `morning/lib/stay-awake.js` carries the receipt from the other side of the
 * same problem: five hours seventeen minutes with no management tick, because
 * the Mac slept.
 *
 * The night script now holds a `caffeinate` assertion (4ffc1ec) — that is the
 * fix. This is what happens when it fails anyway: a lid, a forced sleep, a VM
 * paused. Frozen time is subtracted from both PER-LAUNCH bounds and the freeze
 * is recorded, so the ledger says what happened instead of accusing the agent.
 *
 * THE MISSION'S OWN WALL-CLOCK BUDGET IS DELIBERATELY NOT REBASED. A four-hour
 * night is four hours of wall time; a machine sleeping through some of them does
 * not make it a longer night. Only the ceilings that bound how long a
 * PARTICIPANT may run move.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "./helpers/spawn.js";

import { suspensionGap, Supervisor } from "../src/supervise.js";
import { Log } from "../src/log.js";
import { fold } from "../src/state.js";
import { ParticipantRegistry } from "../src/participant.js";
import { transition } from "../src/lifecycle.js";
import { declareBudget } from "../src/budget.js";

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "supervise.js"), "utf8");

describe("ordinary jitter is NOT a suspension — the expensive direction to be wrong in", () => {
  for (const [what, expected, actual] of [
    ["an exact poll", 2000, 2000],
    ["400ms of jitter", 2000, 2400],
    ["a loaded machine, 3x slow", 2000, 6000],
    ["a very loaded machine, 10s late", 2000, 12000],
    ["under the 30s floor even when proportionally huge", 1, 25_000],
    ["a poll that returned early", 2000, 1500],
  ]) {
    test(`${what} forgives nothing`, () => {
      assert.equal(
        suspensionGap(expected, actual), 0,
        `${what} was treated as a suspension — a real stall would now be forgiven`,
      );
    });
  }
});

describe("a genuine freeze is measured", () => {
  test("a two-second poll that returns 45 seconds later", () => {
    assert.equal(suspensionGap(2000, 45_000), 43_000);
  });

  test("a night-long sleep", () => {
    const fiveHours = 5 * 3600e3;
    assert.equal(suspensionGap(2000, fiveHours + 2000), fiveHours);
  });

  test("it must clear BOTH bars, not either", () => {
    // 4x expected but under the floor: not a suspension.
    assert.equal(suspensionGap(5000, 5000 + 25_000), 0);
    // over the floor but under 4x: not a suspension either.
    assert.equal(suspensionGap(60_000, 60_000 + 40_000), 0);
    // both: yes.
    assert.ok(suspensionGap(5000, 5000 + 40_000) > 0);
  });

  test("nonsense in, zero out — never NaN into a clock", () => {
    // `elapsed > NaN` is false forever, which does not fail a bound: it deletes
    // it. This codebase has a rule about that.
    for (const [a, b] of [[NaN, 1000], [1000, NaN], [undefined, 1000], [1000, null], ["x", "y"]]) {
      assert.equal(suspensionGap(a, b), 0);
    }
  });
});

describe("the loop uses it, and moves the right clocks", () => {
  const loop = SRC.slice(SRC.indexOf("while (!exited) {"), SRC.indexOf("const stop = this.stopReasonFor"));

  test("the gap is measured against the poll it asked for", () => {
    assert.match(loop, /suspensionGap\(this\.pollMs, now - lastPollAt\)/);
  });

  test("both per-launch clocks are rebased, or one bound still fires wrongly", () => {
    assert.match(loop, /startedAt \+= frozen/, "the launch ceiling still counts frozen time");
    assert.match(loop, /lastMove \+= frozen/, "the stall ceiling still counts frozen time");
  });

  test("and the freeze is RECORDED — a silent rebase is a supervisor lying by omission", () => {
    /* Matched as an ORDERED BLOCK, not as three separate strings.
     *
     * The first version asserted the three lines independently, and a mutation
     * that changed `this.decide(...)` to `if (false) this.decide(...)` left all
     * three present and the test green — a silent rebase, which is the exact
     * thing this test exists to forbid. A source assertion cannot tell "called"
     * from "written" unless it pins the structure around the call. */
    const block = loop.match(
      /if \(frozen > 0\) \{\s*startedAt \+= frozen;\s*lastMove \+= frozen;\s*this\.decide\("host-suspended",/,
    );
    assert.ok(
      block,
      "the rebase and the record are no longer one guarded block — either the freeze is "
      + "recorded without rebasing, or the clocks move without anyone being told",
    );
    assert.match(loop, /the participant was not/);
  });

  test("nothing rebases the mission's wall-clock budget", () => {
    // The whole file, not just the loop: a night is wall hours.
    assert.doesNotMatch(SRC, /budget\w*\s*\+=\s*frozen|deadline\w*\s*\+=\s*frozen/i);
  });
});

/* THE LOOP, RUN — not read.
 *
 * Every assertion above is about source text or a pure function, and all of them
 * were green while the suspension branch could not execute: `startedAt` was a
 * `const`, so `startedAt += frozen` threw `TypeError: Assignment to constant
 * variable` the first time a host actually slept. The throw left runOnce past
 * the kill, the channel close and the ledger record, and the participant kept
 * running with nobody supervising it.
 *
 * So this drives a real runOnce, moves the clock 60 s forward while the
 * participant is running, and reads the outcome off the ledger.
 *
 * The distinguishing observables:
 *   - runOnce RETURNS (broken: it throws a TypeError);
 *   - the launch ended by its own `exit`, code 0 (broken by a missing rebase of
 *     `startedAt`: `reason: "timeout"`, killed at a 30 s launch ceiling that the
 *     60 s freeze alone exceeds);
 *   - a `host-suspended` SupervisorDecision is on the ledger. */
describe("a real launch survives a host suspension", () => {
  test("runOnce returns, the participant is not killed, and the freeze is on the ledger", async () => {
    const repo = mkdtempSync(join(tmpdir(), "stwin-slept-"));
    const home = mkdtempSync(join(tmpdir(), "stwin-slept-home-"));
    const realNow = Date.now;
    let sup;
    try {
      for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
        must("git", a, { cwd: repo, stdio: "ignore" });
      writeFileSync(join(repo, "seed.txt"), "seed\n");
      must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
      must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
      mkdirSync(join(repo, ".stwin"), { recursive: true });
      const log = new Log(join(repo, ".stwin"), { home });
      log.append("MissionCreated", {
        id: "mi_SLEPT", goal: "g",
        contract: { outcomes: [{ id: "a", run: "true" }], invariants: [], maxRepairs: 1 },
        policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
        budget: declareBudget({ usd: 5, wallClock: "1h" }),
      });
      const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
      transition(log, "DRAFT", "PLANNED", ctx());
      log.append("LeaseAcquired", { participant: "sleeper", fencingToken: 1 });
      log.append("ComprehensionGatePassed", { participant: "sleeper" });
      transition(log, "PLANNED", "EXECUTING", ctx());

      const registry = new ParticipantRegistry([{
        id: "sleeper", command: "node", args: ["-e", "setTimeout(() => {}, 1500)"], brief: "env", env: { HOME: home },
      }]);
      sup = new Supervisor({
        log, repo, registry, failover: ["sleeper"],
        pollMs: 25, stallMs: 600_000, launchTimeoutMs: 30_000, stdio: "ignore",
      });
      sup.fencingToken = 1;

      // The host "sleeps" once, for 60 s, while the participant is running.
      let offset = 0;
      Date.now = () => realNow() + offset;
      const jump = setTimeout(() => { offset = 60_000; }, 300);

      let r;
      try {
        r = await sup.runOnce(registry.get("sleeper"));
      } finally {
        clearTimeout(jump);
        Date.now = realNow;
      }

      assert.equal(r.reason, "exit",
        `the launch ended by ${JSON.stringify(r.reason)}, not by its own exit — frozen time was counted against a per-launch ceiling`);
      assert.equal(r.code, 0, "the participant did not exit cleanly");
      const suspended = log.read().filter((e) => e.type === "SupervisorDecision" && e.payload?.action === "host-suspended");
      assert.equal(suspended.length, 1, "the freeze was not recorded exactly once — a silent rebase, or none");
      assert.match(suspended[0].payload.reason, /suspended for 60s/);
    } finally {
      Date.now = realNow;
      // Kill only our own child, by pid (CLAUDE.md rule 8), if a failure left it running.
      try { if (sup?.child?.pid) process.kill(sup.child.pid, "SIGKILL"); } catch { /* already gone */ }
      rmSync(repo, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
});
