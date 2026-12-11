/**
 * FAIL fixture for the `node-test` done_when verifier.
 *
 * Same shape as `pass/`, except the deliverable regressed. This fixture exists
 * to prove `node --test` returns a non-zero exit when a real assertion is
 * actually false — not to prove arithmetic.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

function add(a, b) { return a - b; } // the deliverable regressed

test("the mission's deliverable does what it claims", () => {
  assert.equal(add(2, 2), 4);
});
