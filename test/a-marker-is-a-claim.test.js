/**
 * Two claims nobody measured, found by an audit fan-out and verified by hand.
 *
 * 1. `evidence: { step_count: 0 }` was hardcoded on every approval in
 *    `judgment.ts`. Nothing overwrote it, and DecisionsView renders on
 *    `step_count != null` — which a literal 0 passes. So every decision in
 *    Needs You stated, as measured fact, "Evidence 0 steps": the machine
 *    looked behind this decision and found nothing. It never looked.
 *
 * 2. `.check-list li::before` stamped an unconditional green check on every
 *    row of three different lists. One of them is the plan's work list, whose
 *    rows read "Failed", "Abandoned" and "Needs you" — the failures were
 *    distinguishable only by reading the trailing word of each line.
 *    `objective-presentation.js` states the rule in its own comment: verified
 *    is the ONLY status that may read as done.
 *
 * Both are the same defect: a marker, or a number, asserting something the
 * code never established. §38.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const judgment = read("supabase/functions/_shared/judgment.ts");
const css = read("src/styles/os-cursor.css");
const plan = read("src/components/os/PlanPanel.jsx");

describe("a marker is a claim", () => {
  it("an unmeasured step count is absent, not zero", () => {
    assert.doesNotMatch(
      judgment,
      /evidence:\s*\{\s*step_count:\s*0\s*\}/,
      "a hardcoded 0 renders as 'Evidence 0 steps' — a measurement nobody took",
    );
    assert.match(judgment, /typeof mission\?\.step_count === "number"/);
    assert.match(judgment, /\?\s*\{ step_count: mission\.step_count as number \}\s*\n?\s*:\s*\{\}/);
  });

  it("the renderer still hides an absent count — the guard is the other half", () => {
    const view = read("src/components/os/views/DecisionsView.jsx");
    assert.match(view, /d\.evidence\?\.step_count != null/);
  });

  it("a green check is reserved for verified, and nothing else", () => {
    // .check-list keeps its meaning; the Evidence list earns it because those
    // rows exist only when a verifier ruled.
    assert.match(css, /\.check-list li::before \{\s*\n?\s*content: "✓"; color: var\(--ok\)/);
    // A state list defaults to a neutral marker and only upgrades on verified.
    assert.match(css, /\.state-list li::before \{[^}]*content: "·"/s);
    assert.match(css, /\.state-list li\[data-state="verified"\]::before \{ content: "✓"; color: var\(--ok\); \}/);
    assert.match(css, /\.state-list li\[data-state="failed"\]::before \{ content: "✕"/);
  });

  it("the plan's work list carries its state onto the row", () => {
    assert.match(plan, /<ul className="state-list"/);
    assert.match(plan, /data-state=\{step \? String\(step\.status \|\| ""\) : ""\}/);
    // and plan revisions are neutral history, not completions
    assert.match(plan, /<ul className="plain-list"/);
    assert.doesNotMatch(plan, /className="check-list"/, "PlanPanel claims nothing verified");
  });
});
