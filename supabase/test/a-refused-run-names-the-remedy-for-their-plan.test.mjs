/**
 * A REFUSED RUN NAMES THE REMEDY FOR THEIR PLAN (§38 on the money path).
 *
 * `start_machine_mission`, `start_fleet_mission` and `advance` each answered a
 * refused `reserve_mission_run` with `blocked.do: "Founder plan should be
 * unlimited — check workspaces.plan"`, whatever the plan. The person who meets
 * that refusal by design is a FREE customer at their cap, and to them it was an
 * operator's note about a database column. `runCapRemedy`
 * (`_shared/plan-limits.ts`) answers by the plan the row is on; the
 * money-path walk asserts the free arm through the real handler, and this
 * file holds every arm and the three sites.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const limits = await import(pathToFileURL(join(SUPA, "functions/_shared/plan-limits.ts")).href);
const FOUNDER_DIAGNOSTIC = "Founder plan should be unlimited — check workspaces.plan";

describe("runCapRemedy, by plan", () => {
  it("free: the upgrade and the month turning — never the founder diagnostic", () => {
    const d = limits.runCapRemedy({ plan: "free" });
    assert.match(d, /Upgrade to Pro in Settings → Plan/);
    assert.match(d, /reset when the month turns \(UTC\)/);
    assert.doesNotMatch(d, /Founder plan|workspaces\.plan/);
  });

  it("founder (and a row with no plan word, which IS founder): the diagnostic stays", () => {
    assert.equal(limits.runCapRemedy({ plan: "founder" }), FOUNDER_DIAGNOSTIC);
    assert.equal(limits.runCapRemedy({}), FOUNDER_DIAGNOSTIC);
  });

  it("pro: a fault, not a limit — never sent to buy what the user already has", () => {
    const d = limits.runCapRemedy({ plan: "pro" });
    assert.doesNotMatch(d, /Upgrade/);
    assert.match(d, /fault, not your limit/);
  });

  it("a plan word this file does not know: capped, named, no invented upgrade", () => {
    const d = limits.runCapRemedy({ plan: "team" });
    assert.match(d, /the team plan are capped/);
    assert.doesNotMatch(d, /Founder plan/);
  });

  it("the Settings tab the free remedy names is the one Settings has", () => {
    const settings = readFileSync(join(SUPA, "..", "src/pages/Settings.jsx"), "utf8");
    assert.match(settings, /\{ id: "plan", label: "Plan" \}/, "Settings no longer has a tab called Plan");
  });
});

describe("the three reserve sites ask runCapRemedy", () => {
  const code = blankComments(readFileSync(join(SUPA, "functions/workspace/index.ts"), "utf8"));

  it("no reserve refusal hard-codes the founder diagnostic any more", () => {
    assert.ok(!code.includes(FOUNDER_DIAGNOSTIC), "the founder-plan sentence is still typed into a handler");
  });

  for (const action of ["start_machine_mission", "start_fleet_mission", "advance"]) {
    it(`${action}: its refused reserve answers runCapRemedy(workspace)`, () => {
      const at = code.indexOf(`if (action === "${action}")`);
      assert.ok(at >= 0, `HARNESS: ${action} not found`);
      const rest = code.slice(at + 10);
      const next = rest.search(/\n {2,4}if \(action === "/);
      const body = next < 0 ? rest : rest.slice(0, next);
      assert.match(body, /reserve_mission_run/, `HARNESS: ${action} no longer reserves a run`);
      assert.match(body, /runCapRemedy\(workspace\)/, `${action} does not name the remedy for their plan`);
    });
  }
});
