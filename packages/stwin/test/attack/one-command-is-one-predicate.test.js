// The suite ran twice, and every count it produced was doubled.
//
// FOUND BY TWO INDEPENDENT ADVERSARIAL PASSES, 2026-08-19, both filing it as
// cosmetic. It is not. `stwin init --done-when "npm test"` on a repository whose
// `scripts.test` is already `npm test` wrote BOTH outcomes:
//
//     "outcomes": [ {"id":"tests","run":"npm test"}, {"id":"done-when","run":"npm test"} ]
//
// So every `verify` ran the whole suite twice — twice the wall clock on the one
// command a mission runs most, and on the patternkit mission that meant paying
// a 189-second ReDoS twice per verification.
//
// It also reached the evidence. The executed baseline sums `# skipped` across
// predicates, so a two-test suite reported `tests: 4`, and a single skipped test
// counted as two. A doubled measurement is not a cosmetic problem in a runtime
// whose whole claim is that its numbers mean something.
//
// Deduplicated on the COMMAND, not on the id: two ids naming one command are one
// obligation, and the mission is not more verified for having asked twice.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { contractFor } from "../../src/init.js";

const found = (tests) => ({
  tests, build: null, protectedPaths: [], language: "js",
});

describe("one command is one predicate", () => {
  test("THE MEASURED FAILURE: --done-when repeating the test command adds nothing", () => {
    const c = contractFor(found({ id: "tests", run: "npm test" }), { doneWhen: "npm test" });
    const runs = c.outcomes.map((o) => o.run);
    assert.deepEqual(runs, ["npm test"],
      "the suite ran twice per verification, and every count it produced was doubled");
  });

  test("a genuinely different done-when is still its own obligation", () => {
    const c = contractFor(found({ id: "tests", run: "npm test" }), { doneWhen: "npm run e2e" });
    assert.deepEqual(c.outcomes.map((o) => o.run), ["npm test", "npm run e2e"]);
  });

  test("whitespace does not make two commands out of one", () => {
    const c = contractFor(found({ id: "tests", run: "npm test" }), { doneWhen: "  npm test  " });
    assert.equal(c.outcomes.length, 1);
  });

  test("a done-when with no test command detected still lands", () => {
    const c = contractFor(found(null), { doneWhen: "npm test" });
    assert.deepEqual(c.outcomes.map((o) => o.run), ["npm test"]);
  });
});
