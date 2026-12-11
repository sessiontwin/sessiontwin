// 14-b / 13-a — a mission that has settled cannot be reopened.
//
// `from: "*"` is documented at src/lifecycle.js:111 as meaning "any LIVE state",
// and `findTransition` matched it against every state including COMPLETED. Only
// ARCHIVED was in TERMINAL. So a mission that had recorded MissionCompleted{PASS}
// could go COMPLETED -> RECOVERING (guarded only by
// `participant-dead-or-lease-expired`, which is trivially true after completion —
// the participant being gone is what completing means) and then RECOVERING ->
// EXECUTING, and accumulate new effects, spend and authority under a ledger that
// already reads PASS.
//
// This is the other half of the defect Gate Zero closed in `cmdComplete`. That
// fix stopped `complete` asserting its own from-phase; it did not stop the
// mission being moved out of COMPLETED by a different route.
//
// DISTINGUISHING OBSERVABLE (R4): `check(<settled>, ...).ok` — true while the
// wildcard matches settled states, false once it does not. At the CLI level: the
// mission's phase after `resume`, and the number of MissionCompleted events in
// the ledger. Both differ between the healthy and broken builds; neither is a
// value a healthy run could produce by accident.

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { check, findTransition } from "../../src/lifecycle.js";
import { must, ran } from "../helpers/spawn.js";
import { startedMission, completedMission, doWork, MARKER } from "../helpers/mission.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

const ctx = (over = {}) => ({
  state: {
    participant: "claude-opus-5", participantAlive: false, fencingToken: 1,
    crashes: [], handovers: [], effects: new Map(),
    contract: { maxRepairs: 3 }, repairs: 0, handoverAcknowledged: true,
    ...over,
  },
  frontier: [],
  decision: { default: "deny", deadline: "x", author: "human", choice: "approve" },
  reason: "budget exhausted",
});

describe("a settled mission cannot be reopened", () => {
  for (const settled of ["COMPLETED", "ABANDONED"]) {
    test(`${settled} does not match the "any live state" wildcard`, () => {
      assert.equal(findTransition(settled, "RECOVERING"), undefined,
        `${settled} is not a live state; the wildcard is documented as covering live states only`);
    });

    test(`${settled} cannot be moved to RECOVERING`, () => {
      const r = check(settled, "RECOVERING", ctx());
      assert.equal(r.ok, false,
        `a mission that has settled must not be reopened — its recorded verdict would stop meaning anything`);
    });

    test(`${settled} cannot be moved to WAITING_DECISION or ABANDONED either`, () => {
      assert.equal(check(settled, "WAITING_DECISION", ctx()).ok, false);
      if (settled !== "ABANDONED") assert.equal(check(settled, "ABANDONED", ctx()).ok, false);
    });
  }

  test("COMPLETED may still be archived — that is its one legal exit", () => {
    const r = check("COMPLETED", "ARCHIVED", { ...ctx(), revertWindowElapsed: true });
    assert.equal(r.ok, true,
      "archiving is an explicit transition, not the wildcard; it must survive this change");
  });

  test("live states still match the wildcard, so recovery keeps working", () => {
    // The guard that matters: a crash mid-mission must still reach RECOVERING.
    for (const live of ["EXECUTING", "VERIFYING", "REPAIRING"]) {
      assert.equal(check(live, "RECOVERING", ctx()).ok, true,
        `${live} is live and a dead participant must still be recoverable from it`);
    }
  });
});

