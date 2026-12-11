/**
 * Wave 2 — Brief honesty residuals (CODE-ONLY-TO-100 T1–T5).
 *
 * Prior work closed most of G2–G4 inside os-brief. This file pins the
 * remaining G5 inversion (completed → Waiting) and the four-surface agreement
 * gate: same mission → same run_state + same verified word on Brief, Overview
 * (team card), Missions list, and Mission detail.
 *
 * Mutation targets named in comments. If a guard is removed, the named
 * observable is what moves.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildMorningBrief,
  buildMissionControl,
  buildOSSnapshot,
  buildTeamView,
  highlightKind,
  missionVerdict,
  verifiedHoursWithSource,
  UNVERIFIED,
  NO_WORKER,
  RUN_STATE,
} from "../base44/shared/os-brief.js";
import {
  employeeState,
  missionHonestyLine,
  missionHonestyWords,
  missionState,
  stateLabel,
} from "../src/lib/os-presentation.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const ws = { id: "ws-w2", name: "Wave2 Co" };

function completed(id = "m-done") {
  return {
    id,
    goal: "Auth migration",
    title: "Auth migration",
    status: "completed",
    executor: "cli://claude-code",
    source: "cli",
    created_date: iso(6 * 3600000),
    closed_at: iso(3600000),
  };
}

function runningHeld(id = "m-live") {
  return {
    id,
    goal: "Live build",
    title: "Live build",
    status: "running",
    executor: "cli://claude-code",
    source: "cli",
    lease_holder: "claimdig:abc",
    leased_at: iso(30000),
    created_date: iso(3600000),
  };
}

function runningUnheld(id = "m-stuck") {
  return {
    id,
    goal: "Queued with nobody",
    title: "Queued with nobody",
    status: "running",
    executor: "cli://claude-code",
    source: "cli",
    created_date: iso(20 * 60000),
  };
}

const snapStep = (verified, hours = 4.2) => ({
  seq: 3,
  kind: "verify",
  title: "Runtime snapshot",
  payload: {
    runtime_snapshot: {
      schema: "stwin.report.v1",
      verified,
      unattended_hours: hours,
      summary: "Auth migration",
    },
  },
});

/** Session C close: locally-started CLI, no local_head, recorded UNBOUND.
 *  The snapshot still says verified:true — that is the hole this file pins. */
const unboundVerdict = (missionId) => ({
  id: "v-unbound",
  mission_id: missionId,
  passed: true,
  verifier: "cli://local",
  results: [{ id: "ledger-binding", passed: false, actual: "UNBOUND — this close cites no ledger head" }],
});

const unboundSnapStep = () => ({
  seq: 3,
  kind: "verify",
  title: "Verified — local runtime reported pass · UNBOUND: this close cites no ledger head",
  payload: {
    ledger_binding: "absent",
    runtime_snapshot: {
      schema: "stwin.report.v1",
      verified: true,
      unattended_hours: 4.2,
      summary: "Auth migration",
    },
  },
});

describe("T1 — status alone is not PASS; wall-clock is not verified; !TERMINAL is not Running", () => {
  it("status===completed alone cannot print PASS", () => {
    // DISTINGUISHING OBSERVABLE: highlightKind label.
    assert.equal(highlightKind(completed()).label, UNVERIFIED);
    assert.equal(missionVerdict(completed()).verified, null);
    assert.notEqual(highlightKind(completed()).label, "PASS");
  });

  it("wall-clock alone cannot print verified hours", () => {
    // No snapshot hours, no grader — elapsed created→closed must not become a number.
    const hours = verifiedHoursWithSource([completed()], {}, new Map());
    assert.equal(hours.hours, null);
    assert.equal(hours.hours_source, null);
  });

  it("!TERMINAL alone cannot mean Running when no worker holds the mission", () => {
    const brief = buildMorningBrief({
      workspace: ws,
      missions: [runningUnheld()],
      approvals: [],
      verdicts: [],
      stepsByMission: {},
      windowHours: 24,
    });
    assert.equal(brief.stats.running, 0);
    assert.equal(brief.organization_running, false);
    assert.equal(brief.highlights[0].label, NO_WORKER);
    assert.equal(brief.highlights[0].run_state, RUN_STATE.STALLED);
  });
});

