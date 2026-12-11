/**
 * A MISSING QUESTION IS NOT A PRECEDENT.
 *
 * Found 2026-08-16 by the cross-plane drift guard, which noticed the two planes
 * disagreed about a falsy question:
 *
 *   base44/shared/twin.js      String(question)        null -> "null"
 *   supabase/…/twin-edge.ts    String(question || "")  null -> ""
 *
 * The divergence was the symptom. The bug underneath it was on BOTH planes:
 * `precedent()` matched stored approvals with `patternOf(a.question) === pattern`
 * and nothing filtered a contentless key, so every approval whose question was
 * absent collapsed into ONE bucket. Three of those answered the same way and
 * the Twin is entitled to answer alone — citing "you decided this 3 times"
 * about nothing at all. Approval rows with a missing question are reachable
 * (super-agent.js, functions/answer/entry.js, twin-edge.ts).
 *
 * Each plane was internally consistent, so neither plane's own tests could see
 * it. Empty means UNKNOWN, and unknown is never a precedent (THE-COMPANY §38).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const b44 = await import(pathToFileURL(join(ROOT, "base44/shared/twin.js")).href);
const edge = await import(pathToFileURL(join(ROOT, "supabase/functions/_shared/twin-edge.ts")).href);

const PLANES = [["base44", b44], ["edge", edge]];
/** Three unanimous human answers whose question never made it onto the row. */
const HISTORY_WITHOUT_QUESTIONS = [
  { answered: true, answered_by: "human", answer: "approve", question: null },
  { answered: true, answered_by: "human", answer: "approve", question: undefined },
  { answered: true, answered_by: "human", answer: "approve", question: "" },
];

describe("a missing question is not a precedent", () => {
  it("HARNESS — both planes are loaded and a REAL precedent still works", () => {
    // Rule 5: without this, "never confident" would pass on a dead function.
    for (const [name, m] of PLANES) {
      const real = Array.from({ length: 3 }, () => ({
        answered: true, answered_by: "human", answer: "approve",
        question: "delete 4 generated files under build/",
      }));
      const p = m.precedent("delete 9 generated files under build/", real, { minSample: 3 });
      assert.equal(p.confident, true, `${name}: a genuine unanimous precedent stopped working`);
      assert.equal(p.answer, "approve");
    }
  });

  it("THE DEFECT: question-less approvals never reach unanimity", () => {
    for (const [name, m] of PLANES) {
      for (const missing of [null, undefined, "", false, 0]) {
        const p = m.precedent(missing, HISTORY_WITHOUT_QUESTIONS, { minSample: 3 });
        assert.equal(p.confident, false, `${name}: the Twin would answer alone for ${JSON.stringify(missing)}`);
        assert.equal(p.answer, null, `${name}: an answer was minted from no question`);
        assert.equal(p.agreed, 0, `${name}: contentless rows were counted as agreement`);
      }
    }
  });

  it("the refusal is stated, not silent", () => {
    for (const [name, m] of PLANES) {
      assert.match(m.precedent(null, HISTORY_WITHOUT_QUESTIONS).reason, /no question/i, name);
    }
  });

  it("the two planes fold a falsy question the same way", () => {
    // The original drift. Same input, same key, on both planes.
    for (const falsy of [null, undefined, "", false, 0, NaN]) {
      assert.equal(
        b44.patternOf(falsy), edge.patternOf(falsy),
        `planes disagree on ${JSON.stringify(falsy)} — precedent keys would not match after a plane switch`,
      );
    }
  });

  it("CONTROL: a real question is untouched by the fix", () => {
    for (const q of ["force-push origin main", "run the migration against production", "0 files"]) {
      assert.equal(b44.patternOf(q), edge.patternOf(q), q);
      assert.ok(b44.patternOf(q).length > 0, `a real question folded to empty: ${q}`);
    }
  });
});