describe("resume asks the ledger where the mission is", () => {
  // The unit guard above cannot see this: `cmdResume` passed the literal
  // "RECOVERING" as the from-state, so `check` was never told the real phase and
  // the wildcard fix never got a chance to refuse. The ledger then recorded
  // MissionPhaseChanged{from:"RECOVERING"} for a mission that had been COMPLETED.
  //
  // DISTINGUISHING OBSERVABLE: the mission's phase after resume, and the count of
  // from:"RECOVERING" events in a ledger that never entered RECOVERING. Both are
  // impossible values for a healthy run.

  // This fixture used to be `stwin start` then `stwin complete` with zero
  // participant turns, against a contract of `run: "true"`. That is a mission in
  // which nothing happened, completed and verified — the defect `1-b`/`1-d`
  // names — and the suite's own scaffolding depended on it, which is why the
  // defect survived so long here. `completedMission()` proposes an effect,
  // performs it, commits it and resolves it COMMITTED, so the mission reaches
  // COMPLETED the way a real one does. Every assertion below is about what
  // happens *after* a mission settles and keeps its meaning unchanged.
  const completed = () => completedMission({ prefix: "stwin-settled-" });

  const ledger = (m) => readFileSync(join(m.repo, ".stwin", "events.jsonl"), "utf8");

  test("resuming a COMPLETED mission is refused", () => {
    const m = completed();
    try {
      const r = spawnSync("node", [CLI, "resume", "--as", "gpt-5-codex"], { cwd: m.repo, encoding: "utf8", env: m.env });
      assert.notEqual(r.status, 0, `a settled mission has no route back to EXECUTING: ${r.stdout}`);
      assert.match((r.stdout || "") + (r.stderr || ""), /COMPLETED/,
        "and the refusal must name the phase it refused from");
    } finally { m.cleanup(); }
  });

  // ── 14-b-ii ───────────────────────────────────────────────────────────────
  //
  // The same defect, one branch further down the same function. `cmdComplete`
  // derives the real phase for the COMPLETED route (bin/stwin.js:477) and then
  // hands the literal "VERIFYING" to the *rejected* route
  // (bin/stwin.js:504-505), so a COMPLETED mission whose contract has since
  // stopped passing is taken COMPLETED → REPAIRING → EXECUTING and can finish a
  // second time.
  //
  // The reason the guard above never saw it: `completed()` builds its contract
  // with `run: "true"`, which cannot fail, so the rejected branch is unreachable
  // from that fixture. A contract that can fail is the whole test.
  //
  // DISTINGUISHING OBSERVABLE: the number of MissionCompleted events (1 vs 2), and
  // a MissionPhaseChanged whose `from` is VERIFYING recorded while the ledger's
  // last phase was COMPLETED.

  /** A mission whose contract passes or fails depending on one tracked file, so
   *  the same repository can drive `complete` down both branches.
   *
   *  The file is created by the mission's *own work* rather than pre-committed.
   *  It used to be committed at `init`, which made the contract already true
   *  before anyone was launched — the vacuous case now refused at `start`. */
  const breakable = () => startedMission({ prefix: "stwin-reopen-", goal: "ship it" });

  test("a COMPLETED mission whose contract later fails is not reopened", () => {
    const m = breakable();
    try {
      doWork(m);
      m.must(["complete"], { what: "stwin complete" });

      const events0 = ledger(m).split("\n").filter(Boolean).map(JSON.parse);
      assert.equal(events0.filter((e) => e.type === "MissionCompleted").length, 1,
        "harness failure — the mission must complete once before this test means anything");

      // The contract stops passing, in a commit, so the independent verifier on a
      // clean checkout at HEAD sees it too.
      m.git("rm", "-q", MARKER); m.git("commit", "-q", "-m", "break it");

      // `complete` on a settled mission. Exit 5 is the documented refusal.
      const again = spawnSync("node", [CLI, "complete"], { cwd: m.repo, encoding: "utf8", env: m.env });
      assert.notEqual(again.status, 0,
        "completing a settled mission must be refused");

      const events = ledger(m).split("\n").filter(Boolean).map(JSON.parse);
      const phases = events.filter((e) => e.type === "MissionPhaseChanged");

      // The forged move. At this point the ledger's last phase was COMPLETED, so a
      // transition claiming to leave VERIFYING is an account of a state the
      // mission was not in.
      assert.equal(phases.filter((e) => e.payload.to === "REPAIRING").length, 0,
        `a settled mission was moved to REPAIRING: ${JSON.stringify(phases.map((p) => `${p.payload.from}->${p.payload.to}`))}`);

      // And the mission stays finished, once.
      assert.equal(events.filter((e) => e.type === "MissionCompleted").length, 1,
        "the ledger records the mission finishing more than once");
    } finally { m.cleanup(); }
  });

  test("a mission that has NOT settled still reaches REPAIRING when the contract fails", () => {
    // The other side. Refusing every route to REPAIRING would satisfy the test
    // above while destroying the repair loop the product is built on, so pin that
    // a live mission with a failing contract still gets there.
    const m = breakable();
    try {
      // The contract is `test -f done.txt` and the mission has not made it true
      // yet, so it fails without needing to break anything.
      const r = m.cli("complete");
      assert.notEqual(r.status, 0, "a failing contract must be refused");

      const phases = ledger(m).split("\n").filter(Boolean).map(JSON.parse)
        .filter((e) => e.type === "MissionPhaseChanged");
      assert.equal(phases.filter((e) => e.payload.to === "REPAIRING").length, 1,
        `a live mission with a failing contract must reach REPAIRING: ${JSON.stringify(phases.map((p) => `${p.payload.from}->${p.payload.to}`))}`);
      assert.ok(phases.some((e) => e.payload.from === "VERIFYING" && e.payload.to === "REPAIRING"),
        "and it must get there from VERIFYING, which is where it actually was");
    } finally { m.cleanup(); }
  });

  test("no phase change is recorded out of a state the mission was never in", () => {
    // This assertion used to read:
    //
    //     assert.equal(entered || left.length === 0, true, …)
    //
    // A disjunction whose first term is the defect. If the illegal
    // COMPLETED → RECOVERING transition *was* logged, `entered` is true and the
    // assertion passed; if the CLI never ran, `left.length === 0` is true and it
    // passed. It could not fail. Proved by an independent sweep: with
    // `SETTLED = new Set([])` — the exact defect this file exists for — the mission
    // really went COMPLETED → RECOVERING → EXECUTING and this test stayed green.
    //
    // The mission is COMPLETED and `resume` must be refused, so the honest
    // statement is that the ledger touches RECOVERING nowhere at all.
    const m = completed();
    try {
      const r = ran("node", [CLI, "resume", "--as", "gpt-5-codex"],
                    { cwd: m.repo, encoding: "utf8", env: m.env }, "stwin resume");

      // The CLI ran, and it refused for the right reason. Without these two, a
      // `resume` that does not exist at all — or that crashed on startup — leaves
      // a ledger with no RECOVERING events and satisfies everything below.
      assert.notEqual(r.status, 0,
        "harness failure — resume on a settled mission must refuse, or this test proves nothing");
      assert.match((r.stdout || "") + (r.stderr || ""), /COMPLETED/,
        "harness failure — the refusal must name the phase it refused from; this output is not a phase refusal");

      const events = ledger(m).split("\n").filter(Boolean).map(JSON.parse);
      const phases = events.filter((e) => e.type === "MissionPhaseChanged");
      const label = (e) => `${e.payload.from}->${e.payload.to}`;

      assert.deepEqual(phases.filter((e) => e.payload.to === "RECOVERING").map(label), [],
        "a settled mission was moved into RECOVERING");
      assert.deepEqual(phases.filter((e) => e.payload.from === "RECOVERING").map(label), [],
        "the ledger records leaving RECOVERING for a mission that never entered it — a false account of its own history");
      assert.equal(events.filter((e) => e.type === "MissionCompleted").length, 1,
        "and the mission finished exactly once");
    } finally { m.cleanup(); }
  });
});
