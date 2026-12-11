/**
 * THREE FABRICATIONS ON THE ONE SCREEN A FOUNDER USES TO DECIDE WHETHER THEM
 * COMPANY NEEDS THEM.
 *
 * §38 is not an abstract rule here. The Daily Brief is what the user looks at after
 * closing their laptop overnight, and each of these made it say a confident thing
 * it had no basis for:
 *
 *   1. `stats.awaiting_you ?? 0`, `attention?.minutes ?? 0`, `stats.completed ?? 0`.
 *      `stats` is `brief?.stats || {}`, so ANY degraded payload — a slow load, a
 *      truncated snapshot, a shape change — rendered "0 decisions · 0 minutes ·
 *      0 completed". Zero is not a neutral default on this screen. It is an
 *      all-clear.
 *
 *   2. `attention.minutes` came from a status→number lookup table (critical×4,
 *      needs_founder×3, important×1) carrying a hardcoded `derived: true` and no
 *      `*_source` — the only metric in the payload without one. That is the same
 *      shape `honest-display.js` records as having been deleted from
 *      `missionConfidence` and `missionProgress` as fabrication, and its own
 *      words are: *"A `<field>_derived: true` flag is NOT a source, and never
 *      was."* Nobody has ever timed a founder.
 *
 *   3. `citeText`/`formatCitations` returned the string "ledger-grounded" when
 *      there were NO citations — printing the evidence claim exactly when there
 *      is no evidence, as the provenance footer under an answer. Manufactured
 *      provenance from the absence of provenance.
 *
 * The UI half is asserted over source text, which this repository rightly
 * distrusts — so each of those assertions is paired with a behavioural one over
 * the producer, and the source checks are written to fail on the DEFECT (`?? 0`)
 * rather than to pin the fix's exact spelling.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { estimateFounderAttentionMinutes } from "../base44/shared/os-brief.js";
import { citeText, formatCitations, ledgerStepIsSettled, settledStepCount } from "../src/lib/os-ui.js";
import { UNKNOWN } from "../src/lib/honest-display.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const STEP_ENTITY = JSON.parse(readFileSync(join(HERE, "..", "base44", "entities", "Step.json"), "utf8"));
const BRIEF_VIEW = readFileSync(
  join(HERE, "..", "src", "components", "os", "views", "DailyBriefView.jsx"), "utf8",
);

/* ── 1. the glance row ─────────────────────────────────────────────────────── */

describe("a missing number is UNKNOWN, never zero", () => {
  it("no glance figure falls back to 0", () => {
    /* Scoped to the three glance figures rather than the whole file, and
     * written against the defect: `?? 0` on any of these three expressions is
     * the bug, whatever the rest of the JSX looks like. */
    for (const expr of ["stats.awaiting_you", "attention?.minutes", "stats.completed"]) {
      const escaped = expr.replace(/[.?]/g, "\\$&");
      assert.doesNotMatch(
        BRIEF_VIEW,
        new RegExp(`${escaped}\\s*\\?\\?\\s*0`),
        `${expr} still falls back to 0 — a degraded payload renders an all-clear`,
      );
    }
  });

  it("and the honest word is the one the shared module defines", () => {
    // Not a literal "Unknown" typed into the view — the same constant every
    // other honest surface uses, so one change moves all of them.
    assert.match(BRIEF_VIEW, /from "\.\.\/\.\.\/\.\.\/lib\/honest-display\.js"/);
    assert.match(BRIEF_VIEW, /\?\?\s*UNKNOWN/);
    assert.equal(UNKNOWN, "Unknown");
  });
});

/* ── 2. the attention estimate ─────────────────────────────────────────────── */

describe("the attention estimate says what produced it", () => {
  const spine = [
    { tier: "critical" }, { tier: "needs_founder" }, { tier: "important" },
    { tier: "handled" }, { tier: "informational" },
  ];

  it("carries a source naming the rule and the counts it summed", () => {
    const out = estimateFounderAttentionMinutes(spine, 1);
    assert.ok(out.minutes_source, "the only metric in the payload with no *_source still has none");
    assert.equal(out.minutes_source.measured, false, "arithmetic was reported as a measurement");
    assert.match(out.minutes_source.rule, /critical/);
    assert.deepEqual(out.minutes_source.tiers, { critical: 1, needs_founder: 1, important: 1 });
    assert.equal(out.minutes_source.items, 5);
    assert.match(out.minutes_source.why, /No founder has been timed/);
  });

  it("the arithmetic itself is unchanged — this fix adds provenance, it does not move the number", () => {
    // 4 + 3 + 1 = 8. If the number moved, the fix changed the product rather
    // than making it honest, and every existing expectation would be silently
    // rebased.
    assert.equal(estimateFounderAttentionMinutes(spine, 1).minutes, 8);
    assert.equal(estimateFounderAttentionMinutes([], 0).minutes, 0);
    assert.equal(estimateFounderAttentionMinutes([], 2).minutes, 3, "the floor still applies");
    // The cap still applies, and is still reported as arithmetic.
    const many = Array.from({ length: 40 }, () => ({ tier: "critical" }));
    assert.equal(estimateFounderAttentionMinutes(many, 1).minutes, 45);
  });

  it("the view no longer labels a permanent flag as if it distinguished anything", () => {
    // `derived: true` is hardcoded, so "Est. attention" was shown unconditionally
    // — a qualifier that qualifies nothing is decoration.
    assert.doesNotMatch(BRIEF_VIEW, /attention\?\.derived\s*\?/);
    assert.match(BRIEF_VIEW, /minutes_source/);
  });
});

