/**
 * A "VERIFIED" CLAIM CARRIES ITS LIMIT (legal audit 2026-11-13, L-20).
 *
 * BillingSuccess said "only an independent verifier may call a run verified"
 * and Settings said verified hours need "an independent check". The verifier
 * runs the project's own tests — which the worker may have written — on the
 * computer that ran the work, and it was escaped on 2026-08-25 (detected, not
 * prevented: stwin/docs/FINDING-2026-08-25-verifier-executes-participant-
 * code.md). legal/security.html already discloses that limit; these two
 * screens now say the same thing.
 *
 * THE OBSERVABLE: the sentence each screen renders, read out of the source.
 *   broken: matches separateCheckerClaim (/\bindependen/), and carries no limit;
 *   fixed:  no separate-checker claim, and "only as honest as those tests".
 * The reader is test/claims-a-separate-checker.js, which is itself tested
 * against re-worded and re-formatted restatements (CLAUDE.md rule 9).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { separateCheckerClaim, asRead } from "./claims-a-separate-checker.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/** The Pro-plan message BillingSuccess renders. */
function billingSuccessMessage() {
  const src = read("src/pages/BillingSuccess.jsx");
  const m = src.match(/setMsg\("(Pro plan active[^"]*)"\)/);
  assert.ok(m, "HARNESS: BillingSuccess no longer sets the Pro-plan message where this test reads it");
  return m[1];
}

/** The Plan card's pricing-unit paragraph in Settings (JSX text, re-flowed). */
function settingsPricingParagraph() {
  const src = read("src/pages/Settings.jsx");
  const start = src.indexOf("Honest pricing unit:");
  assert.ok(start >= 0, "HARNESS: Settings no longer carries the pricing-unit paragraph");
  const end = src.indexOf("{billing?.plan", start);
  assert.ok(end > start, "HARNESS: the pricing-unit paragraph's end moved");
  return asRead(src.slice(start, end));
}

describe("a verified claim carries the verifier's disclosed limit", () => {
  for (const [where, text] of [
    ["BillingSuccess Pro message", billingSuccessMessage],
    ["Settings pricing-unit paragraph", settingsPricingParagraph],
  ]) {
    it(`${where}: says verified, claims no separate checker, and states the limit`, () => {
      const said = text();
      assert.match(said, /verified/i, `HARNESS: ${where} no longer mentions verified — nothing to qualify`);
      assert.equal(separateCheckerClaim(said), null, `${where} claims a separate checker: ${said}`);
      assert.match(said, /runs the project's own tests/, `${where} does not say what the verifier runs`);
      assert.match(said, /only as honest as those tests/, `${where} does not state the limit`);
    });
  }
});
