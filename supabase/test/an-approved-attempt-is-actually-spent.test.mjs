/**
 * The founder approves another attempt — and one actually runs.
 *
 * THE DEAD END THIS CLOSES. The Super Agent's escalation asks them, in these
 * words: "Approve another attempt, or stop it? Approving does not mark it done
 * — only a Verdict can." Denying always worked: `observeObjectiveClose` closes
 * the objective "failed" on a denial. Approving did NOTHING. `openEscalationFor`
 * ignores answered rows, so the next tick found the same failure count, raised
 * a NEW approval, and asked them the same question — forever, and after the plan
 * work, once per step. The user answered a question the manager then threw away.
 *
 * That is a direct breach of the promise the whole judgment queue exists for:
 * only real decisions reach the founder. A decision that changes nothing is
 * not a real decision, and asking again is worse than never asking.
 *
 * THE RULE. Each answered-and-not-denied escalation grants exactly one extra
 * attempt for the pattern it answered. The grant is spent by the FAILURE it
 * produces, not by a marker — the ceiling is `1 + grants` failures — so:
 *   · it stays a pure function of rows two racing clocks read identically
 *     (the dedupe law, docs/CLOCK-RUNBOOK.md), and
 *   · it cannot be double-spent, unlike a flag on the mission: `advance` nulls
 *     `dedupe_key` when a deduped mission terminates, so no key or marker on a
 *     mission row can be trusted to record "this grant was used".
 *
 * With zero grants every assertion here is the pre-existing behavior, which is
 * pinned below so the change cannot have moved it.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const obs = await import(
  pathToFileURL(join(ROOT, "functions/_shared/super-agent-observe-edge.ts")).href
);

const RECOVERY = obs.escalationPattern(obs.RECOVERY_EXHAUSTED);
const CANNOT_START = obs.escalationPattern(obs.PARTICIPANT_CANNOT_START);

const failedMission = (id, summary) => ({ id, status: "failed", summary: summary || "tests failed" });
const SPEND = "D1 · ABANDONED · You've hit your org's monthly spend limit";

/** An approval row as `advance` loads it (answered = true, with an answer). */
const answered = (pattern, answer) => ({
  id: `ap-${pattern}-${answer}`,
  pattern,
  answer,
  answered: true,
  answered_at: "2026-08-21T12:00:00Z",
});

const PLAN2 = [
  { goal: "Write the failing test", title: "Write the failing test", done_when: "node-test" },
  { goal: "Make it pass", title: "Make it pass", done_when: null },
];

