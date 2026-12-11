// A gate that asks nothing must not be recorded as a gate that was passed.
//
// Found by reading the ledger of a live `kill -9` recovery on 2026-08-05:
//
//     ComprehensionGateResult {"participant":"claude-code","questions":0,
//                              "passed":true,"graded":[]}
//     ComprehensionGatePassed {"participant":"claude-code","questions":0}
//
// Two independent defects, in the same six lines, and the runtime's own CLAUDE.md
// names the class: "a check that ceases to exist is worse than a check that
// fails, because it licenses the action" (R11).
//
//   1. VACUOUS PASS. `gateQuestions()` returns `[]` unless the mission has
//      ruled-out approaches, constraints, or recorded decisions. Most missions
//      have none. `gradeGate([], [])` then computes `[].every(...)`, which is
//      `true`, and the ledger records a passed comprehension gate over an empty
//      exam.
//
//   2. THE SUPERVISOR SITS THE EXAM. `admit()` calls
//      `gradeGate(qs, qs.map(q => q.accept[0]))` — it answers each question with
//      that question's own accepted answer and then grades itself. The
//      participant is never asked and has no reply channel: `src/participant.js`
//      runs `claude -p "<brief>"` and reads no structured response.
//
// The README claimed the successor "answers questions drawn from mission state
// before it is given write access". It does not. That sentence is corrected
// rather than the mechanism faked — building a real gate needs a participant
// protocol that does not exist, and a wrong answer would block recovery on a
// live mission (R7, R10).
//
// THE DISTINGUISHING OBSERVABLE (rule 4): the ledger payload. A recovery event
// must carry `answeredBy` and `vacuous`, so no reader can take "passed" for a
// demonstration by the participant. Before the fix the payload had neither key,
// and `passed: true` was the only thing a reader saw.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Not `import.meta.dirname`: it does not exist on Node 18, a supported engine,
// where it is undefined and `join()` throws before the assertion is reached.
const HERE = fileURLToPath(new URL(".", import.meta.url));
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { Supervisor } from "../../src/supervise.js";
import { transition } from "../../src/lifecycle.js";
import { declareBudget } from "../../src/budget.js";
import { gateQuestions, gradeGate } from "../../src/recover.js";
import { ParticipantRegistry } from "../../src/participant.js";

describe("the comprehension gate does not certify an empty exam", () => {
  test("an empty question set is reported as vacuous, not merely passed", () => {
    const g = gradeGate([], []);
    assert.equal(g.vacuous, true,
      "`[].every()` is true — without an explicit flag, 'nothing was asked' and " +
      "'everything was answered correctly' are the same value");
  });

  test("a real question set is not vacuous", () => {
    // The counterweight: if `vacuous` were hardcoded true the flag would be
    // noise, and the guard above would pass for the wrong reason.
    const qs = [{ id: "constraint", ask: "?", accept: ["never modify vendor/"] }];
    const g = gradeGate(qs, ["never modify vendor/"]);
    assert.equal(g.vacuous, false);
    assert.equal(g.passed, true);
  });

  test("an ordinary mission genuinely produces no questions — this is not hypothetical", () => {
    // The reason the vacuous branch is the NORMAL path rather than an edge case.
    const s = fold([{ seq: 1, type: "MissionCreated", ts: new Date(0).toISOString(), payload: {
      id: "mi_X", goal: "g",
      contract: { outcomes: [{ id: "tests", run: "true" }], invariants: [], maxRepairs: 3 },
      policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
      budget: declareBudget({ usd: 1, wallClock: "1h" }),
    } }]);
    assert.equal(gateQuestions(s).length, 0,
      "a fresh mission has no ruled-out approaches, no constraints and no decisions");
  });

  test("the ledger records who answered, so it cannot read as a participant demonstration", () => {
    const repo = scratch("stwin gate-");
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
      id: "mi_GATE", goal: "recover and admit a successor",
      contract: { outcomes: [{ id: "tests", run: "true" }], invariants: [], maxRepairs: 3 },
      policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
      budget: declareBudget({ usd: 50, wallClock: "8h" }),
    });
    transition(log, "DRAFT", "PLANNED",
      { state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });

    const sv = new Supervisor({ log, repo, registry: new ParticipantRegistry() });
    assert.equal(sv.admit({ id: "claude-code" }), true, "an ordinary admission still succeeds");

    const ev = log.read().find((e) => e.type === "ComprehensionGateResult");
    assert.ok(ev, "the admission must be on the ledger");
    assert.equal(ev.payload.answeredBy, "supervisor",
      "the answers come from each question's own accept list — the ledger must say so, " +
      "because 'passed' otherwise reads as the participant having demonstrated something");
    assert.equal(ev.payload.vacuous, true,
      "nothing was asked on this mission, and the record must carry that");

    const passed = log.read().find((e) => e.type === "ComprehensionGatePassed");
    assert.equal(passed, undefined,
      "must not emit a separate PASSED event — that reads as certification the participant sat an exam");
  });

  test("the README no longer claims the successor answers anything", () => {
    // R9 — prose is code. The claim was false in two independent ways and is the
    // kind of sentence a buyer quotes back.
    const readme = must("cat", ["README.md"], { cwd: join(HERE, "..", "..") }).stdout;
    assert.doesNotMatch(readme, /answers\s+questions\s+drawn\s+from\s+mission\s+state/i,
      "the README must not claim a comprehension gate the participant never sits");
    assert.match(readme, /comprehension gate does not gate/i,
      "and it must disclose the gap, the way this project discloses its other defeats");
  });
});
