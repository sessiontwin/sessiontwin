/**
 * AN OPEN OBJECTIVE IS NOT "UNKNOWN" (audit F121).
 *
 * `create_objective` on the Supabase plane inserts `status: "open"`, the
 * column default is 'open', and the CHECK also admits 'completed' — the word
 * the plane's close path and TERMINAL_OBJECTIVE_STATUSES use. Neither word was
 * in `STATUS_WORD`, so every objective the user had just stated read "Unknown" —
 * the §38 word for a read that FAILED, over a status that was read — and
 * `sortObjectives` ranked it 9, below cancelled and achieved ones. A
 * `completed` objective was counted as "still open" by ObjectivesView.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { objectiveStatusLabel, sortObjectives } from "../src/lib/objective-presentation.js";
import { UNKNOWN } from "../src/lib/honest-display.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("the plane's own objective words are words, not Unknown", () => {
  it("status \"open\" and \"completed\" are read values with a label", () => {
    for (const status of ["open", "completed"]) {
      const label = objectiveStatusLabel({ status });
      assert.notEqual(label, UNKNOWN, `status "${status}" is a read value, rendered as "${label}"`);
    }
  });

  it("a newly stated (open) objective sorts above achieved and cancelled ones", () => {
    const list = [
      { id: "done", status: "achieved" },
      { id: "stopped", status: "cancelled" },
      { id: "closed", status: "completed" },
      { id: "new", status: "open" },
    ];
    const order = sortObjectives(list, null).map((o) => o.id);
    assert.equal(order[0], "new", `order: ${order.join(",")}`);
  });

  it("the plane's terminal list is the SPA's: completed is closed, open is not", async () => {
    const { OBJECTIVE_TERMINAL_STATUSES } = await import("../src/lib/objective-presentation.js");
    assert.ok(Array.isArray(OBJECTIVE_TERMINAL_STATUSES), "objective-presentation exports no OBJECTIVE_TERMINAL_STATUSES");
    const plane = read("supabase/functions/workspace/index.ts")
      .match(/const TERMINAL_OBJECTIVE_STATUSES = Object\.freeze\(\[([^\]]*)\]\)/);
    assert.ok(plane, "HARNESS: the plane's TERMINAL_OBJECTIVE_STATUSES was not found");
    const words = plane[1].split(",").map((w) => w.trim().replace(/^"|"$/g, "")).filter(Boolean);
    assert.deepEqual([...OBJECTIVE_TERMINAL_STATUSES].sort(), words.sort());
  });

  it("ObjectivesView and ObjectiveDetailView decide closed from that one list", () => {
    for (const rel of ["src/components/os/views/ObjectivesView.jsx", "src/components/os/views/ObjectiveDetailView.jsx"]) {
      const src = read(rel);
      assert.doesNotMatch(src, /\["achieved", "failed", "cancelled"\]/, `${rel} keeps a private terminal list without "completed"`);
      assert.match(src, /OBJECTIVE_TERMINAL_STATUSES\.includes\(/, `${rel} does not read OBJECTIVE_TERMINAL_STATUSES`);
    }
  });
});
