/**
 * `null` IS NOT `[]`. AN UNBOUND `morning run` MUST RECORD THE SECOND ONE.
 *
 * `_shared/employee-grant.ts`'s header states the rule the column comment on
 * `verdicts.skills_granted` names: `null` means "the cloud never looked",
 * `[]` means "the cloud looked and nothing travelled". A `start` with no
 * `agent_id` is a case the cloud DID look at — there was no employee to
 * bind — so `skillsGrantedFromSteps` reading `[]` on that mission is the
 * honest answer and `null` would be a false UNKNOWN.
 *
 * `report/index.ts`'s own comment above the `start` action's grant call
 * pins the same rule and the accompanying `payload.employee: false` /
 * "No employee on this mission" step. This test drives the REAL handler via
 * `test/harness/supabase-plane/employee-binding-probe.mjs` (Deno) — Node
 * cannot import the handler directly — rather than reading the source text
 * for those strings.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { employeeBindingProbeResults } from "./lib/employee-binding-probe.mjs";

let probe;
before(() => { probe = employeeBindingProbeResults(); });

describe("a start with no agent_id records an honest empty grant", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(
      probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real report/index.ts handler was never "
      + "run. This is not a pass — install deno or run this where the edge runtime lives.",
    );
  });

  it("the start succeeds, with no employee bound", () => {
    if (!probe.denoAvailable) return;
    const { unboundStart } = probe.results;
    assert.equal(unboundStart.status, 200);
    assert.equal(unboundStart.body.ok, true);
    assert.equal(unboundStart.body.agent_id, null);
    assert.equal(unboundStart.body.employee, null);
  });

  it("skillsGrantedFromSteps reads [] — measured absence — not null — never looked", () => {
    if (!probe.denoAvailable) return;
    assert.deepEqual(probe.results.unboundStart.granted, []);
    assert.notEqual(probe.results.unboundStart.granted, null);
  });

  it("the grant step's own payload says which empty this is", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.unboundStart.grantStepPayloadEmployee, false);
  });

  it("the timeline names the fact in words, not just in a flag", () => {
    if (!probe.denoAvailable) return;
    assert.equal(
      probe.results.unboundStart.grantStepTitle,
      "No employee on this mission — nothing was carried",
    );
  });

  it("nothing in the probe touched the real network", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.fetchCalls, 0);
  });
});
