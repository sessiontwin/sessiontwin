/**
 * A BRIEF DOES NOT INVENT A VERDICT — THE-COMPANY.md §38 (No Fiction), §19.
 *
 * Three words on the morning screen were being produced by the worker's own
 * status column instead of by anything that graded it:
 *
 *   PASS          `highlightKind` returned it for `status === "completed"` with
 *                 no grader consulted at all.
 *   Handled       `buildBriefSpine` filed the same row under "Handled overnight"
 *   overnight     in green, for the same reason.
 *   RUNNING       `running = missions.filter(m => !TERMINAL.includes(m.status))`
 *                 counted rows that had merely not stopped, so a green RUNNING
 *                 pill rendered above a banner saying nobody was on shift.
 *
 * Every test below names its DISTINGUISHING OBSERVABLE: the one value that
 * differs between a healthy run and a fabricating one. If a guard is removed,
 * that value is what moves.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildMorningBrief,
  buildBriefSpine,
  highlightKind,
  missionVerdict,
  missionRunState,
  missionIsRunning,
  RUN_STATE,
  UNVERIFIED,
  NO_WORKER,
} from "../base44/shared/os-brief.js";

const ws = { id: "ws1", name: "Elena Inc" };
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

/** One completed mission. The ONLY thing that varies across the pair is the verdict. */
function completedMission() {
  return {
    id: "m1",
    goal: "Ship the auth migration",
    title: "Ship the auth migration",
    status: "completed",
    executor: "cli://claude-code",
    summary: "done",
    created_date: iso(6 * 3600000),
    closed_at: iso(1 * 3600000),
  };
}

function briefFor(missions, { verdicts = [], stepsByMission = {} } = {}) {
  return buildMorningBrief({
    workspace: ws,
    missions,
    approvals: [],
    verdicts,
    stepsByMission,
    windowHours: 24,
  });
}

/* ------------------------------------------------------------------ *
 * THE DECISIVE PAIR
 * ------------------------------------------------------------------ */

test("THE PAIR: one completed mission, no verdict → not PASS; same mission with a verdict → PASS", () => {
  const mission = completedMission();

  const ungraded = briefFor([mission]);
  const graded = briefFor([mission], {
    verdicts: [{ mission_id: "m1", passed: true }],
  });

  const a = ungraded.highlights.find((h) => h.mission_id === "m1");
  const b = graded.highlights.find((h) => h.mission_id === "m1");

  // DISTINGUISHING OBSERVABLE: highlights[m1].label — the word the founder reads.
  assert.equal(a.label, UNVERIFIED, "a completion nobody graded must not borrow PASS from its status");
  assert.equal(b.label, "PASS", "the identical mission WITH an independent verdict must read PASS");
  assert.notEqual(a.label, b.label, "the verdict is what moves the word — nothing else differs");

  // The colour must move with the word, or the pill lies in a second channel.
  assert.equal(a.kind, "warning");
  assert.equal(b.kind, "success");
  assert.equal(a.verified, null, "unknown is null — not false, and never true");
  assert.equal(b.verified, true);
  assert.equal(a.verdict_source, null, "no grader means no source to name");
  assert.equal(b.verdict_source, "verdict");
});

test("THE PAIR, second channel: the ungraded twin is not filed under Handled overnight", () => {
  const mission = completedMission();

  const ungraded = briefFor([mission]);
  const graded = briefFor([mission], { verdicts: [{ mission_id: "m1", passed: true }] });

  const a = ungraded.items.find((i) => i.mission_id === "m1");
  const b = graded.items.find((i) => i.mission_id === "m1");

  // DISTINGUISHING OBSERVABLE: items[m1].tier — "handled" renders the green
  // "Handled overnight" heading; "important" renders amber.
  assert.equal(a.tier, "important", "an ungraded completion is not handled — it is the thing the user must check");
  assert.equal(a.marker, "warn");
  assert.equal(b.tier, "handled", "a graded completion is genuinely handled");
  assert.equal(b.marker, "success");
});

