// Gate Zero: the runtime converted a failure into a success.
//
// A participant was launched, failed to authenticate, printed
// "401 OAuth access token has been revoked" and exited 1. The runtime saw it —
// `ParticipantDied {clean: false}` is in the ledger — and then completed the
// mission: `✓ COMPLETE — verified`, exit 0, with the work untouched. The
// contract `stwin init` writes has one outcome, "your existing tests pass",
// which was already true before anyone was launched.
//
// The failure was never lost in the sense of being swallowed. It was recorded
// and then read by nothing: `clean` is folded into `state.crashes`, and
// `state.crashes` is consulted only by the morning report. The six guards on
// VERIFYING → COMPLETED never asked whether a single participant turn had
// succeeded.
//
// The invariant below is deliberately narrower than "no crashes". A crash is
// survivable and the product's headline demo depends on it being survivable:
// `pkill -9` mid-effect, a successor picks the work up, the mission finishes.
// What must never happen is a mission completing when *every* turn failed and
// *nothing* was produced — because then the contract passed for a reason that
// has nothing to do with the mission.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must } from "../helpers/spawn.js";

import { check } from "../../src/lifecycle.js";
import { Log } from "../../src/log.js";
import { fold, work } from "../../src/state.js";
import { Supervisor } from "../../src/supervise.js";
import { ParticipantRegistry } from "../../src/participant.js";
import { transition } from "../../src/lifecycle.js";
import { declareBudget } from "../../src/budget.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");

// ── The guard, structurally ───────────────────────────────────────────────
//
// These read folded state, not printed output: a mission that completes while
// its only participant turn failed is illegal at the transition, whatever the
// terminal happened to say.

describe("a mission cannot complete when every turn failed and nothing landed", () => {
  const PASS = {
    verdict: "PASS",
    verifier: "independent-verifier",
    results: [{ id: "tests", status: "PASS", judged: "deterministic", detail: "npm test" }],
  };

  // `work` is computed by the fold's own `work()` rather than written out here,
  // so this fixture cannot drift away from what the runtime actually derives. A
  // hand-written `work` would let these tests keep passing after a change to the
  // fold that stopped counting anything.
  const ctx = ({ crashes = [], handovers = [], effects = [], proposed = null } = {}) => {
    const state = {
      participant: "claude-code",
      crashes, handovers,
      effects: new Map(effects.map((e, i) => [`ef_${i}`, e])),
      effectsProposed: proposed ?? effects.length,
      contract: { maxRepairs: 3 }, repairs: 0,
    };
    return { state: { ...state, work: work(state) }, frontier: [], verdict: PASS };
  };

  const crash = { ts: "2026-07-27T00:00:00.000Z", reason: "exit 1", participant: "claude-code" };
  const handover = { ts: "2026-07-27T00:01:00.000Z", reason: "exit 0", participant: "claude-code" };
  const committed = { status: "COMMITTED" };

  test("a passing contract is not enough when the only participant turn crashed", () => {
    const c = ctx({ crashes: [crash] });
    const r = check("VERIFYING", "COMPLETED", c);
    assert.equal(r.ok, false,
      "every launch failed and nothing was produced — the contract passed for reasons unrelated to this mission");
    assert.ok(r.violations.length, "the refusal must name the guard that refused it");
  });

  test("the refusal names both guards, so the ledger records which ones", () => {
    const r = check("VERIFYING", "COMPLETED", ctx({ crashes: [crash] }));
    assert.deepEqual(r.violations, ["crash-answered-by-work", "work-happened"],
      "the crash was unanswered *and* nothing happened at all — two separate facts, two named guards");
  });

  // ── 1-c ───────────────────────────────────────────────────────────────────
  //
  // This assertion used to read `assert.equal(r.ok, true)` and was the thing
  // holding the defect in place. A handover is only a turn that *exited
  // cleanly*, so a single no-op turn — an unwired adapter running nothing and
  // exiting 0 — answered a night in which every other turn died. The successor
  // in the kill -9 demo does not answer the crash by existing; it answers it by
  // committing the work the killed participant was part-way through, which is
  // the case immediately below.
  test("a crash answered by a clean turn that produced nothing is NOT answered", () => {
    const r = check("VERIFYING", "COMPLETED", ctx({ crashes: [crash], handovers: [handover] }));
    assert.equal(r.ok, false,
      "a turn that exited 0 having produced nothing does not answer a turn that died");
    assert.ok(r.violations.includes("crash-answered-by-work"),
      `the crash guard must be the one that refuses; got ${JSON.stringify(r.violations)}`);
  });

  test("a crash answered by committed work still completes — kill -9 recovery must keep working", () => {
    const r = check("VERIFYING", "COMPLETED", ctx({ crashes: [crash], effects: [committed] }));
    assert.equal(r.ok, true, "the work landed despite the crash — that is the case recovery exists for");
  });

  test("a crash answered by a clean turn that DID commit work completes", () => {
    // The demo's actual shape: participant killed mid-effect, successor takes
    // the lease, finishes the work, exits 0. Both a handover and a commit.
    const r = check("VERIFYING", "COMPLETED", ctx({ crashes: [crash], handovers: [handover], effects: [committed] }));
    assert.equal(r.ok, true, "this is the headline demo and it must stay legal");
  });

  // ── 1-b ───────────────────────────────────────────────────────────────────
  //
  // This assertion used to read `.ok, true` for a mission with one clean turn
  // and zero effects — `crash-answered-by-work` returns true as soon as there
  // are no crashes, and no other guard asked whether anything had happened. That
  // is the whole of the vacuous completion: `stwin start && stwin complete`.
  test("a mission in which nothing happened does NOT complete, crashes or not", () => {
    const r = check("VERIFYING", "COMPLETED", ctx({ handovers: [handover] }));
    assert.equal(r.ok, false,
      "one clean turn that produced nothing is not a mission; the contract passed at second zero");
    assert.deepEqual(r.violations, ["work-happened"],
      "no crash to answer, so the refusal is precisely that no work happened");
  });

  test("a mission with no crashes and real work completes", () => {
    assert.equal(check("VERIFYING", "COMPLETED", ctx({ handovers: [handover], effects: [committed] })).ok, true,
      "the ordinary successful night must still finish");
  });

  test("an effect proposed and denied still counts as a turn having happened", () => {
    // The weaker of the two strengths, deliberately. A participant that ran,
    // proposed an effect and had it refused did do something — the mission is
    // not vacuous — but it did not *land* work, so it still cannot answer a
    // crash. The two guards read different strengths of the same fact.
    const denied = ctx({ effects: [{ status: "DENIED" }] });
    assert.equal(check("VERIFYING", "COMPLETED", denied).ok, true,
      "a proposal that policy refused is still evidence the mission happened");

    const deniedAfterCrash = ctx({ crashes: [crash], effects: [{ status: "DENIED" }] });
    assert.equal(check("VERIFYING", "COMPLETED", deniedAfterCrash).ok, false,
      "but a denied proposal is not work that landed, so it cannot answer a crash");
    assert.deepEqual(deniedAfterCrash.state.work, { proposed: 1, committed: 0, any: true });
  });

  test("a context that did not come from fold() fails closed", () => {
    // A guard that passes because its input is missing is the same defect one
    // level up. `work` absent must refuse, never wave through.
    const r = check("VERIFYING", "COMPLETED", { state: { crashes: [], handovers: [], effects: new Map() }, frontier: [], verdict: PASS });
    assert.equal(r.ok, false, "no `work` fact means the runtime cannot say a mission happened");
    assert.ok(r.violations.includes("work-happened"));
  });
});

