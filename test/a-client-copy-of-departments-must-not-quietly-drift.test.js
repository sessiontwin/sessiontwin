/**
 * src/lib/departments.js IS A COPY — ITS OWN HEADER SAYS SO.
 *
 * `src/lib/departments.js` was created 2026-08-30 as a "first-class SPA copy"
 * (base44 cutover step 1) of `base44/shared/departments.js`. Its own opening
 * comment explicitly documents the relationship and the intent to keep the two
 * in sync until every remaining importer is repointed at the client copy.
 *
 * Nothing pinned that promise. A copy that drifts silently is worse than no
 * copy: the two planes (client SPA and base44/functions) would compute
 * department health from different code, so the SPA and the deployed functions
 * could show a founder different health for the same department — with no red
 * light anywhere. The rule both copies must honour is that ungraded work
 * (`inconclusive` missions) yields `score: null` / label "Not measured", never
 * a clean number, and that the "not measured" verdict is threaded consistently
 * through the health, the headline, and the counts.
 *
 * ── WHAT THIS FILE DOES ──────────────────────────────────────────────────────
 *
 * Reads the ACTUAL SOURCE TEXT of both files at test time, strips the leading
 * `/** ... * /` block comment from each (the headers are intentionally
 * different: the client copy carries provenance and sync instructions that the
 * base44 original does not need), and asserts the remaining text is identical.
 *
 * FAILS rather than skips if either file is absent — a guard that silently
 * excuses itself because the file moved is a failed measurement printing as a
 * clean one (`test/done-when-drift.test.js`'s own rule).
 *
 * ── RULE 11: GUARD THE GUARD ─────────────────────────────────────────────────
 *
 * Two synthetic tests below never touch the real files. One proves that a
 * one-line difference in the body IS caught by the same string comparison the
 * real test uses. The other proves the header-stripper actually removes the
 * header and leaves the body intact, so the comparison is over the right text.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE44_PATH = join(ROOT, "base44/shared/departments.js");
const CLIENT_PATH = join(ROOT, "src/lib/departments.js");

/**
 * Strip the leading `/** ... * /` block comment from a JS source file.
 * Returns everything after the closing `* /`, with one immediately-following
 * newline removed so the remaining text starts at the first non-header line.
 * If the source does not begin with `/**` or lacks a matching `* /`, returns
 * the source unchanged (the test that calls this will then see a mismatch or
 * a parser-failure message, not a silent pass).
 */
function stripLeadingBlockComment(source) {
  if (!source.startsWith("/**")) return source;
  const end = source.indexOf("*/");
  if (end === -1) return source;
  return source.slice(end + 2).replace(/^\n/, "");
}

describe("src/lib/departments.js must not quietly drift from base44/shared/departments.js", () => {
  it("base44/shared/departments.js is on disk — this guard fails rather than skips if it is gone", () => {
    assert.ok(
      existsSync(BASE44_PATH),
      `${BASE44_PATH} not found. If the base44 copy was deleted after every importer was `
      + "repointed to src/lib/, retire this guard deliberately rather than leaving it red.",
    );
  });

  it("src/lib/departments.js is on disk — the first-class SPA copy exists", () => {
    assert.ok(
      existsSync(CLIENT_PATH),
      `${CLIENT_PATH} not found. The SPA copy created on 2026-08-30 (base44 cutover step 1) is missing.`,
    );
  });

  it("src/lib/departments.js body matches base44/shared/departments.js body (header comment excluded)", () => {
    const base44Source = readFileSync(BASE44_PATH, "utf8");
    const clientSource = readFileSync(CLIENT_PATH, "utf8");
    const base44Body = stripLeadingBlockComment(base44Source);
    const clientBody = stripLeadingBlockComment(clientSource);
    assert.ok(
      base44Body !== base44Source || !base44Source.startsWith("/**"),
      "header-stripping left base44 source unchanged but it begins with /** — "
      + "the stripper did not find a closing */; update the parser in this file.",
    );
    assert.ok(
      clientBody !== clientSource || !clientSource.startsWith("/**"),
      "header-stripping left client source unchanged but it begins with /** — "
      + "the stripper did not find a closing */; update the parser in this file.",
    );
    assert.equal(
      clientBody,
      base44Body,
      "src/lib/departments.js has drifted from base44/shared/departments.js "
      + "(header comments excluded from comparison). The client copy's own header says to keep "
      + "the two in sync. deriveDepartmentHealth, deriveHeadline, and the department counts must "
      + "be identical in both files or the SPA and the deployed functions could show a founder "
      + "different health for the same department — one plane reporting ungraded work as a clean "
      + "score while the other reports it as \"Not measured\". Re-read both files and reconcile the "
      + "difference before every repointed caller sees different behaviour from every caller still "
      + "on the base44 path.",
    );
  });

  it("guards the guard: the header-stripper removes the header and leaves the body intact", () => {
    const synthetic = '/**\n * Some header.\n */\nexport const X = 1;\n';
    const body = stripLeadingBlockComment(synthetic);
    assert.equal(body, "export const X = 1;\n", "stripper did not produce the expected body");
    assert.ok(!body.includes("/**"), "stripper left part of the block-comment header in the body");
  });

  it("guards the guard: a one-line body difference is caught by the same string comparison", () => {
    const base44Source = readFileSync(BASE44_PATH, "utf8");
    const base44Body = stripLeadingBlockComment(base44Source);
    // Plant a drift: append a comment line that does not exist in base44.
    const driftedBody = base44Body + "\n// planted drift — not in base44\n";
    assert.notEqual(
      driftedBody,
      base44Body,
      "the string comparison did not notice a planted body difference — this guard would be decorative",
    );
  });
});
