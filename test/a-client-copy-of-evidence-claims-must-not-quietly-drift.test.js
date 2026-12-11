/**
 * WHAT THE EVIDENCE BUNDLE MAY CLAIM HAS ONE AUTHORITY, EVEN BEFORE IT HAS TWO HOMES.
 *
 * `base44/shared/evidence-export.js` exports `EVIDENCE_FORMAT` (the wire tag,
 * `"sessiontwin.evidence.v1"`) and `EVIDENCE_CLAIMS` (the frozen, honest scope —
 * `isolation_live: false`, `tamper_proof: false`, `enterprise_security: false`,
 * `revoke: "eventual"`, plus the `proves` / `does_not_prove` sentences).
 * `test/trust-claims-inventory.test.js` and `test/os-evidence-download.test.js`
 * pin these — but ONLY against `base44/shared/evidence-export.js`, by importing
 * that one file. `src/components/os/EvidenceDownload.jsx`'s own
 * `bundle.format !== EVIDENCE_FORMAT` overclaim check, and every
 * `refuseOverclaimingBundle` call, would validate against whichever copy of
 * `EVIDENCE_FORMAT` / `EVIDENCE_CLAIMS` a given import graph resolved — so a
 * drifted client copy would not just be untested, it would make the product's
 * OWN overclaim guard compare a value to itself and always agree.
 *
 * `client-lib-hand` is porting `base44/shared/` into `src/lib/` and refused to
 * port these two exports for exactly this reason: they are the closed
 * vocabulary this product is legally/product-honesty bound not to overclaim
 * (`no-fabricated-metrics.test.js`'s neighbourhood), and a second copy nothing
 * checks is a second place that vocabulary can quietly loosen.
 *
 * ── WHAT THIS FILE DOES ──────────────────────────────────────────────────────
 *
 * Same technique as `morning/test/plan-limits-drift.test.js`: reads the ACTUAL
 * SOURCE TEXT of `base44/shared/evidence-export.js` off disk at test time,
 * extracts `EVIDENCE_FORMAT` by regex and `EVIDENCE_CLAIMS` by locating
 * `Object.freeze(` after its declaration and taking the PAREN-BALANCED text up
 * to the matching close — then evaluates that object-literal text (never
 * arbitrary surrounding code) to get a real, comparable JS value. Then:
 *
 *   1. asserts base44's own values still match what the two existing tests
 *      assume — an independent re-measurement, by a different code path
 *      (parse, not import);
 *   2. scans every flat file in `src/lib/` for a hand copy of either export
 *      and, if one exists, asserts it matches base44's CURRENT value —
 *      automatically, with no rewrite of this file required the day a copy
 *      appears. Today the scan finds nothing: the extraction has not
 *      happened, on purpose.
 *
 * FAILS rather than skips if `base44/shared/evidence-export.js` is gone
 * entirely (`test/done-when-drift.test.js`'s own rule).
 *
 * ── RULE 11: GUARD THE GUARD ─────────────────────────────────────────────────
 *
 * Four synthetic-source tests below never touch a real file: two prove the
 * parsers notice a changed format string / a changed claim, two prove the
 * scan-then-compare PIPELINE fires end-to-end on a planted drift in a
 * throwaway temp directory, by calling the exact same `driftReportsFor*`
 * functions the real checks use.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REAL_BASE44_PATH = join(ROOT, "base44/shared/evidence-export.js");
const SRC_LIB_DIR = join(ROOT, "src/lib");

/**
 * Escape hatch for the proof step only: point this guard at a scratch copy and
 * watch it fail red without ever touching the real base44 file. Unset in every
 * normal run, including CI and `npm test` — the default is always the real
 * path above.
 */
const BASE44_PATH = process.env.SESSIONTWIN_TEST_EVIDENCE_EXPORT_SOURCE_PATH || REAL_BASE44_PATH;

const EXPECTED_FORMAT = "sessiontwin.evidence.v1";
const EXPECTED_CLAIMS = {
  format: EXPECTED_FORMAT,
  proves: [
    "ECDSA signatures on exported steps under named public keys",
    "Merkle tree root of the exported leaves",
    "inclusion of a nominated seq in that root",
    "consistency against previously witnessed checkpoints, if any",
  ],
  does_not_prove: [
    "the reporting machine was honest (binding, not remote attestation)",
    "cross-UID participant isolation LIVE",
    "tamper-proof storage",
    "instant membership revoke (Base44 LWW — eventual denorm heal)",
    "enterprise security / SSO / SOC2",
  ],
  isolation_live: false,
  tamper_proof: false,
  enterprise_security: false,
  revoke: "eventual",
  soft_cas: "soft",
  d4_6: "BLOCKED-ON-PLATFORM",
};