describe("recovery_exhausted — approving grants exactly one attempt", () => {
  const twoFailures = [failedMission("m1"), failedMission("m2")];

  it("with no answer, two failures escalate — unchanged", () => {
    const d = obs.observeObjectiveAdvance(twoFailures);
    assert.equal(d.action, "escalate");
    assert.equal(d.reason, obs.RECOVERY_EXHAUSTED);
  });

  it("an approved escalation enqueues the attempt the user approved", () => {
    const d = obs.observeObjectiveAdvance(twoFailures, {
      answeredEscalations: [answered(RECOVERY, "approve")],
    });
    assert.equal(d.action, "enqueue");
    assert.equal(d.reason, "retry");
    assert.equal(d.attempt, 3, "the third attempt, after two failures");
  });

  it("the granted attempt gets its own dedupe key — two clocks agree, and it is not a re-run of attempt 2", () => {
    const d = obs.observeObjectiveAdvance(twoFailures, {
      answeredEscalations: [answered(RECOVERY, "approve")],
    });
    const key = obs.advanceDedupeKey("obj-1", d);
    assert.equal(key, "obj-retry:obj-1:3");
    assert.notEqual(key, obs.advanceDedupeKey("obj-1", { action: "enqueue", reason: "retry", attempt: 2 }));
    // Same rows in, same key out — the idempotency law.
    assert.equal(
      obs.advanceDedupeKey("obj-1", obs.observeObjectiveAdvance(twoFailures, {
        answeredEscalations: [answered(RECOVERY, "approve")],
      })),
      key,
    );
  });

  it("ONE grant is one attempt — when it fails too, the user is asked again, not retried again", () => {
    const threeFailures = [...twoFailures, failedMission("m3")];
    const d = obs.observeObjectiveAdvance(threeFailures, {
      answeredEscalations: [answered(RECOVERY, "approve")],
    });
    assert.equal(d.action, "escalate", "a spent grant does not keep granting");
    assert.match(d.question, /failed 3 times/);
  });

  it("two grants are two attempts", () => {
    const threeFailures = [...twoFailures, failedMission("m3")];
    const d = obs.observeObjectiveAdvance(threeFailures, {
      answeredEscalations: [
        { ...answered(RECOVERY, "approve"), id: "ap-1" },
        { ...answered(RECOVERY, "approve"), id: "ap-2" },
      ],
    });
    assert.equal(d.action, "enqueue");
    assert.equal(d.attempt, 4);
  });

  it("a DENIAL grants nothing — it is the stop word, and the close observer owns it", () => {
    const d = obs.observeObjectiveAdvance(twoFailures, {
      answeredEscalations: [answered(RECOVERY, "deny")],
    });
    assert.equal(d.action, "escalate");
    const upper = obs.observeObjectiveAdvance(twoFailures, {
      answeredEscalations: [answered(RECOVERY, "DENY")],
    });
    assert.equal(upper.action, "escalate", "the stop word is not case-sensitive");
  });

  it("an answer to a DIFFERENT pattern grants nothing", () => {
    const d = obs.observeObjectiveAdvance(twoFailures, {
      answeredEscalations: [answered(CANNOT_START, "approve")],
    });
    assert.equal(d.action, "escalate");
  });

  it("an OPEN escalation still wins — the user is never asked twice at once", () => {
    const d = obs.observeObjectiveAdvance(twoFailures, {
      openEscalations: [{ id: "open-1", answered: false, pattern: RECOVERY }],
      answeredEscalations: [answered(RECOVERY, "approve")],
    });
    assert.equal(d.action, "skip");
    assert.match(d.why, /open escalation already exists/);
  });
});

describe("participant_cannot_start — no automatic retry, but a granted one runs", () => {
  it("the first failure escalates and burns no retry — unchanged", () => {
    const d = obs.observeObjectiveAdvance([failedMission("m1", SPEND)]);
    assert.equal(d.action, "escalate");
    assert.equal(d.reason, obs.PARTICIPANT_CANNOT_START);
  });

  it("after the user fixes it and approves, the attempt runs", () => {
    const d = obs.observeObjectiveAdvance([failedMission("m1", SPEND)], {
      answeredEscalations: [answered(CANNOT_START, "approve")],
    });
    assert.equal(d.action, "enqueue");
    assert.equal(d.attempt, 2);
  });

  it("if it could not start again, the user is asked again — one grant, one attempt", () => {
    const d = obs.observeObjectiveAdvance(
      [failedMission("m1", SPEND), failedMission("m2", SPEND)],
      { answeredEscalations: [answered(CANNOT_START, "approve")] },
    );
    assert.equal(d.action, "escalate");
    assert.equal(d.reason, obs.PARTICIPANT_CANNOT_START);
  });
});

