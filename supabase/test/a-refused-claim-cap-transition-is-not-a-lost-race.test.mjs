/**
 * A REFUSED CLAIM-CAP TRANSITION IS NOT A LOST RACE.
 *
 * Audit F150 (wave 2, 2026-09-29). `failClaimCapExhausted` answered `false`
 * for two different facts: "the database refused the UPDATE" and "another
 * caller already moved the row". `advance` read every `false` as the second
 * and logged "a worker got there first; nothing was overwritten" — while the
 * mission was still `running`, nobody had transitioned it, and nothing on the
 * `blocked` list said the tick had failed. Measured by planting a 57014
 * (statement timeout) on the missions UPDATE of a capped, lease-expired row.
 *
 * Executed, not read: `test/harness/supabase-plane/claim-cap-refused-probe.mjs`
 * drives the real `workspace/index.ts` advance tick under Deno.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const probe = planeProbeResults("claim-cap-refused");

describe("deno is present, or the executed half of this file proves nothing and says so", () => {
  it("the probe ran", () => {
    assert.ok(
      probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real advance tick was never run. This is not a pass.",
    );
  });
});

describe("a capped mission whose transition the database refused", () => {
  it("the control transitions — the fixture is the row the cap sweep exists to end", () => {
    if (!probe.denoAvailable) return;
    const c = probe.results.control;
    assert.equal(c.status, 200);
    assert.equal(c.mission_status, "failed", JSON.stringify(c));
    assert.equal(c.outcomes, 1);
  });

  it("the row is still running and no outcome row was written", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.refused;
    assert.equal(r.status, 200);
    assert.equal(r.mission_status, "running");
    assert.equal(r.outcomes, 0);
  });

  it("the tick does not say a worker got there first", () => {
    if (!probe.denoAvailable) return;
    for (const e of probe.results.refused.skipped) {
      assert.doesNotMatch(e.why, /got there first|nothing was overwritten/, JSON.stringify(e));
    }
  });

  it("the failure is on the blocked list with a reason code, and no database text", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.refused;
    assert.equal(r.blocked.length, 1, JSON.stringify(r.blocked));
    assert.equal(r.blocked[0].reason, "claim_cap_transition_refused");
    assert.ok(!r.text.includes(probe.results.marker), "the database's sentence reached the response body");
  });

  it("the database's sentence reaches the function log", () => {
    if (!probe.denoAvailable) return;
    assert.ok(
      probe.results.refused.log.some((l) => l.includes(probe.results.marker)),
      JSON.stringify(probe.results.refused.log),
    );
  });
});

describe("a capped mission another caller moved first", () => {
  it("is still reported as the race it is, and blocks nothing", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.lostRace;
    assert.equal(r.skipped.length, 1, JSON.stringify(r));
    assert.match(r.skipped[0].why, /a worker got there first/);
    assert.deepEqual(r.blocked, []);
  });
});
