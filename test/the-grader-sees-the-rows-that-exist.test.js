/**
 * THE ROWS THE GRADER SEES ARE THE ROWS THAT EXIST — §38, §19.
 *
 * The lane before this one made verdict selection deterministic. It replaced
 * three copies of `new Map(verdicts.map(...))` — where the last row in input
 * order silently wins — with one `selectVerdicts()` whose rule is highest
 * `attempt`, and stamped `verdict_selection` on every card so a caller can ask
 * which row was taken and why. All of that was right, and all of it sat
 * downstream of a loader that had already chosen:
 *
 *     os-snapshot.js:233   Verdict.filter({ mission_id: id }, "-created_date", 1)
 *
 * Newest by WRITE time, limit ONE. So the selection was deterministic over a set
 * that a different rule had already narrowed to a single row. The two rules are
 * the same row only while verdicts are written in attempt order, which they are
 * not when a verdict is backfilled or when `report/entry.js`'s repair path mints
 * one after the fact for a mission that closed without one.
 *
 * MEASURED IN LIVE PRODUCTION, 2026-08-11. A real mission's card read:
 *
 *     rule=sole_verdict  attempt=1  considered=1  disagreed=false
 *
 * `considered` is the field that answers "how many verdicts existed". It was
 * pinned at one by the query, for every mission, forever. A provenance field can
 * only ever be honest about the set it was handed.
 *
 * The same one-row read appeared at `workspace/entry.js`'s `mission_detail` and
 * at `advance/entry.js`, and the third is the one that changes what gets BUILT
 * rather than what gets displayed: `lastVerdict` is handed to `promptFor`, so a
 * worker could be sent back to fix a superseded failure.
 *
 * WHAT EACH TEST'S DISTINGUISHING OBSERVABLE IS: the value that moves back if
 * the loader goes back to `("-created_date", 1)`. Several tests below RUN the
 * old loader over the same fixture and assert it gives the wrong answer — the
 * production reading above is reproduced from a fixture rather than quoted, so
 * "considered is 3 now" is a measurement of the fix and not of a fixture that
 * could never have said otherwise.
 *
 * NEGATIVE CONTROLS, EXECUTED. On 2026-08-11 the source was mutated four ways
 * and the suite re-run against each; counts are recorded at the bottom of this
 * file, and the source was restored byte-identical afterwards.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  VERDICT_CAP,
  loadVerdictsForMissions,
  loadWorkspaceOSData,
} from "../base44/shared/os-snapshot.js";
import {
  VERDICT_SELECTION,
  buildMissionControl,
  selectVerdicts,
  verdictsByMissionOrdered,
  verifiedHoursFromMissions,
} from "../base44/shared/os-brief.js";
import { verifiedUnattendedHours } from "../base44/shared/vuh.js";
import { BILLING_LOAD_CAPS } from "../base44/shared/billing.js";

const src = (rel) => readFileSync(new URL(`../base44/${rel}`, import.meta.url), "utf8");
const OS_SNAPSHOT_SRC = src("shared/os-snapshot.js");
const OS_BRIEF_SRC = src("shared/os-brief.js");
const WORKSPACE_SRC = src("functions/workspace/entry.js");
const ADVANCE_SRC = src("functions/advance/entry.js");

const ws = {
  id: "ws1",
  name: "Elena Inc",
  owner_email: "e@x.com",
  member_emails: ["e@x.com"],
  acl_epoch: 0,
};

const mission = (id = "m1") => ({
  id,
  workspace_id: "ws1",
  owner_email: "e@x.com",
  workspace_member_emails: ["e@x.com"],
  goal: "Ship the auth migration",
  title: "Ship the auth migration",
  status: "completed",
  executor: "cli://claude-code",
  acl_epoch: 0,
  created_date: new Date(Date.now() - 6 * 3600000).toISOString(),
  closed_at: new Date(Date.now() - 3600000).toISOString(),
});

/**
 * A RETRY SERIES WRITTEN OUT OF ATTEMPT ORDER — which is the whole point.
 *
 * `created_date` descends as `attempt` ascends, so newest-written is attempt 1
 * and highest-attempt is the OLDEST row. This is what a backfill or a repaired
 * verdict looks like, and it is the only shape where the loader's rule and the
 * selector's rule name different rows. A fixture written in attempt order would
 * pass against both loaders and prove nothing.
 */
