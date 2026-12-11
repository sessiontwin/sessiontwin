/**
 * THE STRANGER'S JOURNEY IS A GATE SOMETHING RUNS — AND ITS CHECKS CAN FAIL.
 *
 * `scripts/stranger-journey-check.sh` landed 2026-10-07 (wave 2, lane
 * journey): a stranger invited by the founder opens their own company, links them
 * Mac through `morning connect`, and a real `morning watch --once` takes them
 * mission to a Verdict on their own repository. A wave-2 verifier found two
 * things wrong with it, both of the kind a green run cannot show:
 *
 *   1. NOTHING RAN IT. No npm script named it and `bin/check-all.js` did not
 *      list it, so `npm run check` never asked — the exact silence
 *      `a-harness-nobody-runs-is-not-a-gate.test.js` exists to refuse, one
 *      directory over from the harness names it scans (`journey.js` is not a
 *      `*-run.js`, so that file never saw it).
 *   2. ONE OF ITS CHECKS COULD NOT FAIL. "interventions are counted" was
 *      `Array.isArray(rows) && Number.isInteger(rows.filter(…).length)` —
 *      true for every input. It now compares the rig's count with the
 *      database's own count by criterion 18's definition, drives that
 *      comparison with control rows, and carries a PLANTED defect
 *      (`interventions-every-answer`) that must turn step 6 red.
 *
 * WHAT THIS FILE PROVES: the wiring, and that the plant and the comparison are
 * in the source the gate runs. WHAT IT DOES NOT: that the journey passes —
 * that takes a Postgres cluster and a morning worker, and is the gate's own
 * run (`npm run check:stranger-journey`), not this file's.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { accessSync, constants, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const SCRIPT = join(ROOT, "scripts", "stranger-journey-check.sh");
const JOURNEY = readFileSync(join(ROOT, "test", "harness", "stranger-journey", "journey.js"), "utf8");
const SCRIPT_TEXT = readFileSync(SCRIPT, "utf8");
const { LINKS } = await import(pathToFileURL(join(ROOT, "bin", "check-all.js")).href);

describe("the stranger's journey is wired into the gate", () => {
  it("an npm script runs it, by the path the script lives at", () => {
    assert.equal(pkg.scripts["check:stranger-journey"], "./scripts/stranger-journey-check.sh",
      "no npm script runs scripts/stranger-journey-check.sh — nothing but a person typing the path asks it");
    accessSync(SCRIPT, constants.X_OK);
  });

  it("`npm run check` asks it, beside the other local-plane cluster", () => {
    assert.ok(Array.isArray(LINKS) && LINKS.length >= 10, `check-all lists ${LINKS?.length} links — the parse is wrong`);
    const at = LINKS.indexOf("check:stranger-journey");
    assert.ok(at >= 0, "bin/check-all.js does not list check:stranger-journey, so npm run check never runs it");
    assert.equal(LINKS[at - 1], "check:local-plane",
      "the journey borrows the same throwaway cluster shape as check:local-plane; keep the two together");
  });
});

describe("the interventions check can fail, and the gate proves it", () => {
  const plants = (() => {
    const m = JOURNEY.match(/const PLANTS = Object\.freeze\(\{([\s\S]*?)\}\);/);
    assert.ok(m, "journey.js no longer declares PLANTS — the planted defects cannot be listed");
    return Object.fromEntries([...m[1].matchAll(/"([a-z-]+)":\s*(\d+)/g)].map(([, k, n]) => [k, Number(n)]));
  })();

  it("the tautology is gone", () => {
    assert.ok(!/Number\.isInteger\(interventions\)/.test(JOURNEY),
      "the interventions check is back to asking whether a length is an integer, which no input makes false");
  });

  it("the rig's count is compared with the database's own count by criterion 18's definition", () => {
    assert.match(JOURNEY, /count\(\*\) filter \(where answered is true and answered_by = 'human'\)/,
      "the database-side count is not criterion 18's definition (an answered row whose answerer is a person)");
    assert.match(JOURNEY, /real\.rig === real\.db/, "the two counts are not compared");
    assert.match(JOURNEY, /ctl\.db === real\.db \+ 1 && ctl\.rig === ctl\.db/,
      "the control rows do not drive the comparison — 0 = 0 under every definition on a mission with no queue rows");
  });

  it("a planted wrong definition is registered against step 6, and the script names it", () => {
    assert.equal(plants["interventions-every-answer"], 6);
    assert.match(JOURNEY, /PLANT === "interventions-every-answer"\s*\?\s*\(a\) => a\.answered === true/,
      "the plant no longer swaps in the every-answered-row definition");
  });

  it("every planted defect the journey knows is named in the script a person runs", () => {
    assert.ok(Object.keys(plants).length >= 3, `only ${Object.keys(plants).length} plants parsed`);
    for (const k of Object.keys(plants)) {
      assert.ok(SCRIPT_TEXT.includes(`STRANGER_JOURNEY_PLANT=${k} `),
        `scripts/stranger-journey-check.sh does not show how to plant ${k}`);
    }
  });
});
