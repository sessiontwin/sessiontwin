/**
 * PASS fixture for the `npm-test` done_when verifier.
 *
 * Stands in for "the mission's own regression test, exercising something the
 * mission actually built" — not a demonstration that npm itself works. The
 * deliverable (`add`) is correct and this script checks it for real, then
 * signals npm's own pass/fail convention: exit 0 is PASS, any other exit is
 * FAIL.
 *
 * Run in isolation by `a-verifier-key-needs-a-fixture-quartet.test.js` via
 * `npm test` with this directory as cwd. package.json's only script is
 * `"test": "node check.js"` — do not add a lockfile or a dependency, the
 * fixture must never need `npm install`.
 */
function add(a, b) { return a + b; }

if (add(2, 2) !== 4) {
  console.error("FAIL: add(2, 2) !== 4");
  process.exit(1);
}
console.log("PASS");
