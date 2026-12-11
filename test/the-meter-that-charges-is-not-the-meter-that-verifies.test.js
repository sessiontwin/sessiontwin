/**
 * THE COMPANY SELLS THE VERIFIED UNATTENDED HOUR AND CHARGED FOR SOMETHING ELSE.
 *
 * Measured on 2026-08-11, two meters existed and only one of them was allowed to
 * say UNKNOWN:
 *
 *   · `vuh.js` derives verified hours from an independent grader and a runtime
 *     snapshot, and returns `null` when nothing measured any. Live production
 *     read `{"hours": 0, "hours_source": "runtime_snapshot:stwin.report.v1 × 1",
 *     "wall_clock_used": false, "missions_verified": 1}` — careful, sourced.
 *   · `billing.js` never consulted it. `reserveMissionRun` moved
 *     `Workspace.runs_this_month` at enqueue, before a Mission row existed, and
 *     the sentence shown to the customer when that counter hit its cap said
 *     "3 VERIFIED runs per month".
 *
 * So a six-hour mission that came back FAIL cost exactly what one an independent
 * grader passed cost, under a word that claimed a grader had spoken. The defect
 * was in the claim, not the arithmetic: a cap has to close before work starts or
 * it is not a cap, and `a-run-is-charged-once-per-mission.test.js` already holds
 * the other half (a reserve that created nothing gives the run back).
 *
 * Each test below is one way that gap could reopen.
 *
 * THE TWO ZEROES are the reason this file is long. "No mission passed a grader,
 * so nothing verified is owed" is a finding over rows. "Something was verified
 * and no runtime said how long it ran unattended" is an absence. "Nobody handed
 * me any rows" is a fact about the caller. All three would render as `0` under a
 * careless meter, and only the first one means the customer owes nothing.
 *
 * NEGATIVE CONTROLS, RUN RATHER THAN ASSERTED. On 2026-08-11 `billing.js` and
 * `vuh.js` were mutated six ways and this file was re-run against each; all six
 * went red, and both sources were restored byte-identical afterwards (shasum
 * compared before and after):
 *
 *   1. UNKNOWN hours billed as 0 — the two zeroes collapse      → 3 failed
 *   2. an empty mission list treated as "nothing verified"      → 2 failed
 *   3. the cap message calls a start a verified run again       → 1 failed
 *   4. usage stops declaring `verification_consulted`           → 1 failed
 *   5. the refund question answered 0 instead of UNKNOWN        → 2 failed
 *   6. `status: "completed"` accepted as a grade in `vuh.js`    → 3 failed
 *
 * Without that run this file would only be evidence that the code agrees with
 * itself. Mutation 1 is the one worth re-running by hand after any refactor: it
 * is the exact defect §38 exists to prevent, it is one character wide
 * (`?? 0`), and it is the cheapest one to reintroduce by accident.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  BILLABLE_UNIT,
  BILLING_TRUTH_SCHEMA,
  FREE_RUNS_PER_MONTH,
  HOURS_STATE,
  METERED_UNIT,
  REGRET_WINDOW_DAYS,
  billingTruth,
  canStartMission,
  freeCapReason,
  monthKey,
  refundIfAskedToday,
  usageForWorkspace,
} from "../base44/shared/billing.js";
import { unverifiedTerminalMissions } from "../base44/shared/vuh.js";

const BILLING_SRC = readFileSync(
  new URL("../base44/shared/billing.js", import.meta.url),
  "utf8",
);
/* The module with its commentary removed. Several checks below assert that a
 * thing does not appear in `billing.js`, and its comments deliberately NAME
 * those things — "verified runs", `missionVerdict`, `status === "completed"` —
 * because saying what it refuses to decide is half of what it documents.
 * Grepping the raw source would fail on the explanation. */
const BILLING_CODE = BILLING_SRC
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "");

const VUH_SRC = readFileSync(new URL("../base44/shared/vuh.js", import.meta.url), "utf8");

const HOURS = 8;
const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();

