/**
 * Edge founder_query — snapshot citations only. No LLM. No PASS without a verdict.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const fq = await import(
  pathToFileURL(join(ROOT, "functions/_shared/founder-query-edge.ts")).href
);
const brief = await import(
  pathToFileURL(join(ROOT, "functions/_shared/os-brief-edge.ts")).href
);
const ve = await import(
  pathToFileURL(join(ROOT, "functions/_shared/verdict-evidence.ts")).href
);
const chat = await import(
  pathToFileURL(join(ROOT, "functions/_shared/employee-chat.ts")).href
);

/**
 * Assembles a mission card the way `buildOsBriefSnapshot` actually does it
 * (`_shared/os-brief-edge.ts:910-936`) — through the shipped `gradeMission` /
 * `verifiedLine` / `missionVerdictState`, never by hand-typing `verified_line`
 * or `verdict_state`. A hand-typed card would test this file's own typing,
 * not the join the three functions actually produce.
 */
function buildCard(mission, verdict, verdictsRead = { ok: true }) {
  const grade = brief.gradeMission(mission, verdict);
  const state = ve.missionVerdictState(mission, verdict, verdictsRead);
  return {
    id: mission.id,
    goal: mission.goal || mission.title || null,
    status: mission.status || null,
    verified: grade.verified,
    verdict_label: grade.verdict_label,
    verdict_source: grade.verdict_source,
    verified_line: brief.verifiedLine(grade),
    verdict_state: state.state,
    verdict_state_source: state.state_source,
    verdict_state_reason: state.state_reason,
  };
}

const ctx = {
  management: { state: "live", last_tick_at: "2026-08-14T00:00:00.000Z", live_objectives: 1 },
  judgment: { count: 2 },
  judgment_source: "approvals",
  headcount: 0,
  headcount_source: "hiredEmployees",
  departments: {
    departments: [
      { id: "engineering", name: "Engineering", staffed: false },
      { id: "cs", name: "Customer Operations", staffed: false },
    ],
    totals: { staffed: 0, departments: 2 },
  },
  mission_cards: [
    { id: "m1", status: "completed", verdict_label: "UNVERIFIED", verdict_source: null, verified_line: null },
  ],
};