function extractEvidenceFormat(source) {
  const m = /export const EVIDENCE_FORMAT\s*=\s*"([^"]*)"/.exec(source);
  return m ? m[1] : null;
}

/** Index just past the "(" matching `source[openIndex]`, or -1. Naive counter — good enough for source text with no unbalanced parens hidden in strings, which this module's object literal does not have. */
function indexOfBalancedClose(source, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < source.length; i++) {
    if (source[i] === "(") depth++;
    else if (source[i] === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * `EVIDENCE_CLAIMS`'s `format:` field references the `EVIDENCE_FORMAT` const
 * declared above it in the same file, so it is extracted from the SAME source
 * text and passed in as a parameter rather than left as a free identifier that
 * would throw when the evaluated object literal is constructed.
 */
function extractEvidenceClaims(source) {
  const nameIdx = source.indexOf("export const EVIDENCE_CLAIMS");
  if (nameIdx === -1) return null;
  const freezeIdx = source.indexOf("Object.freeze(", nameIdx);
  if (freezeIdx === -1) return null;
  const openParen = freezeIdx + "Object.freeze".length;
  const closeParen = indexOfBalancedClose(source, openParen);
  if (closeParen === -1) return null;
  const inner = source.slice(openParen + 1, closeParen);
  const format = extractEvidenceFormat(source);
  try {
    // eslint-disable-next-line no-new-func -- evaluates only the captured object-literal text
    return new Function("EVIDENCE_FORMAT", `"use strict"; return (${inner});`)(format);
  } catch {
    return null;
  }
}

function jsFilesIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".js"));
}

function scanForExport(dir, exportPattern) {
  const hits = [];
  for (const file of jsFilesIn(dir)) {
    const source = readFileSync(join(dir, file), "utf8");
    if (exportPattern.test(source)) hits.push({ file, source });
  }
  return hits;
}

function driftReportsForEvidenceFormat(dir, baseFormat) {
  const drifts = [];
  for (const hit of scanForExport(dir, /export const EVIDENCE_FORMAT\b/)) {
    const clientValue = extractEvidenceFormat(hit.source);
    if (clientValue === null) {
      drifts.push(`${hit.file} declares EVIDENCE_FORMAT but this guard's parser could not read its value.`);
      continue;
    }
    if (clientValue !== baseFormat) {
      drifts.push(
        `${hit.file}'s EVIDENCE_FORMAT is ${JSON.stringify(clientValue)}; `
        + `base44/shared/evidence-export.js's is ${JSON.stringify(baseFormat)}. `
        + "EvidenceDownload.jsx's own overclaim check would compare a bundle to whichever "
        + `copy got imported. Re-read base44/shared/evidence-export.js and update ${hit.file} to match.`,
      );
    }
  }
  return drifts;
}

function driftReportsForEvidenceClaims(dir, baseClaims) {
  const drifts = [];
  for (const hit of scanForExport(dir, /export const EVIDENCE_CLAIMS\b/)) {
    const clientValue = extractEvidenceClaims(hit.source);
    if (clientValue === null) {
      drifts.push(`${hit.file} declares EVIDENCE_CLAIMS but this guard's parser could not read it.`);
      continue;
    }
    try {
      assert.deepEqual(clientValue, baseClaims);
    } catch (err) {
      drifts.push(
        `${hit.file}'s EVIDENCE_CLAIMS has drifted from base44/shared/evidence-export.js's. `
        + "A bundle that overclaims on the drifted copy would validate cleanly against itself. "
        + `Re-read base44/shared/evidence-export.js and update ${hit.file} to match.\n`
        + `${String(err.message).split("\n").slice(0, 20).join("\n")}`,
      );
    }
  }
  return drifts;
}

