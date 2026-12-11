/**
 * FALSE-PASS fixture for the `node-test` done_when verifier.
 *
 * The mission's deliverable is not implemented — `add` is a stub nobody
 * finished. The "test" below never calls it: it asserts a tautology, so it
 * cannot fail no matter what the mission did or did not build.
 *
 * `node --test` counts this as one real, passing test — `# pass 1`, exit 0 —
 * identical in shape to `pass/real.test.js`. That is the KNOWN HOLE recorded
 * in `a-verifier-key-needs-a-fixture-quartet.test.js` (`KNOWN_HOLES.node-test`):
 * the verifier cannot tell "a test that exercises the mission" from "a test
 * that can never fail", because the worker being graded is also the worker who
 * wrote the gate.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

// eslint-disable-next-line no-unused-vars
function add() { return undefined; } // TODO: never finished

test("mission complete", () => {
  assert.ok(true); // does not call add() — proves nothing about the mission
});
