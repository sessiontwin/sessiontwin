/**
 * A CARD ABOUT DEAD WORK STAYS OUT OF NEEDS YOU (audit F202).
 *
 * `judgmentFromApprovals` hides an escalation about a cancelled / achieved /
 * failed objective only when that objective's id is in `terminalObjectiveIds`
 * — the fix for the 2026-08-21 "4 zombie retry-approvals". The os snapshot
 * built that set from the newest 40 objectives of ANY status, and from `[]`
 * when that read failed. So 40 newer objectives, or one failed SELECT, and the
 * card about the cancelled objective came back into Needs You and into the
 * "N decisions need you" headline.
 *
 * Measured on the real `workspace/index.ts` under the supabase-fake
 * (`test/harness/supabase-plane/dead-objective-card-probe.mjs`).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const probe = planeProbeResults("dead-objective-card");
const R = probe.results;

describe("deno is present, or the executed half of this file proves nothing and says so", () => {
  it("the probe ran", () => {
    assert.ok(
      probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real workspace/index.ts os snapshot was never run.",
    );
  });
});

describe("the objective the card names is resolved by id, not found in a capped read", () => {
  it("CONTROL: with 38 newer objectives the dead card is hidden and the live one shows", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.control_38_newer.dead_in_needs_you, false);
    assert.equal(R.control_38_newer.live_in_needs_you, true);
  });

  it("with 40 newer objectives the dead card is still hidden", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.cap_40_newer.status, 200);
    assert.equal(R.cap_40_newer.dead_in_needs_you, false, JSON.stringify(R.cap_40_newer));
    assert.equal(R.cap_40_newer.items, 1);
  });

  it("…and a card about a LIVE objective just as old still reaches them", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.cap_40_newer.live_in_needs_you, true);
    assert.equal(R.cap_40_newer.headline, "1 decision need you");
  });
});

describe("a failed objectives read is not an empty set of dead objectives", () => {
  it("the dead card does not come back", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.failed_read.status, 200);
    assert.equal(R.failed_read.dead_in_needs_you, false, JSON.stringify(R.failed_read));
  });

  it("Needs You says it could not be read, rather than counting a queue it cannot filter", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.failed_read.judgment_omitted, true);
    assert.equal(R.failed_read.judgment_reason, "objectives_query_failed");
    assert.doesNotMatch(String(R.failed_read.headline), /decisions? need you/);
  });
});