const backfilled = (missionId = "m1", n = 3) => (
  Array.from({ length: n }, (_, i) => {
    const attempt = i + 1;
    return {
      id: `${missionId}-v${attempt}`,
      mission_id: missionId,
      attempt,
      passed: attempt === n,
      verifier: "ci://github",
      executor: "cli://claude-code",
      created_date: new Date(Date.UTC(2026, 7, 20 - attempt)).toISOString(),
    };
  })
);

/** A snapshot that reports hours and expresses no opinion, so the Verdict rows
 *  are the only grader and the selection is the whole answer. */
const hoursStep = (unattended_hours) => ({
  seq: 1,
  kind: "report",
  payload: { runtime_snapshot: { schema: "stwin.report.v1", phase: "done", unattended_hours } },
});

/** A service-role client over fixed rows. `filter` honours the sort key and the
 *  limit, because those two arguments ARE the defect under test. */
function fakeSr(rows) {
  const table = (list) => ({
    async get() { return null; },
    async filter(q = {}, sort = "-created_date", limit = 50) {
      const desc = sort.startsWith("-");
      const key = sort.replace(/^[-+]/, "");
      return list
        .filter((r) => Object.entries(q).every(([k, v]) => (
          v && typeof v === "object" && !Array.isArray(v) ? true : r[k] === v
        )))
        .sort((a, b) => {
          const x = a?.[key], y = b?.[key];
          const cmp = x === y ? 0 : x > y ? 1 : -1;
          return desc ? -cmp : cmp;
        })
        .slice(0, limit)
        .map((r) => ({ ...r }));
    },
  });
  return {
    entities: {
      Workspace: { get: async () => ws },
      Mission: table(rows.missions || []),
      Approval: table([]),
      Verdict: table(rows.verdicts || []),
      Step: table([]),
      Agent: table([]),
    },
  };
}

/** THE LOADER THAT SHIPPED, run so the fixtures can be shown to fail. */
async function oldLoader(sr, missionIds) {
  const lists = await Promise.all(missionIds.map((id) => (
    sr.entities.Verdict.filter({ mission_id: id }, "-created_date", 1)
  )));
  return lists.flat();
}

/* ── the loader hands over the series ─────────────────────────────────────── */

