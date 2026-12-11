/**
 * A GRADE THAT DEPENDED ON THE ORDER THE ROWS CAME BACK IN — §38, §19.
 *
 * `buildMorningBrief` keyed its verdicts with
 * `new Map(verdicts.map((v) => [v.mission_id, v]))`. In a Map built that way the
 * LAST row in input order wins. So a mission with a FAIL at attempt 1 and a PASS
 * at attempt 2 graded whichever way the query happened to return them, and
 * nothing in the function said which way that was.
 *
 * MEASURED AT HEAD (89738bf) BEFORE THE FIX, one mission, two Verdict rows, the
 * same two rows in the two possible orders:
 *
 *   [fail@1, pass@2]  → pill PASS   stats.verified_hours 6.5
 *   [pass@2, fail@1]  → pill FAIL   stats.verified_hours null
 *
 * One row of evidence, two headlines. The pills had carried this since they were
 * written; the HOURS inherited it the day `verifiedHoursWithSource` began
 * grading through `missionVerdict` off that same map — after which the number the
 * company sells could move because a database returned two rows in a different
 * order. `buildTeamView` and `buildMissionControl` built the identical map and
 * had the identical defect.
 *
 * `vuh.js` never did. It sorts by `attempt` and takes the last, because `attempt`
 * is the field the verifier writes. This file holds `os-brief.js` to that same
 * rule — not a similar one — because `buildOSSnapshot` hands ONE `verdicts` array
 * to both, and two rules would let the pill and the VUH block in one payload
 * grade one mission two ways.
 *
 * WHAT EACH TEST'S DISTINGUISHING OBSERVABLE IS: the value that moves if the
 * selection goes back to being positional. Every shuffle test below runs all
 * permutations of its fixture and asserts the set of answers has size one — so
 * it fails on ANY order-dependence, not on the one order somebody thought of.
 *
 * NEGATIVE CONTROLS, EXECUTED (see the block at the bottom): the fixtures are
 * proved to be capable of failing, by running the OLD rule over the same
 * permutations and asserting it produces MORE THAN ONE answer. Without that,
 * every assertion here would also pass against a function that returned a
 * constant.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

import {
  VERDICT_SELECTION,
  buildMissionControl,
  buildMorningBrief,
  buildTeamView,
  missionVerdict,
  selectVerdicts,
  verdictByMissionId,
  OBJECTIVE_BLOCK_TITLES,
} from "../base44/shared/os-brief.js";
import { verifiedUnattendedHours } from "../base44/shared/vuh.js";

const ws = { id: "ws1", name: "Elena Inc" };
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

function completedMission(id = "m1") {
  return {
    id,
    goal: "Ship the auth migration",
    title: "Ship the auth migration",
    status: "completed",
    executor: "cli://claude-code",
    summary: "done",
    created_date: iso(6 * 3600000),
    closed_at: iso(1 * 3600000),
  };
}

/** A runtime snapshot that reports hours and expresses NO opinion on the grade,
 *  so the Verdict rows are the only grader and the selection is the whole
 *  answer. (`verified` absent → `missionVerdict` ignores the snapshot.) */
const hoursStep = (unattended_hours) => ({
  seq: 1,
  kind: "report",
  payload: { runtime_snapshot: { schema: "stwin.report.v1", phase: "done", unattended_hours } },
});

const verdict = (id, { mission_id = "m1", attempt, passed, created_date } = {}) => ({
  id,
  mission_id,
  passed,
  verifier: "ci://github",
  executor: "cli://claude-code",
  ...(attempt === undefined ? {} : { attempt }),
  ...(created_date === undefined ? {} : { created_date }),
});

/** Every ordering of `rows`. Small fixtures on purpose — 4! is 24 briefs. */
function permutations(rows) {
  if (rows.length <= 1) return [rows.slice()];
  const out = [];
  rows.forEach((row, i) => {
    const rest = [...rows.slice(0, i), ...rows.slice(i + 1)];
    for (const tail of permutations(rest)) out.push([row, ...tail]);
  });
  return out;
}

/** The set of answers `fn` gives across every ordering of `rows`. */
function answersAcrossOrders(rows, fn) {
  return new Set(permutations(rows).map((order) => JSON.stringify(fn(order))));
}

