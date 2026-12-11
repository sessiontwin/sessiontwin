/**
 * THE EVIDENCE KIND IS NAMED ONCE (debt D1, 2026-09-29).
 *
 * `_shared/step-kind.ts` exports EVIDENCE_KIND — "the one class a caller must
 * never be able to self-assign". Until 2026-09-29 nothing in the product read
 * it: the five sites that decide on it compared against a bare "verify" of
 * their own — two in report/index.ts (the scan-claim downgrade and the
 * forged-VerificationVerdict downgrade) and three in verdict-write.ts (the
 * verifier/work split in verifierDistinctFromWork, and the verify-step filter
 * that mints a Verdict). The constant's only reader was a test, so a rename of
 * the evidence class in step-kind.ts would have left all five deciding on the
 * old word, with every suite green.
 *
 * This suite reads the code (comments stripped) and fails if any of the two
 * files compares a kind against the literal again, or stops importing the
 * constant.
 *
 * 2026-10-21 (audit v2 F4): a third site in report/index.ts — a verifier token
 * minted without `mission:claim_lease` may write verify steps and nothing else,
 * and that refusal decides on the evidence kind like the other two.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const sk = await import(pathToFileURL(join(ROOT, "functions/_shared/step-kind.ts")).href);

/** Source with comments blanked by the one shared blanker (debt T8). */
function code(rel) {
  return blankComments(read(rel));
}

const SITES = [
  { rel: "functions/report/index.ts", uses: 3 },
  { rel: "functions/_shared/verdict-write.ts", uses: 3 },
];

describe("EVIDENCE_KIND is the product's word for evidence, not a test's", () => {
  it("the evidence kind is a member of the closed step vocabulary", () => {
    assert.ok(sk.STEP_KINDS.includes(sk.EVIDENCE_KIND));
  });

  for (const { rel, uses } of SITES) {
    it(`${rel} compares no kind against a bare "verify"`, () => {
      const src = code(rel);
      assert.doesNotMatch(src, /[!=]==\s*"verify"/);
      assert.doesNotMatch(src, /"verify"\s*[!=]==/);
    });

    it(`${rel} imports EVIDENCE_KIND and decides on it at all ${uses} sites`, () => {
      const src = code(rel);
      assert.match(src, /import\s*\{[^}]*\bEVIDENCE_KIND\b[^}]*\}\s*from\s*"[^"]*step-kind\.ts"/);
      const decisions = src.match(/[!=]==\s*EVIDENCE_KIND\b/g) || [];
      assert.equal(decisions.length, uses, `${rel}: ${decisions.length} decision sites read EVIDENCE_KIND`);
    });
  }
});