/** A workspace whose counter has already moved this month. */
const workspace = (runs = 0, plan = "free") => ({
  id: "ws-1",
  plan,
  runs_this_month: runs,
  runs_month_key: monthKey(),
});

/** A completed mission with real elapsed wall-clock and nothing else. */
const completed = (id, extra = {}) => ({
  id,
  goal: "Auth migration",
  status: "completed",
  executor: "cli://claude-code",
  created_date: hoursAgo(HOURS),
  closed_at: hoursAgo(0),
  ...extra,
});

const snapshotStep = (unattended_hours, verified = true) => ({
  payload: {
    runtime_snapshot: { schema: "stwin.report.v1", phase: "done", verified, unattended_hours },
  },
});

const passingVerdict = (id, mission_id, attempt = 1) => ({
  id, mission_id, attempt, passed: true, verifier: "ci://github",
});

const failingVerdict = (id, mission_id, attempt = 1) => ({
  id, mission_id, attempt, passed: false, verifier: "ci://github",
});

/** A pass that cites no ledger chain — a claim, and `missionVerdict` knows it. */
const unboundVerdict = (id, mission_id) => ({
  id,
  mission_id,
  attempt: 1,
  passed: true,
  verifier: "ci://github",
  results: [{ id: "ledger-binding", passed: false, actual: "UNBOUND — no chain cited" }],
});

/* ── the meter is named for what it meters ────────────────────────────────── */

describe("the unit that runs out is a start, and it stops claiming to be a verification", () => {
  it("the sentence at the cap no longer sells the customer a verified run", () => {
    const gate = canStartMission(workspace(FREE_RUNS_PER_MONTH));
    assert.equal(gate.allowed, false);
    assert.match(
      gate.reason,
      /counted when a run starts/,
      "the cap message must say when the count happens",
    );
    assert.equal(
      /verified run/i.test(gate.reason), false,
      "the free cap counts mission starts; calling them verified runs sells a grade nobody gave",
    );
  });

  it("NEGATIVE CONTROL — the gate still opens below the cap and still closes at it", () => {
    // Without this, every assertion above would pass against a gate that
    // refused everything, or one that refused nothing.
    assert.equal(canStartMission(workspace(FREE_RUNS_PER_MONTH - 1)).allowed, true);
    assert.equal(canStartMission(workspace(FREE_RUNS_PER_MONTH)).allowed, false);
    assert.equal(canStartMission(workspace(0, "pro")).allowed, true);
  });

  it("usage carries its unit and the moment it was counted, not only the number", () => {
    const usage = usageForWorkspace(workspace(2));
    assert.equal(usage.used, 2);
    assert.equal(usage.unit, METERED_UNIT);
    assert.equal(usage.unit, "started_run");
    assert.equal(usage.counted_at, "mission_enqueue");
    assert.equal(
      usage.verification_consulted, false,
      "a surface rendering this object must not be able to honestly print 'verified' over it",
    );
  });
});

/* ── the two zeroes ───────────────────────────────────────────────────────── */