/* ------------------------------------------------------------------ *
 * WHAT COUNTS AS A GRADER
 * ------------------------------------------------------------------ */

test("a passing verdict that cites no ledger chain is a claim, not a PASS", () => {
  const mission = completedMission();
  const unbound = briefFor([mission], {
    verdicts: [{
      mission_id: "m1",
      passed: true,
      results: [{ id: "ledger-binding", passed: false, actual: "UNBOUND — no chain cited" }],
    }],
  });

  // DISTINGUISHING OBSERVABLE: label — "PASS" when the chain is cited (the test
  // above), UNVERIFIED when the binding row explicitly says it is not. Same
  // rule missionConfidence already applies, so the two cannot disagree.
  const h = unbound.highlights.find((x) => x.mission_id === "m1");
  assert.equal(h.label, UNVERIFIED);
  assert.equal(h.verified, null);
});

test("a runtime snapshot is the other grader, and a FAIL from either outranks a PASS", () => {
  const snapshot = { schema: "stwin.report.v1", verified: true, unattended_hours: 4 };

  // DISTINGUISHING OBSERVABLE: missionVerdict().verified — true from the
  // snapshot alone, false the moment a verdict disagrees.
  assert.equal(missionVerdict(completedMission(), { snapshot }).verified, true);
  assert.equal(missionVerdict(completedMission(), { snapshot }).source, "runtime_snapshot:stwin.report.v1");
  assert.equal(
    missionVerdict(completedMission(), { snapshot, verdict: { mission_id: "m1", passed: false } }).verified,
    false,
    "verification that came back negative is never softened by a second opinion",
  );
  assert.equal(
    missionVerdict(completedMission(), {
      snapshot: { schema: "stwin.report.v1", verified: false },
      verdict: { mission_id: "m1", passed: true },
    }).verified,
    false,
  );
});

test("a foreign snapshot schema is not a grader", () => {
  // DISTINGUISHING OBSERVABLE: verified — null, because nothing this system
  // recognises signed the outcome. An unrecognised blob is not evidence.
  assert.equal(
    missionVerdict(completedMission(), { snapshot: { schema: "somebody.else.v9", verified: true } }).verified,
    null,
  );
});

/* ------------------------------------------------------------------ *
 * THE REFUSAL MUST NEVER READ AS SUCCESS
 * ------------------------------------------------------------------ */

test("a mission refused for No linked machine never reads as success", () => {
  const refused = {
    id: "m-refused",
    goal: "First work after hire",
    title: "First work after hire",
    status: "refused",
    executor: "cli://claude-code",
    summary: "No linked machine",
    created_date: iso(12 * 60000),
    closed_at: iso(1 * 60000),
  };
  const brief = briefFor([refused]);
  const h = brief.highlights.find((x) => x.mission_id === "m-refused");
  const item = brief.items.find((i) => i.mission_id === "m-refused");

  // DISTINGUISHING OBSERVABLE: kind/label/marker — none of them may be the
  // success channel. This is the row that actually shipped as "PASS · Handled
  // overnight" for an agent hired eleven minutes earlier.
  assert.notEqual(h.label, "PASS");
  assert.notEqual(h.kind, "success");
  assert.equal(h.label, "STOP");
  assert.equal(h.verified, null, "a refusal is not a graded failure either — nobody graded it");
  assert.notEqual(item.tier, "handled");
  assert.notEqual(item.marker, "success");
});

/* ------------------------------------------------------------------ *
 * RUNNING MUST MEAN SOMETHING IS RUNNING
 * ------------------------------------------------------------------ */

/** Three machine missions, status `running`, and no machine linked to any of them. */
function threeUnheldMachineMissions() {
  return [1, 2, 3].map((n) => ({
    id: `mr${n}`,
    goal: `Queued work ${n}`,
    title: `Queued work ${n}`,
    status: "running",
    source: "cli",
    executor: "cli://claude-code",
    created_date: iso(20 * 60000),
  }));
}