function briefFor(verdicts, { missions = [completedMission()], stepsByMission = {} } = {}) {
  return buildMorningBrief({
    workspace: ws, missions, approvals: [], verdicts, stepsByMission, windowHours: 24,
  });
}

/* ── the defect itself ────────────────────────────────────────────────────── */

describe("shuffling the rows does not move the number", () => {
  /* One mission, a FAIL then a PASS. Under the old rule this pair was the
   * coin flip: 2 orders, 2 different headlines. */
  const FAIL_THEN_PASS = [
    verdict("v-fail", { attempt: 1, passed: false }),
    verdict("v-pass", { attempt: 2, passed: true }),
  ];
  const steps = { m1: [hoursStep(6.5)] };

  test("the pill is one word in every ordering", () => {
    const seen = answersAcrossOrders(FAIL_THEN_PASS, (order) => {
      const h = briefFor(order, { stepsByMission: steps }).highlights.find((x) => x.mission_id === "m1");
      return { label: h.label, verified: h.verified, verdict_source: h.verdict_source };
    });
    assert.equal(seen.size, 1, `the pill moved with row order: ${[...seen].join(" vs ")}`);
    assert.deepEqual(JSON.parse([...seen][0]), {
      label: "PASS", verified: true, verdict_source: "verdict",
    }, "attempt 2 passed — the retry supersedes the failure it was a retry of");
  });

  test("THE HEADLINE NUMBER is one number in every ordering", () => {
    /* The distinguishing observable. This is the field the company sells, and
     * before the fix it read 6.5 or null depending on nothing but position. */
    const seen = answersAcrossOrders(FAIL_THEN_PASS, (order) => {
      const b = briefFor(order, { stepsByMission: steps });
      return {
        hours: b.stats.verified_hours,
        source: b.stats.verified_hours_source,
        withheld: b.stats.verified_hours_withheld_ungraded,
      };
    });
    assert.equal(seen.size, 1, `verified_hours moved with row order: ${[...seen].join(" vs ")}`);
    assert.deepEqual(JSON.parse([...seen][0]), {
      hours: 6.5, source: "runtime_snapshot:stwin.report.v1 × 1", withheld: 0,
    });
  });

  test("and the rule runs the other way too — a later attempt WITHDRAWS a pass", () => {
    /* Not a test that PASS always wins. `vuh.js` counts exactly this shape as
     * `verdict_contradicted`; the brief must agree that the mission now reads
     * FAIL and that its hours are not sold. */
    const passThenFail = [
      verdict("v-pass", { attempt: 1, passed: true }),
      verdict("v-fail", { attempt: 2, passed: false }),
    ];
    const seen = answersAcrossOrders(passThenFail, (order) => {
      const b = briefFor(order, { stepsByMission: steps });
      const h = b.highlights.find((x) => x.mission_id === "m1");
      return { label: h.label, hours: b.stats.verified_hours, withheld: b.stats.verified_hours_withheld_ungraded };
    });
    assert.equal(seen.size, 1, `withdrawal moved with row order: ${[...seen].join(" vs ")}`);
    assert.deepEqual(JSON.parse([...seen][0]), { label: "FAIL", hours: null, withheld: 1 });
  });

  test("four verdicts across two missions — 24 orderings, one brief", () => {
    const rows = [
      verdict("a1", { mission_id: "m1", attempt: 1, passed: false }),
      verdict("a2", { mission_id: "m1", attempt: 2, passed: true }),
      verdict("b1", { mission_id: "m2", attempt: 1, passed: true }),
      verdict("b2", { mission_id: "m2", attempt: 2, passed: false }),
    ];
    const missions = [completedMission("m1"), completedMission("m2")];
    const stepsByMission = { m1: [hoursStep(4)], m2: [hoursStep(3)] };
    const seen = answersAcrossOrders(rows, (order) => {
      const b = buildMorningBrief({
        workspace: ws, missions, approvals: [], verdicts: order, stepsByMission, windowHours: 24,
      });
      return {
        hours: b.stats.verified_hours,
        pills: b.highlights.map((h) => [h.mission_id, h.label]).sort(),
      };
    });
    assert.equal(seen.size, 1, `two missions disagreed across orderings: ${[...seen].join(" vs ")}`);
    const only = JSON.parse([...seen][0]);
    assert.equal(only.hours, 4, "m1 passed on retry, m2 was withdrawn on retry");
    assert.deepEqual(only.pills, [["m1", "PASS"], ["m2", "FAIL"]]);
  });

  test("the team view and the mission cards shuffle-stable too", () => {
    /* All three builders keyed verdicts the same wrong way, so all three are
     * held to the same standard. `confidence` on a mission card is numbered off
     * the Verdict row, which is why it moves if the selection does. */
    const missions = [completedMission()];
    const team = answersAcrossOrders(FAIL_THEN_PASS, (order) => (
      buildTeamView(missions, [], steps, order).map((c) => [c.mission_id, c.confidence])
    ));
    assert.equal(team.size, 1, `buildTeamView moved with row order: ${[...team].join(" vs ")}`);

    const cards = answersAcrossOrders(FAIL_THEN_PASS, (order) => (
      buildMissionControl(missions, steps, order, []).map((c) => ({
        id: c.mission_id, confidence: c.confidence, source: c.confidence_source,
      }))
    ));
    assert.equal(cards.size, 1, `buildMissionControl moved with row order: ${[...cards].join(" vs ")}`);
  });
});