describe("EVIDENCE_FORMAT / EVIDENCE_CLAIMS have one authority until src/lib has its own copy", () => {
  it("base44/shared/evidence-export.js is on disk — this guard fails rather than skips if it is gone", () => {
    assert.ok(
      existsSync(BASE44_PATH),
      `${BASE44_PATH} not found. If this is because the extraction finally happened and `
      + "base44 was deleted, this guard's job is done — retire it deliberately.",
    );
  });

  it("base44's EVIDENCE_FORMAT is still sessiontwin.evidence.v1", () => {
    const value = extractEvidenceFormat(readFileSync(BASE44_PATH, "utf8"));
    assert.ok(value !== null, `could not find "export const EVIDENCE_FORMAT = ..." in ${BASE44_PATH} — parser needs updating.`);
    assert.equal(
      value,
      EXPECTED_FORMAT,
      `base44/shared/evidence-export.js's EVIDENCE_FORMAT is now ${JSON.stringify(value)}, not `
      + `${JSON.stringify(EXPECTED_FORMAT)}. If deliberate, update this pin and the tests that assume it together.`,
    );
  });

  it("base44's EVIDENCE_CLAIMS still refuses every overclaim trust-claims-inventory.test.js and os-evidence-download.test.js pin", () => {
    const value = extractEvidenceClaims(readFileSync(BASE44_PATH, "utf8"));
    assert.ok(value !== null, `could not find/parse "export const EVIDENCE_CLAIMS = Object.freeze({...})" in ${BASE44_PATH} — parser needs updating.`);
    assert.deepEqual(
      value,
      EXPECTED_CLAIMS,
      "base44/shared/evidence-export.js's EVIDENCE_CLAIMS has changed shape or value. If "
      + "deliberate, update this pin and the tests that assume it together.",
    );
  });

  it("guards the guard: a changed base44 format string is caught by the same parser", () => {
    const drifted = 'export const EVIDENCE_FORMAT = "sessiontwin.evidence.v2";';
    const value = extractEvidenceFormat(drifted);
    assert.equal(value, "sessiontwin.evidence.v2");
    assert.notEqual(value, EXPECTED_FORMAT, "the parser did not notice a changed format tag — this guard would be decorative");
  });

  it("guards the guard: a changed base44 claim is caught by the same parser", () => {
    const drifted = `
export const EVIDENCE_FORMAT = "sessiontwin.evidence.v1";
export const EVIDENCE_CLAIMS = Object.freeze({
  format: EVIDENCE_FORMAT,
  proves: Object.freeze(["x"]),
  does_not_prove: Object.freeze(["y"]),
  isolation_live: true,
  tamper_proof: false,
  enterprise_security: false,
  revoke: "eventual",
  soft_cas: "soft",
  d4_6: "BLOCKED-ON-PLATFORM",
});`;
    const value = extractEvidenceClaims(drifted);
    assert.ok(value, "parser failed to read a syntactically valid synthetic EVIDENCE_CLAIMS");
    assert.equal(value.isolation_live, true);
    assert.notDeepEqual(value, EXPECTED_CLAIMS, "the parser did not notice a flipped claim — this guard would be decorative");
  });

  it("no src/lib copy of EVIDENCE_FORMAT / EVIDENCE_CLAIMS has silently drifted from base44 — compared automatically once one exists", () => {
    const source = readFileSync(BASE44_PATH, "utf8");
    const baseFormat = extractEvidenceFormat(source);
    const baseClaims = extractEvidenceClaims(source);
    assert.deepEqual(driftReportsForEvidenceFormat(SRC_LIB_DIR, baseFormat), []);
    assert.deepEqual(driftReportsForEvidenceClaims(SRC_LIB_DIR, baseClaims), []);
  });

  it("guards the guard: the format-drift pipeline fires end-to-end on a planted client-side drift", () => {
    const scratch = mkdtempSync(join(tmpdir(), "evidence-format-drift-"));
    try {
      writeFileSync(join(scratch, "fixture.js"), 'export const EVIDENCE_FORMAT = "sessiontwin.evidence.v2";\n');
      const drifts = driftReportsForEvidenceFormat(scratch, EXPECTED_FORMAT);
      assert.equal(drifts.length, 1, JSON.stringify(drifts));
      assert.match(drifts[0], /fixture\.js/);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("guards the guard: the claims-drift pipeline fires end-to-end on a planted client-side drift", () => {
    const scratch = mkdtempSync(join(tmpdir(), "evidence-claims-drift-"));
    try {
      writeFileSync(
        join(scratch, "fixture.js"),
        `export const EVIDENCE_FORMAT = "sessiontwin.evidence.v1";\n`
        + `export const EVIDENCE_CLAIMS = Object.freeze({\n`
        + `  format: EVIDENCE_FORMAT,\n`
        + `  proves: Object.freeze(${JSON.stringify(EXPECTED_CLAIMS.proves)}),\n`
        + `  does_not_prove: Object.freeze(${JSON.stringify(EXPECTED_CLAIMS.does_not_prove)}),\n`
        + `  isolation_live: true,\n` // the planted drift — every other field matches
        + `  tamper_proof: ${EXPECTED_CLAIMS.tamper_proof},\n`
        + `  enterprise_security: ${EXPECTED_CLAIMS.enterprise_security},\n`
        + `  revoke: ${JSON.stringify(EXPECTED_CLAIMS.revoke)},\n`
        + `  soft_cas: ${JSON.stringify(EXPECTED_CLAIMS.soft_cas)},\n`
        + `  d4_6: ${JSON.stringify(EXPECTED_CLAIMS.d4_6)},\n`
        + `});\n`,
      );
      const drifts = driftReportsForEvidenceClaims(scratch, EXPECTED_CLAIMS);
      assert.equal(drifts.length, 1, JSON.stringify(drifts));
      assert.match(drifts[0], /fixture\.js/);
      assert.match(drifts[0], /isolation_live/);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