test("three running rows and no worker on shift count as zero running", () => {
  const brief = briefFor(threeUnheldMachineMissions());

  // DISTINGUISHING OBSERVABLE: stats.running — 3 under `!TERMINAL.includes()`,
  // 0 once the count asks whether anybody holds the mission. This is the number
  // that rendered "STILL RUNNING · 3" above "nobody is on shift".
  assert.equal(brief.stats.running, 0);
  assert.equal(brief.organization_running, false, "the banner and the pill read one derivation");

  // Still shown — an unheld mission is exactly what the user needs to see — but not
  // as work in progress.
  assert.equal(brief.highlights.length, 3, "an unheld mission is surfaced, not hidden");
  for (const h of brief.highlights) {
    assert.equal(h.label, NO_WORKER);
    assert.notEqual(h.label, "RUN");
    assert.equal(h.run_state, RUN_STATE.STALLED);
  }
  for (const item of brief.items) {
    assert.notEqual(item.tier, "informational", "must not be filed under the Still running heading");
  }
});

test("NEGATIVE CONTROL: the same three missions, actually held, do count as running", () => {
  const held = threeUnheldMachineMissions().map((m) => ({
    ...m,
    lease_holder: "claimdig:abc",
    leased_at: iso(60000),
  }));
  const steps = { mr1: [{ seq: 0 }], mr2: [{ seq: 0 }], mr3: [{ seq: 0 }] };
  const brief = briefFor(held, { stepsByMission: steps });

  // DISTINGUISHING OBSERVABLE: the same stats.running, now 3 — proving the
  // guard reads the lease rather than always answering zero.
  assert.equal(brief.stats.running, 3);
  assert.equal(brief.organization_running, true);
  for (const h of brief.highlights) {
    assert.equal(h.label, "RUN");
    assert.equal(h.run_state, RUN_STATE.WORKING);
  }
});

test("an expired lease stops counting as running", () => {
  const dropped = {
    id: "mr9",
    goal: "Overnight build",
    status: "running",
    source: "cli",
    executor: "cli://claude-code",
    lease_holder: "claimdig:abc",
    leased_at: iso(90 * 60000), // TTL is 15 minutes
    created_date: iso(3 * 3600000),
  };
  // DISTINGUISHING OBSERVABLE: missionIsRunning — true while the lease is
  // fresh, false once it lapses. A worker that walked away stops being counted
  // without anybody having to write a status.
  assert.equal(missionIsRunning(dropped, [{ seq: 0 }]), false);
  assert.equal(missionRunState(dropped, [{ seq: 0 }]), RUN_STATE.STALLED);
  assert.equal(missionIsRunning({ ...dropped, leased_at: iso(60000) }, [{ seq: 0 }]), true);
});

test("cloud work has no lease to hold, so the ledger is its evidence", () => {
  const cloud = {
    id: "mc1",
    status: "running",
    executor: "agent://worker",
    source: "cloud",
    created_date: iso(5 * 60000),
  };
  // DISTINGUISHING OBSERVABLE: run state — a cloud mission that has written
  // steps is working; one that has written nothing is queued, not running.
  assert.equal(missionRunState(cloud, [{ seq: 0 }, { seq: 1 }]), RUN_STATE.WORKING);
  assert.equal(missionRunState(cloud, []), RUN_STATE.READY);
  assert.equal(missionIsRunning(cloud, []), false);
});

test("a mission awaiting the founder is not running", () => {
  const waiting = {
    id: "mw1",
    status: "awaiting_approval",
    executor: "agent://worker",
    lease_holder: "claimdig:abc",
    leased_at: iso(60000),
  };
  // DISTINGUISHING OBSERVABLE: run state — AWAITING_FOUNDER even with a live
  // lease. The lease says a worker is attached; it does not say work is moving.
  assert.equal(missionRunState(waiting, [{ seq: 0 }]), RUN_STATE.AWAITING_FOUNDER);
  assert.equal(missionIsRunning(waiting, [{ seq: 0 }]), false);
  assert.equal(highlightKind(waiting, { steps: [{ seq: 0 }] }).label, "WAIT");
});

/* ------------------------------------------------------------------ *
 * ONE DERIVATION, NOT THREE
 * ------------------------------------------------------------------ */

