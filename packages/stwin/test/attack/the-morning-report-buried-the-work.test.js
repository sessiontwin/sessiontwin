/**
 * THE ONE THING THE USER GOT UP TO READ WAS THE ONE THING THE REPORT CUT.
 *
 * `NEVER_REVIEW` excluded `.stwin/`, `node_modules/`, `__pycache__/`, `.git/`,
 * `.claude/` and `.cursor/` — and not `contract.json` or `stwin.policy.json`,
 * which **stwin itself writes at `init`, in the same second** (`src/init.js:307`).
 * Nor `graphify-out/`, regenerated on every commit in this workspace.
 *
 * The paragraph above that list already states the rule it was breaking: "this
 * list only stops the report pretending the agent did". It was pretending.
 *
 * And it is not cosmetic. `render()` shows TWELVE items. Measured on a 40-file
 * repository, the agent's own one-line change ranked 45 OF 45.
 *
 * THE SECOND HALF — A NIGHT THAT ABANDONED PRINTED ONE WORD. `report-snapshot.js`
 * already computes `lastAbandonReason(s)` and puts it in the `--json` summary.
 * The human-readable report — the one the founder opens at 08:00 — printed
 * `ABANDONED` and stopped. The cause existed, was correct, and never reached the
 * person it was computed for: the same shape as the evidence panel, the overdue
 * post and the sleep preflight.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { lastAbandonReason } from "../../src/report-snapshot.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REVIEW = readFileSync(join(HERE, "..", "..", "src", "review.js"), "utf8");
const BIN = readFileSync(join(HERE, "..", "..", "bin", "stwin.js"), "utf8");

/* The report body, anchored on the CODE line rather than the phrase.
 * `COMPLETE · VERIFIED` also appears in a comment 1350 lines earlier, so
 * `indexOf` on the phrase landed there and every assertion below searched a
 * paragraph of prose. Third time today a source-level anchor found the wrong
 * occurrence of its own subject. */
function reportBody() {
  const at = BIN.indexOf('C.green("COMPLETE · VERIFIED") : s.phase');
  assert.ok(at > 0, "HARNESS: the report header line moved");
  return BIN.slice(at, at + 900);
}

/** The NEVER_REVIEW array, as source text. */
function neverReview() {
  const a = REVIEW.indexOf("const NEVER_REVIEW = [");
  const b = REVIEW.indexOf("];", a);
  assert.ok(a > 0 && b > a, "HARNESS: NEVER_REVIEW moved");
  return REVIEW.slice(a, b);
}

describe("the report does not present stwin's own writes as the agent's work", () => {
  for (const f of ["contract.json", "stwin.policy.json"]) {
    test(`${f} is never reviewed — stwin wrote it at init`, () => {
      // `includes`, not a regex. The first draft built one with `f.replace(".",
      // "\\\\.")` and produced a literal backslash, so it matched nothing and
      // reported the entry missing when it was right there.
      assert.ok(neverReview().includes(`"${f}"`),
        `${f} competes with the agent's real work for twelve slots`);
    });
  }

  test("and neither is a tree regenerated on every commit", () => {
    assert.ok(neverReview().includes('"graphify-out/"'));
  });

  test("the runtime's own state is still excluded — nothing was traded away", () => {
    const list = neverReview();
    for (const f of [".stwin/", "node_modules/", "__pycache__/", ".git/", ".claude/", ".cursor/"]) {
      assert.ok(list.includes(`"${f}"`), `${f} fell off the list`);
    }
  });

  test("the cap this competes for is still twelve — if it moves, the stakes move", () => {
    assert.match(REVIEW, /slice\(0, 12\)/,
      "render()'s cap changed; the argument for excluding generated files is about that number");
  });

  test("and ordinary source files are NOT excluded", () => {
    // The obvious over-correction: excluding anything that looks generated.
    const list = neverReview();
    for (const f of ["src/", "test/", "package.json", "Makefile", "README.md"]) {
      assert.ok(!list.includes(`"${f}"`), `${f} was excluded — real work would vanish from the report`);
    }
  });
});

describe("an abandoned night says WHY, not just that it did", () => {
  // The field is `supervisorDecisions` — read from the real function rather than
  // guessed at. My first version passed `decisions` and the test failed for a
  // reason that had nothing to do with the code under test.
  const abandoned = (reason) => ({
    phase: "ABANDONED",
    supervisorDecisions: [{ action: "abandon", reason }],
  });

  test("the reason is available — it always was", () => {
    // Pinning the premise: this is not new information, it is unshown information.
    assert.equal(lastAbandonReason(abandoned("the participant never read its brief")),
      "the participant never read its brief");
  });

  test("the text report now prints it", () => {
    const block = reportBody();
    assert.match(block, /if \(s\.phase === "ABANDONED"\)/,
      "an abandoned night still prints one word and keeps the cause in --json");
    assert.match(block, /lastAbandonReason\(s\)/);
  });

  test("a mission with no recorded reason prints nothing rather than a blank arrow", () => {
    assert.equal(lastAbandonReason({ phase: "ABANDONED", supervisorDecisions: [] }), null);
    assert.match(reportBody(), /if \(why\)/,
      "an abandon with no recorded cause would print an empty line that looks like a bug");
  });

  test("a COMPLETED mission is untouched by any of this", () => {
    const block = reportBody();
    const guard = block.indexOf('s.phase === "ABANDONED"');
    assert.ok(guard > 0, "the reason is printed unconditionally");
  });
});
