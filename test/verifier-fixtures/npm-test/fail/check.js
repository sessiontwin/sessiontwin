/**
 * FAIL fixture for the `npm-test` done_when verifier.
 *
 * Same shape as `pass/`, except the deliverable regressed. This fixture
 * exists to prove `npm test` returns a non-zero exit when a real assertion is
 * actually false — not to prove arithmetic.
 */
function add(a, b) { return a - b; } // the deliverable regressed

if (add(2, 2) !== 4) {
  console.error("FAIL: add(2, 2) !== 4");
  process.exit(1);
}
console.log("PASS");