/* ── the same rule as vuh.js, not a similar one ───────────────────────────── */

describe("os-brief.js and vuh.js take the same row", () => {
  test("one payload, one grade — the pill and the VUH block agree, in every ordering", () => {
    /* `buildOSSnapshot` passes ONE `verdicts` array to both. If the two files
     * select differently, a founder reads PASS on a card above a `vuh` block
     * that did not count the mission — and neither number is wrong on its own. */
    const rows = [
      verdict("v1", { attempt: 1, passed: false }),
      verdict("v2", { attempt: 2, passed: true }),
      verdict("v3", { attempt: 3, passed: false }),
    ];
    const missions = [completedMission()];
    const stepsByMission = { m1: [hoursStep(6.5)] };

    for (const order of permutations(rows)) {
      const brief = buildMorningBrief({
        workspace: ws, missions, approvals: [], verdicts: order, stepsByMission, windowHours: 24,
      });
      const vuh = verifiedUnattendedHours({ missions, stepsByMission, verdicts: order });
      const pill = brief.highlights.find((h) => h.mission_id === "m1");

      assert.equal(pill.label, "FAIL", "attempt 3 failed — it is the standing grade");
      assert.equal(
        pill.verified === true, vuh.missions_with_hours > 0,
        "the pill and the VUH block disagreed about one mission in one payload",
      );
      assert.equal(brief.stats.verified_hours, vuh.hours, "two hours figures, one set of rows");
      assert.equal(vuh.hours, null);
    }
  });

  test("NEGATIVE CONTROL — the same harness sees them AGREE on a pass", () => {
    /* Otherwise the test above proves only that both files return nothing. */
    const rows = [
      verdict("v1", { attempt: 1, passed: false }),
      verdict("v2", { attempt: 2, passed: true }),
    ];
    const missions = [completedMission()];
    const stepsByMission = { m1: [hoursStep(6.5)] };
    for (const order of permutations(rows)) {
      const brief = buildMorningBrief({
        workspace: ws, missions, approvals: [], verdicts: order, stepsByMission, windowHours: 24,
      });
      const vuh = verifiedUnattendedHours({ missions, stepsByMission, verdicts: order });
      assert.equal(brief.highlights.find((h) => h.mission_id === "m1").label, "PASS");
      assert.equal(brief.stats.verified_hours, 6.5);
      assert.equal(vuh.hours, 6.5);
      assert.equal(vuh.missions_verified, 1);
    }
  });

  test("a verdict with no `attempt` never supersedes one that has it", () => {
    /* `attempt` is not in the Verdict schema's `required`, so rows without it
     * exist. `vuh.js` coerces the absence to 0, below every numbered row; this
     * asserts `os-brief.js` coerces it the same way rather than treating a bare
     * row as the newest thing it has seen. */
    const rows = [
      verdict("v-old", { passed: false }), // no attempt
      verdict("v-new", { attempt: 1, passed: true }),
    ];
    const seen = answersAcrossOrders(rows, (order) => selectVerdicts(order).get("m1").verdict_id);
    assert.equal(seen.size, 1);
    assert.equal(JSON.parse([...seen][0]), "v-new");
  });
});