test("the pill and the count are the same derivation, on a mixed workspace", () => {
  const missions = [
    ...threeUnheldMachineMissions(),
    {
      id: "held",
      goal: "Real work",
      status: "running",
      source: "cli",
      executor: "cli://codex",
      lease_holder: "claimdig:x",
      leased_at: iso(30000),
      created_date: iso(3600000),
    },
    completedMission(),
  ];
  const brief = briefFor(missions, { stepsByMission: { held: [{ seq: 0 }] } });

  // DISTINGUISHING OBSERVABLE: the set of RUN-labelled highlights must equal
  // the set counted by stats.running. Three surfaces used to answer this
  // separately; if they ever fork again, these two numbers stop matching.
  const runLabelled = brief.highlights.filter((h) => h.label === "RUN").map((h) => h.mission_id);
  assert.deepEqual(runLabelled, ["held"]);
  assert.equal(brief.stats.running, runLabelled.length);
  assert.equal(brief.organization_running, runLabelled.length > 0);
});

test("buildBriefSpine still reads status when a caller hand-builds highlights", () => {
  // Back-compat: a highlight with no `run_state`/`verified` (an older cached
  // payload, or a caller assembling its own) must still tier, not crash.
  const items = buildBriefSpine({
    highlights: [{ mission_id: "x", title: "T", description: "d", status: "running", label: "RUN" }],
  });
  // DISTINGUISHING OBSERVABLE: the item exists and keeps the legacy tier.
  assert.equal(items.length, 1);
  assert.equal(items[0].tier, "informational");
});

/* ------------------------------------------------------------------ *
 * NEGATIVE CONTROL — the honest workspace must still render
 * ------------------------------------------------------------------ */

test("NEGATIVE CONTROL: a genuinely healthy workspace still renders everything", () => {
  const missions = [
    completedMission(),
    {
      id: "m-live",
      goal: "Live build",
      title: "Live build",
      status: "running",
      source: "cli",
      executor: "cli://codex",
      lease_holder: "claimdig:x",
      leased_at: iso(30000),
      created_date: iso(3600000),
    },
  ];
  const brief = briefFor(missions, {
    verdicts: [{ mission_id: "m1", passed: true }],
    stepsByMission: {
      "m-live": [{ seq: 0, title: "step" }],
      m1: [{
        seq: 3,
        payload: {
          runtime_snapshot: {
            schema: "stwin.report.v1",
            verified: true,
            summary: "Auth migration · COMPLETE · VERIFIED",
            unattended_hours: 4.2,
          },
        },
      }],
    },
  });

  // If these go quiet, the guards above have pinned "nothing works" rather than
  // "nothing is invented".
  assert.equal(brief.stats.completed, 1);
  assert.equal(brief.stats.running, 1);
  assert.equal(brief.organization_running, true);
  assert.equal(brief.highlights.length, 2);

  const done = brief.highlights.find((h) => h.mission_id === "m1");
  assert.equal(done.label, "PASS");
  assert.equal(done.kind, "success");
  assert.equal(done.verified, true);
  assert.match(done.description, /VERIFIED/);

  const live = brief.highlights.find((h) => h.mission_id === "m-live");
  assert.equal(live.label, "RUN");
  assert.equal(live.kind, "accent");

  assert.ok(brief.items.some((i) => i.tier === "handled"), "a verified completion still reaches Handled overnight");
  assert.ok(brief.items.some((i) => i.tier === "informational"), "a genuinely running mission still reaches Still running");
  assert.ok(brief.message?.text?.length > 0);
});

test("NEGATIVE CONTROL: highlightKind keeps working with no evidence argument at all", () => {
  // The old one-argument call site must not throw; it simply has no grader,
  // which is precisely why it may not say PASS.
  assert.equal(highlightKind({ status: "completed" }).label, UNVERIFIED);
  assert.equal(highlightKind({ status: "failed" }).label, "FAIL");
  assert.equal(highlightKind({ status: "refused" }).label, "STOP");
  assert.equal(missionRunState(null), RUN_STATE.UNKNOWN);
});
