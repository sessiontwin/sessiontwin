/**
 * A PINNED COPY IS NOT AN EXCUSE TO KEEP A CRASH.
 *
 * Six readers in `src/lib/` crashed on a 200 with the wrong SHAPE — `(x || [])`
 * is falsy-guarded, not array-guarded, so `team: {}` reaches `.filter` and
 * throws where the honest answer was "not staffed". Three were fixed in place.
 * The other three could not be: `outcome-ownership.js`, `machine-tools.js` and
 * `execution-environment.js` are pinned body-for-body against their frozen
 * `base44/shared/` twins by three drift guards, so fixing one side turns a
 * guard red, and the base44 plane is a territory nobody owns.
 *
 * "A guard blocks the fix" is not a reason to ship a crash. It is a reason to
 * make the change on BOTH sides, which is exactly what the drift guards exist
 * to force — they are not there to freeze a defect, they are there to stop the
 * two copies silently disagreeing. Both sides changed identically; the three
 * guards stayed green throughout, which is the evidence that the copies still
 * agree.
 *
 * THE THIRD ONE IS NOT A DISPLAY DEFECT AND IS TREATED DIFFERENTLY.
 * `upsertEnvironmentFromWorker` swallowed a failed lookup into `[]`, and the
 * branch under it INSERTS. So a transient read failure did not show a wrong
 * number — it created a DUPLICATE Environment row for a machine that already
 * had one, permanently, with no later read to repair it. Corrupted state, not a
 * fiction. That one throws; the readers degrade.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { findDepartmentLead, leadPersonFromObjectives } from "../src/lib/outcome-ownership.js";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PINNED = ["outcome-ownership", "machine-tools", "execution-environment"];

/** The shapes a 200 can carry where an array was promised. */
const MALFORMED = [{}, "", 0, NaN, { length: 3 }, true, new Map()];

describe("the three pinned modules degrade on a malformed shape, on both sides", () => {
  test("CONTROL — the fixture really is truthy-and-not-an-array, or nothing below is tested", () => {
    /* Rule 11: `(x || [])` already handles every FALSY value, so a fixture list
     * of nulls and undefineds would pass against the old code and prove
     * nothing. Only the truthy non-arrays discriminate. */
    const discriminating = MALFORMED.filter((v) => v && !Array.isArray(v));
    assert.ok(discriminating.length >= 3,
      "the fixture no longer contains the shapes that tell the two guards apart");
  });

  test("neither copy still guards an array with a falsy check", () => {
    /* Graded on BOTH files, because a fix to one is the drift this repository
     * keeps three tests to prevent — and because the frozen twin is the one two
     * of the three test suites in this repository actually import. */
    for (const name of PINNED) {
      for (const side of ["src/lib", "base44/shared"]) {
        const src = readFileSync(join(ROOT, side, `${name}.js`), "utf8");
        const falsyGuards = [...src.matchAll(/\(\s*\w+\s*\|\|\s*\[\]\s*\)\s*\.\s*(filter|find|some|every|map|reduce|flatMap|slice|sort)\b/g)];
        assert.deepEqual(falsyGuards.map((m) => m[0]), [],
          `${side}/${name}.js still reaches an array method through a falsy guard`);
      }
    }
  });

  test("and the readers actually degrade rather than throwing", () => {
    for (const bad of MALFORMED) {
      assert.equal(findDepartmentLead(bad, "engineering") ?? null, null,
        `findDepartmentLead threw or invented on ${Object.prototype.toString.call(bad)}`);
      assert.equal(leadPersonFromObjectives([], bad) ?? null, null,
        `leadPersonFromObjectives threw or invented on ${Object.prototype.toString.call(bad)}`);
    }
  });

  test("the environment lookup REFUSES instead of degrading, because its next line inserts", () => {
    /* The discriminator between the two treatments, stated as a test so the
     * next person cannot make this one "consistent" with the others and
     * reintroduce the duplicate row. */
    for (const side of ["src/lib", "base44/shared"]) {
      const src = readFileSync(join(ROOT, side, "execution-environment.js"), "utf8");
      assert.doesNotMatch(src, /\)\.catch\(\(\)\s*=>\s*\[\]\)/,
        `${side}/execution-environment.js still reads a failed lookup as "no prior row", and the branch below it inserts`);
      assert.match(src, /environment_lookup_failed/,
        `${side}/execution-environment.js does not name the refusal`);
    }
  });
});
