/**
 * MISSION DETAIL SHOWS THE NEWEST STEPS, AND ITS LAST STEP IS THE LAST ONE
 * (audit F58).
 *
 * `mission_detail` read `mission_steps` seq ascending, limit 401, and kept the
 * first 400. On a 405-step mission `card.last_step` was `{seq: 400, "step
 * 400"}` and the close/verify tail — the part the renderers show — was the
 * part cut. The cap stays; which end it keeps is what changed: the newest 400,
 * handed on in ledger order, with `steps_truncated` meaning the OLDEST were
 * cut. The same move `verify/index.ts` made for the same reason.
 *
 * Measured on the real `workspace/index.ts` under the supabase-fake
 * (`test/harness/supabase-plane/mission-detail-last-step-probe.mjs`).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const probe = planeProbeResults("mission-detail-last-step");
const R = probe.results;

describe("deno is present, or the executed half of this file proves nothing and says so", () => {
  it("the probe ran", () => {
    assert.ok(
      probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real workspace/index.ts mission_detail was never run.",
    );
  });
});

describe("a mission with 405 steps", () => {
  it("card.last_step is step 405, 'Mission completed'", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.long.status, 200);
    assert.deepEqual(R.long.card_last_step, { seq: 405, title: "Mission completed" });
  });

  it("the steps on the wire are the newest 400, still in ledger order", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.long.steps_returned, 400);
    assert.equal(R.long.first_seq, 6);
    assert.equal(R.long.last_seq, 405);
    assert.equal(R.long.ascending, true);
    assert.equal(R.long.steps_truncated, true);
  });
});

describe("CONTROL: a mission with 3 steps", () => {
  it("is returned whole, in order, untruncated", () => {
    if (!probe.denoAvailable) return;
    assert.deepEqual(R.short, {
      status: 200, steps_returned: 3, first_seq: 1, last_seq: 3, ascending: true,
      steps_truncated: false, card_last_step: { seq: 3, title: "Mission completed" },
    });
  });
});
