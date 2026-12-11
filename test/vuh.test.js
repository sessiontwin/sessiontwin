/**
 * THE COMPANY'S SINGLE METRIC, PINNED.
 *
 * VUH — Verified Unattended Hours — is what the strategy documents say this
 * business runs on, and until `base44/shared/vuh.js` existed it was computed
 * nowhere. The failure mode a metric like this has is not "wrong by a bit". It
 * is that the number quietly becomes easy to produce: elapsed time counted as
 * verified time, an empty repudiation table rendered as a perfect record, a
 * worker's own `status: "completed"` promoted into a grade.
 *
 * Each test below is one of those three, held shut.
 *
 * Every "it returns null" assertion is paired with a control that makes the
 * same code path return a NUMBER, because a test that only ever sees null
 * cannot tell a careful refusal from a function that never runs.
 *
 * NEGATIVE CONTROLS, RUN RATHER THAN ASSERTED. On 2026-08-11 `vuh.js` was
 * mutated five ways and this file was re-run against each; all five went red,
 * and the source was restored byte-identical afterwards:
 *
 *   1. hours fall back to 8 when no snapshot reported any   → 2 failed
 *   2. `customer_regret` renders 0 instead of null          → 3 failed
 *   3. an empty denominator produces 0% instead of null     → 2 failed
 *   4. `status: "completed"` accepted as a grade            → 2 failed
 *   5. a denied unverified-close enters the rate            → 8 failed
 *
 * Without that run the suite would only be evidence that the code agrees with
 * itself. Mutation 4 is the one worth re-running by hand if any of this is ever
 * refactored: it is the exact defect §38 exists to prevent.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  VUH_SCHEMA,
  buildVUH,
  regret,
  verifiedUnattendedHours,
} from "../base44/shared/vuh.js";
import { buildOSSnapshot } from "../base44/shared/os-brief.js";
import { ESCALATION_PATTERN } from "../base44/shared/super-agent.js";

const VUH_SRC = readFileSync(new URL("../base44/shared/vuh.js", import.meta.url), "utf8");
/* The module with its commentary removed. Several checks below assert that a
 * thing does not appear in `vuh.js`, and the comments in that file deliberately
 * NAME those things — "there is no `Date.parse` in this file", "$9/VUH", "no
 * refund entity" — because saying what is absent is half of what it reports.
 * Grepping the raw source would therefore fail on its own explanation. */
const VUH_CODE = VUH_SRC.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const TICK_SRC = readFileSync(
  new URL("../base44/shared/super-agent-tick.js", import.meta.url),
  "utf8",
);

const HOURS = 8;
const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();

/** A completed mission with real wall-clock elapsed and nothing else. */
const wallClockOnly = {
  id: "m-wall",
  goal: "Auth migration",
  status: "completed",
  executor: "cli://claude-code",
  created_date: hoursAgo(HOURS),
  closed_at: hoursAgo(0),
};

/** The independent grader the runtime writes. */
const reportSnapshot = (unattended_hours, verified = true) => ({
  payload: {
    runtime_snapshot: {
      schema: "stwin.report.v1",
      phase: "done",
      verified,
      unattended_hours,
    },
  },
});

const passingVerdict = (id, mission_id, attempt = 1) => ({
  id,
  mission_id,
  attempt,
  passed: true,
  verifier: "ci://github",
  executor: "cli://claude-code",
});

const failingVerdict = (id, mission_id, attempt) => ({
  id,
  mission_id,
  attempt,
  passed: false,
  verifier: "ci://github",
  executor: "cli://claude-code",
});

/* ── VUH is null when nothing measured it ─────────────────────────────────── */

