/**
 * 2026-09-28: `src/lib/vision-hq.js` exported five tables lifted from the
 * vision mock that nothing in the tree imported —
 *
 *   VISION_FLOWS         five inter-department flows, four marked `active: true`
 *   ZONE_CENTERS         canvas coordinates for those flows
 *   FLOW_COLORS          the flow palette
 *   VISION_HQ_FLOOR      a fixed seating plan of named characters per department
 *   VISION_PRESENTATION  a per-character activity and a "healthy"/"critical" glow
 *
 * `node .claude/oracles/unwired.mjs sessiontwin/src` reported all five
 * UNWIRED. They were not harmless leftovers: each one is a statement about a
 * company (who is working, which hand-off is live, whose health is critical)
 * that no runtime fact produced. The sibling table VISION_ZONE_HEALTH was
 * removed under §38 for exactly that reason; these five survived only because
 * nothing had drawn them yet, and a simulated state kept exportable is one
 * import away from being drawn as the real one.
 *
 * The subject is loaded in before(), so a module that fails to load is a red
 * suite, not a silent one (Node 22 counts a throw in a describe body as
 * "# fail 0"). The control asserts the live exports are still there, so this
 * cannot pass because the module came back empty.
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";

const MOCK_TABLES = [
  "VISION_FLOWS",
  "ZONE_CENTERS",
  "FLOW_COLORS",
  "VISION_HQ_FLOOR",
  "VISION_PRESENTATION",
];

describe("vision-hq.js exports no simulated company table", () => {
  let mod;
  before(async () => {
    mod = await import("../src/lib/vision-hq.js");
  });

  it("control: the wired exports are still there", () => {
    assert.equal(typeof mod.visionZonePulse, "function");
    assert.equal(typeof mod.visionRiveConfig, "function");
  });

  for (const name of MOCK_TABLES) {
    it(`${name} is not exported`, () => {
      assert.equal(
        Object.prototype.hasOwnProperty.call(mod, name),
        false,
        `${name} is exported again — a mock table of company state nothing measured`,
      );
    });
  }
});
