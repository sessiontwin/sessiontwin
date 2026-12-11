/**
 * PASS fixture for the `node-test` done_when verifier.
 *
 * Stands in for "the mission's own regression test, exercising something the
 * mission actually built" — not a demonstration that Node itself works. The
 * deliverable (`add`) is correct and the test checks it for real.
 *
 * Run in isolation by `a-verifier-key-needs-a-fixture-quartet.test.js` via
 * `node --test` with this directory as cwd. Do not add more test files here —
 * the fixture is read as exactly one file, one behaviour, one verdict.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

function add(a, b) { return a + b; }

test("the mission's deliverable does what it claims", () => {
  assert.equal(add(2, 2), 4);
});