describe("the set the selector chooses from is the set that exists", () => {
  test("three verdicts on one mission arrive as three verdicts", async () => {
    const verdicts = backfilled("m1", 3);
    const sr = fakeSr({ missions: [mission()], verdicts });

    const out = await loadWorkspaceOSData(sr, "ws1", 24, ws, "e@x.com");
    assert.deepEqual(
      out.verdicts.map((v) => v.id).sort(),
      ["m1-v1", "m1-v2", "m1-v3"],
      "the loader narrowed the set before the selector could see it",
    );
  });

  test("THE PRODUCTION READING — `considered` counts rows, not the query's limit", async () => {
    /* The distinguishing observable, and the exact field the live card got
     * wrong. `considered: 1` with `rule: sole_verdict` was what every mission in
     * the deployed workspace reported, including missions with a retry series. */
    const verdicts = backfilled("m1", 3);
    const sr = fakeSr({ missions: [mission()], verdicts });
    const out = await loadWorkspaceOSData(sr, "ws1", 24, ws, "e@x.com");

    const card = buildMissionControl([mission()], { m1: [hoursStep(6.5)] }, out.verdicts, [])[0];
    assert.equal(card.verdict_selection.considered, 3);
    assert.equal(card.verdict_selection.rule, VERDICT_SELECTION.LATEST_ATTEMPT);
    assert.equal(card.verdict_selection.verdict_id, "m1-v3");
    assert.equal(card.verdict_selection.attempt, 3);
    assert.equal(card.verdict_selection.disagreed, true, "attempt 1 failed and attempt 3 passed");
  });

  test("NEGATIVE CONTROL — the old loader reproduces the live card exactly", async () => {
    /* Without this the test above proves only that `selectVerdicts` counts an
     * array. Run over the SAME fixture, `("-created_date", 1)` returns the
     * lowest attempt — because this series was written out of order — and the
     * card reports the sentence measured in production. */
    const sr = fakeSr({ missions: [mission()], verdicts: backfilled("m1", 3) });
    const narrowed = await oldLoader(sr, ["m1"]);

    const card = buildMissionControl([mission()], { m1: [hoursStep(6.5)] }, narrowed, [])[0];
    assert.equal(card.verdict_selection.considered, 1);
    assert.equal(card.verdict_selection.rule, VERDICT_SELECTION.SOLE);
    assert.equal(card.verdict_selection.attempt, 1);
    assert.equal(card.verdict_selection.disagreed, false);
    assert.equal(
      card.verdict_selection.verdict_id, "m1-v1",
      "the old loader handed over the SUPERSEDED row, and the selection could not tell",
    );
  });

  test("and the grade itself moves, not just the provenance", async () => {
    /* `considered` being wrong would be a reporting bug. The row taken being
     * wrong is a grading bug: attempt 3 passed, attempt 1 failed, and the old
     * loader delivered attempt 1 as the mission's only verdict. */
    const sr = fakeSr({ missions: [mission()], verdicts: backfilled("m1", 3) });
    const full = await loadVerdictsForMissions(sr, ["m1"]);
    const narrowed = await oldLoader(sr, ["m1"]);

    assert.equal(selectVerdicts(full.verdicts).get("m1").verdict.passed, true);
    assert.equal(
      selectVerdicts(narrowed).get("m1").verdict.passed, false,
      "the fixture must actually flip the grade, or the loader change is cosmetic",
    );
  });

  test("many missions keep their own series, and rows nobody may read are dropped", async () => {
    const mine = mission("m1");
    const theirs = { ...mission("m2"), owner_email: "other@x.com", workspace_member_emails: ["other@x.com"] };
    const sr = fakeSr({
      missions: [mine, theirs],
      verdicts: [...backfilled("m1", 3), ...backfilled("m2", 2)],
    });

    const out = await loadWorkspaceOSData(sr, "ws1", 24, ws, "e@x.com");
    const byMission = verdictsByMissionOrdered(out.verdicts);
    assert.equal(byMission.get("m1").length, 3);
    assert.equal(
      byMission.has("m2"), false,
      "a reader who cannot read the mission cannot read its verdicts",
    );
  });
});

/* ── the bound is visible, because a silent one caused this ───────────────── */

