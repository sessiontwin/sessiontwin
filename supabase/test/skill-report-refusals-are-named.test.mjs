/**
 * FIVE REFUSAL CODES `edge-hand` SHIPPED, DELIBERATELY, ONE PER DATABASE
 * CONSTRAINT — AND NOTHING NAMED THEM.
 *
 * `every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs` went red
 * with "25 uncovered against a recorded debt of 21" the day `skill-report.ts`
 * landed: `bad_outcome`, `bytes_out_of_range`, `report_not_whole`,
 * `unknown_refusal`, `unknown_skill`. (`digest_not_sha256` is the sixth code
 * that module can emit and was REUSED from an existing convention — it cost
 * nothing and is not this file's job.)
 *
 * `edge-hand` could not write this suite itself — writing your own grader is
 * `a-check-that-ceased-to-exist` with the sign flipped, the same reason this
 * territory exists. `skill-report.ts`'s own header names the 1:1 mapping this
 * file pins:
 *
 *   check (reported_outcome in ('written','refused'))    → bad_outcome
 *   check (reported_refusal in (five words))              → unknown_refusal
 *   check (reported_bytes between 0 and 100000)            → bytes_out_of_range
 *   constraint skill_carries_report_is_whole               → report_not_whole
 *   the guard trigger's INSERT ban / no row to UPDATE      → unknown_skill
 *
 * `shapeSkillReports` is pure — values in, values out, no I/O, no clock, no
 * database (its own header says so) — so every one of these is driven
 * directly, with no fake and no handler. The one refusal `shapeSkillReports`
 * CANNOT produce on its own — `unknown_skill` for "this mission was granted
 * no such skill", which needs the carriage rows only `report/index.ts` can
 * read — is exercised through the real handler in
 * `test/harness/supabase-plane/run.js` instead, once Job 1 in this same
 * session made `skill_carries` a working table to grant against.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");

const sr = await import(pathToFileURL(join(SUPA, "functions/_shared/skill-report.ts")).href);

const NOW = "2026-08-31T00:00:00.000Z";
const VALID_DIGEST = "a".repeat(64);

function reasonsOf(shaped) {
  return shaped.rejected.map((r) => r.reason);
}

describe("skill-report.ts refusal codes — the five the migration named and nothing tested", () => {
  /* ── unknown_skill (the shape-level half — an unstateable slug) ────────── */
  describe("unknown_skill", () => {
    it("a slug that carriageSlug refuses (not a string) is rejected as unknown_skill", () => {
      const shaped = sr.shapeSkillReports([{ slug: 42, outcome: "written", digest: VALID_DIGEST }], NOW);
      assert.deepEqual(reasonsOf(shaped), ["unknown_skill"]);
      assert.equal(shaped.rejected[0].slug, null, "an unstateable slug must echo null, not the bad value");
      assert.equal(shaped.entries.length, 0);
    });

    it("an empty-string slug is the same refusal", () => {
      const shaped = sr.shapeSkillReports([{ slug: "   ", outcome: "written" }], NOW);
      assert.deepEqual(reasonsOf(shaped), ["unknown_skill"]);
    });

    it("a missing entry object (not a row at all) is folded into the same refusal", () => {
      const shaped = sr.shapeSkillReports([null, 7, "x"], NOW);
      assert.equal(shaped.rejected.length, 3);
      assert.ok(shaped.rejected.every((r) => r.reason === "unknown_skill"));
    });
  });

  /* ── bad_outcome ─────────────────────────────────────────────────────── */
  describe("bad_outcome", () => {
    it("an outcome outside {written, refused} is rejected, and the accepted list is echoed", () => {
      const shaped = sr.shapeSkillReports([{ slug: "tax-rounding", outcome: "maybe" }], NOW);
      assert.deepEqual(reasonsOf(shaped), ["bad_outcome"]);
      assert.deepEqual(shaped.rejected[0].accepted, sr.SKILL_REPORT_OUTCOMES);
      assert.equal(shaped.rejected[0].received, "maybe");
    });

    it("uppercase 'WRITTEN' is refused — the vocabulary is lowercase, not case-insensitive", () => {
      const shaped = sr.shapeSkillReports([{ slug: "tax-rounding", outcome: "WRITTEN", digest: VALID_DIGEST }], NOW);
      assert.deepEqual(reasonsOf(shaped), ["bad_outcome"]);
    });

    it("a non-string outcome (true, not the word) is refused rather than coerced", () => {
      const shaped = sr.shapeSkillReports([{ slug: "tax-rounding", outcome: true }], NOW);
      assert.deepEqual(reasonsOf(shaped), ["bad_outcome"]);
    });

    it("a missing outcome is refused the same way — absence is not a third accepted word", () => {
      const shaped = sr.shapeSkillReports([{ slug: "tax-rounding" }], NOW);
      assert.deepEqual(reasonsOf(shaped), ["bad_outcome"]);
    });
  });

  /* ── unknown_refusal — THE SIXTH BRANCH, NAMED RATHER THAN COERCED ─────── */
  describe("unknown_refusal", () => {
    it("a refusal word outside the five enumerated branches is refused loudly, not mapped to the nearest one", () => {
      const shaped = sr.shapeSkillReports(
        [{ slug: "tax-rounding", outcome: "refused", refusal: "revoke_failed" }], NOW,
      );
      assert.deepEqual(reasonsOf(shaped), ["unknown_refusal"]);
      assert.equal(shaped.rejected[0].received, "revoke_failed");
      assert.deepEqual(shaped.rejected[0].accepted, sr.SKILL_REPORT_REFUSALS);
    });

    it("all five real words are ACCEPTED — this file proves the vocabulary is exactly five, not a stricter subset", () => {
      for (const word of sr.SKILL_REPORT_REFUSALS) {
        const shaped = sr.shapeSkillReports([{ slug: "tax-rounding", outcome: "refused", refusal: word }], NOW);
        assert.deepEqual(reasonsOf(shaped), [], `"${word}" must be accepted — it is one of the five`);
        assert.equal(shaped.entries.length, 1);
        assert.equal(shaped.entries[0].patch.reported_refusal, word);
      }
    });

    it("junk that merely LOOKS like a word ('bad_slugg') is refused, not fuzzy-matched", () => {
      const shaped = sr.shapeSkillReports([{ slug: "tax-rounding", outcome: "refused", refusal: "bad_slugg" }], NOW);
      assert.deepEqual(reasonsOf(shaped), ["unknown_refusal"]);
    });
  });

  /* ── bytes_out_of_range ─────────────────────────────────────────────── */
  describe("bytes_out_of_range", () => {
    it("zero bytes is refused — a written SKILL.md is never zero bytes, and 0 means UNKNOWN, not an empty file", () => {
      const shaped = sr.shapeSkillReports(
        [{ slug: "tax-rounding", outcome: "written", digest: VALID_DIGEST, bytes: 0 }], NOW,
      );
      assert.deepEqual(reasonsOf(shaped), ["bytes_out_of_range"]);
      assert.equal(shaped.rejected[0].accepted, `integer ${sr.MIN_REPORTED_BYTES}..${sr.MAX_REPORTED_BYTES}, or omitted for UNKNOWN`);
    });

    it("one byte over the column's upper bound is refused", () => {
      const shaped = sr.shapeSkillReports(
        [{ slug: "tax-rounding", outcome: "written", digest: VALID_DIGEST, bytes: sr.MAX_REPORTED_BYTES + 1 }], NOW,
      );
      assert.deepEqual(reasonsOf(shaped), ["bytes_out_of_range"]);
    });

    it("a non-integer (12.5) is refused, not floored", () => {
      const shaped = sr.shapeSkillReports(
        [{ slug: "tax-rounding", outcome: "written", digest: VALID_DIGEST, bytes: 12.5 }], NOW,
      );
      assert.deepEqual(reasonsOf(shaped), ["bytes_out_of_range"]);
    });

    it("the exact upper bound is accepted — the refusal is > MAX, not >= MAX", () => {
      const shaped = sr.shapeSkillReports(
        [{ slug: "tax-rounding", outcome: "written", digest: VALID_DIGEST, bytes: sr.MAX_REPORTED_BYTES }], NOW,
      );
      assert.deepEqual(reasonsOf(shaped), []);
      assert.equal(shaped.entries[0].patch.reported_bytes, sr.MAX_REPORTED_BYTES);
    });

    it("bytes omitted entirely is UNKNOWN, not a bytes_out_of_range refusal — absence is not zero", () => {
      const shaped = sr.shapeSkillReports([{ slug: "tax-rounding", outcome: "written", digest: VALID_DIGEST }], NOW);
      assert.deepEqual(reasonsOf(shaped), []);
      assert.equal(shaped.entries[0].patch.reported_bytes, null);
    });
  });

  /* ── report_not_whole — every branch, since this code has more than one site ── */
  describe("report_not_whole", () => {
    it("'refused' with no refusal word at all — the SHAPE failure", () => {
      const shaped = sr.shapeSkillReports([{ slug: "tax-rounding", outcome: "refused" }], NOW);
      assert.deepEqual(reasonsOf(shaped), ["report_not_whole"]);
      assert.match(shaped.rejected[0].detail, /must name which of materializeSkills' branches fired/);
    });

    it("'refused' carrying bytes anyway — a refused skill never reached disk", () => {
      const shaped = sr.shapeSkillReports(
        [{ slug: "tax-rounding", outcome: "refused", refusal: "bad_slug", bytes: 10 }], NOW,
      );
      assert.deepEqual(reasonsOf(shaped), ["report_not_whole"]);
    });

    it("'refused' carrying a digest anyway — same contradiction, the digest arm", () => {
      const shaped = sr.shapeSkillReports(
        [{ slug: "tax-rounding", outcome: "refused", refusal: "bad_slug", digest: VALID_DIGEST }], NOW,
      );
      assert.deepEqual(reasonsOf(shaped), ["report_not_whole"]);
    });

    it("'written' carrying a refusal word anyway — the opposite contradiction", () => {
      const shaped = sr.shapeSkillReports(
        [{ slug: "tax-rounding", outcome: "written", refusal: "bad_slug", digest: VALID_DIGEST }], NOW,
      );
      assert.deepEqual(reasonsOf(shaped), ["report_not_whole"]);
      assert.match(shaped.rejected[0].detail, /a written skill carries no refusal/);
    });

    it("'written' with no digest at all — the digest is required even though the column does not require it", () => {
      const shaped = sr.shapeSkillReports([{ slug: "tax-rounding", outcome: "written" }], NOW);
      assert.deepEqual(reasonsOf(shaped), ["report_not_whole"]);
      assert.match(shaped.rejected[0].detail, /bytes may be omitted as UNKNOWN, the digest may not/);
    });

    it("all four report_not_whole sites are distinguishable by detail text, not just by code", () => {
      const sites = [
        sr.shapeSkillReports([{ slug: "a", outcome: "refused" }], NOW).rejected[0].detail,
        sr.shapeSkillReports([{ slug: "a", outcome: "refused", refusal: "bad_slug", bytes: 1 }], NOW).rejected[0].detail,
        sr.shapeSkillReports([{ slug: "a", outcome: "written", refusal: "bad_slug", digest: VALID_DIGEST }], NOW).rejected[0].detail,
        sr.shapeSkillReports([{ slug: "a", outcome: "written" }], NOW).rejected[0].detail,
      ];
      assert.equal(new Set(sites).size, sites.length, "four distinct contradictions must not collapse into one message");
    });
  });

  /* ── the vocabulary is closed — SKILL_REPORT_REASONS names exactly what the module emits ── */
  describe("SKILL_REPORT_REASONS is the complete list this module can put in reason:", () => {
    it("every reason this suite observed is in the documented list", () => {
      const observed = new Set();
      const cases = [
        [{ slug: 1 }],
        [{ slug: "a", outcome: "x" }],
        [{ slug: "a", outcome: "refused", refusal: "nope" }],
        [{ slug: "a", outcome: "written", digest: VALID_DIGEST, bytes: 0 }],
        [{ slug: "a", outcome: "refused" }],
        [{ slug: "a", outcome: "written", digest: "not-hex" }],
      ];
      for (const posted of cases) {
        for (const r of sr.shapeSkillReports(posted, NOW).rejected) observed.add(r.reason);
      }
      for (const reason of observed) {
        assert.ok(sr.SKILL_REPORT_REASONS.includes(reason), `"${reason}" was emitted but is not in SKILL_REPORT_REASONS`);
      }
      assert.ok(observed.size >= 5, `only observed ${observed.size} distinct reasons — this suite stopped exercising the module`);
    });
  });
});

