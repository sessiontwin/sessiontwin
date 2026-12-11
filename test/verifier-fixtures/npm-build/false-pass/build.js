/**
 * FALSE-PASS fixture for the `npm-build` done_when verifier.
 *
 * A DIFFERENT hole than the other four covered verifiers' "opaque delegated
 * string" shape (`echo tests passed`, `@true`, `""`) — this one is specific
 * to build tools: a "cached build" whose only freshness check is FILE
 * EXISTENCE, not content or mtime against the current source. This is the
 * "output predates the source" / "cached build that never ran" hazard named
 * in this fixture set's own governing task, demonstrated rather than assumed.
 *
 * `build-out/output.txt` is committed here already, containing "4" — what a
 * correct build of the ORIGINAL deliverable would have produced. The
 * deliverable in THIS file has since regressed to `add(a, b) { return a; }`
 * (drops its second argument — computes 2, not 4). A real build would catch
 * that; this one never gets there. It checks whether `build-out/output.txt`
 * exists, finds the stale artifact left behind by an earlier, correct build,
 * and exits 0 without ever invoking the current, broken `add`.
 *
 * `npm run build` counts this as a clean PASS — identical in shape to
 * `pass/`'s successful build. That is the KNOWN HOLE recorded in
 * `a-verifier-key-needs-a-fixture-quartet.test.js` (`KNOWN_HOLES.npm-build`):
 * a build verifier's only signal is the child process's exit code, and a
 * build script is free to report success for reasons that have nothing to
 * do with the current state of the source it is supposed to be building.
 */
const fs = require("fs");

function add(a, b) { return a; } // regressed: drops the second argument entirely

if (fs.existsSync("build-out/output.txt")) {
  console.log("BUILD OK (cached)");
  process.exit(0);
}

// Unreachable in this fixture — build-out/output.txt is committed already — but
// left in place so the file reads as a build script and not just a stub.
const result = add(2, 2);
fs.mkdirSync("build-out", { recursive: true });
fs.writeFileSync("build-out/output.txt", String(result) + "\n");
console.log("BUILD OK");
