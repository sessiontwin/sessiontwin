/**
 * AN HOUR IS NOT VERIFIED WITHOUT A VERDICT — THE-COMPANY.md §38, §19.
 *
 * The company sells verified unattended hours. "Verified" means an independent
 * grader decided the work worked; it is the entire product, and it is one word
 * on one line of the morning screen.
 *
 * That word was being produced by the worker's own report. `verifiedHours-
 * FromMissions` filtered on `status === "completed"` and then added any
 * `unattended_hours` it found in a runtime snapshot, consulting no grader at
 * all. So a snapshot that said `{verified: false, unattended_hours: 4.2}` put
 * 4.2 into the founder's "4.2h verified" headline — in the same brief whose
 * pill for that mission, built through `missionVerdict`, read FAIL. One
 * mission, two fields, opposite claims, and the customer only ever sees the
 * flattering one.
 *
 * This is `missionRunState`'s question one step further on. That derivation
 * answers *is work happening*; `missionVerdict` answers *did a verifier decide
 * it worked*, and the hours must ask it rather than re-deriving a second
 * opinion off the status column.
 *
 * Every test below names its DISTINGUISHING OBSERVABLE — the value that differs
 * between an honest run and a fabricating one — and every refusal is paired
 * with a CONTROL that makes the same code path return a number. A test that
 * only ever sees `null` cannot tell a careful refusal from a function that
 * never ran.
 *
 * NEGATIVE CONTROLS, RUN RATHER THAN ASSERTED. On 2026-08-11 `os-brief.js` was
 * mutated three ways and re-run against each; all three went red, and the
 * source was restored byte-identical afterwards:
 *
 *   1. the grader check deleted — `status` + snapshot hours, as it was  → 8 failed
 *   2. `verified !== true` relaxed to `verified === false`,
 *      i.e. UNKNOWN counted as good news                               → 7 failed
 *   3. the brief stops passing its verdict map to the hours            → 8 failed
 *
 * In all three the whole 1681-test suite failed by exactly the same count as
 * this file alone: nothing else in the repository notices when the company's
 * one metric goes back to grading itself. That is what this file is for.
 *
 * Mutation 1 is the defect it exists to prevent. Mutation 3 is the one worth
 * re-running by hand after any refactor: the arithmetic can be perfect and
 * still be handed no evidence.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildMorningBrief,
  buildOSSnapshot,
  answerFounderQuery,
  verifiedHoursFromMissions,
  verifiedHoursWithSource,
  UNVERIFIED,
} from "../base44/shared/os-brief.js";

const OS_BRIEF_SRC = readFileSync(new URL("../base44/shared/os-brief.js", import.meta.url), "utf8");

const ws = { id: "ws1", name: "Elena Inc" };
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

/** One completed mission, closed inside the brief window. */
const completedMission = (id = "m1") => ({
  id,
  goal: "Ship the auth migration",
  title: "Ship the auth migration",
  status: "completed",
  executor: "cli://claude-code",
  created_date: iso(6 * 3600000),
  closed_at: iso(1 * 3600000),
});

/**
 * A runtime snapshot carrying hours. `verified` is passed explicitly — as
 * `undefined` for the shape the runtime writes when it ran no verification, and
 * that shape is the point of half these tests, so it is never defaulted.
 */
const snapshotStep = (unattended_hours, verified) => ({
  seq: 3,
  kind: "verify",
  title: "Runtime snapshot",
  payload: {
    runtime_snapshot: {
      schema: "stwin.report.v1",
      summary: "Auth migration · COMPLETE",
      ...(verified === undefined ? {} : { verified }),
      unattended_hours,
    },
  },
});

const briefFor = (missions, { verdicts = [], stepsByMission = {} } = {}) =>
  buildMorningBrief({ workspace: ws, missions, approvals: [], verdicts, stepsByMission, windowHours: 24 });

/* ── the grader decides, and the status column never does ─────────────────── */

