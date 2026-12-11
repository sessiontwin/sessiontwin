/**
 * A map of a wide repo is still a map (F261).
 *
 * The plane refuses a company map over COMPANY_MAP_MAX_BYTES (256 KiB of UTF-8)
 * as `map_too_large`, and any string over 200 chars inside an area as
 * `map_carries_contents` (sessiontwin/supabase/functions/_shared/repo-scan.ts).
 * `buildCompanyMap` emitted every area, unbounded: a repo with one folder per
 * customer (~2000 top-level dirs) produced a 265,087-byte map, every Rescan
 * failed the same way, and that company could never be mapped. One directory
 * named over 200 chars was refused as "carries contents" when it carried a
 * path. The Mac knows both bounds; the tail folds into one honest row.
 *
 * This test asks the plane's OWN checker, read off disk beside morning — not a
 * copy of its rule.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCompanyMap, COMPANY_MAP_MAX_BYTES, MAX_STRING_IN_AREA } from "../lib/scan-map.js";

import { importSibling, siblingSkip } from "./helpers/sibling.mjs";

/** The plane's checker, beside morning — a HARNESS failure when it is not. */
const REPO_SCAN = ["supabase", "functions", "_shared", "repo-scan.ts"];
const plane = () => importSibling(...REPO_SCAN);
const needsPlane = { skip: siblingSkip(...REPO_SCAN) };

const wide = (n) => Array.from({ length: n }, (_, i) => `customer-${i}/index.js`);

test("the Mac's bounds are the plane's bounds", needsPlane, async () => {
  const rs = await plane();
  assert.equal(COMPANY_MAP_MAX_BYTES, rs.COMPANY_MAP_MAX_BYTES);
  // MAX_STRING_IN_AREA is not exported by the plane; prove it by behaviour.
  const at = buildCompanyMap({ repo: "o/r", paths: [`${"a".repeat(MAX_STRING_IN_AREA)}/x.js`], scannedAtIso: "t" });
  assert.deepEqual(rs.checkCompanyMap(at), { ok: true }, "a path of exactly the bound must be admitted");
});

test("a repo with 2000 top-level directories produces a map the plane admits", needsPlane, async () => {
  const rs = await plane();
  const commitsFiles = [["customer-1999/index.js", "customer-0/index.js"], ["customer-1998/index.js"]];
  const map = buildCompanyMap({ repo: "o/r", paths: wide(2000), commitsFiles, scannedAtIso: new Date().toISOString() });
  const verdict = rs.checkCompanyMap(map);
  assert.deepEqual(verdict, { ok: true }, `the plane refused the map: ${JSON.stringify(verdict).slice(0, 200)}`);
  // Nothing is lost silently: the fold is one row, and the counts still add up.
  assert.equal(map.totals.files, 2000);
  assert.equal(map.totals.areas, 2000, "totals still names every area the repo has");
  const other = map.areas.find((a) => a.path === "(other areas)");
  assert.ok(other, "the folded tail has a row");
  assert.equal(map.areas.reduce((s, a) => s + a.files, 0), 2000, "every file is still counted once");
  assert.equal(map.totals.areas_folded, 2000 - (map.areas.length - 1));
  assert.equal(other.language, null, "a fold of many areas has no single language — never a guess");
});

test("a directory named over 200 characters is folded, not refused as carrying contents", needsPlane, async () => {
  const rs = await plane();
  const map = buildCompanyMap({
    repo: "o/r", paths: [`${"a".repeat(210)}/x.js`, "src/app/main.js"], commitsFiles: null, scannedAtIso: "t",
  });
  assert.deepEqual(rs.checkCompanyMap(map), { ok: true });
  assert.ok(map.areas.every((a) => a.path.length <= MAX_STRING_IN_AREA));
  assert.equal(map.areas.reduce((s, a) => s + a.files, 0), 2);
  assert.equal(map.areas.find((a) => a.path === "(other areas)").commits_window, null, "unmeasured stays null");
});

test("CONTROL: a normal repo is mapped exactly as before, with nothing folded", () => {
  const map = buildCompanyMap({ repo: "o/r", paths: wide(40), commitsFiles: [], scannedAtIso: "t" });
  assert.equal(map.areas.length, 40);
  assert.ok(!map.areas.some((a) => a.path === "(other areas)"));
  assert.equal(map.totals.areas_folded, 0);
});
