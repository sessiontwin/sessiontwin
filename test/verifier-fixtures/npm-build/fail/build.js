/**
 * FAIL fixture for the `npm-build` done_when verifier.
 *
 * Same shape as `pass/`, except the deliverable regressed. This fixture
 * exists to prove `npm run build` returns a non-zero exit when the artifact
 * it produces and then checks is actually wrong — not to prove arithmetic.
 */
const fs = require("fs");

function add(a, b) { return a - b; } // the deliverable regressed

const result = add(2, 2);
fs.mkdirSync("build-out", { recursive: true });
fs.writeFileSync("build-out/output.txt", String(result) + "\n");

const written = fs.readFileSync("build-out/output.txt", "utf8").trim();
if (written !== "4") {
  console.error(`FAIL: build-out/output.txt contains ${written}, expected 4`);
  process.exit(1);
}
console.log("BUILD OK");
