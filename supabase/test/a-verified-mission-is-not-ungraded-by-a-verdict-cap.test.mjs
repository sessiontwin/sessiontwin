/**
 * A VERIFIED MISSION IS NOT UNGRADED BY A VERDICT CAP (audit F241).
 *
 * The os snapshot read the newest 80 `verdicts` rows of the whole workspace —
 * one row PER ATTEMPT — and graded the 80 newest missions from them. The two
 * caps were independent, so 80 PASSed missions with one of them re-verified
 * made 81 rows, the oldest mission's PASS fell out of the read, and its card
 * said UNVERIFIED / "absence" — the no-verdict-on-record state the SPA words
 * as "Nothing graded it". founder_query then answered "79 PASS" over 80.
 * `data_limits.verdicts_truncated` was set, and nothing read it.
 *
 * Measured on the real `workspace/index.ts` under the supabase-fake
 * (`test/harness/supabase-plane/verdicts-for-the-missions-in-hand-probe.mjs`).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const probe = planeProbeResults("verdicts-for-the-missions-in-hand");
const R = probe.results;

describe("deno is present, or the executed half of this file proves nothing and says so", () => {
  it("the probe ran", () => {
    assert.ok(
      probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real workspace/index.ts os snapshot was never run.",
    );
  });
});

describe("80 PASSed missions, the newest one verified twice", () => {
  it("the oldest mission's card is PASS, not UNVERIFIED by absence", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.reverified.status, 200);
    assert.equal(R.reverified.cards, 80);
    assert.deepEqual(R.reverified.oldest, { verdict_state: "PASS", verdict_state_source: "verdict" });
    assert.deepEqual(R.reverified.tally, { "PASS/verdict": 80 });
  });

  it("founder_query counts 80 PASS, not 79", () => {
    if (!probe.denoAvailable) return;
    assert.match(String(R.reverified.query_answer), /\b80 PASS and 0 FAIL\b/, R.reverified.query_answer);
  });
});

describe("the honest UNVERIFIED is untouched", () => {
  it("a mission nobody graded is still UNVERIFIED by absence", () => {
    if (!probe.denoAvailable) return;
    assert.deepEqual(R.ungraded.oldest, { verdict_state: "UNVERIFIED", verdict_state_source: "absence" });
    assert.deepEqual(R.ungraded.tally, { "PASS/verdict": 79, "UNVERIFIED/absence": 1 });
  });
});

describe("more verdict rows than the bounded read holds", () => {
  it("the read says it was cut", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.overflowing.verdicts_truncated, true);
  });

  it("a card whose rows were cut is UNKNOWN, never UNVERIFIED by absence", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.overflowing.tally["UNVERIFIED/absence"], undefined, JSON.stringify(R.overflowing.tally));
    assert.deepEqual(R.overflowing.oldest, { verdict_state: "UNKNOWN", verdict_state_source: "unreadable" });
  });
});