describe("answerFounderQueryEdge", () => {
  it("names Judgment from the snapshot, never invents a queue", () => {
    const out = fq.answerFounderQueryEdge("what needs you?", ctx);
    assert.match(out.answer, /2 decision/);
    assert.ok(out.citations.some((c) => c.type === "judgment"));
  });

  it("says management has not run when last_tick_at is missing", () => {
    const out = fq.answerFounderQueryEdge("has management run?", {
      management: { state: "stale", last_tick_at: null },
    });
    assert.match(out.answer, /has not run/i);
    assert.doesNotMatch(out.answer, /PASS/);
  });

  it("headcount 0 only with named source; missing is Unknown", () => {
    const zero = fq.answerFounderQueryEdge("headcount", ctx);
    assert.match(zero.answer, /0 hired \(hiredEmployees\)/);
    const missing = fq.answerFounderQueryEdge("how many employees", {});
    assert.match(missing.answer, /Unknown/);
  });

  it("completed is not PASS without a Verdict row", () => {
    const out = fq.answerFounderQueryEdge("what happened overnight?", ctx);
    assert.match(out.answer, /completed is not PASS/);
    assert.match(out.answer, /0 PASS/);
  });

  it("PASS only when verdict_source is verdict", () => {
    const out = fq.answerFounderQueryEdge("what completed?", {
      mission_cards: [
        { id: "m2", status: "completed", verdict_label: "PASS", verdict_source: "verdict", verified_line: "PASS" },
      ],
    });
    assert.match(out.answer, /1 PASS/);
    assert.match(out.answer, /Verdict rows/);
  });

  it("cites a loaded Brain record and does not invent one", () => {
    const missing = fq.answerFounderQueryEdge("what did the company decide?", ctx);
    assert.match(missing.answer, /Unknown/);
    const loaded = fq.answerFounderQueryEdge("what did the brain record?", {
      brain: {
        decision: "founder_judgment_required",
        why: "Each has exhausted safe retries — the Brain records that; it does not create a mission or close them.",
      },
    });
    assert.match(loaded.answer, /founder_judgment_required/);
    assert.match(loaded.answer, /does not create a mission/);
    assert.ok(loaded.citations.some((c) => c.type === "deliberation"));
    assert.doesNotMatch(loaded.answer, /\bPASS\b/);
  });

  it("never emits Chain complete or a health score", () => {
    const blob = JSON.stringify(fq.answerFounderQueryEdge("is the org healthy?", ctx));
    assert.equal(blob.includes("Chain complete"), false);
    assert.doesNotMatch(blob, /health \d+/i);
  });

  it("names what failed from the cards, and separates Verdict from worker outcome", () => {
    const out = fq.answerFounderQueryEdge("why did it fail?", {
      mission_cards: [
        { id: "m-fail-1", goal: "fix the auth tests", status: "failed", verdict_source: null, verified_line: null },
      ],
    });
    assert.match(out.answer, /fix the auth tests/);
    assert.match(out.answer, /no Verdict row graded it/);
    assert.ok(out.citations.some((c) => c.type === "mission" && c.id === "m-fail-1"));

    const graded = fq.answerFounderQueryEdge("what failed?", {
      mission_cards: [
        { id: "m-2", goal: "ship billing", status: "completed", verdict_source: "verdict", verified_line: "FAIL" },
      ],
    });
    assert.match(graded.answer, /did not pass its Verdict/);
    assert.match(graded.answer, /independent grade/);
  });

  it("nothing failed is said plainly; unloaded cards are Unknown", () => {
    const clean = fq.answerFounderQueryEdge("what failed?", { mission_cards: [] });
    assert.match(clean.answer, /Nothing failed on the record/);
    const unloaded = fq.answerFounderQueryEdge("what failed?", {});
    assert.match(unloaded.answer, /Unknown/);
  });

  it("working on: a held lease and an unclaimed queue are different sentences", () => {
    const out = fq.answerFounderQueryEdge("what is the user working on?", {
      mission_cards: [
        { id: "m-r1", goal: "refactor login", status: "running", lease_holder: "mac-1", last_step: { title: "running suite" } },
        { id: "m-r2", goal: "draft docs", status: "running" },
      ],
    });
    assert.match(out.answer, /refactor login.*holds the lease/);
    assert.match(out.answer, /running suite/);
    assert.match(out.answer, /draft docs.*nothing has claimed it/);
    assert.equal(out.citations.filter((c) => c.type === "mission").length, 2);
  });

  it("the fallback names the top open objective instead of only counting", () => {
    const out = fq.answerFounderQueryEdge("hmm", {
      management: { live_objectives: 1 },
      objectives: [{ id: "o-1", statement: "Ship the billing fix", status: "open" }],
    });
    assert.match(out.answer, /Ship the billing fix/);
    assert.ok(out.citations.some((c) => c.type === "objective" && c.id === "o-1"));
  });
});

/**
 * THE 2026-08-31 UNDECIDED-VERDICT REGRESSION, PINNED FROM THE SHIPPED CARD.
 *
 * `answerFounderQueryEdge`'s overnight and fail arms used to branch on
 * `verified_line === "PASS"` / `=== "FAIL"` and nothing else. A card carrying
 * a real, independent, bound Verdict that said INCONCLUSIVE or ABANDONED
 * matched neither filter and fell out of both counts — and the overnight
 * arm's closing sentence did not merely omit it, it ASSERTED ITS ABSENCE:
 * "No independent Verdict in this window — completed is not PASS." A verdict
 * existed, it was independent, and it said INCONCLUSIVE. See
 * `_shared/os-brief-edge.ts:84-140` for the fix (`undecidedInWindow`,
 * `undecidedSentences`) this block pins from the caller's side.
 *
 * Every fixture below is a card built through `gradeMission` /
 * `missionVerdictState` / `verifiedLine`, never hand-typed.
 */
