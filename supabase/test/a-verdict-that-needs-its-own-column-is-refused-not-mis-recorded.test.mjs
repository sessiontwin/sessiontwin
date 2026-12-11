/**
 * `verify/index.ts` cannot fall an INCONCLUSIVE or ABANDONED verdict back onto
 * the pre-2026-08-31 `passed` boolean. `passed` can carry PASS and FAIL
 * losslessly — but it cannot carry the other two words: both arrive as
 * `passed:false`, which every reader on the OLD schema (`os-brief-edge.ts`'s
 * `gradeMission`, before `verdict` existed) renders as FAIL. Falling back
 * there would take a verifier that said "I could not tell" and tell the
 * founder their work failed — the exact defect this whole change removes,
 * re-created by its own compatibility path.
 *
 * So when a deployment's `verdicts` table has no `verdict` column AND the
 * decision needs that column to say something other than PASS/FAIL,
 * `verify/index.ts` refuses the write outright with
 * `reason: "verdict_columns_missing"` (HTTP 503) instead of writing a FAIL
 * nobody measured.
 *
 * This suite reproduces that condition from the pure functions the handler
 * actually calls (`decideVerdictRow`, `isMissingVerdictColumn`) and pins the
 * refusal, and its position ahead of the fallback read, against the handler's
 * own source — so a change to either half turns this red.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VERIFY_SRC = readFileSync(join(ROOT, "functions/verify/index.ts"), "utf8");
const vw = await import(pathToFileURL(join(ROOT, "functions/_shared/verdict-write.ts")).href);

function attestedHead() {
  return {
    schema: "stwin.ledger.head.v1",
    hash: "3f".repeat(32),
    seq: 4,
    chain_length: 4,
    chain_ok: true,
    keyed: true,
    head_hmac: "ab".repeat(32),
  };
}

/* Today's real wire shape (`morning/lib/ledger.js` drops `results` in
 * transit): a PASS that cites nothing, which `decideVerdictRow` records as
 * INCONCLUSIVE per migration 20260901093000 — a word the pre-2026-08-31
 * schema has no column for. */
const uncitedPassStep = {
  seq: 2,
  kind: "verify",
  payload: {
    stwin_type: "VerificationVerdict",
    passed: true,
    verdict: "PASS",
    verifier: "fn://verify",
  },
};

const missingVerdictColumnError = {
  code: "42703",
  message: 'column "verdict" of relation "verdicts" does not exist',
};

describe("a verdict that needs its own column is refused, not mis-recorded", () => {
  it("an uncited PASS decides INCONCLUSIVE — a word the pre-2026-08-31 schema cannot hold", () => {
    const decision = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: attestedHead(),
      steps: [uncitedPassStep],
    });
    assert.equal(decision.ok, true);
    assert.equal(decision.verdictColumns.verdict, "INCONCLUSIVE");
  });

  it("a missing `verdict` column is detected by the same function verify/index.ts calls", () => {
    assert.equal(vw.isMissingVerdictColumn(missingVerdictColumnError), true);
    // A missing TABLE is a different refusal (verdicts_table_missing) and must
    // never be retried as a missing column — isMissingVerdictColumn refuses
    // 42P01 by name.
    assert.equal(vw.isMissingVerdictColumn({ code: "42P01", message: "relation \"verdicts\" does not exist" }), false);
  });

  it("together, those two facts are exactly the condition verify/index.ts calls `verdict_columns_missing`", () => {
    const decision = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: attestedHead(),
      steps: [uncitedPassStep],
    });
    const verdictColsMissing = vw.isMissingVerdictColumn(missingVerdictColumnError);
    const wordNeedsColumn = decision.verdictColumns.verdict === "INCONCLUSIVE"
      || decision.verdictColumns.verdict === "ABANDONED";
    assert.equal(verdictColsMissing && wordNeedsColumn, true);
  });

  it("a plain PASS or FAIL never trips it — those two fall back losslessly", () => {
    const passDecision = vw.decideVerdictRow({
      workspaceId: "ws-1",
      missionId: "m1",
      attempt: 1,
      head: attestedHead(),
      steps: [{
        ...uncitedPassStep,
        payload: {
          ...uncitedPassStep.payload,
          results: [{ id: "predicate:grep_count", status: "PASS", judged: "deterministic" }],
        },
      }],
    });
    const wordNeedsColumn = passDecision.verdictColumns.verdict === "INCONCLUSIVE"
      || passDecision.verdictColumns.verdict === "ABANDONED";
    assert.equal(passDecision.verdictColumns.verdict, "PASS");
    assert.equal(wordNeedsColumn, false);
  });

  it("verify/index.ts refuses exactly this condition, by name, before it ever reads the fallback row", () => {
    const at = VERIFY_SRC.indexOf("verdict_columns_missing");
    assert.ok(at > 0, "HARNESS: verify/index.ts no longer names verdict_columns_missing");
    const block = VERIFY_SRC.slice(Math.max(0, at - 1200), at + 400);
    assert.match(block, /verdictColsMissing/);
    // Anchored on the COMPARISON, not merely the identifier — a mutation that
    // keeps the name `wordNeedsColumn` but hard-codes it to `false` (so an
    // INCONCLUSIVE/ABANDONED would fall silently into the old-schema retry
    // instead of being refused) must turn this red. Matching only the bare
    // word `wordNeedsColumn` would not: the name would still be right there,
    // wired to nothing.
    assert.match(
      block,
      /wordNeedsColumn\s*=\s*decision\.verdictColumns\.verdict\s*===\s*"INCONCLUSIVE"/,
    );
    assert.match(block, /\|\|\s*decision\.verdictColumns\.verdict\s*===\s*"ABANDONED"/);
    assert.match(block, /\}, 503\)/);

    // The refusal must fire BEFORE the code reads `stored` off the fallback
    // insert — otherwise an INCONCLUSIVE/ABANDONED could be silently written
    // through the old-schema retry as `passed:false`, which every reader on
    // that schema renders as FAIL: the exact mis-record this refusal exists to
    // prevent, reintroduced by ordering rather than by logic.
    const refusalAt = VERIFY_SRC.indexOf("if (verdictColsMissing && wordNeedsColumn)");
    const storedAt = VERIFY_SRC.indexOf("const stored = retry");
    assert.ok(refusalAt > 0 && storedAt > refusalAt, "the refusal must precede the fallback row read");
  });
});