describe("a zero that means nothing is owed and a zero that means we could not tell", () => {
  it("MEASURED — a verified mission with a reported snapshot bills a real number", () => {
    // THE CONTROL for every refusal below. A file that only ever sees null
    // cannot tell a careful meter from one that never runs.
    const out = billingTruth({
      workspace: workspace(1),
      missions: [completed("m1")],
      stepsByMission: { m1: [snapshotStep(2.5)] },
      verdicts: [passingVerdict("v1", "m1")],
    });
    assert.equal(out.schema, BILLING_TRUTH_SCHEMA);
    assert.equal(out.billable.state, HOURS_STATE.MEASURED);
    assert.equal(out.billable.hours, 2.5);
    assert.equal(out.billable.unit, BILLABLE_UNIT);
    assert.equal(out.billable.hours_source, "runtime_snapshot:stwin.report.v1 × 1");
    assert.equal(out.billable.hours_is_floor, false);
  });

  it("UNKNOWN — verified work whose hours nobody reported bills null, never 0", () => {
    const out = billingTruth({
      workspace: workspace(1),
      missions: [completed("m1")],
      stepsByMission: { m1: [{ seq: 0, kind: "plan" }] },
      verdicts: [passingVerdict("v1", "m1")],
    });
    assert.equal(out.billable.state, HOURS_STATE.UNKNOWN);
    assert.equal(out.billable.hours, null);
    assert.notEqual(out.billable.hours, 0, "an unmeasured hour is not a free hour");
    assert.equal(out.billable.hours_source, null);
    // The verification itself survives — only the duration is missing.
    assert.equal(out.billable.missions_verified, 1);
    assert.equal(out.billable.missions_verified_without_hours, 1);
  });

  it("NOTHING_VERIFIED — rows exist, none passed, and zero is the honest answer", () => {
    const out = billingTruth({
      workspace: workspace(2),
      missions: [completed("m1"), completed("m2", { status: "failed" })],
      stepsByMission: { m1: [snapshotStep(4, false)] },
      verdicts: [failingVerdict("v1", "m1")],
    });
    assert.equal(out.billable.state, HOURS_STATE.NOTHING_VERIFIED);
    assert.equal(out.billable.hours, 0, "graded, none passed — nothing verified is owed");
    assert.equal(out.billable.hours_source, "graded_missions:0-of-2-passed");
    assert.match(out.billable.why, /finding over real rows/);
  });

  it("NO_ROWS — an empty mission list is a missing query, not a customer who owes nothing", () => {
    const out = billingTruth({ workspace: workspace(3) });
    assert.equal(out.billable.state, HOURS_STATE.NO_ROWS);
    assert.equal(out.billable.hours, null);
    assert.notEqual(
      out.billable.hours, 0,
      "reporting 0 for rows nobody loaded turns a caller's mistake into a bill",
    );
    // And it is a DIFFERENT state from the one that does mean zero.
    assert.notEqual(out.billable.state, HOURS_STATE.NOTHING_VERIFIED);
  });

  it("the four states are four, and their reasons are four different sentences", () => {
    /* The defect this prevents is a refactor that collapses two of them into
     * one branch, which is how the two zeroes became one zero the first time. */
    const seen = new Map();
    const cases = [
      billingTruth({ workspace: workspace(), missions: [] }),
      billingTruth({
        workspace: workspace(), missions: [completed("m1")], verdicts: [failingVerdict("v", "m1")],
      }),
      billingTruth({
        workspace: workspace(), missions: [completed("m1")], verdicts: [passingVerdict("v", "m1")],
      }),
      billingTruth({
        workspace: workspace(),
        missions: [completed("m1")],
        stepsByMission: { m1: [snapshotStep(1)] },
        verdicts: [passingVerdict("v", "m1")],
      }),
    ];
    for (const out of cases) seen.set(out.billable.state, out.billable.why);
    assert.equal(seen.size, 4, `expected 4 distinct states, got ${[...seen.keys()].join(", ")}`);
    assert.equal(new Set(seen.values()).size, 4, "two states share one explanation");
  });
});

/* ── the wall-clock refusal reaches all the way to the charge ─────────────── */

describe("elapsed time never becomes a billable hour", () => {
  it("eight hours of wall-clock on a verified mission bills nothing", () => {
    const out = billingTruth({
      workspace: workspace(1),
      missions: [completed("m1")], // created 8h ago, closed now
      stepsByMission: { m1: [] },
      verdicts: [passingVerdict("v1", "m1")],
    });
    assert.equal(out.billable.hours, null);
    assert.notEqual(out.billable.hours, HOURS, "elapsed time is not evidence anything was checked");
    assert.equal(out.billable.wall_clock_used, false);
  });

  it("a partial measurement is invoiced as a floor, and says so", () => {
    const out = billingTruth({
      workspace: workspace(2),
      missions: [completed("m1"), completed("m2")],
      stepsByMission: { m1: [snapshotStep(3)] }, // m2 verified, hours unreported
      verdicts: [passingVerdict("v1", "m1"), passingVerdict("v2", "m2")],
    });
    assert.equal(out.billable.hours, 3);
    assert.equal(
      out.billable.hours_is_floor, true,
      "one verified mission reported no hours — 3 is a lower bound, not a total",
    );
    assert.equal(out.billable.missions_verified, 2);
  });
});