test("a completion nothing graded contributes no verified hours", () => {
  const brief = briefFor([completedMission()], {
    // Hours reported. No Verdict row, and the snapshot ran no verification.
    stepsByMission: { m1: [snapshotStep(4.2, undefined)] },
  });

  // DISTINGUISHING OBSERVABLE: 4.2 here was the defect, and it is what returns
  // if the grader check is removed.
  assert.equal(brief.stats.verified_hours, null,
    "nothing graded this mission, so nobody verified the hours it reported");
  assert.equal(brief.stats.verified_hours_source, null);
  assert.notEqual(brief.stats.verified_hours, 0, "unknown is not a measurement of nothing");

  // The refusal is visible rather than silent: hours WERE reported.
  assert.equal(brief.stats.verified_hours_withheld_ungraded, 1);

  // And the pill agrees, which is the whole point — one derivation, two fields.
  assert.equal(brief.highlights.find((h) => h.mission_id === "m1").label, UNVERIFIED);
});

test("THE CONTROL — the same rows, once a grader passes them, produce the number", () => {
  const brief = briefFor([completedMission()], {
    stepsByMission: { m1: [snapshotStep(4.2, true)] },
  });

  assert.equal(brief.stats.verified_hours, 4.2, "the snapshot verified it, so its hours are verified hours");
  assert.equal(brief.stats.verified_hours_source, "runtime_snapshot:stwin.report.v1 × 1");
  assert.equal(brief.stats.verified_hours_withheld_ungraded, 0);
  assert.equal(brief.highlights.find((h) => h.mission_id === "m1").label, "PASS");
});

test("a Verdict row is consulted — the same ungraded snapshot passes once one exists", () => {
  const stepsByMission = { m1: [snapshotStep(4.2, undefined)] };

  const ungraded = briefFor([completedMission()], { stepsByMission });
  assert.equal(ungraded.stats.verified_hours, null);

  // The ONLY thing that changes is the Verdict row.
  const graded = briefFor([completedMission()], {
    stepsByMission,
    verdicts: [{ id: "v1", mission_id: "m1", attempt: 1, passed: true, verifier: "ci://github" }],
  });
  assert.equal(graded.stats.verified_hours, 4.2,
    "an independent verdict is a grader, and the brief must hand it to the arithmetic");
  assert.equal(graded.stats.verified_hours_source, "runtime_snapshot:stwin.report.v1 × 1");
});

test("a grader saying NO is not softened by hours the runtime is proud of", () => {
  const brief = briefFor([completedMission()], {
    stepsByMission: { m1: [snapshotStep(4.2, false)] },
  });
  assert.equal(brief.stats.verified_hours, null, "the runtime's own verification came back negative");
  assert.equal(brief.stats.verified_hours_withheld_ungraded, 1);
  assert.equal(brief.highlights.find((h) => h.mission_id === "m1").label, "FAIL");

  // A FAIL from either grader outranks a PASS from the other, in the hours too.
  const contradicted = briefFor([completedMission()], {
    stepsByMission: { m1: [snapshotStep(4.2, true)] },
    verdicts: [{ id: "v1", mission_id: "m1", attempt: 1, passed: false, verifier: "ci://github" }],
  });
  assert.equal(contradicted.stats.verified_hours, null,
    "a verdict that failed the mission is not outvoted by the runtime that wrote the hours");
});

test("a passing verdict that cites no ledger chain buys no hours", () => {
  const brief = briefFor([completedMission()], {
    stepsByMission: { m1: [snapshotStep(4.2, undefined)] },
    verdicts: [{
      id: "v1",
      mission_id: "m1",
      attempt: 1,
      passed: true,
      results: [{ id: "ledger-binding", passed: false, actual: "UNBOUND — no local_head cited" }],
    }],
  });
  assert.equal(brief.stats.verified_hours, null,
    "a claim no runtime can be shown to have produced is not a verification, so its hours are not verified");
});

/* ── the number can be asked how it knows ─────────────────────────────────── */