/* ── the tie-break, and it says when it had to be used ────────────────────── */

describe("two rows at one attempt still resolve to one row", () => {
  test("`created_date` decides, and the rule names itself", () => {
    /* Sorting on `attempt` alone is a total order only while the attempts
     * differ — `Array.prototype.sort` is stable, so a tie falls back to input
     * position, which is the same defect one field in.
     *
     * THE IDS ARE CHOSEN TO CONTRADICT THE DATES. `v-a` was written LAST and
     * sorts FIRST by id; `v-z` was written first and sorts last. So a
     * comparator that skipped straight to the `id` tie-break would take `v-z`
     * and this test would notice — which the first draft of this fixture did
     * not, because its ids happened to agree with its timestamps and the
     * mutation that deleted the date comparator stayed green. */
    const rows = [
      verdict("v-z", { attempt: 1, passed: true, created_date: iso(5 * 3600000) }),
      verdict("v-a", { attempt: 1, passed: false, created_date: iso(2 * 3600000) }),
    ];
    const seen = answersAcrossOrders(rows, (order) => {
      const chosen = selectVerdicts(order).get("m1");
      return { id: chosen.verdict_id, rule: chosen.rule, disagreed: chosen.disagreed };
    });
    assert.equal(seen.size, 1, `a tied attempt fell back to input order: ${[...seen].join(" vs ")}`);
    assert.deepEqual(JSON.parse([...seen][0]), {
      id: "v-a", rule: VERDICT_SELECTION.LATEST_CREATED, disagreed: true,
    }, "the newest row wins on date, not the last one alphabetically");
  });

  test("a row that says WHEN outranks one that does not", () => {
    /* Same shape: `v-a` carries a timestamp and sorts first by id, `v-z` carries
     * none. A comparator that fell through to `id` would take `v-z` — a verdict
     * that cannot say when it was written outranking one that can. */
    const rows = [
      verdict("v-z", { attempt: 1, passed: false }),
      verdict("v-a", { attempt: 1, passed: true, created_date: iso(2 * 3600000) }),
    ];
    const seen = answersAcrossOrders(rows, (order) => selectVerdicts(order).get("m1").verdict_id);
    assert.equal(seen.size, 1);
    assert.equal(JSON.parse([...seen][0]), "v-a");
  });

  test("everything tied — `id` decides, and the payload admits that is why", () => {
    /* Two verdicts at one attempt with one timestamp is a row-writing bug
     * upstream. The selection cannot fix it; it can refuse to answer it
     * differently on two page loads, and say which case it is in. */
    const at = iso(3 * 3600000);
    const rows = [
      verdict("v-a", { attempt: 1, passed: true, created_date: at }),
      verdict("v-b", { attempt: 1, passed: false, created_date: at }),
    ];
    const seen = answersAcrossOrders(rows, (order) => {
      const chosen = selectVerdicts(order).get("m1");
      return { id: chosen.verdict_id, rule: chosen.rule };
    });
    assert.equal(seen.size, 1);
    assert.deepEqual(JSON.parse([...seen][0]), {
      id: "v-b", rule: VERDICT_SELECTION.VERDICT_ID,
    });
  });

  test("no `created_date` at all is still deterministic, and does not CLAIM a date decided", () => {
    /* THE BUG THIS FILE FOUND IN ITS OWN FIX. The first version computed the
     * reason at the call site with `Date.parse(a) !== Date.parse(b)`; with no
     * timestamps that is `NaN !== NaN`, which is `true`, so a pair no clock
     * could separate reported `latest_created_date` as the reason it was
     * ordered. The selection was right and its stated provenance was invented —
     * a `*_source` naming a comparison nobody could make, which is the exact
     * flattering default §38 forbids.
     *
     * The distinguishing observable is `rule`, not `verdict_id`: the row taken
     * was correct either way, which is why only an assertion on the REASON
     * catches it. */
    const rows = [
      verdict("v-b", { attempt: 2, passed: false }),
      verdict("v-a", { attempt: 2, passed: true }),
    ];
    const seen = answersAcrossOrders(rows, (order) => {
      const chosen = selectVerdicts(order).get("m1");
      return { id: chosen.verdict_id, rule: chosen.rule };
    });
    assert.equal(seen.size, 1);
    assert.deepEqual(JSON.parse([...seen][0]), {
      id: "v-b", rule: VERDICT_SELECTION.VERDICT_ID,
    }, "id ordering decided it, and the payload must say that is what happened");
  });
});

