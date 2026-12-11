/**
 * A RE-CLAIMED MISSION DOES NOT STORE ONE CLAIM'S COST AS THE MISSION'S.
 *
 * Audit F251 (wave 2, 2026-09-29). `mission_outcomes` is one immutable row
 * per mission — "the unit the founder pays for is the mission" — and its
 * cost columns came from the `attempt_cost` the closing machine sent. That
 * figure covers the closing machine's own ledger window: a mission claimed on
 * Mac A (usd 3.10 over 1800 s, crashed) and re-claimed on Mac B (usd 0.42
 * over 300 s, closed) was stored as usd 0.42, 1500 tokens, 300 s — for ever,
 * since the guard trigger refuses UPDATE. And when the SAME Mac re-claimed,
 * morning kept the window open and summed both, so the column meant a
 * different thing depending on which machine re-claimed.
 *
 * The rule now: past one claim, no machine attests that its window covers
 * every claim, so the cost columns are NULL (UNKNOWN) — never a partial sum
 * presented as a total. One claim is unchanged.
 *
 * Executed, not read: `test/harness/supabase-plane/outcome-cost-reclaim-probe.mjs`
 * drives the real report + verify handlers under Deno.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const probe = planeProbeResults("outcome-cost-reclaim");

describe("deno is present, or the executed half of this file proves nothing and says so", () => {
  it("the probe ran", () => {
    assert.ok(probe.denoAvailable, "UNVERIFIED: deno is not installed, so verify was never run. This is not a pass.");
    assert.equal(probe.results.fetchCalls, 0);
  });
});

describe("the outcome row's cost columns", () => {
  it("control: one claim — the machine's figures are the mission's, and are stored", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.single;
    assert.equal(s.claim_count, 1);
    assert.equal(s.outcome_status, "recorded", JSON.stringify(s));
    assert.deepEqual(
      [s.outcome.cost_usd, s.outcome.tokens, s.outcome.wall_clock_seconds],
      [0.42, 1500, 300],
    );
  });

  it("re-claimed: the closing claim's figures are not stored as the mission's", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.reclaimed;
    assert.equal(s.claim_count, 2, "HARNESS: the mission must have been claimed twice");
    assert.equal(s.outcome_status, "recorded", JSON.stringify(s));
    assert.equal(s.outcome.verdict, "PASS");
    for (const col of ["cost_usd", "tokens", "wall_clock_seconds"]) {
      assert.equal(s.outcome[col], null, `${col} must be NULL (UNKNOWN), not one claim's figure: ${JSON.stringify(s.outcome)}`);
    }
    assert.equal(s.outcome.human_touches, 0, "the plane's own count still lands");
  });
});
