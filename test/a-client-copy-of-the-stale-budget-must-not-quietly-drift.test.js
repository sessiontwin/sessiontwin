/**
 * THE 30-MINUTE STALE BUDGET HAS ONE AUTHORITY, EVEN BEFORE IT HAS TWO HOMES.
 *
 * `base44/shared/os-brief.js` exports `MANAGEMENT_STALE_AFTER_MS = 30 * 60 * 1000`.
 * `test/is-the-management-layer-alive.test.js` pins it — but pins it ONLY
 * against `base44/shared/os-brief.js`, by importing that one file. The founder's
 * own morning brief reads that number to decide whether `managementLine()` says
 * "1 open objective under management" (tone: ok) or "dead Super Agent, not a
 * patient one... pg_cron" (tone: warn). Same rows, opposite sentence, decided
 * entirely by which copy of this one number a given import graph resolved.
 *
 * `client-lib-hand` is porting `base44/shared/` into `src/lib/` and refused to
 * port `os-brief.js`'s `MANAGEMENT_STALE_AFTER_MS` for exactly this reason: a
 * copy in `src/lib/` would be invisible to `is-the-management-layer-alive.test.js`,
 * which only ever reads `base44/shared/os-brief.js`. A drifted client copy would
 * silently change what the founder reads on their own screen, and nothing green
 * would say so.
 *
 * ── WHAT THIS FILE DOES ──────────────────────────────────────────────────────
 *
 * Same technique as `morning/test/plan-limits-drift.test.js`: it reads the
 * ACTUAL SOURCE TEXT of `base44/shared/os-brief.js` off disk at test time,
 * regex-extracts the constant (safely evaluating only a digit/operator
 * arithmetic expression — never arbitrary code), and:
 *
 *   1. asserts base44's own value still matches what
 *      `is-the-management-layer-alive.test.js` assumes (30 minutes) — an
 *      independent re-measurement, by a different code path (parse, not
 *      import), of the same fact that test already pins;
 *   2. scans every flat file in `src/lib/` for a hand copy of the same export
 *      name and, if one exists, asserts its value matches base44's CURRENT
 *      value — automatically, the day such a copy appears, with no rewrite of
 *      this file required. Today the scan finds nothing, which is correct: the
 *      extraction has not happened, on purpose.
 *
 * FAILS rather than skips if `base44/shared/os-brief.js` is gone entirely —
 * `test/done-when-drift.test.js`'s own rule: a drift check that quietly excuses
 * itself is a failed measurement printing as a clean one. (If that happens
 * because the extraction finally completed and base44 was deleted, this guard's
 * job is done — retire it on purpose, don't let it rot red.)
 *
 * ── RULE 11: GUARD THE GUARD ─────────────────────────────────────────────────
 *
 * Two synthetic-source tests below never touch a real file. One proves the
 * arithmetic-expression parser actually notices a changed number. The other
 * proves the scan-then-compare PIPELINE (not just the parser in isolation)
 * fires end-to-end on a planted drift, by calling the exact same
 * `driftReportsForManagementStale` function the real check uses, against a
 * throwaway temp directory instead of `src/lib/`.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REAL_BASE44_PATH = join(ROOT, "base44/shared/os-brief.js");
const SRC_LIB_DIR = join(ROOT, "src/lib");

/**
 * Escape hatch for the proof step only: point this guard at a scratch copy of
 * the relevant line and watch it fail red without ever touching the real
 * base44 file. Unset in every normal run, including CI and `npm test` — the
 * default is always the real path above.
 */
const BASE44_PATH = process.env.SESSIONTWIN_TEST_OS_BRIEF_SOURCE_PATH || REAL_BASE44_PATH;

const EXPECTED_MS = 30 * 60 * 1000;

/**
 * Extracts `MANAGEMENT_STALE_AFTER_MS`'s numeric value from raw source text.
 * The right-hand side is restricted to a digit/whitespace/operator charset
 * before evaluation, so this never executes anything but arithmetic — even
 * though the source is trusted repo code, not user input.
 */
function extractManagementStaleMs(source) {
  const m = /export const MANAGEMENT_STALE_AFTER_MS\s*=\s*([^;]+);/.exec(source);
  if (!m) return null;
  const expr = m[1].trim();
  if (!/^[0-9\s+*/().-]+$/.test(expr)) return null;
  try {
    // eslint-disable-next-line no-new-func -- restricted-charset arithmetic only, see above
    const value = new Function(`"use strict"; return (${expr});`)();
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function jsFilesIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".js"));
}