describe("answerFounderQueryEdge — undecided verdicts do not read as absence", () => {
  it("1. INCONCLUSIVE never prints as 'no independent Verdict' — the load-bearing doesNotMatch", () => {
    const card = buildCard({ id: "m-inc-1", status: "completed" }, { passed: false, verdict: "INCONCLUSIVE" });
    const out = fq.answerFounderQueryEdge("what happened overnight?", { mission_cards: [card] });
    assert.doesNotMatch(out.answer, /No independent Verdict in this window/);
    assert.match(out.answer, /came back INCONCLUSIVE — the verifier could not decide/);
  });

  it("2. ABANDONED gets its own sentence, not the INCONCLUSIVE one — cross-surface pin against employee-chat.ts:328", () => {
    const card = buildCard({ id: "m-aband-1", status: "completed" }, { passed: false, verdict: "ABANDONED" });
    const out = fq.answerFounderQueryEdge("what happened overnight?", { mission_cards: [card] });
    assert.match(out.answer, /came back ABANDONED — the attempt stopped and the work was not graded/);
    assert.doesNotMatch(out.answer, /could not decide/);
    // The Brief and the employee chat settled on the same words the same day
    // (`_shared/os-brief-edge.ts:146-148`); a divergence here means the two
    // surfaces have started telling the founder different stories about the
    // same row.
    assert.match(
      chat.formatStoredVerdictChat({ passed: false, verdict: "ABANDONED" }),
      /attempt stopped and the work was not graded/,
    );
  });

  it("3. downward-only: an undecided window may never move the PASS or FAIL count", () => {
    const windows = {
      inconclusive: buildCard({ id: "m-3a", status: "completed" }, { passed: false, verdict: "INCONCLUSIVE" }),
      abandoned: buildCard({ id: "m-3b", status: "completed" }, { passed: false, verdict: "ABANDONED" }),
      unbound: buildCard({ id: "m-3c", status: "completed" }, { unbound: true, passed: true }),
      says_nothing: buildCard({ id: "m-3d", status: "completed" }, { passed: "maybe" }),
    };
    for (const [name, card] of Object.entries(windows)) {
      const out = fq.answerFounderQueryEdge("what happened overnight?", { mission_cards: [card] });
      assert.match(out.answer, /0 PASS and 0 FAIL/, `window "${name}" must not move either count`);
    }
  });

  it("4. ordering, not just presence: INCONCLUSIVE is named before 'reported completed'", () => {
    const card = buildCard({ id: "m-order-1", status: "completed" }, { passed: false, verdict: "INCONCLUSIVE" });
    const out = fq.answerFounderQueryEdge("what happened overnight?", { mission_cards: [card] });
    const iInconclusive = out.answer.indexOf("INCONCLUSIVE");
    const iCompleted = out.answer.indexOf("reported completed");
    assert.ok(iInconclusive >= 0 && iCompleted >= 0, "both sentences must be present to compare their order");
    assert.ok(
      iInconclusive < iCompleted,
      "a 'does it contain the number' test would not catch a swap of these two sentences",
    );
  });

  it("5. the read-failed window must not assert an absence it could not read", () => {
    const card = buildCard({ id: "m-read-failed-1", status: "completed" }, null, { ok: false });
    const overnight = fq.answerFounderQueryEdge("what happened overnight?", { mission_cards: [card] });
    assert.match(overnight.answer, /could not be looked up at all/);
    assert.doesNotMatch(overnight.answer, /No independent Verdict/);

    const failArm = fq.answerFounderQueryEdge("why did it fail?", { mission_cards: [card] });
    assert.doesNotMatch(
      failArm.answer,
      /No FAIL Verdict and no failed\/refused mission on the record/,
      "the verdicts read did not complete — this arm may not claim to know there was no FAIL",
    );
  });

  it("6. the verbatim control sentences survive a clean window", () => {
    const emptyOvernight = fq.answerFounderQueryEdge("what happened overnight?", { mission_cards: [] });
    assert.match(emptyOvernight.answer, /No independent Verdict in this window — completed is not PASS/);

    const emptyFail = fq.answerFounderQueryEdge("what failed?", { mission_cards: [] });
    assert.match(
      emptyFail.answer,
      /Nothing failed on the record in this window — no FAIL Verdict and no failed\/refused mission\./,
    );
  });

  it("7. verdict_says_nothing is reachable only through verdict_state, never verified_line", () => {
    const card = buildCard({ id: "m-says-nothing-1", status: "completed" }, { passed: "maybe" });
    assert.equal(card.verified_line, null, "a row whose passed is neither true nor false carries no line at all");
    const out = fq.answerFounderQueryEdge("what happened overnight?", { mission_cards: [card] });
    // Deliberately NOT asserting which sentence names it — `edge-hand` flagged
    // that `verdict_says_nothing` currently prints the same wording as a
    // verifier's own INCONCLUSIVE as an open judgement call (copy, not
    // derivation) for `honesty-auditor` to rule on. What this pins is that the
    // row is not silently dropped, and specifically that it is found through
    // `verdict_state` — a reader keyed off `verified_line` would miss it
    // outright, since `verified_line` is null for this row.
    assert.ok(
      out.citations.some((c) => c.type === "mission" && c.id === "m-says-nothing-1"),
      "a row whose passed is neither true nor false must still be cited, found via verdict_state",
    );
    assert.match(out.answer, /0 PASS and 0 FAIL/);
  });
});

