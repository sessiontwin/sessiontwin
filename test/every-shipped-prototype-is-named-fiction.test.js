/**
 * TEN FABRICATED PROTOTYPES SHIPPED TO THE PRODUCTION DOMAIN.
 *
 * `bin/prepare.js` replaces the pages named in `FICTION_HTML_PATHS` with a stub
 * that bounces to /os. Vite copies ALL of `public/` into `dist/`. The list had
 * eight entries; `public/` held eighteen prototypes. The difference shipped
 * verbatim, so anyone past the site gate could open `/os-look-v4.html` and read
 * a staffed company that does not exist — ten instances of the demo cast, a
 * progress percentage, and a "Waiting on you" on a founder who is not waiting
 * on anything. §38 No Fiction is the law this repository is built on, and the
 * violation was not in the source: it was in what the build let through.
 *
 * (MERGE NOTE. Main closed the same hole independently the evening before
 * (61e5da9): `bin/prepare.js` DERIVES the design archives from the directory
 * and stubs them too, and keeps them out of `FICTION_HTML_PATHS` on purpose so
 * `npm run dev` still serves them — test/design-archives-do-not-ship.test.js
 * pins that. So a page is "declared" here when it is on the list OR its dist/
 * copy is the SIMULATED stub, which is this file's own rule taken literally:
 * the artifact decides, not the list.)
 *
 * SO THIS FILE GRADES `dist/`, NOT THE LIST. Asserting that `founder-home.js`
 * contains a string would pass while the build ignored it — this repository's
 * own "guard the artifact, not the component" rule, and the reason the defect
 * lasted: `bin/product-check.js` scans `dist/assets/*.js` for the demo cast and
 * never looks at `dist/**\/*.html`, so the markers it hunts for were sitting in
 * plain text one directory up.
 *
 * `npm test` runs `node bin/prepare.js` before the suite, so `dist/` is the
 * tree that would be deployed. If it is absent this file refuses to measure
 * rather than passing — an unbuilt tree proves nothing about a build.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FICTION_HTML_PATHS, isFictionSurface } from "../src/lib/founder-home.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = join(ROOT, "public");
const DIST = join(ROOT, "dist");

/**
 * The only two `public/*.html` files that are NOT design archives, each for a
 * stated reason. Anything else appearing there is a prototype until a human
 * says otherwise in this list — which is the point: the next one cannot ship by
 * being forgotten.
 */
const NOT_ARCHIVES = new Map([
  ["clearline-landing-v4.html", "the live landing — bin/prepare.js copies it to dist/index.html"],
  ["404.html", "the not-found page, served as itself"],
]);

/** Text that means the company is being described by a person rather than measured. */
const CAST = /\bSarah\b|Waiting on you/;

describe("every prototype in public/ is named as fiction", () => {
  test("no shipped .html is a design archive nobody declared", (t) => {
    if (!existsSync(join(DIST, "index.html"))) {
      t.skip("NOT_MEASURED — dist/ is not built here; run `node bin/prepare.js` first (npm test does)");
      return;
    }
    /* Declared = on FICTION_HTML_PATHS, or stubbed in the built tree by
     * bin/prepare.js's derived archive list. Anything else ships as itself. */
    const stubbed = (n) => {
      const dest = join(DIST, n);
      if (!existsSync(dest)) return false;
      const body = readFileSync(dest, "utf8");
      return /SIMULATED/.test(body) && /location\.replace\("\/os"\)/.test(body) && body.length < 1024;
    };
    const stray = readdirSync(PUBLIC)
      .filter((n) => n.toLowerCase().endsWith(".html"))
      .filter((n) => !NOT_ARCHIVES.has(n))
      .filter((n) => !FICTION_HTML_PATHS.includes(`/${n}`))
      .filter((n) => !stubbed(n));

    assert.deepEqual(
      stray,
      [],
      "public/ holds .html that bin/prepare.js will ship verbatim:\n" +
        stray.map((n) => `  ${n} — add "/${n}" to FICTION_HTML_PATHS, or name it in NOT_ARCHIVES with a reason`).join("\n"),
    );
  });

  test("and the predicate the site gate asks agrees with the list", () => {
    /* The list is data; `isFictionSurface` is what `functions/_middleware.js`
     * and the router actually call. A page on the list that the predicate does
     * not recognise is a redirect that never fires. */
    for (const p of FICTION_HTML_PATHS) {
      assert.equal(isFictionSurface(p), true, `${p} is listed but the predicate does not answer for it`);
      assert.equal(isFictionSurface(p.replace(/\.html$/i, "")), true, `${p} without its extension is not recognised`);
    }
  });
});

describe("the built tree carries none of them", () => {
  const built = existsSync(join(DIST, "index.html"));

  test("every listed page is a stub in dist/, with no cast left in it", (t) => {
    if (!built) {
      t.skip("NOT_MEASURED — dist/ is not built here; run `node bin/prepare.js` first (npm test does)");
      return;
    }
    /* The list AND every other public/*.html that is not the landing or the
     * 404 — bin/prepare.js's derived design archives are graded here too, by
     * what is in dist/, not by which mechanism stubbed them. */
    const derived = readdirSync(PUBLIC)
      .filter((n) => n.toLowerCase().endsWith(".html") && !NOT_ARCHIVES.has(n))
      .map((n) => `/${n}`);
    const leaked = [];
    for (const urlPath of new Set([...FICTION_HTML_PATHS, ...derived])) {
      const dest = join(DIST, urlPath.replace(/^\//, ""));
      if (!existsSync(dest)) continue; // not every listed path has a file on disk
      const body = readFileSync(dest, "utf8");
      if (CAST.test(body)) leaked.push(`${urlPath} — still carries the demo cast (${body.length} bytes)`);
    }
    assert.deepEqual(leaked, [], `dist/ would deploy a fabricated company:\n  ${leaked.join("\n  ")}`);
  });

  test("CONTROL — the live landing is NOT stubbed, so this guard is not 'stub everything'", (t) => {
    if (!built) {
      t.skip("NOT_MEASURED — dist/ is not built here");
      return;
    }
    /* Without this row, adding "/clearline-landing-v4.html" to the list — which
     * would replace the product's own front door with a bounce to /os — passes
     * every assertion above. */
    const index = readFileSync(join(DIST, "index.html"), "utf8");
    assert.ok(index.length > 2000, `dist/index.html is ${index.length} bytes — the landing looks stubbed`);
    assert.equal(isFictionSurface("/"), false, "the site root must never be a fiction surface");
  });
});