/** Any flat file in `dir` that declares this exact export, by name only. */
function scanForExport(dir, exportPattern) {
  const hits = [];
  for (const file of jsFilesIn(dir)) {
    const source = readFileSync(join(dir, file), "utf8");
    if (exportPattern.test(source)) hits.push({ file, source });
  }
  return hits;
}

/**
 * The whole check, as one function, so the real test and the "guard the
 * guard" test below call the identical code path — not two hand-written
 * copies of "scan, then compare" that could quietly diverge from each other.
 */
function driftReportsForManagementStale(dir, baseValue) {
  const drifts = [];
  for (const hit of scanForExport(dir, /export const MANAGEMENT_STALE_AFTER_MS\b/)) {
    const clientValue = extractManagementStaleMs(hit.source);
    if (clientValue === null) {
      drifts.push(
        `${hit.file} declares MANAGEMENT_STALE_AFTER_MS but this guard's parser could not `
        + "read its value out of the source text — update the parser in this file before "
        + "trusting it.",
      );
      continue;
    }
    if (clientValue !== baseValue) {
      drifts.push(
        `${hit.file}'s MANAGEMENT_STALE_AFTER_MS is ${clientValue}ms; `
        + `base44/shared/os-brief.js's is ${baseValue}ms. The founder's morning brief would `
        + 'call the Super Agent "stale" or "patient" for the exact same objectives depending '
        + `only on which copy got imported. Re-read base44/shared/os-brief.js and update ${hit.file} to match.`,
      );
    }
  }
  return drifts;
}

describe("MANAGEMENT_STALE_AFTER_MS has one authority until src/lib has its own copy", () => {
  it("base44/shared/os-brief.js is on disk — this guard fails rather than skips if it is gone", () => {
    assert.ok(
      existsSync(BASE44_PATH),
      `${BASE44_PATH} not found. If this is because the extraction finally happened and `
      + "base44 was deleted, this guard's job is done — retire it deliberately, do not leave "
      + "it failing forever against a file nobody expects to find.",
    );
  });

  it("base44's MANAGEMENT_STALE_AFTER_MS is still the 30-minute budget is-the-management-layer-alive.test.js pins", () => {
    const source = readFileSync(BASE44_PATH, "utf8");
    const value = extractManagementStaleMs(source);
    assert.ok(
      value !== null,
      `could not find "export const MANAGEMENT_STALE_AFTER_MS = ..." in ${BASE44_PATH} `
      + "— the export changed shape and this parser needs updating first.",
    );
    assert.equal(
      value,
      EXPECTED_MS,
      `base44/shared/os-brief.js's MANAGEMENT_STALE_AFTER_MS is now ${value}ms, not the `
      + `${EXPECTED_MS}ms this guard and test/is-the-management-layer-alive.test.js both `
      + "expect. If this was a deliberate change, update both files together.",
    );
  });

  it("guards the guard: a changed base44 value is caught by the same parser", () => {
    // Never touches the real file — a synthetic source string standing in for
    // a future os-brief.js that widened or shrank the budget.
    const drifted = "export const MANAGEMENT_STALE_AFTER_MS = 45 * 60 * 1000;";
    const value = extractManagementStaleMs(drifted);
    assert.equal(value, 45 * 60 * 1000);
    assert.notEqual(
      value,
      EXPECTED_MS,
      "the parser did not notice a changed budget — this guard would be decorative",
    );
  });

  it("no src/lib copy of MANAGEMENT_STALE_AFTER_MS has silently drifted from base44 — compared automatically once one exists", () => {
    const baseValue = extractManagementStaleMs(readFileSync(BASE44_PATH, "utf8"));
    assert.deepEqual(
      driftReportsForManagementStale(SRC_LIB_DIR, baseValue),
      [],
      "src/lib holds no hand copy today, which is the refused-extraction state this file "
      + "exists to keep visible. If this list is non-empty, a copy has appeared and drifted.",
    );
  });

  it("guards the guard: the scan-then-compare pipeline fires end-to-end on a planted client-side drift", () => {
    const scratch = mkdtempSync(join(tmpdir(), "management-stale-drift-"));
    try {
      writeFileSync(join(scratch, "fixture.js"), "export const MANAGEMENT_STALE_AFTER_MS = 45 * 60 * 1000;\n");
      const drifts = driftReportsForManagementStale(scratch, EXPECTED_MS);
      assert.equal(drifts.length, 1, JSON.stringify(drifts));
      assert.match(drifts[0], /fixture\.js/);
      assert.match(drifts[0], /2700000/);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