describe("T2 — one mission, one run_state + verified word on four surfaces", () => {
  it("ungraded completion: Brief / Overview / Missions / Detail agree — Done + UNVERIFIED, never Waiting/PASS", () => {
    const mission = completed();
    const snapshot = buildOSSnapshot({
      workspace: ws,
      missions: [mission],
      approvals: [],
      verdicts: [],
      stepsByMission: {},
      agents: [],
      environments: [],
    });

    const briefHl = snapshot.brief.highlights.find((h) => h.mission_id === mission.id);
    const missionCard = snapshot.missions.find((c) => c.mission_id === mission.id);
    const teamCard = snapshot.team.find((c) => c.mission_id === mission.id);

    assert.ok(briefHl && missionCard && teamCard, "fixture must produce all four surface cards");

    // Missions list + Mission detail both read missionState / missionHonestyWords.
    const briefWords = missionHonestyWords(briefHl);
    const listWords = missionHonestyWords(missionCard);
    const detailWords = missionHonestyWords({ ...missionCard, status: mission.status });
    const overviewWords = missionHonestyWords(teamCard);

    // DISTINGUISHING OBSERVABLE: run_state identical across surfaces.
    assert.equal(briefWords.run_state, RUN_STATE.COMPLETED);
    assert.equal(listWords.run_state, briefWords.run_state);
    assert.equal(detailWords.run_state, briefWords.run_state);
    assert.equal(overviewWords.run_state, briefWords.run_state);

    // DISTINGUISHING OBSERVABLE: verified word identical — UNVERIFIED, never PASS.
    assert.equal(briefWords.verified_label, UNVERIFIED);
    assert.equal(listWords.verified_label, UNVERIFIED);
    assert.equal(detailWords.verified_label, UNVERIFIED);
    assert.equal(overviewWords.verified_label, UNVERIFIED);

    // G5 inversion must stay dead: completed ≠ Waiting on list/detail.
    assert.equal(listWords.state_label, "Done");
    assert.equal(detailWords.state_label, "Done");
    assert.notEqual(listWords.state_label, "Waiting");
    assert.equal(missionCard.status_label, "Done");
    assert.equal(missionState(missionCard), "done");
  });

  it("graded completion: all four surfaces print PASS with the same run_state", () => {
    const mission = completed();
    const stepsByMission = { [mission.id]: [snapStep(true)] };
    const snapshot = buildOSSnapshot({
      workspace: ws,
      missions: [mission],
      approvals: [],
      verdicts: [],
      stepsByMission,
      agents: [],
      environments: [],
    });

    const briefHl = snapshot.brief.highlights.find((h) => h.mission_id === mission.id);
    const missionCard = snapshot.missions.find((c) => c.mission_id === mission.id);
    const teamCard = snapshot.team.find((c) => c.mission_id === mission.id);

    const words = [briefHl, missionCard, teamCard].map(missionHonestyWords);
    for (const w of words) {
      assert.equal(w.run_state, RUN_STATE.COMPLETED);
      assert.equal(w.verified_label, "PASS");
      assert.equal(w.verified, true);
    }
    assert.equal(missionState(missionCard), "done");
    assert.equal(stateLabel(missionState(missionCard)), "Done");
  });

  it("held running mission: surfaces agree on WORKING — never invent a verified word", () => {
    const mission = runningHeld();
    const stepsByMission = { [mission.id]: [{ seq: 0, kind: "command" }] };
    const snapshot = buildOSSnapshot({
      workspace: ws,
      missions: [mission],
      approvals: [],
      verdicts: [],
      stepsByMission,
      agents: [],
      environments: [],
    });

    const briefHl = snapshot.brief.highlights.find((h) => h.mission_id === mission.id);
    const missionCard = snapshot.missions.find((c) => c.mission_id === mission.id);
    const teamCard = snapshot.team.find((c) => c.mission_id === mission.id);

    for (const card of [briefHl, missionCard, teamCard]) {
      const w = missionHonestyWords(card);
      assert.equal(w.run_state, RUN_STATE.WORKING);
      assert.equal(w.verified_label, null, "in-flight work has no grade word");
    }
    assert.equal(missionState(missionCard), "working");
    assert.equal(employeeState(teamCard), "working");
  });
});

describe("T3 — Hire never claims queued-for-worker without a real pending/mission id", () => {
  it("HirePanel copy (Session A) already refuses Queued-for-Claude fiction", () => {
    const src = readFileSync(join(root, "src/components/os/HirePanel.jsx"), "utf8");
    // DISTINGUISHING OBSERVABLE: the unconditional G7 promise string is gone.
    assert.doesNotMatch(src, /Queued for your linked worker \(Claude Code\)/);
    assert.match(src, /Nothing is queued yet/);
  });
});

