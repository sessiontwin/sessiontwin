/**
 * A RESUMED CLOCK IS NOT A CLOCK THAT NEVER STOPPED.
 *
 * Measured on the authoring machine, 2026-08-16, from the live watch log:
 *
 *   ⟳ management tick driven from this machine — …T05:42:21.330Z → …T10:59:26.352Z
 *   ⟳ management tick driven from this machine — …T10:59:26.352Z → …T11:29:39.177Z
 *
 * Five hours and seventeen minutes in which no objective advanced, rendered as
 * two ordinary ticks against a thirty-minute budget. Nothing in the log, the
 * heartbeat or the OS said a gap had happened: once ticking resumed the company
 * read Operational again, and the hole was invisible.
 *
 * That is the §38 shape — a gap that is not stated reads as continuous
 * operation — and it is the failure the founder's "close the laptop" ban
 * exists to prevent, showing up in the evidence rather than in the copy.
 *
 * The threshold is the SERVER's stale_after_ms. This file never picks one.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

import {
  managementGapMs,
  isUnmanagedGap,
  humanDuration,
  managementTickLine,
} from "../lib/watch.js";

/** The real pair, from the log quoted above. */
const BEFORE = "2026-08-16T05:42:21.330Z";
const AFTER = "2026-08-16T10:59:26.352Z";
const BUDGET = 1_800_000; // 30m, as the Supabase workspace function reports it
const GAP = 19_025_022;   // 5h 17m

describe("a resumed clock is not a clock that never stopped", () => {
  it("HARNESS — the measured pair really is a 5h+ gap against a 30m budget", () => {
    // Rule 5: if this arithmetic were wrong every assertion below would be
    // testing a gap that never existed.
    assert.equal(managementGapMs(BEFORE, AFTER), GAP);
    assert.ok(GAP > BUDGET * 10, "the measured hole is not much larger than the budget");
  });

  it("the gap is measured from the company's own stamps", () => {
    assert.equal(managementGapMs(BEFORE, AFTER), GAP);
    assert.equal(managementGapMs("2026-08-16T10:59:26.352Z", "2026-08-16T11:29:39.177Z"), 1_812_825);
  });

  it("an unknown or first-ever stamp is null, never zero", () => {
    // Zero would claim "no gap"; null says "not measured". Only one of those
    // is true before the first tick.
    assert.equal(managementGapMs(null, AFTER), null);
    assert.equal(managementGapMs(BEFORE, undefined), null);
    assert.equal(managementGapMs("not-a-date", AFTER), null);
    assert.equal(managementGapMs(AFTER, BEFORE), null, "time did not run backwards");
  });

  it("the alarm threshold is the server's budget, never one chosen here", () => {
    assert.equal(isUnmanagedGap(GAP, BUDGET), true);
    assert.equal(isUnmanagedGap(1_812_825, BUDGET), true, "just over budget still counts");
    assert.equal(isUnmanagedGap(60_000, BUDGET), false, "a normal cadence is not an alarm");
    // §38: no budget means the interval that decides the alarm is UNKNOWN.
    assert.equal(isUnmanagedGap(GAP, null), false);
    assert.equal(isUnmanagedGap(GAP, undefined), false);
    assert.equal(isUnmanagedGap(null, BUDGET), false);
  });

  it("THE DEFECT: the operator line names the hole", () => {
    const line = managementTickLine({
      state: "driven",
      last_tick_at_before: BEFORE,
      last_tick_at_after: AFTER,
      unmanaged_ms: GAP,
      stale_after_ms: BUDGET,
    });
    assert.match(line, /NOT managed for 5h 17m/, `the gap is not named: ${line}`);
    assert.match(line, /no objective advanced/);
    // The ordinary information is still there — this adds, never replaces.
    assert.match(line, /driven from this machine/);
  });

  it("CONTROL — an ordinary tick gains no warning", () => {
    const line = managementTickLine({
      state: "driven",
      last_tick_at_before: "2026-08-16T11:00:00.000Z",
      last_tick_at_after: "2026-08-16T11:25:00.000Z",
      unmanaged_ms: 1_500_000,
      stale_after_ms: BUDGET,
    });
    assert.doesNotMatch(line, /NOT managed/, "a healthy cadence must not cry wolf");
    assert.match(line, /driven from this machine/);
  });

  it("an unmeasurable gap is silent, not a false all-clear", () => {
    const first = managementTickLine({
      state: "driven",
      last_tick_at_before: null,
      last_tick_at_after: AFTER,
      unmanaged_ms: null,
      stale_after_ms: BUDGET,
    });
    assert.doesNotMatch(first, /NOT managed/);
    assert.match(first, /never →/, "a first tick still says there was no before");
  });

  it("humanDuration is for reading, and never rounds a hole down to nothing", () => {
    assert.equal(humanDuration(GAP), "5h 17m");
    assert.equal(humanDuration(1_812_825), "30m");
    assert.equal(humanDuration(45_000), "45s");
    assert.equal(humanDuration(null), null);
    assert.equal(humanDuration(-1), null);
  });
});
