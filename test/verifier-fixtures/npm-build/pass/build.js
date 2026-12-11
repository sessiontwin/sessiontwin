/**
 * PASS fixture for the `npm-build` done_when verifier.
 *
 * Stands in for "the mission's own build step, actually producing the
 * artifact it claims to produce" — not a demonstration that npm itself
 * works. The deliverable (`add`) is correct; this script transforms it into
 * a real build artifact under build-out/, then reads that artifact back and
 * checks it before signalling npm's own pass/fail convention: exit 0 is
 * PASS, any other exit is FAIL.
 *
 * Run in isolation by `a-verifier-key-needs-a-fixture-quartet.test.js` via
 * `npm run build` with this directory as cwd. Do not add a lockfile or a
 * dependency — the fixture must never need `npm install`.
 */
const fs = require("fs");

function add(a, b) { return a + b; }

const result = add(2, 2);
fs.mkdirSync("build-out", { recursive: true });
fs.writeFileSync("build-out/output.txt", String(result) + "\n");

const written = fs.readFileSync("build-out/output.txt", "utf8").trim();
if (written !== "4") {
  console.error(`FAIL: build-out/output.txt contains ${written}, expected 4`);
  process.exit(1);
}
console.log("BUILD OK");
