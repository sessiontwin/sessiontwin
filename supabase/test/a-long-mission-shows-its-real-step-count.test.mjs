/**
 * A LONG MISSION SHOWS ITS REAL STEP COUNT AND ITS REAL LAST STEP (audit F211).
 *
 * The os snapshot measured `step_count` / `last_step` for every live mission
 * from ONE `mission_steps` read, `order seq asc limit 2000`, shared by up to 24
 * missions. Two missions with 1,500 steps each kept seq 1..~1000 of each, so
 * Needs You printed "Evidence 999 steps" as a measured count and the card's
 * `last_step` was a step from the middle of the run, stamped with its old time
 * — under a comment saying "the last row seen is the newest".
 *
 * Measured on the real `workspace/index.ts` under the supabase-fake
 * (`test/harness/supabase-plane/live-step-evidence-probe.mjs`).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const probe = planeProbeResults("live-step-evidence");
const R = probe.results;

describe("deno is present, or the executed half of this file proves nothing and says so", () => {
  it("the probe ran", () => {
    assert.ok(
      probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real workspace/index.ts os snapshot was never run.",
    );
  });
});

describe("two live missions with 1,500 steps each, one with 3", () => {
  it("each long card counts all 1,500 steps", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.status, 200);
    assert.equal(R.longA.step_count, 1500, JSON.stringify(R.longA));
    assert.equal(R.longB.step_count, 1500, JSON.stringify(R.longB));
  });

  it("each long card's last step is the newest one, not one from the middle", () => {
    if (!probe.denoAvailable) return;
    assert.deepEqual(R.longA, { step_count: 1500, last_step: "long-A step 1500", last_seq: 1500 });
    assert.deepEqual(R.longB, { step_count: 1500, last_step: "long-B step 1500", last_seq: 1500 });
  });

  it("Needs You's evidence line carries the same measured count", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.needs_you_step_count, 1500);
  });

  it("CONTROL: a short mission beside them is measured exactly as before", () => {
    if (!probe.denoAvailable) return;
    assert.deepEqual(R.short, { step_count: 3, last_step: "short step 3", last_seq: 3 });
  });
});