/* ── how do you know ──────────────────────────────────────────────────────── */

describe("the payload can say which verdict was taken and why", () => {
  const rows = [
    verdict("v-fail", { attempt: 1, passed: false }),
    verdict("v-pass", { attempt: 2, passed: true }),
  ];

  test("the brief highlight carries the selection beside the pill", () => {
    const h = briefFor(rows, { stepsByMission: { m1: [hoursStep(6.5)] } })
      .highlights.find((x) => x.mission_id === "m1");
    assert.deepEqual(h.verdict_selection, {
      verdict_id: "v-pass",
      attempt: 2,
      rule: VERDICT_SELECTION.LATEST_ATTEMPT,
      considered: 2,
      superseded: [{ id: "v-fail", attempt: 1, passed: false }],
      disagreed: true,
    });
    // The row itself never travels — a Verdict names the failures and is as
    // private as the mission.
    assert.equal("verdict" in h.verdict_selection, false);
  });

  test("a mission nobody graded carries no selection rather than an empty one", () => {
    const h = briefFor([], { stepsByMission: { m1: [hoursStep(6.5)] } })
      .highlights.find((x) => x.mission_id === "m1");
    assert.equal(h.label, "UNVERIFIED");
    assert.equal(
      h.verdict_selection, null,
      "an empty selection would claim rows were weighed; none were loaded",
    );
  });

  test("one verdict says so, and does not report a disagreement it did not have", () => {
    const chosen = selectVerdicts([verdict("v1", { attempt: 1, passed: true })]).get("m1");
    assert.equal(chosen.rule, VERDICT_SELECTION.SOLE);
    assert.equal(chosen.considered, 1);
    assert.deepEqual(chosen.superseded, []);
    assert.equal(chosen.disagreed, false);
  });

  test("two verdicts that AGREE are not reported as a disagreement", () => {
    /* `disagreed` is what earns the founder's attention. A retry of the
     * plumbing that passed twice is not a contradiction, and flagging it would
     * make the field mean "more than one row" instead of what it says. */
    const chosen = selectVerdicts([
      verdict("v1", { attempt: 1, passed: true }),
      verdict("v2", { attempt: 2, passed: true }),
    ]).get("m1");
    assert.equal(chosen.considered, 2);
    assert.equal(chosen.disagreed, false);
    assert.equal(chosen.rule, VERDICT_SELECTION.LATEST_ATTEMPT);
  });

  test("the mission card names the row its confidence was numbered from", () => {
    const card = buildMissionControl([completedMission()], { m1: [hoursStep(6.5)] }, rows, [])[0];
    assert.equal(card.verdict_selection.verdict_id, "v-pass");
    assert.equal(card.verdict_selection.disagreed, true);
    assert.equal(card.confidence_source != null, true);
  });

  test("the flat view and the explained view select the same row", () => {
    // Two exported readers, one derivation. A second grouping loop is how the
    // builders drifted from `vuh.js` in the first place.
    for (const order of permutations(rows)) {
      assert.equal(verdictByMissionId(order).get("m1").id, selectVerdicts(order).get("m1").verdict_id);
    }
  });

  test("selection is a filter, not a grader — the ledger-binding rule survives it", () => {
    /* An unbound pass is a claim. Selecting it does not promote it; only
     * `missionVerdict` decides, and it still refuses. */
    const unbound = {
      ...verdict("v-unbound", { attempt: 2, passed: true }),
      results: [{ id: "ledger-binding", passed: false, actual: "UNBOUND — no chain cited" }],
    };
    const rowsWithUnbound = [verdict("v-fail", { attempt: 1, passed: false }), unbound];
    const chosen = selectVerdicts(rowsWithUnbound).get("m1");
    assert.equal(chosen.verdict_id, "v-unbound");
    assert.equal(
      missionVerdict(completedMission(), { verdict: chosen.verdict }).label, "UNVERIFIED",
      "a pass citing no chain is a claim, and selecting it must not make it a grade",
    );
    const b = briefFor(rowsWithUnbound, { stepsByMission: { m1: [hoursStep(6.5)] } });
    assert.equal(b.stats.verified_hours, null);
    assert.equal(b.stats.verified_hours_withheld_ungraded, 1);
  });
});