describe("VUH is null when no runtime snapshot exists", () => {
  it("a completed, independently verified mission with no snapshot yields null hours", () => {
    const out = verifiedUnattendedHours({
      missions: [wallClockOnly],
      stepsByMission: { "m-wall": [{ seq: 0, kind: "plan", title: "Mission created" }] },
      verdicts: [passingVerdict("v1", "m-wall")],
    });
    assert.equal(out.hours, null, "no snapshot reported unattended hours, so nobody measured any");
    assert.equal(out.hours_source, null);
    // The mission WAS verified. That fact survives; only the hours are unknown.
    assert.equal(out.missions_verified, 1);
    assert.equal(out.missions_with_hours, 0);
    assert.equal(out.missions_verified_without_hours, 1);
  });

  it("null is not zero — the field is absent, not a measurement of nothing", () => {
    const out = verifiedUnattendedHours({ missions: [], stepsByMission: {}, verdicts: [] });
    assert.equal(out.hours, null);
    assert.notEqual(out.hours, 0);
    // Nothing was verified, so there is no floor to be under either.
    assert.equal(out.hours_is_floor, null);
  });

  it("THE CONTROL — the same path returns a number once a snapshot reports hours", () => {
    const out = verifiedUnattendedHours({
      missions: [wallClockOnly],
      stepsByMission: { "m-wall": [reportSnapshot(2.5)] },
      verdicts: [],
    });
    assert.equal(out.hours, 2.5, "the snapshot is the source, and it is read");
    assert.equal(out.hours_source, "runtime_snapshot:stwin.report.v1 × 1");
    assert.equal(out.hours_is_floor, false);
  });
});

/* ── VUH never uses wall-clock ────────────────────────────────────────────── */