test("hours and their source are never half-present", () => {
  /* The third argument is the evidence. An EMPTY map is still evidence — it
   * says "I loaded the Verdict rows and there are none" — so these calls are
   * graded here, unlike the two-argument pre-graded contract below. */
  const noVerdicts = new Map();

  const none = verifiedHoursWithSource(
    [completedMission()],
    { m1: [snapshotStep(4.2, undefined)] },
    noVerdicts,
  );
  assert.equal(none.hours, null);
  assert.equal(none.hours_source, null);

  const two = verifiedHoursWithSource(
    [completedMission("m1"), completedMission("m2")],
    { m1: [snapshotStep(4.2, true)], m2: [snapshotStep(1.3, true)] },
    noVerdicts,
  );
  assert.equal(two.hours, 5.5);
  // The source counts the missions the sum came from, not the missions loaded.
  assert.equal(two.hours_source, "runtime_snapshot:stwin.report.v1 × 2");
  assert.equal(two.missions_with_hours, 2);

  const mixed = verifiedHoursWithSource(
    [completedMission("m1"), completedMission("m2")],
    { m1: [snapshotStep(4.2, true)], m2: [snapshotStep(1.3, false)] },
    noVerdicts,
  );
  assert.equal(mixed.hours, 4.2, "one mission's hours, and only one");
  assert.equal(mixed.hours_source, "runtime_snapshot:stwin.report.v1 × 1");
  assert.equal(mixed.hours_withheld_ungraded, 1);
});

test("the OS snapshot's two hour blocks describe the same rows the same way", () => {
  /* `brief.stats.verified_hours` and `vuh.verified_unattended_hours.hours` are
   * the same arithmetic in two shapes, and both ride in one payload. Every
   * mission here closed inside the 24h window — the window is the ONLY
   * difference the two are allowed to have — so they must agree exactly. */
  const snap = buildOSSnapshot({
    workspace: ws,
    missions: [completedMission("m1"), completedMission("m2")],
    approvals: [],
    verdicts: [{ id: "v1", mission_id: "m2", attempt: 1, passed: true, verifier: "ci://github" }],
    stepsByMission: { m1: [snapshotStep(4.2, true)], m2: [snapshotStep(1.3, undefined)] },
  });
  assert.equal(snap.brief.stats.verified_hours, 5.5);
  assert.equal(snap.vuh.verified_unattended_hours.hours, 5.5);
  assert.equal(
    snap.brief.stats.verified_hours_source,
    snap.vuh.verified_unattended_hours.hours_source,
    "two numbers in one payload that disagree are worse than one number missing",
  );
});

test("the headline hours cannot exceed what the pills say was verified", () => {
  /* THE STRUCTURAL GUARD. Whatever the fixture, the total is the sum of the
   * snapshot hours of the highlights the brief itself marked `verified: true`.
   * If any future surface starts counting an hour the pill does not call
   * verified, this fails on the arithmetic rather than on a fixture. */
  const brief = briefFor(
    [completedMission("m1"), completedMission("m2"), completedMission("m3"), completedMission("m4")],
    {
      verdicts: [
        { id: "v2", mission_id: "m2", attempt: 1, passed: true, verifier: "ci://github" },
        { id: "v3", mission_id: "m3", attempt: 1, passed: false, verifier: "ci://github" },
      ],
      stepsByMission: {
        m1: [snapshotStep(4.2, true)],        // graded by the runtime
        m2: [snapshotStep(1.3, undefined)],   // graded by a verdict
        m3: [snapshotStep(9.9, true)],        // verdict says no — outranks
        m4: [snapshotStep(8.8, undefined)],   // nothing graded it
      },
    },
  );

  const fromPills = brief.highlights
    .filter((h) => h.verified === true)
    .reduce((sum, h) => sum + (h.runtime_snapshot?.unattended_hours || 0), 0);

  assert.equal(brief.stats.verified_hours, Math.round(fromPills * 10) / 10);
  assert.equal(brief.stats.verified_hours, 5.5, "4.2 + 1.3, and neither 9.9 nor 8.8");
  assert.equal(brief.stats.verified_hours_withheld_ungraded, 2, "m3 and m4 reported hours nobody passed");
});

/* ── the surfaces that read the number ────────────────────────────────────── */

test("the founder's overnight answer never interpolates a null", () => {
  const snap = buildOSSnapshot({
    workspace: ws,
    missions: [completedMission()],
    approvals: [],
    stepsByMission: { m1: [snapshotStep(4.2, undefined)] },
  });
  const { answer } = answerFounderQuery("What happened overnight?", snap);
  assert.doesNotMatch(answer, /null/, "unknown is a sentence, not an interpolated null");
  assert.match(answer, /no hours verified/i);
  assert.match(answer, /reported hours nothing graded/i);

  // CONTROL: the same sentence still carries a real number when there is one.
  const verified = buildOSSnapshot({
    workspace: ws,
    missions: [completedMission()],
    approvals: [],
    stepsByMission: { m1: [snapshotStep(4.2, true)] },
  });
  assert.match(answerFounderQuery("What happened overnight?", verified).answer, /4\.2h verified/);
});

