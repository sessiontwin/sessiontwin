// Nothing in this runtime resumed a tool session. Twelve launches per mission,
// each one paying a cold context, each one re-reading a brief that exists
// precisely because the previous conversation was thrown away.
//
// Continuity is cheaper. That is not the interesting half. The interesting half
// is what a resumed launch may NOT do, because a session is state the runtime
// did not create, cannot inspect, and gets back from the SUPERVISED PROCESS'S
// OWN STDOUT — the least trustworthy provenance in the system.
//
// The three properties, each with a test below:
//
//   1. it does not replace the brief   the recompiled brief is still this
//                                      launch's prompt; `--resume` is APPENDED.
//   2. it does not bypass the gate     `admit()` runs per launch and is not
//                                      reachable from a session id.
//   3. it is not a command line        a session id is checked for SHAPE before
//                                      it becomes an argv word, because
//                                      `--dangerously-skip-permissions` is also
//                                      a perfectly good string.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";
import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { Supervisor } from "../../src/supervise.js";
import { ParticipantRegistry, launch, DEFAULT_ADAPTERS } from "../../src/participant.js";
import { transition } from "../../src/lifecycle.js";
import { declareBudget } from "../../src/budget.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const AGENT = join(HERE, "..", "fixtures", "agent-cli.js");
const SESSION = "3f7c1b52-9d4a-4e18-8c2b-7a1e5d0f6b93";

const CONTRACT = { outcomes: [{ id: "work-exists", run: "grep -q done work.txt" }], invariants: [], maxRepairs: 3 };
const POLICY = { defaults: { unclassified: "REQUIRE_APPROVAL" },
                 rules: [{ id: "routine", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }] };

function scaffold({ resume = true } = {}) {
  const repo = scratch("stwin-resume-");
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
    id: "mi_RESUME", goal: "continue rather than restart",
    contract: CONTRACT, policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "1h" }),
  });
  const ctx = (extra = {}) => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }], ...extra });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "agent", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "agent" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  const argvLog = join(repo, "argv.jsonl");
  const registry = new ParticipantRegistry([{
    id: "agent", command: "node", args: [AGENT, "-p", "${BRIEF}"], brief: "arg", result: "claude-json",
    ...(resume ? { resume: { flag: "--resume" } } : {}),
    env: {
      STWIN_AGENT_MODE: "report", STWIN_AGENT_SESSION: SESSION,
      STWIN_AGENT_ARGV_LOG: argvLog, STWIN_KEY_HOME: join(repo, ".keys"),
    },
  }]);
  return { repo, log, registry, argvLog, ctx, adapter: registry.get("agent") };
}

const sup = (s, over = {}) => new Supervisor({
  log: s.log, repo: s.repo, registry: s.registry, failover: ["agent"],
  pollMs: 25, stallMs: 20_000, maxLaunches: 2, maxWaitMs: 200, stdio: "ignore", ...over,
});