describe("with a plan, a grant is spent on the step the user was asked about", () => {
  const stepFail = (id) => ({ id, status: "failed", summary: "tests failed" });
  const planPattern = (reason, step) => `super agent escalation: ${reason} (step ${step}/2)`;

  it("two failures on step 1 escalate naming the step — unchanged", () => {
    const d = obs.observeObjectivePlanAdvance(PLAN2, [stepFail("m1"), stepFail("m2")], []);
    assert.equal(d.action, "escalate");
    assert.match(d.question, /Step 1 of 2/);
    assert.equal(d.pattern, planPattern(obs.RECOVERY_EXHAUSTED, 1));
  });

  it("approving step 1 enqueues step 1 again — not step 2, and never a skip", () => {
    const d = obs.observeObjectivePlanAdvance(PLAN2, [stepFail("m1"), stepFail("m2")], [], {
      answeredEscalations: [answered(planPattern(obs.RECOVERY_EXHAUSTED, 1), "approve")],
    });
    assert.equal(d.action, "enqueue");
    assert.equal(d.reason, "plan_step_retry");
    assert.equal(d.step_index, 0, "the step the user was asked about");
    assert.equal(d.goal, PLAN2[0].goal);
    assert.equal(obs.advanceDedupeKey("obj-1", d), "obj-step-retry:obj-1:0:3");
  });

  it("approving step 1 grants NOTHING to step 2 — the pattern carries the step", () => {
    /* Step 1 verified, step 2 twice failed: a grant answered for step 1 must
     * not silently buy an attempt at a step the user was never asked about. */
    const missions = [
      { id: "m1", status: "completed" },
      stepFail("m2"),
      stepFail("m3"),
    ];
    const verdicts = [{ id: "v1", mission_id: "m1", passed: true }];
    const d = obs.observeObjectivePlanAdvance(PLAN2, missions, verdicts, {
      answeredEscalations: [answered(planPattern(obs.RECOVERY_EXHAUSTED, 1), "approve")],
    });
    assert.equal(d.action, "escalate");
    assert.match(d.question, /Step 2 of 2/);
  });

  it("approving step 2 spends on step 2", () => {
    const missions = [
      { id: "m1", status: "completed" },
      stepFail("m2"),
      stepFail("m3"),
    ];
    const verdicts = [{ id: "v1", mission_id: "m1", passed: true }];
    const d = obs.observeObjectivePlanAdvance(PLAN2, missions, verdicts, {
      answeredEscalations: [answered(planPattern(obs.RECOVERY_EXHAUSTED, 2), "approve")],
    });
    assert.equal(d.action, "enqueue");
    assert.equal(d.step_index, 1);
  });

  it("a grant never manufactures a verdict or a close", () => {
    const d = obs.observeObjectivePlanAdvance(PLAN2, [stepFail("m1"), stepFail("m2")], [], {
      answeredEscalations: [answered(planPattern(obs.RECOVERY_EXHAUSTED, 1), "approve")],
    });
    assert.notEqual(d.action, "close");
    assert.ok(!("verdict_ids" in d), "advance mints no verdict, granted or not");
  });
});

describe("advance hands the answered rows to the decision", () => {
  it("both observers are called with answeredEscalations", () => {
    const src = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
    assert.match(
      src,
      /observeObjectivePlanAdvance\([\s\S]{0,240}answeredEscalations: answeredForObjective/,
    );
    assert.match(
      src,
      /observeObjectiveAdvance\(linked \|\| \[\], \{[\s\S]{0,160}answeredEscalations: answeredForObjective/,
    );
  });

  it("the answered rows are loaded per objective, not per close", () => {
    const src = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
    // Hoisted above the close block, so a tick with no verdict read still spends a grant.
    /* Anchored on the close CALL rather than on the shape of the guard in front
     * of it. This read `if (verdictRowsForClose) {`, which stopped matching when
     * the guard also learned to refuse a truncated MISSION window
     * (`&& !linkedTruncated`). What this test is about is the ORDER — the grant
     * is read before the close, whatever the close is guarded on. */
    const hoisted = src.indexOf("const answeredForObjective = (answeredApprovals || []).filter(");
    const closeBlock = src.indexOf("const closeDecision = observeObjectiveClose(");
    assert.ok(hoisted !== -1 && closeBlock !== -1);
    assert.ok(hoisted < closeBlock, "an approved attempt must not depend on the verdict read");
  });
});