describe("founder_query wiring", () => {
  it("workspace shares os/brief load and answers founder_query", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /action === "os" \|\| action === "brief" \|\| action === "founder_query"/);
    assert.match(src, /answerFounderQueryEdge/);
    assert.match(src, /brain: latestDeliberation/);
    assert.doesNotMatch(src, /Chain complete/);
  });
});

describe("a Judgment queue that could not be read is not an empty one", () => {
  /* The producer already got §38 right: `workspace/index.ts` writes
   * `{ omitted: true, reason: judgment_source }` when the approvals read
   * FAILS. This consumer erased it. `FounderQueryCtx.judgment` was typed
   * `{ count?: unknown }`, which cannot represent the sentinel, so
   * `asCount(ctx.judgment?.count)` read `undefined` -> 0, and a founder asking
   * what needs them was told:
   *
   *     "Nothing in Judgment needs you right now."
   *
   * for a read that failed. `deno check` had been reporting the type half of
   * this as TS2322 at workspace/index.ts:6420 the whole time, alongside three
   * cosmetic errors, and nothing gated it. */

  const OMITTED = { judgment: { omitted: true, reason: "approvals" }, judgment_source: "approvals" };

  it("the direct question answers Unknown, not nothing", () => {
    const out = fq.answerFounderQueryEdge("what needs you?", OMITTED);
    assert.match(out.answer, /^Unknown/);
    assert.doesNotMatch(out.answer, /Nothing in Judgment/);
    assert.match(out.answer, /not an empty queue/);
  });

  it("it names why, so Unknown is not a shrug", () => {
    assert.match(fq.answerFounderQueryEdge("judgment", OMITTED).answer, /\(approvals\)/);
  });

  it("the queue is still cited when it could not be read", () => {
    const out = fq.answerFounderQueryEdge("what needs you?", OMITTED);
    assert.ok(out.citations.some((c) => c.type === "judgment"));
  });

  it("the fallback summary says so instead of dropping the clause", () => {
    const out = fq.answerFounderQueryEdge("which company should I focus on?", {
      ...OMITTED, management: { state: "no_objectives", live_objectives: 0 },
    });
    assert.match(out.answer, /Judgment could not be read/);
    assert.doesNotMatch(out.answer, /decision\(s\) need you/);
  });

  it("a MEASURED empty queue still says nothing needs you — the honest zero", () => {
    /* Rule 11: what makes this stop being a check. If the guard fired on every
     * empty queue it would prove nothing about the sentinel. */
    const out = fq.answerFounderQueryEdge("what needs you?", {
      judgment: { count: 0 }, judgment_source: "approvals",
    });
    assert.match(out.answer, /Nothing in Judgment needs you right now\./);
  });

  it("a measured non-empty queue is unchanged", () => {
    const out = fq.answerFounderQueryEdge("what needs you?", {
      judgment: { count: 2 }, judgment_source: "approvals",
    });
    assert.match(out.answer, /2 decisions need you\./);
  });
});