/* ── 3. provenance that was printed when there was none ────────────────────── */

describe("no citations is not a citation", () => {
  it("an empty citation set renders nothing, not an evidence claim", () => {
    assert.equal(citeText({}), "");
    assert.equal(formatCitations([]), "");
    // The specific string that used to be manufactured out of nothing.
    assert.doesNotMatch(citeText({}), /ledger-grounded/);
    assert.doesNotMatch(formatCitations([]), /ledger-grounded/);
  });

  it("NEGATIVE CONTROL — real citations still render, and still name their rows", () => {
    assert.equal(
      citeText({ missions_in_window: 3, precedent_count: 2 }),
      "3 missions · 2 precedents",
    );
    assert.match(formatCitations([{ type: "mission", id: "abcdef123456" }]), /mission abcdef12/);
    assert.equal(formatCitations("already a sentence"), "already a sentence");
  });

  it("and a null citation set is still nothing", () => {
    assert.equal(citeText(null), "");
    assert.equal(formatCitations(null), "");
    assert.equal(formatCitations(undefined), "");
  });
});

/* ── 4. a progress rail that could never advance ───────────────────────────── */

describe("the progress rail counts a field the ledger actually has", () => {
  /* Found by following up an audit finding rather than taking it at face value.
   * The claim was "two contradicting definitions of done". The truth was worse
   * and simpler: both views counted with
   *
   *     detail.steps.filter((s) => s.closed_at || s.status === "done")
   *
   * and `Step.json` has NEITHER field — its settled flag is `state`, enum
   * `proposed | done | failed | abandoned`. So the count was zero, always, and
   * nothing failed loudly: `undefined || undefined === "done"` is just false.
   * A founder opening an employee whose mission finished hours ago saw
   * "In progress · Queued · Queued". */
  const steps = [
    { seq: 0, state: "done" },
    { seq: 1, state: "done" },
    { seq: 2, state: "failed" },
    { seq: 3, state: "proposed" },
  ];

  it("counts settled steps, and a finished mission is not stuck at zero", () => {
    assert.equal(settledStepCount(steps), 3);
    assert.equal(settledStepCount([]), 0);
    assert.equal(settledStepCount(null), 0);
  });

  it("a `proposed` step is NOT settled — an unresolved effect is not a finished one", () => {
    // Step.json: an effect is written `proposed` before it happens and resolved
    // by appending a second row, so a tick that died mid-flight leaves one with
    // no resolution. That reads as "we do not know what happened", which is the
    // one thing a rail must not round up to done.
    assert.equal(ledgerStepIsSettled({ state: "proposed" }), false);
    assert.equal(ledgerStepIsSettled({}), false);
    assert.equal(ledgerStepIsSettled(null), false);
  });

  it("failed and abandoned ARE settled — a rail must not wait for what is never coming", () => {
    assert.equal(ledgerStepIsSettled({ state: "failed" }), true);
    assert.equal(ledgerStepIsSettled({ state: "abandoned" }), true);
    assert.equal(ledgerStepIsSettled({ state: "done" }), true);
  });

  it("NEGATIVE CONTROL — the fields the old code read do not exist on the entity", () => {
    // If `closed_at` or `status` is ever added to Step.json this test should
    // fail, so somebody re-decides which field means settled rather than having
    // two answers again.
    const props = Object.keys(STEP_ENTITY.properties);
    assert.equal(props.includes("closed_at"), false, "Step now has closed_at — decide which field means settled");
    assert.equal(props.includes("status"), false, "Step now has status — decide which field means settled");
    assert.ok(props.includes("state"));
    assert.deepEqual(STEP_ENTITY.properties.state.enum, ["proposed", "done", "failed", "abandoned"]);
  });
});