describe("T4 — Billing/VUH copy refuses verified without verifier/snapshot source", () => {
  it("os-brief verified hours refuse wall-clock and ungraded snapshot hours", () => {
    const mission = completed();
    // Hours present, no grader → withheld, not verified.
    const ungraded = verifiedHoursWithSource(
      [mission],
      { [mission.id]: [snapStep(undefined)] },
      new Map(),
    );
    assert.equal(ungraded.hours, null);
    assert.equal(ungraded.hours_withheld_ungraded, 1);

    const graded = verifiedHoursWithSource(
      [mission],
      { [mission.id]: [snapStep(true)] },
      new Map(),
    );
    assert.equal(graded.hours, 4.2);
    assert.match(graded.hours_source, /runtime_snapshot:stwin\.report\.v1/);
  });

  it("billing.js freeCapReason no longer says verified runs", () => {
    const src = readFileSync(join(root, "base44/shared/billing.js"), "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.match(code, /function freeCapReason/);
    assert.doesNotMatch(
      code.slice(code.indexOf("function freeCapReason"), code.indexOf("function freeCapReason") + 400),
      /verified runs/,
    );
  });
});

describe("T5 — Employee Working only from honest run_state", () => {
  it("stamped STALLED cannot read Working from typing activity", () => {
    // DISTINGUISHING OBSERVABLE: employeeState — run_state wins over activity heuristics.
    assert.equal(
      employeeState({
        run_state: RUN_STATE.STALLED,
        activity: "typing",
        status: "running",
        step_count: 9,
        last_step: { title: "cmd" },
      }),
      "offline",
    );
  });

  it("stamped WORKING is the only path to Working when the producer stamped run_state", () => {
    assert.equal(
      employeeState({ run_state: RUN_STATE.WORKING, activity: "idle", status: "running" }),
      "working",
    );
    assert.equal(
      employeeState({ run_state: RUN_STATE.READY, activity: "typing", status: "running" }),
      "waiting",
    );
  });

  it("completed mission on the employee card is Done, not Working or Waiting", () => {
    const [card] = buildTeamView(
      [completed()],
      [],
      {},
      [],
    );
    assert.equal(card.run_state, RUN_STATE.COMPLETED);
    assert.equal(employeeState(card), "done");
    assert.equal(stateLabel(employeeState(card)), "Done");
  });
});

describe("T2 producer stamps — mission control carries the grade", () => {
  it("buildMissionControl stamps verified fields from highlightKind, not status", () => {
    const [ungraded] = buildMissionControl([completed()], {}, [], []);
    assert.equal(ungraded.verdict_label, UNVERIFIED);
    assert.equal(ungraded.verified, null);
    assert.equal(ungraded.status_label, "Done");

    const [graded] = buildMissionControl(
      [completed()],
      { "m-done": [snapStep(true)] },
      [],
      [],
    );
    assert.equal(graded.verdict_label, "PASS");
    assert.equal(graded.verified, true);
  });
});

describe("UNBOUND close — never PASS, never verified, never Running-from-completed", () => {
  it("a verified snapshot cannot launder an UNBOUND verdict into PASS", () => {
    // DISTINGUISHING OBSERVABLE: highlightKind label / verifiedHours.
    // Mutation: drop `&& !ledgerUnbound(verdict)` from the snapshot PASS
    // branch in missionVerdict → this fixture prints PASS and 4.2h verified.
    const mission = completed();
    const stepsByMission = { [mission.id]: [unboundSnapStep()] };
    const verdicts = [unboundVerdict(mission.id)];
    const snapshot = buildOSSnapshot({
      workspace: ws,
      missions: [mission],
      approvals: [],
      verdicts,
      stepsByMission,
      agents: [],
      environments: [],
    });

    const briefHl = snapshot.brief.highlights.find((h) => h.mission_id === mission.id);
    const missionCard = snapshot.missions.find((c) => c.mission_id === mission.id);
    const teamCard = snapshot.team.find((c) => c.mission_id === mission.id);
    assert.ok(briefHl && missionCard && teamCard);

    assert.equal(snapshot.brief.highlights.filter((h) => h.label === "PASS").length, 0);
    assert.equal(briefHl.label, UNVERIFIED);
    assert.equal(briefHl.verified, null);
    assert.equal(briefHl.run_state, RUN_STATE.COMPLETED);
    assert.notEqual(briefHl.run_state, RUN_STATE.WORKING);

    assert.equal(snapshot.brief.stats.verified_hours, null);
    assert.equal(snapshot.brief.stats.verified_hours_source, null);

    const briefWords = missionHonestyWords(briefHl);
    const listWords = missionHonestyWords(missionCard);
    const detailWords = missionHonestyWords({ ...missionCard, status: mission.status });
    const overviewWords = missionHonestyWords(teamCard);
    for (const w of [briefWords, listWords, detailWords, overviewWords]) {
      assert.equal(w.verified_label, UNVERIFIED);
      assert.equal(w.verified, null);
      assert.equal(w.run_state, RUN_STATE.COMPLETED);
      assert.equal(w.state_label, "Done");
      assert.notEqual(w.state_label, "Waiting");
      assert.notEqual(w.state, "working");
    }
    assert.equal(missionHonestyLine(briefHl), missionHonestyLine(missionCard));
    assert.equal(missionHonestyLine(missionCard), missionHonestyLine(teamCard));
    assert.match(missionHonestyLine(missionCard), /UNVERIFIED/);
    assert.doesNotMatch(missionHonestyLine(missionCard), /PASS/);

    const handled = (snapshot.brief.items || []).filter((i) => i.tier === "handled");
    assert.equal(handled.length, 0, "an UNBOUND close is not Handled overnight");

    assert.doesNotMatch(String(teamCard.last_step?.title || ""), /Verified/);
    assert.doesNotMatch(String(teamCard.recent || ""), /Verified/);
  });

  it("mutation revert of the snapshot PASS guard goes red", () => {
    const src = readFileSync(join(root, "base44/shared/os-brief.js"), "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.match(
      code,
      /snapshot\.verified === true && !ledgerUnbound\(verdict\)/,
      "removing the unbound guard from the snapshot PASS path must fail this test",
    );
  });
});