describe("the cap says when it bit", () => {
  test("a mission at the ceiling is named, and one below it is not", async () => {
    const over = fakeSr({ missions: [mission()], verdicts: backfilled("m1", VERDICT_CAP + 5) });
    const atCap = await loadVerdictsForMissions(over, ["m1"]);
    assert.equal(atCap.verdicts.length, VERDICT_CAP);
    assert.deepEqual(atCap.truncated_missions, ["m1"]);

    // CONTROL: the same code path reports no truncation when there was none.
    const under = fakeSr({ missions: [mission()], verdicts: backfilled("m1", 3) });
    const room = await loadVerdictsForMissions(under, ["m1"]);
    assert.equal(room.verdicts.length, 3);
    assert.deepEqual(room.truncated_missions, []);
  });

  test("`data_limits` carries it beside the steps and the missions", async () => {
    /* `missions_truncated` and `steps_truncated_missions` were already there.
     * A verdict cap that did not join them would be the same silent narrowing
     * this file exists to remove, one field along. */
    const sr = fakeSr({ missions: [mission()], verdicts: backfilled("m1", VERDICT_CAP + 1) });
    const out = await loadWorkspaceOSData(sr, "ws1", 24, ws, "e@x.com");

    assert.equal(out.data_limits.verdicts_per_mission_cap, VERDICT_CAP);
    assert.equal(out.data_limits.verdicts_loaded, VERDICT_CAP);
    assert.deepEqual(out.data_limits.verdicts_truncated_missions, ["m1"]);
  });

  test("no verdicts is a count of zero, and never a truncation claim", async () => {
    /* §38: "nothing has graded any mission" is a finding about the company.
     * "we did not read them" is an absence. The payload must not blur them. */
    const sr = fakeSr({ missions: [mission()], verdicts: [] });
    const out = await loadWorkspaceOSData(sr, "ws1", 24, ws, "e@x.com");
    assert.equal(out.data_limits.verdicts_loaded, 0);
    assert.deepEqual(out.data_limits.verdicts_truncated_missions, []);

    // An entity that is not deployed has no rows in it, which is a real answer.
    assert.deepEqual(
      await loadVerdictsForMissions({ entities: {} }, ["m1"]),
      { verdicts: [], truncated_missions: [] },
    );
    assert.deepEqual(
      await loadVerdictsForMissions(fakeSr({ verdicts: [] }), []),
      { verdicts: [], truncated_missions: [] },
    );
  });

  test("a FAILING verdict read throws rather than reporting no verdicts", async () => {
    /* The first draft of the loader wrapped the read in `.catch(() => [])`, like
     * every optional entity in `os-snapshot.js`. A verdict is not optional — it
     * is the grader. `missionVerdict` prefers a Verdict's `passed: false` over a
     * snapshot's own `verified: true`, so swallowing the error drops the row
     * that says FAIL and lets the runtime's self-report stand.
     *
     * DISTINGUISHING OBSERVABLE: the card. Below is exactly that mission — a
     * failing verdict over a self-congratulating snapshot — graded both ways. */
    const broken = { entities: { Verdict: { filter: async () => { throw new Error("read failed"); } } } };
    await assert.rejects(() => loadVerdictsForMissions(broken, ["m1"]), /read failed/);

    const failing = { id: "v1", mission_id: "m1", attempt: 1, passed: false, verifier: "ci://github" };
    const boastful = { m1: [{ payload: { runtime_snapshot: { schema: "stwin.report.v1", verified: true, unattended_hours: 6.5 } } }] };
    assert.equal(buildMissionControl([mission()], boastful, [failing], [])[0].verdict_selection.verdict_id, "v1");
    assert.equal(
      verifiedHoursFromMissions([mission()], boastful, new Map([["m1", failing]])), null,
      "the grader said no",
    );
    // CONTROL: lose that row — which is what catching would have done — and the
    // snapshot's own claim becomes the grade, and the hours become sellable.
    assert.equal(verifiedHoursFromMissions([mission()], boastful, new Map()), 6.5);
  });

  test("the ceiling is the one `billing.js` already chose", () => {
    /* `BILLING_LOAD_CAPS` borrows `MISSION_CAP` and `STEP_CAP` from the OS
     * loader and says why: two cap lists over one entity drift, and then the
     * billing page and the dashboard disagree about how much of the company they
     * looked at. `VERDICT_CAP` had no counterpart to borrow when that was
     * written. It does now, and until billing.js imports it this assertion is
     * what makes the drift fail a test instead of shipping. */
    assert.equal(VERDICT_CAP, BILLING_LOAD_CAPS.VERDICT_CAP);
  });
});

/* ── one loader, or it is three rules again ───────────────────────────────── */

