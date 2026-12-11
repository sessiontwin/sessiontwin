// A command this product prints for the founder must work from the directory
// we tell them to stand in.
//
// Measured 2026-08-30. `src/components/os/views/ConnectionsView.jsx:8` renders:
//
//     bash scripts/install-morning-watch-launchd.sh <your-repo-path>
//
// That script does not exist at `sessiontwin/scripts/`. It lives at the OUTER
// workspace root. A founder who copies the line the Connections screen gives
// their gets "No such file or directory" — from the one screen whose whole job is
// to get their machine on shift.
//
// This is the same defect class the 2026-08-30 wave spent the day closing, in
// its most expensive costume: not a number that overstates, but an INSTRUCTION
// that cannot be followed, printed by a surface that claims it can.
//
// The assertion is a property, not a spelling. It does not require any
// particular fix — `morning watch install` (which morning/bin/morning.js:97
// already documents) and a corrected relative path both satisfy it. It requires
// only that every repo-relative script path we print actually resolves.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = join(ROOT, "src/components/os/views/ConnectionsView.jsx");

/** Every `<something>.sh` path inside a double-quoted string in the source. */
function renderedScriptPaths(src) {
  const out = [];
  for (const m of src.matchAll(/"([^"]*\.sh)[^"]*"/g)) {
    const cmd = m[1];
    const path = cmd.replace(/^\s*(bash|sh)\s+/, "").trim();
    if (path && !path.startsWith("/") && !path.startsWith("~")) out.push({ cmd: m[0], path });
  }
  return out;
}

describe("a command we hand them must run where we say", () => {
  test("every script path the Connections screen prints resolves from this repo", () => {
    const src = readFileSync(VIEW, "utf8");
    const printed = renderedScriptPaths(src);
    const broken = printed.filter((p) => !existsSync(join(ROOT, p.path)));
    assert.deepEqual(
      broken.map((b) => b.path),
      [],
      `the Connections screen prints ${broken.length} script path(s) that do not exist `
        + `relative to the sessiontwin repo root: ${broken.map((b) => b.path).join(", ")}. `
        + "A founder who copies that line gets 'No such file or directory'. Either point at a "
        + "path that resolves, or print a first-party command that needs no path at all.",
    );
  });

  test("the check can see the defect it exists to detect", () => {
    // Rule 13: a guard that cannot go red is not a guard. This proves the
    // extractor finds a broken path when one is present, so a future green is
    // a measurement and not a parser that stopped matching.
    const planted = 'const X = "bash scripts/definitely-not-here.sh <arg>";';
    const found = renderedScriptPaths(planted);
    assert.equal(found.length, 1, "the extractor must find a printed script path");
    assert.equal(existsSync(join(ROOT, found[0].path)), false, "and that path must not resolve");
  });
});