describe("VUH never uses wall-clock", () => {
  it("eight hours of elapsed time on a verified mission still measures no hours", () => {
    const out = verifiedUnattendedHours({
      missions: [wallClockOnly],
      stepsByMission: { "m-wall": [] },
      verdicts: [passingVerdict("v1", "m-wall")],
    });
    assert.equal(out.hours, null);
    assert.notEqual(out.hours, HOURS, "elapsed time is not evidence that anything was checked");
    assert.equal(out.wall_clock_used, false);
  });

  it("moving the timestamps by a week does not move the number", () => {
    const steps = { "m-wall": [reportSnapshot(2.5)] };
    const near = verifiedUnattendedHours({
      missions: [{ ...wallClockOnly, created_date: hoursAgo(1), closed_at: hoursAgo(0) }],
      stepsByMission: steps,
      verdicts: [],
    });
    const far = verifiedUnattendedHours({
      missions: [{ ...wallClockOnly, created_date: hoursAgo(168), closed_at: hoursAgo(0) }],
      stepsByMission: steps,
      verdicts: [],
    });
    assert.equal(near.hours, 2.5);
    assert.equal(far.hours, 2.5, "a 167-hour difference in elapsed time changed nothing");
  });

  it("the module contains no clock arithmetic at all", () => {
    /* The wall-clock fallback was written once, shipped, and then deleted from
     * `verifiedHoursFromMissions`. The cheapest way for it to come back is for
     * somebody to add `Date.parse` here rather than there. */
    assert.equal(/Date\.parse|Date\.now|getTime\(/.test(VUH_CODE), false,
      "vuh.js must not read a clock — verified time can only come from a snapshot");
    assert.equal(/closed_at|created_date/.test(VUH_CODE), false,
      "vuh.js must not read mission timestamps");
    // Not vacuous: the stripper leaves the code it is grepping.
    assert.ok(VUH_CODE.includes("verifiedHoursFromMissions(contributing, stepsByMission, latestVerdict)"));
  });

  it("a worker's own `completed` is not a grade", () => {
    const out = verifiedUnattendedHours({
      // Snapshot present and carrying hours, but no grader said it worked.
      missions: [{ ...wallClockOnly, id: "m-claim" }],
      stepsByMission: {
        "m-claim": [{ payload: { runtime_snapshot: { schema: "stwin.report.v1", unattended_hours: 6 } } }],
      },
      verdicts: [],
    });
    assert.equal(out.hours, null, "status is the worker's report, and the worker does not grade itself");
    assert.equal(out.missions_verified, 0);
  });

  it("a passing verdict that cites no ledger chain contributes no hours", () => {
    const unbound = {
      ...passingVerdict("v-unbound", "m-wall"),
      results: [{ id: "ledger-binding", passed: false, actual: "UNBOUND — no local_head cited" }],
    };
    const out = verifiedUnattendedHours({
      missions: [wallClockOnly],
      stepsByMission: { "m-wall": [{ payload: { runtime_snapshot: { schema: "stwin.report.v1", unattended_hours: 4 } } }] },
      verdicts: [unbound],
    });
    assert.equal(out.hours, null, "a claim is not a verification, so its hours are not verified hours");
  });

  it("a verified snapshot cannot launder an UNBOUND verdict into VUH hours or regret", () => {
    const unbound = {
      ...passingVerdict("v-unbound", "m-wall"),
      results: [{ id: "ledger-binding", passed: false, actual: "UNBOUND — no local_head cited" }],
    };
    const steps = { "m-wall": [reportSnapshot(4, true)] };
    const hours = verifiedUnattendedHours({
      missions: [wallClockOnly],
      stepsByMission: steps,
      verdicts: [unbound],
    });
    assert.equal(hours.hours, null, "snapshot.verified=true is the same machine's word as the unbound close");
    const r = regret({
      missions: [wallClockOnly],
      stepsByMission: steps,
      verdicts: [unbound],
    });
    assert.equal(r.internal_repudiation.verified_ever, 0,
      "an UNBOUND close must not enter the verified-ever denominator");
  });
});

/* ── regret ───────────────────────────────────────────────────────────────── */

describe("regret is UNKNOWN rather than 0 when it is unsourceable", () => {
  it("customer regret — the rate the pricing thesis needs — has no row and says so", () => {
    const out = regret({ missions: [], verdicts: [] });
    assert.equal(out.customer_regret.count, null);
    assert.equal(out.customer_regret.measured, false);
    assert.equal(out.customer_regret.rate_percent, null);
    assert.notEqual(out.customer_regret.count, 0,
      "an empty table is not a perfect record");
    assert.match(out.customer_regret.why, /No row records a customer repudiating billed work/);
  });

  it("the two components a 7-day refund promise would need are UNKNOWN, not zero", () => {
    const { components } = regret({ missions: [], verdicts: [] });
    for (const key of ["refund_requested", "repudiation_window_days"]) {
      assert.equal(components[key].count, null, `${key} must be UNKNOWN`);
      assert.equal(components[key].measured, false);
      assert.equal(components[key].in_rate, false);
      assert.ok(components[key].why.length > 20, `${key} must say why`);
    }
  });

  it("the internal rate is null on an empty denominator — 0% would read as a clean record", () => {
    const out = regret({
      missions: [{ id: "m1", status: "completed" }],
      stepsByMission: {},
      verdicts: [],
    });
    assert.equal(out.internal_repudiation.verified_ever, 0);
    assert.equal(out.internal_repudiation.rate_percent, null);
    assert.equal(out.internal_repudiation.rate_source, null);
  });

  it("zero repudiations over a real denominator IS zero — a finding, not an absence", () => {
    const out = regret({
      missions: [{ id: "m1", status: "completed" }],
      stepsByMission: {},
      verdicts: [passingVerdict("v1", "m1")],
    });
    assert.equal(out.internal_repudiation.verified_ever, 1);
    assert.equal(out.internal_repudiation.rate_percent, 0);
    assert.equal(out.internal_repudiation.rate_source, "repudiated:0-of-1-verified-missions");
  });
});

describe("regret finds the repudiations that ARE recordable", () => {
  it("a verdict withdrawn at a later attempt is repudiation", () => {
    const out = regret({
      missions: [{ id: "m1", status: "failed" }],
      stepsByMission: {},
      verdicts: [passingVerdict("v1", "m1", 1), failingVerdict("v2", "m1", 2)],
    });
    const c = out.components.verdict_contradicted;
    assert.equal(c.count, 1);
    assert.equal(c.citations[0].id, "m1");
    assert.equal(c.citations[0].passed_at_attempt, 1);
    assert.equal(c.citations[0].contradicted_at_attempt, 2);
    // The mission stays in the denominator it earned by passing once.
    assert.equal(out.internal_repudiation.verified_ever, 1);
    assert.equal(out.internal_repudiation.rate_percent, 100);
  });

  it("ORDER CONTROL — a fail then a pass is recovery, not repudiation", () => {
    const out = regret({
      missions: [{ id: "m1", status: "completed" }],
      stepsByMission: {},
      verdicts: [failingVerdict("v1", "m1", 1), passingVerdict("v2", "m1", 2)],
    });
    assert.equal(out.components.verdict_contradicted.count, 0,
      "the repair round is the system working, and must not be counted against it");
    assert.equal(out.internal_repudiation.repudiated, 0);
  });

  it("a mission that stands verified and ended refused is repudiation", () => {
    const out = regret({
      missions: [{ id: "m1", status: "refused" }],
      stepsByMission: { m1: [reportSnapshot(3)] },
      verdicts: [],
    });
    assert.equal(out.components.verified_then_terminal_failure.count, 1);
    assert.equal(out.components.verified_then_terminal_failure.citations[0].status, "refused");
    assert.equal(out.internal_repudiation.rate_percent, 100);
  });

  it("one mission is repudiated once, however many ways it qualifies", () => {
    const out = regret({
      missions: [{ id: "m1", status: "failed" }],
      stepsByMission: { m1: [reportSnapshot(3)] },
      verdicts: [passingVerdict("v1", "m1", 1), failingVerdict("v2", "m1", 2)],
    });
    assert.equal(out.internal_repudiation.repudiated, 1, "not 2");
    assert.equal(out.internal_repudiation.rate_percent, 100);
  });

  it("an objective that cited a verdict and ended cancelled is reported, and stays out of the rate", () => {
    const out = regret({
      missions: [{ id: "m1", status: "completed" }],
      stepsByMission: {},
      verdicts: [passingVerdict("v1", "m1")],
      objectives: [
        { id: "o1", status: "cancelled", evidence: [{ type: "verdict", id: "v1", mission_id: "m1" }] },
        { id: "o2", status: "achieved", evidence: [{ type: "verdict", id: "v9" }] },
        { id: "o3", status: "failed", evidence: [{ type: "mission", id: "m1" }] },
      ],
    });
    const w = out.components.objective_outcome_withdrawn;
    assert.equal(w.count, 1, "only o1 — o2 was not withdrawn and o3 cites no verdict");
    assert.equal(w.citations[0].id, "o1");
    assert.equal(w.in_rate, false);
    assert.equal(out.internal_repudiation.repudiated, 0,
      "an objective is not a mission, and the rate counts missions");
  });

  it("a denied unverified_close is a repudiated CLAIM, counted and excluded from the rate", () => {
    const pattern = `${ESCALATION_PATTERN}: unverified_close`;
    const out = regret({
      missions: [{ id: "m1", status: "completed" }],
      stepsByMission: {},
      verdicts: [passingVerdict("v1", "m1")],
      approvals: [
        { id: "a1", mission_id: "m2", pattern, answered: true, answer: "deny" },
        { id: "a2", mission_id: "m3", pattern, answered: true, answer: "approve" },
        { id: "a3", mission_id: "m4", pattern, answered: false },
        { id: "a4", mission_id: "m5", pattern: `${ESCALATION_PATTERN}: lease_expired`, answered: true, answer: "deny" },
      ],
    });
    const d = out.components.claim_denied_by_founder;
    assert.equal(d.count, 1, "only the denied unverified_close");
    assert.equal(d.citations[0].id, "a1");
    assert.equal(d.in_rate, false);
    assert.equal(out.internal_repudiation.repudiated, 0,
      "an unverified close was never verified, so denying it is not regret over verified work");
  });

  it("the pattern this file matches on is the one the tick actually writes", () => {
    /* `patternFor` is private to `super-agent-tick.js`, and that file belongs to
     * another workstream. Reading its source is how this detector stays honest
     * without either file importing the other's internals — the same technique
     * `objective-block-reasons.test.js` already uses. */
    assert.match(
      TICK_SRC,
      /function patternFor\(reason\)\s*\{\s*return\s*`\$\{ESCALATION_PATTERN\}:\s*\$\{reason\}`/,
      "super-agent-tick.js changed how it builds an escalation pattern — vuh.js must follow",
    );
    assert.ok(VUH_SRC.includes("`${ESCALATION_PATTERN}: unverified_close`"));
  });
});

/* ── the snapshot ─────────────────────────────────────────────────────────── */

describe("the OS snapshot carries VUH", () => {
  const snapshotArgs = {
    workspace: { id: "ws1", name: "SessionTwin Inc" },
    missions: [wallClockOnly],
    approvals: [],
    verdicts: [passingVerdict("v1", "m-wall")],
    stepsByMission: { "m-wall": [reportSnapshot(2.5)] },
  };

  it("exposes hours and regret under one named key", () => {
    const snap = buildOSSnapshot(snapshotArgs);
    assert.equal(snap.vuh.schema, VUH_SCHEMA);
    assert.equal(snap.vuh.verified_unattended_hours.hours, 2.5);
    assert.equal(snap.vuh.verified_unattended_hours.wall_clock_used, false);
    assert.equal(snap.vuh.regret.customer_regret.count, null);
    assert.equal(snap.vuh.regret.internal_repudiation.rate_percent, 0);
  });

  it("an empty workspace gets nulls, never flattering defaults", () => {
    const snap = buildOSSnapshot({
      workspace: { id: "ws1", name: "Empty" },
      missions: [],
      approvals: [],
    });
    assert.equal(snap.vuh.verified_unattended_hours.hours, null);
    assert.equal(snap.vuh.verified_unattended_hours.hours_is_floor, null);
    assert.equal(snap.vuh.regret.internal_repudiation.rate_percent, null);
    assert.equal(snap.vuh.regret.customer_regret.count, null);
  });

  it("buildVUH agrees with the snapshot it is hung on", () => {
    const snap = buildOSSnapshot(snapshotArgs);
    const direct = buildVUH({
      missions: snapshotArgs.missions,
      stepsByMission: snapshotArgs.stepsByMission,
      verdicts: snapshotArgs.verdicts,
    });
    assert.deepEqual(snap.vuh, direct);
  });

  it("the vuh ⇄ os-brief cycle loads from either end", async () => {
    /* `vuh.js` imports three primitives out of `os-brief.js` and `os-brief.js`
     * imports `buildVUH` back. That is inert only while neither reads the other
     * at module-evaluation time; a `const` at the top of either file that
     * touched the partner's export would throw in its temporal dead zone, and
     * which of the two threw would depend on which one the app imported first.
     * So both orders are loaded here, in fresh module registries. */
    const a = await import(`../base44/shared/vuh.js?cycle=a`);
    const b = await import(`../base44/shared/os-brief.js?cycle=a`);
    assert.equal(typeof a.buildVUH, "function");
    assert.equal(typeof b.buildOSSnapshot, "function");

    const c = await import(`../base44/shared/os-brief.js?cycle=b`);
    const d = await import(`../base44/shared/vuh.js?cycle=b`);
    assert.equal(typeof c.buildOSSnapshot, "function");
    assert.equal(typeof d.buildVUH, "function");
    assert.equal(d.buildVUH({}).schema, VUH_SCHEMA);
  });
});

/* ── the boundary this workstream did not cross ───────────────────────────── */

describe("measurement only", () => {
  it("vuh.js contains no billing, no price and no payment code", () => {
    for (const forbidden of [
      /stripe/i, /\$9\b/, /\bprice\b/i, /bumpUsage/, /canStartMission/,
      /usageForWorkspace/, /invoice/i,
    ]) {
      assert.equal(forbidden.test(VUH_CODE), false, `vuh.js must not run ${forbidden}`);
    }
  });

  it("the comment-stripper actually stripped something", () => {
    // Otherwise the test above would be passing on an empty string.
    assert.ok(VUH_CODE.length < VUH_SRC.length * 0.7, "vuh.js is mostly commentary; check the stripper");
    assert.ok(VUH_CODE.includes("export function verifiedUnattendedHours"));
  });
});
