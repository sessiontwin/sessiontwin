/**
 * ONE IMPLEMENTATION, IMPORTED — THE ASSERTION THE EXTRACTION EXISTS TO MAKE.
 *
 * `_shared/employee-grant.ts`'s header names the scar directly: "A COPY WAS
 * THE OBVIOUS FIX AND IS THE ONE THIS PLANE KEEPS PAYING FOR" —
 * `claimCapFailureEligible` reading `machine_queue` while the claim side had
 * already learned about `scan_queue` is cited by name. `bindEmployeeGrant`
 * was lifted out of the claim path UNCHANGED so a second caller (`start`)
 * could reach it without growing a private copy that desynchronises the
 * same way.
 *
 * This is the test that goes red the day either caller regrows one: the SAME
 * agent, granted the SAME skill, bound once through `start` and once through
 * `claim`, must produce the SAME `skillsGrantedFromSteps` result. Driven
 * through the REAL `report/index.ts` and `workspace/index.ts` handlers via
 * `test/harness/supabase-plane/employee-binding-probe.mjs` (Deno) — Node
 * cannot import either handler directly.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { employeeBindingProbeResults } from "./lib/employee-binding-probe.mjs";

let probe;
before(() => { probe = employeeBindingProbeResults(); });

describe("the same grant, bound at start and bound at claim, agree", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(
      probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real handlers were never run. "
      + "This is not a pass — install deno or run this where the edge runtime lives.",
    );
  });

  it("both paths actually ran — start, enqueue and claim all succeeded", () => {
    if (!probe.denoAvailable) return;
    const { startClaimParity } = probe.results;
    assert.equal(startClaimParity.startStatus, 200);
    assert.equal(startClaimParity.enqueueStatus, 200);
    assert.equal(startClaimParity.claimStatus, 200);
  });

  it("neither path recorded nothing — an empty agreement would prove nothing", () => {
    if (!probe.denoAvailable) return;
    const { startClaimParity } = probe.results;
    assert.ok(startClaimParity.startGranted?.length > 0, "the start path recorded no grant at all");
    assert.ok(startClaimParity.claimGranted?.length > 0, "the claim path recorded no grant at all");
  });

  it("skillsGrantedFromSteps agrees byte for byte between the two callers", () => {
    if (!probe.denoAvailable) return;
    const { startClaimParity } = probe.results;
    assert.deepEqual(startClaimParity.startGranted, startClaimParity.claimGranted);
    assert.deepEqual(startClaimParity.startGranted, [{ slug: "tax-rounding", version: "1" }]);
  });

  it("nothing in the probe touched the real network", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.fetchCalls, 0);
  });
});
