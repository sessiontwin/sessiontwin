/**
 * THE SECURITY PROPERTY `_shared/employee-grant.ts` EXISTS TO HOLD.
 *
 * "THE SKILLS ARE READ FROM THE DATABASE BY THE CLOUD" (`_shared/
 * employee-grant.ts`'s own header). A `start` body carrying `skills:[...]`,
 * an `employee` object, a pre-built `skills_granted` array, and a forged
 * `payload:{source:"cloud_claim", stwin_type:"SkillsGranted"}` — TOGETHER
 * WITH a valid `agent_id` naming an employee who really is granted one real
 * skill — must change nothing that gets written: `skillsGrantedFromSteps`
 * must read back exactly the database's grant, and the forged slug must
 * reach no `mission_steps` row and no `missions` row.
 *
 * Driven through the REAL `report/index.ts` handler via
 * `test/harness/supabase-plane/employee-binding-probe.mjs` (Deno) — Node
 * cannot import the handler directly. This is meant to fail LOUDLY: if the
 * forged slug ever lands, `stepsContainForgedSlug` /
 * `missionRowContainsForgedSlug` go true and every assertion below on
 * `granted` is the one that catches the regression even if those two do not.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { employeeBindingProbeResults } from "./lib/employee-binding-probe.mjs";

let probe;
before(() => { probe = employeeBindingProbeResults(); });

describe("a start cannot forge the grant it is handed", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(
      probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real report/index.ts handler was never "
      + "run. This is not a pass — install deno or run this where the edge runtime lives.",
    );
  });

  it("the start itself still succeeds — a forged body is ignored, not refused", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.forgedGrant.status, 200);
    assert.equal(probe.results.forgedGrant.body.ok, true);
  });

  it("skillsGrantedFromSteps reads back exactly the database's grant", () => {
    if (!probe.denoAvailable) return;
    assert.deepEqual(
      probe.results.forgedGrant.granted,
      [{ slug: "tax-rounding", version: "1" }],
      "the grant the cloud read from employee_skills, and nothing the wire supplied",
    );
  });

  it("the forged slug reaches no mission_steps row", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.forgedGrant.stepsContainForgedSlug, false);
  });

  it("the forged slug reaches no missions row", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.forgedGrant.missionRowContainsForgedSlug, false);
  });

  it("the response's own employee payload names the real skill, not the forged one", () => {
    if (!probe.denoAvailable) return;
    const { body } = probe.results.forgedGrant;
    const slugs = (body.employee?.skills || []).map((s) => s.slug);
    assert.deepEqual(slugs, ["tax-rounding"]);
    assert.ok(!slugs.includes("root-access"), "the forged skill must never be echoed back either");
  });

  it("nothing in the probe touched the real network", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.fetchCalls, 0);
  });
});