// ── The whole path, through the supervisor ────────────────────────────────

describe("a participant that never authenticates cannot produce a verified mission", () => {
  const CONTRACT = { version: 1, constraints: [], invariants: [], outcomes: [{ id: "tests", run: "true" }], maxRepairs: 2 };
  const POLICY = { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] };

  /** A repo whose test suite already passes, and a participant that 401s. */
  function scaffold() {
    const repo = mkdtempSync(join(tmpdir(), "stwin-gate0-"));
    for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                     ["config", "commit.gpgsign", "false"]]) must("git", a, { cwd: repo, stdio: "ignore" });
    writeFileSync(join(repo, "app.py"), "from datetime import datetime\ndef s(): return datetime.utcnow()\n");
    must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

    const failing = join(repo, "unauthenticated.sh");
    writeFileSync(failing, "#!/bin/bash\necho 'Failed to authenticate. API Error: 401 OAuth access token has been revoked.' >&2\nexit 1\n");
    chmodSync(failing, 0o755);

    mkdirSync(join(repo, ".stwin"), { recursive: true });
    const log = new Log(join(repo, ".stwin"));
    log.append("MissionCreated", {
      id: "mi_GATE0", goal: "eliminate datetime.utcnow()",
      contract: CONTRACT, policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "1h" }),
    });
    const c = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
    transition(log, "DRAFT", "PLANNED", c());
    log.append("LeaseAcquired", { participant: "unauth", fencingToken: 1 });
    log.append("ComprehensionGatePassed", { participant: "unauth" });
    transition(log, "PLANNED", "EXECUTING", c());

    const registry = new ParticipantRegistry([{ id: "unauth", command: failing, args: [], brief: "env" }]);
    return { repo, log, registry, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
  }

  test("the mission does not reach COMPLETED", async () => {
    const s = scaffold();
    try {
      const out = await new Supervisor({
        log: s.log, repo: s.repo, registry: s.registry, failover: ["unauth"],
        pollMs: 25, stallMs: 2000, maxLaunches: 3, maxWaitMs: 400, stdio: "ignore",
      }).run();

      assert.notEqual(out.phase, "COMPLETED",
        "the participant never authenticated, never ran, and produced nothing — this mission is not done");
      assert.equal(fold(s.log.read()).phase !== "COMPLETED", true, "and the ledger must agree");
    } finally { s.cleanup(); }
  });

  test("no MissionCompleted is ever appended", async () => {
    const s = scaffold();
    try {
      await new Supervisor({
        log: s.log, repo: s.repo, registry: s.registry, failover: ["unauth"],
        pollMs: 25, stallMs: 2000, maxLaunches: 3, maxWaitMs: 400, stdio: "ignore",
      }).run();

      const types = s.log.read().map((e) => e.type);
      assert.equal(types.includes("MissionCompleted"), false,
        "a mission whose every turn failed must never record a verdict of PASS");
      assert.ok(types.includes("ParticipantDied"), "the death is still recorded — this is about acting on it, not hiding it");
    } finally { s.cleanup(); }
  });

  test("the refusal names the guard in the ledger, not just on the terminal", async () => {
    const s = scaffold();
    try {
      await new Supervisor({
        log: s.log, repo: s.repo, registry: s.registry, failover: ["unauth"],
        pollMs: 25, stallMs: 2000, maxLaunches: 3, maxWaitMs: 400, stdio: "ignore",
      }).run();

      const rejected = s.log.read().filter((e) => e.type === "CompletionRejected");
      assert.ok(rejected.length, "the runtime must record that it refused, and why");
      assert.ok(rejected.some((e) => (e.payload.failedGuards || []).includes("crash-answered-by-work")),
        `the guard must be named in the ledger; got ${JSON.stringify(rejected.map((e) => e.payload.failedGuards))}`);
    } finally { s.cleanup(); }
  });
});