describe("the three call sites cannot narrow by a rule the selector does not use", () => {
  /* THE SOURCES WITH THEIR COMMENTARY REMOVED — the trap `test/vuh.test.js`
   * already fell into and documented. Every file changed here deliberately
   * QUOTES the query it removed, because naming the defect is half of recording
   * it, so a scanner run over the raw text finds the fix's own explanation and
   * reports it as the defect. The first draft of this file did exactly that. */
  const code = (source) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const OS_SNAPSHOT = code(OS_SNAPSHOT_SRC);
  const WORKSPACE = code(WORKSPACE_SRC);
  const ADVANCE = code(ADVANCE_SRC);

  /** Every `Verdict.filter(...)` in a source file, with its arguments. */
  const verdictReads = (source) => [...code(source).matchAll(/entities\.Verdict\??\.filter\(([^;]*?)\)\s*[,;)\n]/gs)]
    .map((m) => m[1].replace(/\s+/g, " ").trim());

  /** …that narrow to ONE MISSION, which is the read a grade is selected from. */
  const perMissionReads = (source) => verdictReads(source).filter((r) => /mission_id/.test(r));

  test("exactly one per-mission Verdict read exists, and it is the shared loader's", () => {
    /* THE TEST THE TASK ASKED FOR. A fourth call site, or a fourth rule at an
     * existing one, fails here — including the tempting one-liner
     * `Verdict.filter({mission_id}, "-created_date", 1)` that all three used. */
    const reads = perMissionReads(OS_SNAPSHOT_SRC);
    assert.equal(reads.length, 1, `os-snapshot.js reads Verdict ${reads.length} times: ${reads.join(" | ")}`);
    assert.match(reads[0], /"-created_date", cap/, "the one read must take the cap, not a literal");

    for (const [name, source] of [["workspace/entry.js", WORKSPACE_SRC], ["advance/entry.js", ADVANCE_SRC]]) {
      assert.deepEqual(
        perMissionReads(source), [],
        `${name} must not read one mission's verdicts itself — it has a loader to call`,
      );
      assert.match(code(source), /loadVerdictsForMissions\(sr, \[/, `${name} must call the shared loader`);
      assert.match(code(source), /selectVerdicts\(/, `${name} must select by the shared rule`);
    }
  });

  test("the ONE exemption is named, and it is not a selection", () => {
    /* `ops_snapshot` reads `Verdict.filter({owner_email}, "-created_date", 200)`
     * — every verdict in the workspace, not one mission's. It is exempt because
     * it never picks a standing grade: `buildOpsSnapshot` COUNTS passes and
     * failures, and a tally over all rows is a different question from "which
     * verdict grades this mission". Routing it through the per-mission loader
     * would silently change what it counts.
     *
     * Pinned rather than assumed. If that read ever grows a `mission_id` term,
     * or `ops-snapshot.js` ever starts keying verdicts by mission, this fails
     * and the exemption has to be re-argued. */
    const remaining = verdictReads(WORKSPACE_SRC);
    assert.equal(remaining.length, 1);
    assert.match(remaining[0], /owner_email: ws\.owner_email.*"-created_date", 200/);

    const OPS = code(src("shared/ops-snapshot.js"));
    assert.equal(
      /new Map\(\s*\(?verdicts|verdictsBy|selectVerdicts|latestVerdict/.test(OPS), false,
      "buildOpsSnapshot must not select a verdict per mission — it tallies rows",
    );
    assert.match(OPS, /verdicts \|\| \[\]\)\.filter\(\(v\) => v && v\.passed === false\)\.length/);
  });

  test("NEGATIVE CONTROL — the scanner finds a Verdict read when there is one", () => {
    /* Otherwise "zero per-mission reads in workspace/entry.js" would also be
     * true of a regex that matches nothing. `billing.js` is another lane's file
     * and reads verdicts per mission, so it is a control this file does not
     * control. */
    assert.equal(perMissionReads(src("shared/billing.js")).length, 1);
    assert.equal(
      perMissionReads('sr.entities.Verdict.filter({ mission_id }, "-created_date", 1);').length, 1,
      "the exact expression that shipped must be detectable",
    );
  });

  test("NEGATIVE CONTROL — the comment stripper strips, and leaves the code", () => {
    /* The removed query is quoted in the prose of all three files. If the
     * stripper stopped working, the test above would fail on the documentation.
     *
     * SCOPED TO `Verdict` DELIBERATELY. Other entities are read with a limit of
     * one and are right to be: `Contract.filter(…, 1)` is a mission's contract,
     * `Approval.filter({answered: false}, …, 1)` asks whether anything is
     * pending, `Workspace.filter({slug}, …, 1)` is a uniqueness probe. None of
     * them picks one row out of a series and calls it the standing one, which is
     * the only thing this file objects to. A blanket ban on `, 1)` would have
     * failed on all three and taught the next reader the wrong rule. */
    const verdictLimitOne = /Verdict\.filter\([^;]*"-created_date", 1\)/;
    for (const [name, raw] of [
      ["os-snapshot.js", OS_SNAPSHOT_SRC],
      ["workspace/entry.js", WORKSPACE_SRC],
      ["advance/entry.js", ADVANCE_SRC],
    ]) {
      assert.match(raw, verdictLimitOne, `${name} should still EXPLAIN the query it removed`);
      assert.equal(verdictLimitOne.test(code(raw)), false, `${name} still runs it`);
    }
    assert.ok(OS_SNAPSHOT.includes("export async function loadVerdictsForMissions"));
    assert.ok(WORKSPACE.includes("mission_detail"));
    assert.ok(ADVANCE.includes("const lastVerdict"));
  });

  test("the worker is briefed on the standing verdict, not the newest-written one", () => {
    /* `advance/entry.js` is the call site that changes what gets BUILT. The
     * variable still exists and is still handed to `promptFor`; what changed is
     * where it comes from. */
    assert.match(
      ADVANCE_SRC,
      /const lastVerdict = selectVerdicts\(verdictSeries\)\.get\(mission\.id\)\?\.verdict \?\? null;/,
    );
    assert.match(ADVANCE_SRC, /promptFor\(mission, contract, lastVerdict, file, codeContext\)/);
  });
});

/* ── one comparator, so the pill and the VUH block cannot disagree ────────── */

describe("os-brief.js and vuh.js break a tie the same way", () => {
  /* Two rows at ONE attempt. `attempt` is not in the Verdict schema's
   * `required` and nothing stops two rows sharing one, so this shape exists.
   * `vuh.js` sorted on `attempt` alone and `Array.prototype.sort` is stable —
   * so it resolved this from array position while the pill resolved it from
   * `created_date`. */
  const tied = [
    { id: "v-z", mission_id: "m1", attempt: 1, passed: false, verifier: "ci://github", created_date: "2026-08-01T00:00:00.000Z" },
    { id: "v-a", mission_id: "m1", attempt: 1, passed: true, verifier: "ci://github", created_date: "2026-08-02T00:00:00.000Z" },
  ];
  const missions = [mission()];
  const stepsByMission = { m1: [hoursStep(6.5)] };
  const orders = [tied, [...tied].reverse()];

  test("the standing grade is one grade in both orderings, in both files", () => {
    const answers = new Set(orders.map((order) => JSON.stringify({
      brief: selectVerdicts(order).get("m1").verdict_id,
      vuh: verifiedUnattendedHours({ missions, stepsByMission, verdicts: order }).hours,
    })));
    assert.equal(answers.size, 1, `the two files moved with row order: ${[...answers].join(" vs ")}`);
    assert.deepEqual(JSON.parse([...answers][0]), { brief: "v-a", vuh: 6.5 },
      "the row written later is the standing one, and both files take it");
  });

  test("NEGATIVE CONTROL — the OLD vuh rule gives two answers over the same rows", () => {
    /* `attempt` alone, stable sort, last element — the exact expression that
     * shipped in `vuh.js`. If this stops varying the fixture has stopped
     * exercising the defect. */
    const oldRule = (order) => [...order]
      .sort((a, b) => (Number(a?.attempt) || 0) - (Number(b?.attempt) || 0))
      .at(-1).id;
    assert.equal(new Set(orders.map(oldRule)).size, 2);
  });

  test("there is one comparator in the repository, and vuh.js does not own a copy", () => {
    assert.match(
      src("shared/vuh.js"),
      /import \{[^}]*verdictsByMissionOrdered[^}]*\} from "\.\/os-brief\.js";/s,
      "vuh.js must import the ordering rather than restate it",
    );
    assert.equal(
      /rows\.sort\(|\.sort\(\(a, b\) =>/.test(src("shared/vuh.js")), false,
      "a second sort in vuh.js is a second rule",
    );
    // Not vacuous: the comparator really does live in os-brief.js.
    assert.match(OS_BRIEF_SRC, /function byVerdictPrecedence\(a, b\)/);
  });

  test("and `regret` still walks the series it is given, oldest first", () => {
    /* `verdictsByMissionOrdered` returns the whole ordered list, not just the
     * winner, because `regret` needs to see a pass FOLLOWED BY a failure. A
     * refactor that returned only the standing row would silence
     * `verdict_contradicted` without failing anything else. */
    const ordered = verdictsByMissionOrdered(backfilled("m1", 3));
    assert.deepEqual(ordered.get("m1").map((v) => v.attempt), [1, 2, 3]);
  });
});

/* ── the branch that had no callers and inverted its own headline ─────────── */

describe("the pre-graded escape hatch is gone", () => {
  const completed = () => mission();

  test("hours with a grader saying NO are no longer summed", () => {
    /* THE DISTINGUISHING OBSERVABLE. While the `preGraded` branch existed,
     * omitting the verdict map skipped `missionVerdict` entirely — so a snapshot
     * reading `{verified: false, unattended_hours: 4.2}` had its 4.2 added to a
     * number whose whole name is "verified". It returned 4.2 before this change
     * and returns null after it. */
    const failing = { m1: [{ payload: { runtime_snapshot: { schema: "stwin.report.v1", verified: false, unattended_hours: 4.2 } } }] };
    assert.equal(verifiedHoursFromMissions([completed()], failing), null);

    // CONTROL: the same two-argument path still returns a number when the
    // snapshot's own grader passed it. The branch was removed, not the path.
    const passing = { m1: [{ payload: { runtime_snapshot: { schema: "stwin.report.v1", verified: true, unattended_hours: 4.2 } } }] };
    assert.equal(verifiedHoursFromMissions([completed()], passing), 4.2);
  });

  test("a snapshot that graded nothing is not promoted by the absence of a map", () => {
    const silent = { m1: [{ payload: { runtime_snapshot: { schema: "stwin.report.v1", unattended_hours: 4.2 } } }] };
    assert.equal(
      verifiedHoursFromMissions([completed()], silent), null,
      "no Verdict row and no opinion in the snapshot is UNKNOWN, and unknown hours are not verified hours",
    );
  });

  test("the branch is actually deleted, not merely unreached", () => {
    assert.equal(/preGraded/.test(OS_BRIEF_SRC), false);
    // And the grader now runs unconditionally — no residual guard in front of it.
    assert.match(
      OS_BRIEF_SRC,
      /\n {4}if \(missionVerdict\(m, \{ verdict: verdictFor\(m\.id\), snapshot: snap \}\)\.verified !== true\) \{/,
    );
  });
});

/* ── negative controls, run rather than asserted ──────────────────────────────
 *
 * Executed 2026-08-11 against the whole 1837-test suite; each source was
 * restored and verified byte-identical by checksum afterwards.
 *
 *                                                        this file / whole suite
 *   1. `VERDICT_CAP` forced back to 1                          6  /  6
 *   2. truncation reporting deleted                            2  /  2
 *   3. `vuh.js` given back its own `attempt`-only sort         2  /  2
 *   4. `advance/entry.js` reverted to `("-created_date", 1)`   3  /  3
 *   5. the `preGraded` branch put back in `os-brief.js`        3  /  3
 *   6. the verdict read wrapped in `.catch(() => [])`          1  /  1
 *
 * THE TWO COLUMNS ARE EQUAL IN ALL SIX, which is the finding: nothing else in
 * the repository notices when the grader is handed one row per mission again,
 * or when a failed read is quietly reported as "no verdicts". That is what this
 * file is for.
 *
 * Mutation 1 is the defect it exists to prevent. Mutation 6 is the one this file
 * found in its own fix — the first draft caught the read, like every optional
 * entity around it, which turns a FAIL row into a PASS card whenever the
 * snapshot flatters itself. Mutation 4 is the one worth re-running by hand after
 * any refactor of the tick: it is the call site whose verdict reaches the
 * WORKER's prompt, and only a source assertion watches it, because
 * `advance/entry.js` is Deno-only and cannot be executed from here.
 */