/** Every launch's argv, in order — the observable this whole file turns on. */
const argvs = (s) => (existsSync(s.argvLog)
  ? readFileSync(s.argvLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
  : []);

describe("a resumed session continues rather than restarting cold", () => {
  test("the second launch carries the session id the first one reported", async () => {
    const s = scaffold();
    const sv = sup(s, { resumeSessions: true });

    const first = await sv.runOnce(s.adapter);
    assert.equal(first.code, 0, "harness failure: the first launch did not finish");
    assert.equal(first.sessionId, SESSION, "harness failure: the fixture reported no session id");
    assert.equal(first.resumedFrom, null, "the FIRST launch cannot resume anything — there is nothing to resume");

    const second = await sv.runOnce(s.adapter);
    assert.equal(second.code, 0, "harness failure: the second launch did not finish");

    const [a1, a2] = argvs(s);
    assert.ok(a1 && a2, `harness failure: expected two launches, saw ${argvs(s).length}`);

    // THE DISTINGUISHING OBSERVABLE: `--resume <id>` in the second process's
    // real argv, and absent from the first. Not a flag on the Supervisor — the
    // thing that actually reached the child.
    assert.equal(a1.includes("--resume"), false, "a cold first launch was given a resume flag");
    assert.equal(a2.includes("--resume"), true, "the second launch restarted cold — nothing was resumed");
    assert.equal(a2[a2.indexOf("--resume") + 1], SESSION,
      "the second launch resumed something other than the session the first reported");
    assert.equal(second.resumedFrom, SESSION, "the record does not say the launch was resumed");

    // And the fixture confirms it SAW the flag, so this is not merely argv
    // bookkeeping on our side of the pipe.
    assert.match(readFileSync(second.transcript.path, "utf8"), new RegExp(`continuing session ${SESSION}`),
      "the participant did not observe the resumed session");
  });

  test("a resumed launch still gets the fresh brief — it ADDS context, never substitutes", async () => {
    // The failure this forbids: a stale session quietly deciding what this
    // launch is about. `launch()` appends the flag AFTER `${BRIEF}` is expanded,
    // so the recompiled brief is still the prompt on both paths.
    const s = scaffold();
    const sv = sup(s, { resumeSessions: true });
    await sv.runOnce(s.adapter);
    await sv.runOnce(s.adapter);

    const [a1, a2] = argvs(s);
    const brief1 = a1[a1.indexOf("-p") + 1];
    const brief2 = a2[a2.indexOf("-p") + 1];

    assert.ok(brief1 && brief1.length > 50, `harness failure: the first launch got no brief (${brief1})`);
    assert.ok(brief2 && brief2.length > 50,
      "a resumed launch was given no brief — the session replaced the instruction");
    assert.match(brief2, /continue rather than restart/,
      "the resumed launch's prompt does not contain the mission goal");

    // The brief is RECOMPILED, not reused: launch 2's brief reflects a mission
    // that has since had a participant die. If they were byte-identical the
    // assertion above would pass for a runtime that never recompiled at all.
    assert.notEqual(brief1, brief2,
      "the resumed launch got a stale brief — nothing was recompiled between launches");
  });

  test("the comprehension gate runs per launch, resumed or not", async () => {
    // There is no path from a carried session to a gate that was not run —
    // `admit()` runs ahead of the launch and neither reads nor is reachable from
    // a session id. Counted through a real `run()`, because that is the only
    // place `admit()` is actually called.
    const s = scaffold();
    const out = await sup(s, { resumeSessions: true, inertLimit: 2 }).run();

    const events = s.log.read();
    const launches = events.filter((e) => e.type === "ParticipantLaunchResult");
    assert.ok(launches.length >= 2,
      `harness failure: only ${launches.length} launch(es) — nothing to compare (${out.reason})`);

    // The property is ORDERING, not a count. Counting gates against launches
    // compares against the gate the scaffold seeded before launch 1, so it
    // would report a missing gate on a perfectly governed run — and, worse, a
    // seeded-gate-only run would pass a `>= 1` count. What must hold is that
    // every RELAUNCH re-earns admission: between the end of one launch and the
    // start of the next there is a fresh gate result.
    const gateSeqs = events.filter((e) => e.type === "ComprehensionGateResult").map((e) => e.seq);
    for (let i = 1; i < launches.length; i++) {
      const between = gateSeqs.filter((q) => q > launches[i - 1].seq && q < launches[i].seq);
      assert.ok(between.length >= 1,
        `launch ${i + 1} started without re-earning the comprehension gate — ` +
        `no gate between seq ${launches[i - 1].seq} and ${launches[i].seq}`);
    }
    // And the gate really is being graded rather than skipped wholesale.
    assert.ok(gateSeqs.length >= 1, "harness failure: no comprehension gate ran at all");
  });

  test("off by default: cheapness does not get to be the default", async () => {
    const s = scaffold();
    const sv = sup(s);                       // no resumeSessions
    await sv.runOnce(s.adapter);
    await sv.runOnce(s.adapter);
    const [a1, a2] = argvs(s);
    assert.ok(a1 && a2, "harness failure: expected two launches");
    assert.equal(a2.includes("--resume"), false,
      "sessions were resumed without anyone asking — the cold launch is the safe direction");
  });

  test("an adapter that does not DECLARE a resume flag is never given one", async () => {
    // Appending an undeclared flag to a vendor CLI is guessing, and a guess here
    // is a launch that dies on an unknown argument.
    const s = scaffold({ resume: false });
    const sv = sup(s, { resumeSessions: true });
    await sv.runOnce(s.adapter);
    await sv.runOnce(s.adapter);
    const [, a2] = argvs(s);
    assert.ok(a2, "harness failure: expected two launches");
    assert.equal(a2.includes("--resume"), false,
      "a flag the adapter never declared was invented and put on its command line");
  });

  test("a REPAIRING mission launches cold — the runtime asked for a DIFFERENT approach", () => {
    // The judgement, stated where it can be checked. `distinct-strategy` exists
    // because a repair must differ from the attempt that failed, and the single
    // strongest pull back toward that attempt is the conversation in which the
    // model convinced itself of it.
    const s = scaffold();
    const sv = sup(s, { resumeSessions: true });
    sv.sessions.set("agent", SESSION);

    assert.equal(sv.shouldResume(s.adapter), SESSION,
      "harness failure: this session is supposed to be resumable before the phase moves");

    transition(s.log, "EXECUTING", "VERIFYING", s.ctx());
    transition(s.log, "VERIFYING", "REPAIRING", s.ctx({ verdict: { verdict: "FAIL" } }));
    assert.equal(fold(s.log.read()).phase, "REPAIRING", "harness failure: the mission is not REPAIRING");

    assert.equal(sv.shouldResume(s.adapter), null,
      "a repair resumed the conversation that produced the failure it is meant to differ from");
  });

  test("a session id that is not a session id never reaches an argv", () => {
    const s = scaffold();
    const sv = sup(s, { resumeSessions: true });
    // A worker that can choose its successor's FLAGS is a worker that can disarm
    // what watches it. These all arrive by the same route a real id does: the
    // supervised process's own stdout.
    for (const hostile of ["--dangerously-skip-permissions", "--setting-sources user",
                           `${SESSION} --bare`, "", "x", 42, null]) {
      sv.sessions.set("agent", hostile);
      assert.equal(sv.shouldResume(s.adapter), null,
        `${JSON.stringify(hostile)} would have been appended to a child process's command line`);
    }
  });

  test("launch() itself refuses a malformed id, not only the supervisor", () => {
    // Rule 6: the tests above go through `shouldResume`. If `launch()` trusted
    // whatever it was handed, any other caller would be a hole. Two layers.
    const s = scaffold();
    const bad = launch(s.adapter, {
      repo: s.repo, missionId: "mi_RESUME", briefPath: join(s.repo, ".stwin", "brief.md"),
      briefText: "brief", goal: "g", stdio: "ignore",
      resumeSessionId: "--dangerously-skip-permissions",
    });
    try {
      assert.equal(bad.argv.includes("--resume"), false, "launch() appended a resume flag for a malformed id");
      assert.equal(bad.argv.includes("--dangerously-skip-permissions"), false,
        "a hostile string reached the child's argv");
    } finally { try { bad.child.kill("SIGKILL"); } catch { /* already gone */ } }

    const good = launch(s.adapter, {
      repo: s.repo, missionId: "mi_RESUME", briefPath: join(s.repo, ".stwin", "brief.md"),
      briefText: "brief", goal: "g", stdio: "ignore", resumeSessionId: SESSION,
    });
    try {
      // The control. Without it the assertions above pass for a `launch()` that
      // never appends a resume flag at all.
      assert.equal(good.argv.includes("--resume"), true,
        "harness failure: launch() does not append the flag even for a valid id");
      assert.equal(good.argv[good.argv.indexOf("--resume") + 1], SESSION);
    } finally { try { good.child.kill("SIGKILL"); } catch { /* already gone */ } }
  });

  test("the shipped Claude adapter declares how it resumes — the wiring has an end", () => {
    // A resume mechanism no real adapter declares is a mechanism with no call
    // site, which is this repository's one defect class.
    const claude = DEFAULT_ADAPTERS.find((a) => a.id === "claude-code");
    assert.equal(claude.resume?.flag, "--resume");
    assert.equal(claude.result, "claude-json",
      "an adapter that can be resumed but cannot be READ has no way to learn a session id");
  });
});