describe("the fifth surface: a roster that did not load is not an empty company", () => {
  /* Same defect as the judgment sentinel above, one arm down. `asCount`
   * coerces a non-finite to 0 and `!d.staffed` is true for null, so a FAILED
   * agents read answered "0 of 18 departments staffed. Not staffed: <all
   * eighteen>." — a named list of eighteen accusations off a read that never
   * happened. The `!ctx.departments` arm catches an ABSENT block; it cannot
   * catch a PRESENT block whose counts were never measured, which is exactly
   * what os-brief-edge.ts now emits (`staffed: null`, `roster_read: false`). */
  const DEPTS = [
    { id: "engineering", name: "Engineering", staffed: null },
    { id: "sales", name: "Sales", staffed: null },
  ];
  const UNREAD = {
    departments: {
      departments: DEPTS,
      totals: { staffed: null, departments: 2 },
      roster_read: false,
    },
  };

  it("answers Unknown, not a zero", () => {
    const out = fq.answerFounderQueryEdge("how many departments are staffed?", UNREAD);
    assert.match(out.answer, /Unknown/);
    assert.doesNotMatch(out.answer, /0 of 2/);
  });

  it("does not name a single department as unstaffed", () => {
    const out = fq.answerFounderQueryEdge("which departments are not staffed?", UNREAD);
    assert.doesNotMatch(out.answer, /Engineering/);
    assert.doesNotMatch(out.answer, /Not staffed:/);
  });

  it("says it is not an empty company", () => {
    assert.match(
      fq.answerFounderQueryEdge("departments", UNREAD).answer,
      /not an empty company/,
    );
  });

  it("CONTROL — a MEASURED empty roster still reports the honest zero", () => {
    /* Rule 11. If the guard fired here too it would prove nothing: a company
     * that read fine and has nobody hired really is 0 of 2. */
    const out = fq.answerFounderQueryEdge("how many departments are staffed?", {
      departments: {
        departments: [{ id: "engineering", name: "Engineering", staffed: false }],
        totals: { staffed: 0, departments: 2 },
        roster_read: true,
      },
    });
    assert.match(out.answer, /0 of 2 departments staffed\./);
    assert.match(out.answer, /Not staffed: Engineering\./);
  });

  it("CONTROL — a measured staffed roster is unchanged", () => {
    const out = fq.answerFounderQueryEdge("departments", {
      departments: {
        departments: [{ id: "engineering", name: "Engineering", staffed: true }],
        totals: { staffed: 1, departments: 1 },
        roster_read: true,
      },
    });
    assert.match(out.answer, /1 of 1 departments staffed\./);
  });

  it("CONTROL — an absent block still uses the older sentence", () => {
    assert.match(
      fq.answerFounderQueryEdge("departments", {}).answer,
      /Departments are Unknown — the snapshot did not load them\./,
    );
  });
});
