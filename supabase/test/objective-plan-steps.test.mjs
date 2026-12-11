/**
 * The founder's plan, delegated step by step — 2026-08-21.
 *
 * The Objectives editor has built `plan` (≤12 steps, done_when a verifier
 * NAME) and os-api has sent it; `create_objective` silently discarded it and
 * the Super Agent loop could only ever mint ONE cold-start mission per
 * objective (`obj-advance:<id>`) plus retries. These tests pin the fix:
 *
 *   · create_objective validates and STORES body.plan (migration
 *     20260821100000_objective_plan.sql) — malformed is a 4xx sentence,
 *     missing stays fine.
 *   · the loop enqueues the first pending step cold, and step N+1 only after
 *     step N is completed AND a PASS Verdict names its mission. Dedupe keys
 *     are per step (obj-step / obj-step-retry) and idempotent under racing
 *     clocks.
 *   · the terminal close with a plan requires the LAST step verified — a
 *     PASS on step 1 of 2 keeps the objective open. (Mutation check: revert
 *     the plan gate in observeObjectiveClose so passIds alone close, and
 *     "step-1 PASS does not close a 2-step plan" below fails.)
 *   · with no plan, behavior is exactly the pre-plan loop — same functions,
 *     same keys, same skips.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "functions/_shared/super-agent-observe-edge.ts");
const obs = await import(pathToFileURL(SRC).href);
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const VERIFIERS = ["node-test", "npm-test", "proof-note"];
const PLAN2 = [
  { goal: "Write the failing test", title: "Write the failing test", done_when: "node-test" },
  { goal: "Make it pass", title: "Make it pass", done_when: null },
];
const pass = (vid, mid) => ({ id: vid, mission_id: mid, passed: true });

describe("validatePlanInput — the create_objective wire", () => {
  it("missing or empty plan is fine — plan stays optional", () => {
    assert.deepEqual(obs.validatePlanInput(undefined, VERIFIERS), { ok: true, plan: null });
    assert.deepEqual(obs.validatePlanInput(null, VERIFIERS), { ok: true, plan: null });
    assert.deepEqual(obs.validatePlanInput([], VERIFIERS), { ok: true, plan: null });
  });

  it("a non-array plan is refused with a sentence, not dropped", () => {
    const out = obs.validatePlanInput("do things", VERIFIERS);
    assert.equal(out.ok, false);
    assert.match(out.error, /array of steps/);
  });

  it("more than 12 steps is refused, naming the ceiling", () => {
    const out = obs.validatePlanInput(
      Array.from({ length: 13 }, (_, i) => ({ goal: `step ${i}` })),
      VERIFIERS,
    );
    assert.equal(out.ok, false);
    assert.match(out.error, /at most 12 steps/);
    assert.equal(obs.MAX_PLAN_STEPS, 12);
  });

  it("a step with no goal is refused, naming the step", () => {
    const out = obs.validatePlanInput([{ goal: "real" }, { goal: "   " }], VERIFIERS);
    assert.equal(out.ok, false);
    assert.match(out.error, /step 2/);
    assert.match(out.error, /no goal/);
  });

  it("done_when must be a verifier NAME — command text is refused, never stored", () => {
    const out = obs.validatePlanInput(
      [{ goal: "run it", done_when: "rm -rf / && echo done" }],
      VERIFIERS,
    );
    assert.equal(out.ok, false);
    assert.match(out.error, /step 1/);
    assert.match(out.error, /node-test, npm-test, proof-note/);
  });

  it("a valid plan is normalized: trimmed, capped, title derived", () => {
    const out = obs.validatePlanInput(
      [
        { goal: "  Write the failing test  ", done_when: "node-test" },
        { goal: "x".repeat(5000) },
      ],
      VERIFIERS,
    );
    assert.equal(out.ok, true);
    assert.equal(out.plan.length, 2);
    assert.deepEqual(out.plan[0], {
      goal: "Write the failing test",
      title: "Write the failing test",
      done_when: "node-test",
    });
    assert.equal(out.plan[1].goal.length, 4000);
    assert.equal(out.plan[1].title.length, 120);
    assert.equal(out.plan[1].done_when, null);
  });
});

describe("normalizeStoredPlan — reading the row back", () => {
  it("round-trips a validated plan", () => {
    const steps = obs.normalizeStoredPlan(PLAN2);
    assert.equal(steps.length, 2);
    assert.equal(steps[0].done_when, "node-test");
    assert.equal(steps[1].done_when, null);
  });

  it("absent/empty/malformed stored plans fall back to NO plan — never a guessed subset", () => {
    assert.equal(obs.normalizeStoredPlan(null), null);
    assert.equal(obs.normalizeStoredPlan([]), null);
    assert.equal(obs.normalizeStoredPlan("prose"), null);
    assert.equal(obs.normalizeStoredPlan([{ goal: "ok" }, { goal: "" }]), null);
    assert.equal(
      obs.normalizeStoredPlan(Array.from({ length: 13 }, () => ({ goal: "g" }))),
      null,
    );
  });
});

describe("observeObjectivePlanAdvance — one mission per step, in their order", () => {
  it("no missions → the FIRST step enqueues cold, carrying the step's contract", () => {
    const out = obs.observeObjectivePlanAdvance(PLAN2, [], []);
    assert.equal(out.action, "enqueue");
    assert.equal(out.reason, "plan_step");
    assert.equal(out.step_index, 0);
    assert.equal(out.step_count, 2);
    assert.equal(out.attempt, 1);
    assert.equal(out.goal, "Write the failing test");
    assert.equal(out.done_when, "node-test");
    assert.equal(obs.advanceDedupeKey("obj-1", out), "obj-step:obj-1:0");
  });

  it("idempotent under two racing clocks — same state, same decision, same key", () => {
    const a = obs.observeObjectivePlanAdvance(PLAN2, [], []);
    const b = obs.observeObjectivePlanAdvance(PLAN2, [], []);
    assert.deepEqual(a, b);
    assert.equal(
      obs.advanceDedupeKey("obj-1", a),
      obs.advanceDedupeKey("obj-1", b),
    );
  });

  it("a running or verifying mission → skip, same law as the no-plan loop", () => {
    for (const status of ["running", "verifying"]) {
      const out = obs.observeObjectivePlanAdvance(PLAN2, [{ id: "m1", status }], []);
      assert.equal(out.action, "skip");
      assert.match(out.why, /active machine_queue/);
    }
  });

  it("step 1 completed with NO verdict → wait for the Verdict, never auto-advance", () => {
    const out = obs.observeObjectivePlanAdvance(
      PLAN2,
      [{ id: "m1", status: "completed" }],
      [],
    );
    assert.equal(out.action, "skip");
    assert.match(out.why, /worker report/);
    assert.match(out.why, /Verdict/);
  });

  it("a failed verdict is not a PASS — the step does not advance", () => {
    const out = obs.observeObjectivePlanAdvance(
      PLAN2,
      [{ id: "m1", status: "completed" }],
      [{ id: "v1", mission_id: "m1", passed: false }],
    );
    assert.equal(out.action, "skip");
    for (const passed of ["true", 1]) {
      const loose = obs.observeObjectivePlanAdvance(
        PLAN2,
        [{ id: "m1", status: "completed" }],
        [{ id: "v1", mission_id: "m1", passed }],
      );
      assert.equal(loose.action, "skip", `passed=${String(passed)} must not advance`);
    }
  });

  it("step 1 completed AND PASS-verified → step 2 enqueues with its own key and contract", () => {
    const out = obs.observeObjectivePlanAdvance(
      PLAN2,
      [{ id: "m1", status: "completed" }],
      [pass("v1", "m1")],
    );
    assert.equal(out.action, "enqueue");
    assert.equal(out.reason, "plan_step");
    assert.equal(out.step_index, 1);
    assert.equal(out.goal, "Make it pass");
    assert.equal(out.done_when, null);
    assert.equal(obs.advanceDedupeKey("obj-1", out), "obj-step:obj-1:1");
  });

  it("one failure on a step → one retry, keyed per step and per attempt", () => {
    const out = obs.observeObjectivePlanAdvance(
      PLAN2,
      [{ id: "m1", status: "failed" }],
      [],
    );
    assert.equal(out.action, "enqueue");
    assert.equal(out.reason, "plan_step_retry");
    assert.equal(out.step_index, 0);
    assert.equal(out.attempt, 2);
    assert.equal(obs.advanceDedupeKey("obj-1", out), "obj-step-retry:obj-1:0:2");
  });

  it("retries are PER STEP — step 2's first failure retries even after step 1's history", () => {
    const out = obs.observeObjectivePlanAdvance(
      PLAN2,
      [
        { id: "m1", status: "completed" },
        { id: "m2", status: "failed" },
      ],
      [pass("v1", "m1")],
    );
    assert.equal(out.action, "enqueue");
    assert.equal(out.reason, "plan_step_retry");
    assert.equal(out.step_index, 1);
    assert.equal(out.attempt, 2);
    assert.equal(obs.advanceDedupeKey("obj-9", out), "obj-step-retry:obj-9:1:2");
  });

  it("two failures on a step → escalate, pattern names the step, idempotent per step", () => {
    const rows = [
      { id: "m1", status: "failed" },
      { id: "m2", status: "refused" },
    ];
    const out = obs.observeObjectivePlanAdvance(PLAN2, rows, []);
    assert.equal(out.action, "escalate");
    assert.equal(out.reason, obs.RECOVERY_EXHAUSTED);
    assert.equal(out.kind, "judgment");
    assert.equal(out.mission_id, "m2");
    assert.match(out.pattern, /^super agent escalation: recovery_exhausted \(step 1\/2\)$/);
    assert.match(out.question, /only a Verdict can/i);

    const again = obs.observeObjectivePlanAdvance(PLAN2, rows, [], {
      openEscalations: [{ id: "ap1", answered: false, pattern: out.pattern }],
    });
    assert.equal(again.action, "skip");
    assert.match(again.why, /already exists/);

    // A stale open escalation for a DIFFERENT step must not swallow this one.
    const otherStep = obs.observeObjectivePlanAdvance(PLAN2, rows, [], {
      openEscalations: [{
        id: "ap0",
        answered: false,
        pattern: "super agent escalation: recovery_exhausted (step 2/2)",
      }],
    });
    assert.equal(otherStep.action, "escalate");
  });

  it("a worker that never started escalates without burning the step's retry", () => {
    const out = obs.observeObjectivePlanAdvance(
      PLAN2,
      [{ id: "m1", status: "failed", summary: "monthly spend limit" }],
      [],
    );
    assert.equal(out.action, "escalate");
    assert.equal(out.reason, obs.PARTICIPANT_CANNOT_START);
    assert.match(out.pattern, /\(step 1\/2\)$/);
  });

  it("all steps verified → advance skips; ending is the close decision's job", () => {
    const out = obs.observeObjectivePlanAdvance(
      PLAN2,
      [
        { id: "m1", status: "completed" },
        { id: "m2", status: "completed" },
      ],
      [pass("v1", "m1"), pass("v2", "m2")],
    );
    assert.equal(out.action, "skip");
    assert.match(out.why, /verified/);
    assert.match(out.why, /close/);
  });
});

describe("observeObjectiveClose with a plan — only the LAST step's verdict ends it", () => {
  it("step-1 PASS does not close a 2-step plan (mutation check for the gate)", () => {
    // Revert the plan gate (passIds alone → achieved) and this fails.
    const out = obs.observeObjectiveClose(
      [{ id: "m1", status: "completed" }],
      [pass("v1", "m1")],
      { plan: PLAN2 },
    );
    assert.equal(out.action, "none");
  });

  it("every step completed + PASS-verified → achieved, all verdict ids recorded", () => {
    const out = obs.observeObjectiveClose(
      [
        { id: "m1", status: "completed" },
        { id: "m2", status: "completed" },
      ],
      [pass("v1", "m1"), pass("v2", "m2")],
      { plan: PLAN2 },
    );
    assert.equal(out.action, "close");
    assert.equal(out.to, "achieved");
    assert.deepEqual(out.verdict_ids, ["v1", "v2"]);
    assert.equal(out.approval_id, null);
    assert.match(out.why, /last step/);
  });

  it("verification must be IN ORDER — a last-step PASS with step 1 unverified stays open", () => {
    const out = obs.observeObjectiveClose(
      [
        { id: "m1", status: "completed" },
        { id: "m2", status: "completed" },
      ],
      [pass("v2", "m2")],
      { plan: PLAN2 },
    );
    // m1 (step 1) never verified, so the pointer never reaches the last step.
    assert.equal(out.action, "none");
  });

  it("plan incomplete + all terminal + founder DENIED recovery → failed, honestly worded", () => {
    const out = obs.observeObjectiveClose(
      [
        { id: "m1", status: "completed" },
        { id: "m2", status: "failed" },
        { id: "m3", status: "failed" },
      ],
      [pass("v1", "m1")],
      {
        plan: PLAN2,
        answeredEscalations: [{
          id: "ap-deny",
          pattern: "super agent escalation: recovery_exhausted (step 2/2)",
          answer: "deny",
          answered_by: "human", // theirs — audit F65
          answered_at: "2026-08-21T10:00:00Z",
        }],
      },
    );
    assert.equal(out.action, "close");
    assert.equal(out.to, "failed");
    assert.equal(out.approval_id, "ap-deny");
    assert.match(out.why, /never verified through its last step/);
  });

  it("without a plan the close is byte-identical to before — one PASS closes", () => {
    const out = obs.observeObjectiveClose(
      [{ id: "m1", status: "completed" }],
      [pass("v1", "m1")],
    );
    assert.equal(out.action, "close");
    assert.equal(out.to, "achieved");
    assert.deepEqual(out.verdict_ids, ["v1"]);
    assert.match(out.why, /PASS Verdict/);
  });
});

describe("no-plan parity — the pre-plan loop is untouched", () => {
  it("cold start, retry, and their keys are exactly the old vocabulary", () => {
    const cold = obs.observeObjectiveAdvance([]);
    assert.deepEqual(cold, { action: "enqueue", reason: "cold_start" });
    assert.equal(obs.advanceDedupeKey("obj-1", cold), "obj-advance:obj-1");
    const retry = obs.observeObjectiveAdvance([{ id: "m1", status: "failed" }]);
    assert.deepEqual(retry, { action: "enqueue", reason: "retry", attempt: 2 });
    assert.equal(obs.advanceDedupeKey("obj-1", retry), "obj-retry:obj-1:2");
  });

  it("completed without a verdict still skips — never achieves", () => {
    const out = obs.observeObjectiveAdvance([{ id: "m1", status: "completed" }]);
    assert.equal(out.action, "skip");
    assert.match(out.why, /not achieved/);
  });
});

describe("wiring — the plan reaches the row, the loop, and the mission", () => {
  const src = read("functions/workspace/index.ts");

  it("create_objective validates body.plan and refuses malformed with a 4xx", () => {
    assert.match(src, /validatePlanInput\(body\.plan, DONE_WHEN_VERIFIER_NAMES\)/);
    assert.match(src, /if \(!planCheck\.ok\)/);
    assert.match(src, /planCheck\.error, accepted_done_when: DONE_WHEN_VERIFIER_NAMES \}, 400\)/);
  });

  it("a valid plan is stored on the objectives insert; a missing one is omitted", () => {
    assert.match(src, /\.\.\.\(planCheck\.plan \? \{ plan: planCheck\.plan \} : \{\}\)/);
  });

  it("a schema refusal names the plan migration instead of a bare 500", () => {
    assert.match(src, /20260821100000_objective_plan\.sql/);
  });

  it("advance reads the stored plan and forks to the step-aware observer", () => {
    assert.match(src, /normalizeStoredPlan\(objective\.plan\)/);
    assert.match(src, /observeObjectivePlanAdvance\(objectivePlan, linked \|\| \[\], verdictRowsForClose/);
    assert.match(src, /: observeObjectiveAdvance\(linked \|\| \[\], \{/);
  });

  it("the close decision receives the plan — last-step gate wired", () => {
    assert.match(src, /observeObjectiveClose\(linked \|\| \[\], verdictRowsForClose, \{[\s\S]{0,400}plan: objectivePlan,/);
  });

  it("a verdicts read error refuses to place the step pointer — UNKNOWN is not a guess", () => {
    /* Restated, not weakened. This pinned the literal
     * `objectivePlan && !verdictRowsForClose`, which stopped matching when the
     * same fork learned to refuse a truncated MISSION window as well — the
     * other input to the same pointer. The rule this test is named for is
     * asserted below and is unchanged: a plan objective whose verdict read is
     * UNKNOWN refuses to place the pointer and says so. */
    assert.match(src, /if \(objectivePlan && \(!verdictRowsForClose/);
    assert.match(src, /refusing to guess/);
    assert.match(src, /verdicts read failed or was truncated/);
  });

  /* Found by the adversarial pass, 2026-08-21, by running the module: with
   * the verdicts read unordered and capped, two clocks reading different
   * 40-row slices of the same DB state computed DIFFERENT step dedupe keys
   * — obj-step-retry:OBJ:2:2 against obj-step-retry:OBJ:1:2 — and
   * missions_dedupe_uq cannot collapse two different keys. Both inserted;
   * the paid work ran twice and a later PASS was credited to the wrong
   * step. The pointer must be read deterministically, and a full window
   * must be read as UNKNOWN rather than as progress. */
  it("the pointer's verdicts read is ordered, so two clocks read one truth", () => {
    /* Anchored to THIS read: the file has a dozen other ordered reads, so a
     * bare /\.order\(/ would pass with the fix reverted. */
    assert.match(
      src,
      /\.from\("verdicts"\)[\s\S]{0,600}?\.order\("created_at", \{ ascending: true \}\)[\s\S]{0,400}?\.limit\(VERDICT_READ_WINDOW\)/,
    );
  });

  it("a truncated verdicts window is UNKNOWN for a plan, not progress", () => {
    assert.match(src, /const VERDICT_READ_WINDOW = 40;/);
    assert.match(
      src,
      /objectivePlan && verdictRowsForClose &&[\s\S]{0,120}verdictRowsForClose\.length >= VERDICT_READ_WINDOW[\s\S]{0,120}verdictRowsForClose = null;/,
    );
    // Closing is deliberately NOT gated on the window: truncation can only
    // understate progress, and an under-read close simply does not fire.
    assert.match(src, /truncation can only understate progress/);
  });

  it("a plan-step mission carries the STEP's goal, title, and done_when", () => {
    /* 2026-10-03: these pinned `.slice(0, n)`. Every free-text cut on this
     * plane moved to `sliceChars` (a-cut-through-free-text-is-by-character);
     * the pins follow the same expressions, by character. */
    assert.match(src, /sliceChars\(planStep\.goal, 4000\)/);
    assert.match(src, /title: planStep \? planStep\.title : sliceChars\(goal, 120\)/);
    /* 2026-08-23 — this used to pin the exact expression
     * `planStep ? planStep.done_when : inherited.done_when`. The no-plan half
     * gained a cold-start fallback (a first mission inherits no bar and so had
     * nothing to prove), so the spelling changed while the guarantee did not:
     * a plan step's contract still comes from the STEP and from nowhere else.
     * Asserted as the guarantee now, so the next honest edit to the other
     * branch does not fail this. */
    assert.match(src, /const rawDoneWhen = planStep\s*\n?\s*\? planStep\.done_when/);
    assert.match(
      src,
      /: \(inherited\.done_when \|\| coldStartBar\?\.verifier \|\| null\)/,
      "the no-plan branch must still prefer what the previous mission was held to",
    );
    assert.match(src, /Queued by advance plan step/);
    // The no-plan summaries survive untouched.
    assert.match(src, /Queued by advance cold-start/);
    assert.match(src, /Queued by advance retry/);
  });

  it("migration adds plan jsonb, guarded and non-destructive", () => {
    const sql = read("migrations/20260821100000_objective_plan.sql");
    assert.match(sql, /add column if not exists plan jsonb/);
    assert.doesNotMatch(sql, /drop table|delete from|truncate/i);
  });
});
