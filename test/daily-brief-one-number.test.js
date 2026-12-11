/**
 * DAILY BRIEF — ONE NUMBER, ONE SOURCE. THE-COMPANY.md §16 §38.
 *
 * Morning Brief is the founder's operational summary. Needs You is the
 * Judgment queue — `judgment.items.length` — nowhere else. A second tally
 * (`stats.awaiting_you`, `judgment.count`, a typed `3`) is how the glance
 * said 0 while the list under it had three cards.
 *
 * PASS is a Verdict word. Worker `completed` is not a grader. The brief
 * must never say something succeeded because an agent claimed done.
 *
 * Mutation: hardcode the Needs You count, prefer awaiting_you, or print
 * PASS from completed → this file goes red.
 */
import { describe, it } from "node:test";
// overnightItemsFromMissionCards moved to src/lib/brief-overnight.js so it
// could be tested by calling it rather than by eval'ing the .jsx as text.
import { overnightItemsFromMissionCards } from "../src/lib/brief-overnight.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = join(ROOT, "src/components/os/views/DailyBriefView.jsx");
const OVERVIEW = join(ROOT, "src/components/os/views/OverviewView.jsx");

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/([^:'"`\\])\/\/[^\n"'`]*$/gm, "$1");
}

function loadHonesty() {
  const src = readFileSync(VIEW, "utf8");
  const start = src.indexOf("export function judgmentItems");
  const end = src.indexOf("const TIER_LABEL");
  assert.ok(start >= 0 && end > start, "Needs You / PASS helpers missing from DailyBriefView");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function(
    `${slice}\nreturn { judgmentItems, needsYouFromBrief, brainRecordFromBrief, overnightGradeLabel, verdictSourceAllowsPass };`,
  );
  return { ...fn(), overnightItemsFromMissionCards };
}

const src = readFileSync(VIEW, "utf8");
const code = stripComments(src);
const overview = stripComments(readFileSync(OVERVIEW, "utf8"));
const honesty = loadHonesty();

describe("Needs You is judgment.items.length", () => {
  it("the view counts the queue it then lists — not awaiting_you, not a stamp", () => {
    assert.match(code, /function needsYouFromBrief/);
    assert.match(code, /brief\?\.judgment\?\.items/);
    assert.match(code, /items\.length/);
    assert.doesNotMatch(
      code,
      /stats\.awaiting_you/,
      "Daily Brief still reads a competing awaiting_you tally",
    );
    assert.doesNotMatch(
      code,
      /needsYouFromBrief\([^)]*\)[\s\S]{0,40}count/,
      "Needs You must not fall through to judgment.count",
    );
  });

  it("DISTINGUISHING OBSERVABLE: items.length moves the number; count and awaiting_you do not", () => {
    assert.equal(
      honesty.needsYouFromBrief({ judgment: { items: [{ id: "a" }, { id: "b" }] } }),
      2,
    );
    assert.equal(
      honesty.needsYouFromBrief({ judgment: { items: [], count: 9 }, stats: { awaiting_you: 9 } }),
      0,
      "an empty queue with a stamped 9 is 0 — the stamp is not a second opinion",
    );
    assert.equal(
      honesty.needsYouFromBrief({
        judgment: { count: 4, items: [{ id: "only" }] },
        stats: { awaiting_you: 4 },
      }),
      1,
    );
    assert.equal(
      honesty.needsYouFromBrief({ stats: { awaiting_you: 7 } }),
      null,
      "no queue is UNKNOWN, not an awaiting_you all-clear",
    );
    assert.equal(honesty.needsYouFromBrief({}), null);
    assert.equal(honesty.needsYouFromBrief(null), null);
    assert.equal(
      honesty.needsYouFromBrief({
        brain: { decision: "founder_judgment_required", why: "exhausted" },
        judgment: { items: [] },
      }),
      0,
      "a Brain record is not a Needs You card",
    );
  });

  it("Brain record is display-only — omitted when missing, never PASS", () => {
    assert.equal(honesty.brainRecordFromBrief({}), null);
    assert.equal(honesty.brainRecordFromBrief({ brain: { decision: "proceed" } }), null);
    assert.equal(honesty.brainRecordFromBrief({ brain: { decision: "PASS", why: "no" } }), null);
    assert.deepEqual(
      honesty.brainRecordFromBrief({
        brain: { decision: "proceed", why: "records the order only", recorded_at: "t" },
      }),
      { decision: "proceed", why: "records the order only", recorded_at: "t" },
    );
    assert.match(code, /brainRecordFromBrief\(brief\)/);
    assert.match(code, /className="section brief-brain"/);
    assert.doesNotMatch(code, /brain\.decision === ["']PASS["']/);
  });

  it("missing items is UNKNOWN, never a fabricated empty inbox", () => {
    assert.equal(honesty.judgmentItems({}), null);
    assert.equal(honesty.judgmentItems({ judgment: { count: 0 } }), null);
    assert.deepEqual(honesty.judgmentItems({ judgment: { items: [] } }), []);
    assert.match(code, /needsYou \?\? UNKNOWN/);
    assert.match(code, /needsYou == null/);
    assert.doesNotMatch(
      code,
      /brief\?\.judgment\?\.items\s*\|\|\s*\[\]/,
      "coercing a missing queue to [] prints Inbox clear",
    );
  });

  it("a hardcoded Needs You count is the defect this file exists to catch", () => {
    assert.doesNotMatch(code, /needsYou\s*=\s*\d+/);
    assert.doesNotMatch(code, /needsYouFromBrief\s*=\s*\(\s*\)\s*=>\s*\d+/);
    assert.doesNotMatch(
      code,
      /section-title">Needs you[\s\S]{0,240}section-count">\{?\d+/,
      "Needs you section still types a digit instead of counting the queue",
    );
    assert.doesNotMatch(code, /className="l">Needs you[\s\S]{0,80}\{\s*\d+\s*\}/);
    assert.doesNotMatch(
      code,
      /needsYou\s*\?\?\s*0/,
      "?? 0 on Needs You is an all-clear from a missing queue",
    );
  });

  it("Overview's badge is the same needsYouCount as the header (items.length inside)", () => {
    assert.match(overview, /needsYouCount\(queue\)/);
    assert.match(overview, /const needsYou = needsYouCount\(queue\)/);
    assert.doesNotMatch(
      overview,
      /stats\.awaiting_you/,
      "Overview still reads a competing awaiting_you tally",
    );
  });
});

describe("PASS copy requires a Verdict — never worker completed", () => {
  it("the overnight pill runs overnightGradeLabel, not item.label raw", () => {
    assert.match(code, /overnightGradeLabel\(item\)/);
    assert.doesNotMatch(
      code,
      /\{item\.label\s*\|\|/,
      "overnight pill still prints the producer's label without a Verdict gate",
    );
    assert.match(code, /verdict_source/);
  });

  it("THE PAIR: completed without a grader is UNVERIFIED; the same row with a verdict is PASS", () => {
    const done = { label: "PASS", status: "completed" };
    assert.equal(
      honesty.overnightGradeLabel(done),
      "UNVERIFIED",
      "PASS borrowed from completed — the worker who did the work is not the grader",
    );
    assert.equal(
      honesty.overnightGradeLabel({ ...done, verdict_source: "verdict" }),
      "PASS",
    );
    assert.equal(
      honesty.overnightGradeLabel({ ...done, verdict: { source: "verdict" } }),
      "PASS",
    );
    assert.notEqual(
      honesty.overnightGradeLabel(done),
      honesty.overnightGradeLabel({ ...done, verdict_source: "verdict" }),
      "the Verdict is what moves the word — nothing else differs",
    );
  });

  it("a source that is the status column is still not a Verdict", () => {
    for (const source of [
      "completed",
      "worker",
      "worker_completed",
      "status",
      "status:completed",
      "mission_status:completed",
    ]) {
      assert.equal(
        honesty.overnightGradeLabel({ label: "PASS", verdict_source: source }),
        "UNVERIFIED",
        source,
      );
      assert.equal(honesty.verdictSourceAllowsPass({ verdict_source: source }), false, source);
    }
  });

  it("a passing Verdict on a failed loop is not overnight PASS", () => {
    assert.equal(
      honesty.overnightGradeLabel({
        label: "PASS",
        verdict_source: "verdict",
        verified: false,
        verified_line: "PASS · failed",
      }),
      "PASS · failed",
    );
    // `updated_at` added when the Brief started applying the 24h window it had
    // always claimed. This test is about PASS copy and verdict sourcing, not
    // recency, so its fixtures carry a recent stamp to keep testing that.
    const RECENT = new Date(Date.now() - 60_000).toISOString();
    const fromCards = honesty.overnightItemsFromMissionCards([
      {
        id: "1af99a8e-1d77-4b6a-95bf-398f0b377b0e",
        verdict_source: "verdict",
        verified: false,
        verified_line: "PASS · failed",
      },
      {
        id: "c2666c0e-34ea-4eee-84d6-8c69309e5014",
        verdict_source: "verdict",
        verified: true,
        verified_line: "PASS",
        updated_at: RECENT,
      },
    ]);
    assert.equal(fromCards[0].tier, "important");
    assert.equal(honesty.overnightGradeLabel(fromCards[0]), "PASS · failed");
    assert.equal(fromCards[1].tier, "handled");
    assert.equal(honesty.overnightGradeLabel(fromCards[1]), "PASS");
  });

  it("FAIL / RUN / a real snapshot grader are not rewritten", () => {
    assert.equal(honesty.overnightGradeLabel({ label: "FAIL", status: "completed" }), "FAIL");
    assert.equal(honesty.overnightGradeLabel({ label: "RUN" }), "RUN");
    assert.equal(honesty.overnightGradeLabel({ label: "UNVERIFIED" }), "UNVERIFIED");
    assert.equal(
      honesty.overnightGradeLabel({
        label: "PASS",
        verdict_source: "runtime_snapshot:stwin.report.v1",
      }),
      "PASS",
    );
    assert.equal(honesty.overnightGradeLabel({}), null);
  });

  it("source does not mint PASS from completed", () => {
    assert.doesNotMatch(
      code,
      /status\s*===?\s*["']completed["'][\s\S]{0,160}["']PASS["']/,
    );
    assert.doesNotMatch(
      code,
      /["']PASS["'][\s\S]{0,160}status\s*===?\s*["']completed["']/,
    );
    assert.doesNotMatch(code, /label:\s*["']PASS["']/);
  });
});