/* ── the blind spot in the enumerator, reported rather than exploited ─────── */

describe("the enumerator's literal-only scan (reported by edge-hand, not exploited)", () => {
  it("HARNESS: report/index.ts really does emit reason: claim.reason — a non-literal the scanner cannot see", () => {
    const src = read("functions/report/index.ts");
    assert.match(
      src, /reason:\s*claim\.reason/,
      "the specific blind-spot instance edge-hand named has moved or been fixed — " +
      "if it is gone, this is good news to report, not a reason to delete this test",
    );
  });

  it("every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs's own regex requires a quoted string literal " +
    "immediately after reason:/code: — a variable reference is invisible to it", () => {
    /* UPDATED, NOT RELAXED: the enumerator's scan moved out of `refusalCodes()`
     * and into a `codesIn(src)` it now shares with its own self-checks — see
     * that file's header for why (the same lane this test reports on found a
     * SECOND blind spot: a helper called positionally hid a code from CODES
     * entirely, not merely from `named()`). `codesIn` is where the literal-only
     * regex actually lives now, and it is UNCHANGED: still requires a quoted
     * string immediately after `reason:`/`code:`, so `reason: claim.reason` —
     * the gap this file exists to report — is still invisible to it. The
     * enumerator also gained a SECOND pass that reads `readRefusal(...)` call
     * sites directly, which is irrelevant here: `report/index.ts` builds its
     * refusal body by hand, not through that helper, so the second pass does
     * not see `claim.reason` either. */
    const enumerator = read("test/every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs");
    const at = enumerator.indexOf("function codesIn(src)");
    assert.ok(at > 0, "HARNESS: the enumerator's scan function was renamed or removed");
    const body = enumerator.slice(at, enumerator.indexOf("\n}\n", at));
    assert.match(
      body, /"\(\[a-z\]\[a-z0-9_\]\{4,40\}\)"/,
      "the scan's regex must still require a quoted literal for this reported gap to still be true",
    );
  });
});