test("the brief hands its verdicts to the hours — pinned in the source", () => {
  /* The arithmetic can be flawless and still be handed no evidence: drop the
   * third argument at the call site and every mission silently falls back to
   * snapshot-only grading. The behavioural tests above catch it, and this says
   * out loud what they are protecting so the next reader does not have to
   * reverse-engineer it. */
  assert.ok(
    OS_BRIEF_SRC.includes("verifiedHoursWithSource(completed, stepsByMission, verdictByMission)"),
    "buildMorningBrief must pass the same verdict map its pills are graded from",
  );
  // Not vacuous — the grader really is consulted inside the arithmetic.
  assert.match(
    OS_BRIEF_SRC,
    /missionVerdict\(m, \{ verdict: verdictFor\(m\.id\), snapshot: snap \}\)\.verified !== true/,
  );
});

/* ── nobody pre-grades any more ───────────────────────────────────────────── */

test("no caller calls the hours without handing over its verdicts", () => {
  /* THE EXEMPTION IS GONE. The two-argument form meant "I have already put
   * these rows through `missionVerdict` myself, trust me" and `vuh.js` was the
   * one caller trusted with it — enumerated here rather than fixed, because
   * `vuh.js` was another lane's file at the time.
   *
   * It now passes the `latestVerdict` map it already builds as the third
   * argument, so the grade is derived on both sides of the handoff instead of
   * asserted on one. The set is identical (the helper re-derives the same
   * `missionVerdict` over the same rows and the same map), so its `hours` still
   * cannot disagree with the per-mission citations printed beside them — but now
   * that is checked rather than promised.
   *
   * So the allowlist below has no pre-graded entry left, and a caller that drops
   * the third argument fails here and has to say why it is entitled to be
   * believed. */
  const shared = ["os-brief.js", "vuh.js"].map((f) => ({
    file: f,
    code: readFileSync(new URL(`../base44/shared/${f}`, import.meta.url), "utf8")
      // Comments in both files NAME these functions while explaining them.
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, ""),
  }));

  const calls = [];
  for (const { file, code } of shared) {
    for (const line of code.split("\n")) {
      if (/^export function verifiedHours/.test(line.trim())) continue; // the definitions
      const m = line.match(/verifiedHours(?:FromMissions|WithSource)\(([^)]*)\)/);
      if (m) calls.push(`${file}: ${m[1].trim()}`);
    }
  }

  const ALLOWED = [
    // The brief hands over the same map its pills are graded from.
    "os-brief.js: completed, stepsByMission, verdictByMission",
    // The wrapper, forwarding whatever it was given.
    "os-brief.js: missions, stepsByMission, verdictByMission",
    // VUH hands over the map it graded `contributing` with.
    "vuh.js: contributing, stepsByMission, latestVerdict",
  ];
  assert.deepEqual(calls.sort(), [...ALLOWED].sort(),
    "a new caller of the hours arithmetic must pass its verdicts — or justify itself here");
  // Not vacuous: every allowed call really does hand over a third argument.
  for (const call of calls) {
    assert.equal(call.split(",").length, 3, `${call} must pass its verdicts`);
  }
});

test("dropping the third argument still refuses to invent hours", () => {
  /* `verdictByMission` still defaults to `null` in `os-brief.js`, and that
   * default no longer has a caller. It is reachable API, so the floor under it is
   * pinned: even ungraded, the arithmetic never manufactures an hour. Deleting
   * the default is `os-brief.js`'s to do. */
  assert.equal(verifiedHoursFromMissions([completedMission()], { m1: [] }), null);
  assert.equal(
    verifiedHoursFromMissions([{ ...completedMission(), status: "running" }], { m1: [snapshotStep(6, true)] }),
    null,
    "hours are summed off closed work only",
  );
  // CONTROL — the same path returns a number.
  assert.equal(verifiedHoursFromMissions([completedMission()], { m1: [snapshotStep(6, true)] }), 6);
});