/* ── negative controls, so none of the above is vacuous ───────────────────── */

describe("NEGATIVE CONTROLS — the fixtures above can fail", () => {
  const FAIL_THEN_PASS = [
    verdict("v-fail", { attempt: 1, passed: false }),
    verdict("v-pass", { attempt: 2, passed: true }),
  ];

  test("the OLD rule, run over the same permutations, gives more than one answer", () => {
    /* THE CONTROL FOR THE WHOLE FILE. `new Map(verdicts.map(...))` is the exact
     * expression that shipped; run here so "the answers have size one" is a
     * measurement of the fix and not of a fixture that could never vary. */
    const oldRule = (order) => {
      const byMission = new Map(order.map((v) => [v.mission_id, v]));
      return missionVerdict(completedMission(), { verdict: byMission.get("m1") }).label;
    };
    const seen = answersAcrossOrders(FAIL_THEN_PASS, oldRule);
    assert.equal(seen.size, 2, "the fixture no longer exercises the defect it was written for");
    assert.deepEqual([...seen].map((s) => JSON.parse(s)).sort(), ["FAIL", "PASS"]);
  });

  test("the permutation helper really permutes", () => {
    assert.equal(permutations([1, 2]).length, 2);
    assert.equal(permutations([1, 2, 3]).length, 6);
    assert.equal(permutations([1, 2, 3, 4]).length, 24);
    assert.equal(new Set(permutations([1, 2, 3]).map(String)).size, 6);
  });

  test("`answersAcrossOrders` can return a set bigger than one", () => {
    // Otherwise every `assert.equal(seen.size, 1)` above is trivially true.
    assert.equal(answersAcrossOrders([1, 2], (order) => order[0]).size, 2);
    assert.equal(answersAcrossOrders([1, 2], () => "constant").size, 1);
  });

  test("the brief still tells PASS from FAIL at all", () => {
    // A selection that always returned the failing row would satisfy every
    // stability assertion in this file.
    const steps = { m1: [hoursStep(6.5)] };
    assert.equal(
      briefFor([verdict("v", { attempt: 1, passed: true })], { stepsByMission: steps })
        .highlights.find((h) => h.mission_id === "m1").label, "PASS",
    );
    assert.equal(
      briefFor([verdict("v", { attempt: 1, passed: false })], { stepsByMission: steps })
        .highlights.find((h) => h.mission_id === "m1").label, "FAIL",
    );
  });

  test("malformed rows are dropped, not selected", () => {
    assert.equal(selectVerdicts(null).size, 0);
    assert.equal(selectVerdicts([{ passed: true }]).size, 0, "no mission_id — belongs to nothing");
    assert.equal(selectVerdicts([verdict("v", { attempt: 1, passed: true })]).size, 1);
  });
});

/* ── the free-plan counter, described as what it counts ───────────────────── */

test("the blocked-objective card no longer calls a mission start a verified run", () => {
  /* `billing.js` meters `started_run`, moved at enqueue, and
   * `usageForWorkspace` declares `verification_consulted: false`. `freeCapReason()`
   * was corrected and pinned by a test; this sentence carried the same untrue
   * word on the objective's blocked card and was not corrected with it. */
  const title = OBJECTIVE_BLOCK_TITLES.billing;
  assert.equal(
    /verified/i.test(title), false,
    "the cap counts mission starts; calling them verified runs sells a grade nobody gave",
  );
  assert.match(title, /starts/, "and it must still name the unit that ran out");
});