/* ── billing does not grade ───────────────────────────────────────────────── */

describe("billing consults the one derivation instead of becoming a fourth one", () => {
  it("an unbound pass is a claim, and a claim is not a billable hour", () => {
    /* The rule lives in `missionVerdict` (os-brief.js) and reaches here through
     * `vuh.js`. If billing ever grades for itself, this is the assertion that
     * notices: nothing in billing.js knows what `ledger-binding` means. */
    const out = billingTruth({
      workspace: workspace(1),
      missions: [completed("m1")],
      stepsByMission: { m1: [] },
      verdicts: [unboundVerdict("v1", "m1")],
    });
    assert.equal(out.billable.missions_verified, 0);
    assert.equal(out.billable.state, HOURS_STATE.NOTHING_VERIFIED);
    assert.equal(out.charged_without_verification.count, 1);
    assert.equal(out.charged_without_verification.citations[0].grade, "UNVERIFIED");
  });

  it("`status: completed` is the worker's own report and buys nothing", () => {
    const out = billingTruth({
      workspace: workspace(1),
      missions: [completed("m1")],
      stepsByMission: { m1: [snapshotStep(6, /* verified */ false)] },
      verdicts: [],
    });
    assert.equal(out.billable.hours, 0, "a snapshot that FAILED cannot fund an hour");
    assert.equal(out.billable.state, HOURS_STATE.NOTHING_VERIFIED);
    assert.equal(out.charged_without_verification.citations[0].grade, "FAIL");
  });

  it("billing.js contains no grading of its own", () => {
    for (const forbidden of [
      /missionVerdict\s*\(/,
      /runtimeSnapshotFromSteps/,
      /status\s*===\s*["']completed["']/,
      /\.passed\b/,
      /ledger-binding/,
      /schema\s*===/,
      /===\s*["']stwin\.report\.v1["']/,
      /\.verified\s*===/,
    ]) {
      assert.equal(
        forbidden.test(BILLING_CODE), false,
        `billing.js must not decide verification itself — found ${forbidden}`,
      );
    }
    // Not vacuous: it reaches the answer by importing it.
    assert.match(BILLING_CODE, /from "\.\/vuh\.js"/);
    assert.ok(BILLING_CODE.includes("verifiedUnattendedHours("));
  });

  it("the comment-stripper actually stripped something", () => {
    // Otherwise the test above would be passing on an empty string.
    assert.ok(
      BILLING_CODE.length < BILLING_SRC.length * 0.75,
      "billing.js is heavily commented; check the stripper",
    );
    assert.ok(BILLING_CODE.includes("export function billingTruth"));
  });

  it("the arrow is one-way — vuh.js still imports nothing from billing.js", () => {
    /* A metric that lives inside the code that charges for it can be tuned by
     * the code that charges for it. `vuh.js` says so at the top of itself; this
     * is the assertion that keeps it true now that billing.js reads vuh.js. */
    assert.equal(
      /from\s+["']\.\/billing\.js["']/.test(VUH_SRC), false,
      "vuh.js must never import billing.js — the measurement cannot depend on the charge",
    );
  });
});

/* ── the count with no key ────────────────────────────────────────────────── */

describe("work that ran to a stop and nobody passed is counted, named, and not joined", () => {
  it("failed, refused and ungraded completions all land in the same count", () => {
    const out = unverifiedTerminalMissions({
      missions: [
        completed("m-pass"),
        completed("m-fail", { status: "failed" }),
        completed("m-stop", { status: "refused" }),
        completed("m-ungraded"),
        completed("m-open", { status: "running" }), // not terminal — not counted
      ],
      stepsByMission: { "m-pass": [snapshotStep(1)] },
      verdicts: [passingVerdict("v1", "m-pass")],
    });
    assert.equal(out.terminal_missions, 4, "a running mission has not run to a stop");
    assert.equal(out.count, 3);
    assert.deepEqual(
      out.citations.map((c) => c.id).sort(),
      ["m-fail", "m-stop", "m-ungraded"],
    );
    assert.equal(out.measured, true);
  });

  it("NEGATIVE CONTROL — a workspace where everything passed counts zero", () => {
    const out = unverifiedTerminalMissions({
      missions: [completed("m1"), completed("m2")],
      stepsByMission: { m1: [snapshotStep(1)], m2: [snapshotStep(2)] },
      verdicts: [],
    });
    assert.equal(out.count, 0, "otherwise the count above proves only that the function returns rows");
    assert.equal(out.terminal_missions, 2);
  });

  it("the count is never subtracted from the metered counter to invent a refund", () => {
    /* `runs_this_month` is an integer on the Workspace row; the count above is
     * derived from Mission rows. No row records which mission a charge was for,
     * so there is no key between the two populations and no honest difference
     * to report. */
    const out = billingTruth({
      workspace: workspace(3),
      missions: [completed("m1", { status: "failed" })],
      verdicts: [],
    });
    assert.equal(out.metered.count, 3);
    assert.equal(out.charged_without_verification.count, 1);
    assert.equal(out.charged_without_verification.joined_to_charges, false);
    assert.match(out.charged_without_verification.why_not_joined, /no mission ids/i);
    // The tempting fabricated field must not exist under any spelling.
    for (const key of Object.keys(out.charged_without_verification)) {
      assert.equal(/refund|owed|credit/i.test(key), false, `fabricated join field: ${key}`);
    }
  });
});

/* ── the refund promise, answered honestly ────────────────────────────────── */

describe("what this customer would get back if the user asked today", () => {
  it("the code cannot answer, and returns UNKNOWN rather than 0", () => {
    const out = refundIfAskedToday({ workspace: workspace(3, "pro") });
    assert.equal(out.answerable, false);
    assert.equal(out.amount_usd, null);
    assert.notEqual(out.amount_usd, 0, "0 would report an empty table as a result");
    assert.equal(out.refundable_hours, null);
    assert.equal(out.window_days, REGRET_WINDOW_DAYS);
    assert.equal(out.window_days, 7);
  });

  it("it names the three specific absences instead of shrugging", () => {
    const out = refundIfAskedToday({});
    assert.deepEqual(
      out.blockers.map((b) => b.id),
      ["no-charge-ledger", "no-refund-row", "no-per-hour-rate"],
    );
    for (const b of out.blockers) {
      assert.ok(b.why.length > 40, `blocker ${b.id} explains nothing`);
    }
  });

  it("no per-hour rate is invented from a strategy document", () => {
    const out = billingTruth({
      workspace: workspace(1, "pro"),
      missions: [completed("m1")],
      stepsByMission: { m1: [snapshotStep(10)] },
      verdicts: [passingVerdict("v1", "m1")],
    });
    // Ten verified hours, and still no amount — because no rate exists to
    // multiply by. The hours are real; the invoice is not.
    assert.equal(out.billable.hours, 10);
    assert.equal(out.amount.usd, null);
    assert.equal(out.amount.per_unit_usd, null);
    assert.equal(
      /\bconst\s+\w*(PRICE|RATE)\w*\s*=\s*9\b/.test(BILLING_CODE), false,
      "the $9/VUH figure carries an [UNVERIFIED] marker in OPERATING-BIBLE.md; it is not a rate",
    );
  });

  it("billingTruth carries the refund answer rather than leaving it to a policy page", () => {
    const out = billingTruth({ workspace: workspace(1) });
    assert.equal(out.refund.answerable, false);
    assert.equal(out.refund.amount_usd, null);
  });
});
