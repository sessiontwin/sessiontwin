/**
 * A VERIFIED LIST THE FOLD CUT TO 40 SAYS "AT LEAST 40".
 *
 * Audit F64. `foldCompany` slices `work.verified` to the newest
 * TWIN_VERIFIED_CAP (40) rows, but computed `verified_truncated` against the
 * 80-row READ cap. With 41–79 verdicts in the window the list was cut and the
 * flag said it was not, and TwinView's `countLine` printed "40 verdicts" — an
 * exact-sounding total — when there were 50.
 *
 * Driven through the real `twin-fold.ts` and the real `countLine` the Twin
 * view renders.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const fold = await import(pathToFileURL(join(ROOT, "functions/_shared/twin-fold.ts")).href);
const { countLine } = await import(pathToFileURL(join(ROOT, "..", "src/lib/twin-presentation.js")).href);

function verdicts(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: `v${String(i).padStart(3, "0")}`,
    mission_id: `m${i}`,
    verdict: "PASS",
    attempt: 1,
    evidence: [{ id: "e" }],
    created_at: new Date(Date.UTC(2026, 8, 1, 0, i)).toISOString(),
  }));
}

describe("work.verified_truncated is true whenever the list it describes was cut", () => {
  it("50 verdicts in the window: the list is cut to 40 and says so", () => {
    const state = fold.foldCompany({ verdicts: verdicts(50) });
    assert.equal(state.work.verified.length, fold.TWIN_VERIFIED_CAP);
    assert.equal(state.work.verified_truncated, true,
      `50 verdicts shown as exactly ${state.work.verified.length}`);
    assert.equal(countLine(state.work.verified.length, state.work.verified_truncated, "verdicts"), "at least 40 verdicts");
  });

  it("control: 40 verdicts, nothing cut, is an exact 40", () => {
    const state = fold.foldCompany({ verdicts: verdicts(40) });
    assert.equal(state.work.verified.length, 40);
    assert.equal(state.work.verified_truncated, false);
  });

  it("the read cap still counts: 80 verdicts read is truncated as before", () => {
    const state = fold.foldCompany({ verdicts: verdicts(fold.TWIN_FOLD_CAPS.verdicts) });
    assert.equal(state.work.verified_truncated, true);
  });

  it("the fold that changed what a state says carries a new fold_version", () => {
    assert.notEqual(fold.TWIN_FOLD_VERSION, "sessiontwin.twin.v1",
      "a state whose verified_truncated means something new must not share v1's name");
  });
});
