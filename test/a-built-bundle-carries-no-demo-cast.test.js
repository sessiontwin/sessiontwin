/**
 * SECTION D5 — THE ARTIFACT IS WHAT SHIPS, SO THE ARTIFACT IS WHAT IS CHECKED.
 * THE-COMPANY.md §38 (No Fiction): headcount and agent activity are on the list
 * of things the system must never fabricate.
 *
 * On 2026-08-16 an audit found the local demo cast — "Sarah", "Senior Backend
 * Engineer" — inside dist/assets/index-*.js. Production pages imported the
 * dev-bypass gate from `dev-client.js`, which pulls in `dev-state.js` and a
 * dozen shared modules; Rollup dropped the dead CALLS but kept the cast's string
 * literals, so a build meant to contain no fabricated staff shipped ten of them.
 *
 * `src/lib/dev-bypass.js` is the structural fix and it holds: production imports
 * the gate alone, so no production entry point references the cast. But NOTHING
 * TESTED THE ARTIFACT. product-check read dist/index.html and the SPA shells and
 * never opened dist/assets/*.js, so the leak was found by a human reading a
 * minified file — and the next one would be too.
 *
 * This file is the machine that reads it instead.
 *
 * Mutation: delete the bundle scan, empty the marker list, let it stop naming
 * the offending file, or re-import dev-client from a production page → red.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHECK = join(ROOT, "bin/product-check.js");
const ASSETS = join(ROOT, "dist", "assets");
const checkSrc = readFileSync(CHECK, "utf8");

/**
 * Lift the marker list out of product-check.js without executing it — importing
 * that module would re-run the entire product gate, tests included.
 */
function loadMarkers() {
  const start = checkSrc.indexOf("const DEMO_ARTIFACT_MARKERS = Object.freeze([");
  assert.ok(start >= 0, "product-check.js has no DEMO_ARTIFACT_MARKERS list");
  const end = checkSrc.indexOf("]);", start);
  assert.ok(end > start, "DEMO_ARTIFACT_MARKERS list is unterminated");
  const literal = checkSrc.slice(start, end + 3).replace(/^const /, "return ");
  // eslint-disable-next-line no-new-func
  return new Function(`${literal}`)();
}

const MARKERS = loadMarkers();
const demoSources = [
  readFileSync(join(ROOT, "src/lib/dev-client.js"), "utf8"),
  readFileSync(join(ROOT, "src/lib/dev-state.js"), "utf8"),
].join("\n");

describe("the guard exists and reads the built bundle, not the source", () => {
  it("product-check opens dist/assets/*.js", () => {
    assert.match(checkSrc, /readdir/);
    assert.match(checkSrc, /dist", "assets"/);
    assert.match(checkSrc, /\.endsWith\("\.js"\)/);
    assert.match(checkSrc, /DEMO_ARTIFACT_MARKERS/);
  });

  it("it fails loudly and names the offending file", () => {
    assert.match(checkSrc, /DEMO CAST LEAKED INTO THE BUILT BUNDLE/);
    assert.match(checkSrc, /dist\/assets\/\$\{file\} contains \$\{marker\.label\}/);
    assert.match(
      checkSrc,
      /bad\(`DEMO CAST LEAKED/,
      "a leak must increment the failure count, not just print",
    );
  });

  it("an absent bundle is a failure, not a silent pass", () => {
    assert.match(checkSrc, /no dist\/assets\/\*\.js to scan/);
    assert.match(checkSrc, /bad\("no dist\/assets/);
  });
});

describe("the marker list cannot rot away from the thing it guards", () => {
  it("the list is non-empty and covers both the cast and the dev store key", () => {
    assert.ok(MARKERS.length >= 5, `only ${MARKERS.length} markers`);
    assert.ok(
      MARKERS.some((m) => m.re.source.includes("stwin_dev_state_v1")),
      "the dev store key is not guarded",
    );
    assert.ok(
      MARKERS.some((m) => m.re.source.includes("Senior Backend Engineer")),
      "the exact string the 2026-08-16 audit found is not guarded",
    );
  });

  it("every marker actually appears in the demo modules it is meant to catch", () => {
    for (const marker of MARKERS) {
      assert.match(
        demoSources,
        marker.re,
        `${marker.label} (${marker.re.source}) no longer exists in dev-client.js / dev-state.js — `
        + "the guard is watching a string that cannot leak, and the one that can is unwatched",
      );
    }
  });

  it("a bundle carrying the cast is caught by the same logic product-check runs", () => {
    const leakedBundle = 'const a=[{n:"Sarah",r:"Senior Backend Engineer"}];'
      + 'localStorage.getItem("stwin_dev_state_v1");';
    const hits = MARKERS.filter((m) => m.re.test(leakedBundle));
    assert.ok(hits.length >= 3, `a leaked bundle produced only ${hits.length} hit(s)`);
  });
});

describe("the bundle that exists right now is clean", () => {
  const files = existsSync(ASSETS)
    ? readdirSync(ASSETS).filter((f) => f.endsWith(".js"))
    : [];

  it("dist/assets has JS to scan (build first if this fails)", () => {
    assert.ok(files.length > 0, "no dist/assets/*.js — the artifact is unguarded");
  });

  for (const file of files) {
    it(`dist/assets/${file} carries no demo cast and no dev store key`, () => {
      const code = readFileSync(join(ASSETS, file), "utf8");
      const leaks = MARKERS.filter((m) => m.re.test(code)).map((m) => m.label);
      assert.deepEqual(leaks, [], `dist/assets/${file} leaks: ${leaks.join(", ")}`);
    });
  }
});

describe("the structural fix that keeps the bundle clean stays in place", () => {
  it("dev-bypass.js is its own module and folds away in a production build", () => {
    const bypass = readFileSync(join(ROOT, "src/lib/dev-bypass.js"), "utf8");
    assert.match(bypass, /import\.meta\.env\.DEV/);
    assert.match(
      bypass,
      /if \(!import\.meta\.env\.DEV/,
      "the DEV guard must come first, or vite build cannot fold the body away",
    );
    assert.doesNotMatch(
      bypass,
      /^import /m,
      "dev-bypass.js must import nothing — imports are how the cast got bundled",
    );
  });

  it("no production page imports the demo store or the demo cast", () => {
    const pages = readdirSync(join(ROOT, "src/pages")).filter((f) => f.endsWith(".jsx"));
    for (const page of pages) {
      const code = readFileSync(join(ROOT, "src/pages", page), "utf8");
      assert.doesNotMatch(
        code,
        /from ["'][^"']*dev-(client|state)\.js["']/,
        `src/pages/${page} imports the demo module — the cast will be bundled again`,
      );
    }
  });
});
