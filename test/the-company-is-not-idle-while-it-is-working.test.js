/**
 * TWO SENTENCES THE PRODUCT SAID ABOUT A LIVE WORKSPACE, NEITHER OF THEM TRUE
 * — THE-COMPANY.md §38 (No Fiction), §13 (AI Employees).
 *
 * Read off production on 2026-08-11, in one snapshot:
 *
 *   brief.headline.primary  "Organization is idle."
 *   …in a payload carrying one Objective in status `executing` and three
 *   Missions, and whose own `stats.running` / `organization_running` were built
 *   from the run derivation while the headline was not.
 *
 *   team[…]                 {"name":"Proof Engineer","state":"running","runs_on":null}
 *   …in a workspace where every Environment was `offline`. §13: "Their visible
 *   state must correspond to real Runtime state… If the worker is offline, the
 *   UI must not show it working."
 *
 * One defect with two faces: a status column read as a fact about the world.
 * `missionRunState` is the answer to "is anybody on shift" and both surfaces
 * now ask it — so the tests below drive the REAL producers (`buildMorningBrief`,
 * `buildOSSnapshot`, `mergeAgentsIntoTeam`, `employeeState`) and assert on the
 * words a founder reads, never on a stubbed view.
 *
 * Every test names its DISTINGUISHING OBSERVABLE: the value that moves between
 * a truthful company and a fabricating one.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildMorningBrief,
  buildOSSnapshot,
  buildHeadline,
  buildMissionControl,
  buildTeamView,
  RUN_STATE,
} from "../base44/shared/os-brief.js";
import { mergeAgentsIntoTeam } from "../base44/shared/hire-agent.js";
import { employeeState, displayStateLabel, missionState } from "../src/lib/os-presentation.js";

const ws = { id: "ws-live", name: "Elena Inc", owner_email: "elena@example.test" };
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

/** The live shape: an Objective the Super Agent is executing. */
const executingObjective = () => ({
  id: "obj-1",
  workspace_id: ws.id,
  goal: "Ship the billing migration",
  status: "executing",
  created_date: iso(5 * 3600000),
  last_tick_at: iso(4 * 60000),
});

/** A cloud mission with ledger steps — running by the one derivation. */
const cloudMission = (id) => ({
  id,
  workspace_id: ws.id,
  goal: `Cloud work ${id}`,
  title: `Cloud work ${id}`,
  status: "running",
  executor: "agent://worker",
  created_date: iso(3 * 3600000),
});

/**
 * Machine work with no lease and no linked machine — STALLED, not running.
 * No `machine_queue` kind, so it is not even claimable: this is the Elena case,
 * a `status: "running"` row that no machine can pick up and none is holding.
 */
const strandedMachineMission = (id) => ({
  id,
  workspace_id: ws.id,
  goal: `Machine work ${id}`,
  title: `Machine work ${id}`,
  status: "running",
  source: "cli",
  executor: "cli://claude-code",
  repo: "elena/billing",
  created_date: iso(3 * 3600000),
  lease_holder: null,
  leased_at: null,
});

/* ------------------------------------------------------------------ *
 * UNTRUTH 1 — "Organization is idle." with work in flight
 * ------------------------------------------------------------------ */

test("THE LIVE CASE: an executing objective and three running missions do not read as idle", () => {
  const missions = ["m1", "m2", "m3"].map(cloudMission);
  const stepsByMission = {
    m1: [{ seq: 0, kind: "command", title: "run" }],
    m2: [{ seq: 0, kind: "command", title: "run" }],
    m3: [{ seq: 0, kind: "command", title: "run" }],
  };

  const brief = buildMorningBrief({
    workspace: ws,
    missions,
    approvals: [],
    stepsByMission,
    objectives: [executingObjective()],
    windowHours: 24,
  });

  // DISTINGUISHING OBSERVABLE: headline.primary — the first sentence the user reads.
  assert.notEqual(brief.headline.primary, "Organization is idle.");
  assert.match(brief.headline.primary, /3 missions in flight/);

  // …and it must not have bought the truth by claiming progress instead.
  assert.match(brief.headline.primary, /Nothing finished/);
  assert.doesNotMatch(brief.headline.primary, /completed/);

  // The headline and the numbers underneath it are the same two arrays now.
  assert.equal(brief.stats.running, 3);
  assert.equal(brief.organization_running, true);
  assert.equal(brief.stats.completed, 0, "nothing has finished, and nothing says it has");
  assert.equal(brief.stats.verified_hours, null, "unmeasured is null, never 0");
});

test("the same company through the whole OS snapshot — one payload, one answer", () => {
  const missions = ["m1", "m2", "m3"].map(cloudMission);
  const snapshot = buildOSSnapshot({
    workspace: ws,
    missions,
    approvals: [],
    stepsByMission: Object.fromEntries(missions.map((m) => [m.id, [{ seq: 0, kind: "command" }]])),
    objectives: [executingObjective()],
    agents: [],
  });

  assert.notEqual(snapshot.brief.headline.primary, "Organization is idle.");
  assert.notEqual(
    snapshot.brief.headline.primary,
    "No overnight activity in this window.",
    "three held missions ARE activity, whatever closed in the window",
  );
  assert.match(snapshot.brief.headline.primary, /3 missions in flight/);
  assert.equal(snapshot.brief.stats.running, 3);
  // Two channels in the same payload cannot disagree about whether work exists.
  assert.equal(
    /idle/i.test(snapshot.brief.headline.primary),
    false,
    "the headline may not say idle while organization_running is true",
  );
  assert.equal(snapshot.brief.organization_running, true);
});

test("a judgment item is what used to unmask the literal — it no longer can", () => {
  // `!parts.length && !pending.length` took the "No overnight activity" branch,
  // so "Organization is idle." was only ever reachable WITH pending judgment:
  // the headline said idle and the line beneath it said an item needed them.
  const missions = [cloudMission("m1")];
  const brief = buildMorningBrief({
    workspace: ws,
    missions,
    approvals: [{
      id: "a1",
      mission_id: "m1",
      kind: "judgment",
      question: "Ship it?",
      options: ["yes", "no"],
      answered: false,
      risk: "high",
    }],
    stepsByMission: { m1: [{ seq: 0, kind: "command" }] },
    objectives: [executingObjective()],
  });

  assert.ok(brief.judgment.count > 0, "the fixture must reproduce the pending-item branch");
  assert.notEqual(brief.headline.primary, "Organization is idle.");
  assert.match(brief.headline.secondary, /judgment/);
});

test("work in flight and work nobody holds are two different sentences", () => {
  // Three open machine missions, no lease, no linked machine. Every one of them
  // says `status: "running"`; not one of them is running.
  const stranded = ["s1", "s2"].map(strandedMachineMission);
  const brief = buildMorningBrief({
    workspace: ws,
    missions: stranded,
    approvals: [],
    stepsByMission: {},
    objectives: [],
  });

  // DISTINGUISHING OBSERVABLE: the headline names the ABSENCE of a worker, the
  // fact the old input contract was structurally unable to carry.
  assert.equal(brief.stats.running, 0, "no lease and no machine is not running");
  assert.equal(brief.organization_running, false);
  assert.match(brief.headline.primary, /2 missions open/);
  assert.match(brief.headline.primary, /No worker is on any of them/);
  assert.notEqual(brief.headline.primary, "Organization is idle.");
});

test("an objective with no mission row yet is still not an idle company", () => {
  const brief = buildMorningBrief({
    workspace: ws,
    missions: [],
    approvals: [],
    objectives: [executingObjective()],
  });
  assert.match(brief.headline.primary, /1 objective open/);
  assert.match(brief.headline.primary, /No missions running/);
});

test("the word survives where it is true — a company at rest still reads at rest", () => {
  // §38 cuts both ways: the fix must not make "idle" unreachable, or the
  // headline stops being able to report the one state it was written for.
  const quiet = buildMorningBrief({
    workspace: ws,
    missions: [],
    approvals: [],
    objectives: [],
  });
  assert.equal(quiet.headline.primary, "No overnight activity in this window.");

  // And the literal itself, reached the only way it now can be: judgment
  // pending, nothing open, nothing running, no live objective.
  assert.deepEqual(
    buildHeadline({ completed: [], stopped: [], failed: [], pending: [{ id: "j1" }] }),
    { primary: "Organization is idle.", secondary: "1 item needs your judgment." },
  );

  // A window that DID close work reports the outcomes, unchanged.
  assert.equal(
    buildHeadline({
      completed: [{ id: "m1" }], stopped: [], failed: [], pending: [], running: [{ id: "m2" }],
    }).primary,
    "1 mission completed.",
  );
});

/* ------------------------------------------------------------------ *
 * UNTRUTH 2 — an employee reading as working with no machine
 * ------------------------------------------------------------------ */

const proofEngineer = (environmentId = null) => ({
  id: "agent-proof",
  workspace_id: ws.id,
  display_name: "Proof Engineer",
  role_title: "Proof Engineer",
  department_id: "engineering",
  executor_uri: "cli://claude-code",
  environment_id: environmentId,
  primary_mission_goal: "Prove the billing migration",
  status: "active",
  hire_phase: "ready",
  hired_at: iso(2 * 3600000),
});

const hireMission = (over) => ({
  id: "m-proof",
  workspace_id: ws.id,
  agent_id: "agent-proof",
  goal: "Prove the billing migration",
  title: "Prove the billing migration",
  status: "running",
  source: "cli",
  executor: "cli://claude-code",
  repo: "elena/billing",
  created_date: iso(2 * 3600000),
  ...over,
});

function teamCardFor({ agents, missions, environments, stepsByMission = {} }) {
  const snapshot = buildOSSnapshot({
    workspace: ws,
    missions,
    approvals: [],
    stepsByMission,
    agents,
    environments,
  });
  return snapshot.team.find((t) => t.agent_id === "agent-proof");
}

test("THE LIVE CASE: an employee with no live environment does not read as working", () => {
  const card = teamCardFor({
    agents: [proofEngineer(null)],
    missions: [hireMission({})],
    environments: [],
    // Steps exist. "Something was written once" is not "somebody is on shift".
    stepsByMission: { "m-proof": [{ seq: 0, kind: "command", title: "npm test" }] },
  });

  assert.ok(card, "the hire must appear on the team");
  assert.equal(card.status, "running", "the Mission row still says what it says");

  // DISTINGUISHING OBSERVABLE: the state the card is rendered from, and the word
  // beside the avatar. The row field and the derived field now disagree, and the
  // derived one is the one the screen reads.
  assert.equal(card.run_state, RUN_STATE.STALLED);
  assert.equal(card.run_state_source, "mission_run_state:m-proof");
  assert.notEqual(employeeState(card), "working");
  assert.notEqual(displayStateLabel(card), "Working");
  assert.equal(employeeState(card), "offline");

  // The second channel: an avatar that types is a claim that typing happens.
  assert.notEqual(card.activity, "typing");
  assert.notEqual(card.eta, "Working");
});

test("an OFFLINE linked machine is §13's literal sentence", () => {
  const offlineEnv = {
    id: "env-1",
    workspace_id: ws.id,
    label: "elena-macbook",
    last_seen_at: iso(6 * 3600000),
  };
  // The lease is held and the ledger has steps — the mission genuinely reads
  // WORKING. The machine it claims to be running on last reported six hours
  // ago. "If the worker is offline, the UI must not show it working."
  const card = teamCardFor({
    agents: [proofEngineer("env-1")],
    missions: [hireMission({ lease_holder: "claimdig:abc", leased_at: iso(30000) })],
    environments: [offlineEnv],
    stepsByMission: { "m-proof": [{ seq: 0, kind: "command", title: "npm test" }] },
  });

  assert.equal(card.environment_status, "offline");
  assert.notEqual(employeeState(card), "working");
  assert.equal(card.run_state, RUN_STATE.STALLED);
  assert.equal(card.environment_presence_source, "environment:env-1");
});

test("THE PAIR: the identical hire with a live machine on shift DOES read as working", () => {
  const onlineEnv = {
    id: "env-1",
    workspace_id: ws.id,
    label: "elena-macbook",
    last_seen_at: iso(20000),
  };
  const held = hireMission({ lease_holder: "claimdig:abc", leased_at: iso(30000) });

  const working = teamCardFor({
    agents: [proofEngineer("env-1")],
    missions: [held],
    environments: [onlineEnv],
    stepsByMission: { "m-proof": [{ seq: 0, kind: "command", title: "npm test" }] },
  });
  // Same hire, same mission, same steps — the lease is the only thing removed.
  const unheld = teamCardFor({
    agents: [proofEngineer("env-1")],
    missions: [hireMission({})],
    environments: [onlineEnv],
    stepsByMission: { "m-proof": [{ seq: 0, kind: "command", title: "npm test" }] },
  });

  assert.equal(working.run_state, RUN_STATE.WORKING);
  assert.equal(employeeState(working), "working");
  assert.equal(displayStateLabel(working), "Working");
  assert.equal(working.eta, "Working");

  assert.notEqual(employeeState(unheld), "working");
  assert.notEqual(
    employeeState(working),
    employeeState(unheld),
    "the held lease is what moves the word — nothing else differs",
  );
});

test("a hire with no mission at all is standing by, not working", () => {
  const card = teamCardFor({
    agents: [proofEngineer(null)],
    missions: [],
    environments: [],
  });
  assert.equal(card.run_state, null, "no mission, nothing derived — null, not a flattering default");
  assert.equal(card.run_state_source, null, "no value, no source");
  assert.equal(card.eta, "Standing by");
  assert.notEqual(employeeState(card), "working");
});

/* ------------------------------------------------------------------ *
 * THE STRUCTURAL GUARD — one derivation, and no surface may keep a
 * private opinion about the word "working".
 * ------------------------------------------------------------------ */

test("every card the real producers emit carries the derivation, sourced", () => {
  const snapshot = buildOSSnapshot({
    workspace: ws,
    missions: [
      hireMission({}),
      cloudMission("m1"),
      strandedMachineMission("s1"),
      { ...cloudMission("m2"), status: "completed", closed_at: iso(3600000) },
    ],
    approvals: [],
    stepsByMission: { m1: [{ seq: 0, kind: "command" }] },
    agents: [proofEngineer(null)],
    environments: [],
  });

  assert.ok(snapshot.team.length > 0, "the fixture must produce team cards");
  for (const card of snapshot.team) {
    if (card.mission_id) {
      assert.ok(card.run_state, `${card.name} shows a mission and must carry a run state`);
      assert.equal(
        card.run_state_source,
        `mission_run_state:${card.mission_id}`,
        `${card.name}'s run state must name the row it came from`,
      );
    }
    // The invariant that makes the two untruths one bug: no card may read as
    // working unless the ONE derivation says its mission is working.
    if (employeeState(card) === "working") {
      assert.equal(
        card.run_state,
        RUN_STATE.WORKING,
        `${card.name} reads Working — only missionRunState may say that`,
      );
    }
  }
});

test("mergeAgentsIntoTeam alone — no snapshot, no view — still refuses to invent Working", () => {
  const cards = mergeAgentsIntoTeam(
    [proofEngineer(null)],
    [],
    [hireMission({})],
    { items: [], count: 0 },
  );
  const card = cards.find((c) => c.agent_id === "agent-proof");
  assert.equal(card.run_state, RUN_STATE.STALLED);
  assert.equal(card.eta, "No worker");
  assert.notEqual(employeeState(card), "working");
});

/* ------------------------------------------------------------------ *
 * THE SECOND IMPLEMENTATION — mission cards were honest by a PARALLEL
 * copy of the same judgment, which is the shape that produced both
 * untruths above and the shape that makes the next one silent.
 * ------------------------------------------------------------------ */

/** The same machine work, with a machine demonstrably holding it. */
const heldMachineMission = (id) => ({
  ...strandedMachineMission(id),
  lease_holder: "claimdig:abc",
  leased_at: iso(30000),
});

/**
 * Words a founder reads as "something is happening right now".
 *
 * Every one of these was, at some point in this file's history, emitted by a
 * surface that had not asked whether anybody was on shift: "Working" off a
 * `status_label` string, "Active" off `!TERMINAL.includes(status)`, "Strong"
 * and "Excellent" off a status→adjective lookup called `health`, "On track" off
 * `statusLabel("running")`.
 */
const CLAIMS_WORK_IS_HAPPENING = new Set([
  "working", "active", "running", "on track", "in progress", "strong", "excellent",
]);

/**
 * Fields that legitimately carry a raw row value or free prose, and so are not
 * claims of their own. `status` IS the database column and a card may state it;
 * `run_state` is the derivation itself; a `*_source` names a row. The rest are
 * goals and summaries a human wrote.
 */
const NOT_A_STATE_CLAIM = new Set([
  "status", "run_state", "mission", "mission_id", "title", "impact", "recent",
  "goal", "name", "role", "executor", "recommendation", "primary_mission_goal",
]);

/** Every string a card shows that is a claim about the state of the world. */
function stateClaims(card) {
  const out = [];
  for (const [key, value] of Object.entries(card)) {
    if (NOT_A_STATE_CLAIM.has(key) || key.endsWith("_source")) continue;
    if (typeof value === "string") out.push([key, value]);
    // machine_ui is `{ state, label }` — two more places the word can appear.
    else if (value && typeof value === "object" && typeof value.state === "string") {
      out.push([`${key}.state`, value.state], [`${key}.label`, String(value.label || "")]);
    }
  }
  return out;
}

const isRunning = (run) => run === RUN_STATE.WORKING || run === RUN_STATE.STARTING;

/** One company with one of everything: held, stranded, cloud, and finished. */
function mixedCompany() {
  return buildOSSnapshot({
    workspace: ws,
    missions: [
      hireMission({}),                 // machine work, no lease → STALLED
      // Its own executor, so `buildTeamView` gives it a card of its own rather
      // than collapsing it onto the hire's newer stranded mission.
      { ...heldMachineMission("h1"), executor: "cli://codex" },
      cloudMission("m1"),              // cloud work with steps → WORKING
      cloudMission("m2"),              // cloud work, empty ledger → READY
      strandedMachineMission("s1"),    // `running`, nobody on it → STALLED
      { ...cloudMission("m3"), status: "completed", closed_at: iso(3600000) },
      { ...cloudMission("m4"), status: "failed", closed_at: iso(3600000) },
    ],
    approvals: [],
    stepsByMission: {
      m1: [{ seq: 0, kind: "command", title: "npm test" }],
      h1: [{ seq: 0, kind: "command", title: "npm test" }],
    },
    agents: [proofEngineer(null)],
    environments: [],
  });
}

test("every MISSION card the real producer emits carries the derivation, sourced", () => {
  const snapshot = mixedCompany();
  assert.ok(snapshot.missions.length >= 6, "the fixture must produce mission cards");

  for (const card of snapshot.missions) {
    assert.ok(card.run_state, `${card.mission_id} must carry a run state`);
    assert.equal(
      card.run_state_source,
      `mission_run_state:${card.mission_id}`,
      `${card.mission_id}'s run state must name the row it came from`,
    );
  }
});

test("THE GUARD: no mission surface says work is happening unless the derivation does", () => {
  const snapshot = mixedCompany();
  let claimsSeen = 0;
  let statesSeen = 0;

  for (const card of snapshot.missions) {
    statesSeen += stateClaims(card).length;
    // The pill the founder actually reads.
    const pill = missionState(card);
    if (pill === "working" || pill === "reviewing") {
      assert.equal(
        card.run_state,
        RUN_STATE.WORKING,
        `${card.mission_id} renders "${pill}" — only missionRunState may say that`,
      );
    }
    // …and every other string on the card that is a claim of its own.
    for (const [field, value] of stateClaims(card)) {
      if (!CLAIMS_WORK_IS_HAPPENING.has(value.toLowerCase())) continue;
      claimsSeen += 1;
      assert.ok(
        isRunning(card.run_state),
        `${card.mission_id}.${field} = "${value}" while run_state is `
        + `"${card.run_state}" — a second opinion about whether work is happening`,
      );
    }
  }

  // A guard that inspects nothing passes everything. This company HAS work in
  // flight, so some card must be saying so — and the scan must be reaching the
  // fields where it says it.
  assert.ok(statesSeen > 0, "stateClaims found no state fields to check");
  assert.ok(claimsSeen > 0, "no card claimed work — the fixture proves nothing");
});

test("THE GUARD: no TEAM card claims work, or health, the derivation cannot support", () => {
  const snapshot = mixedCompany();
  assert.ok(snapshot.team.length > 0, "the fixture must produce team cards");
  let claimsSeen = 0;

  for (const card of snapshot.team) {
    // Nothing on a Mission row measures health, so no card may carry one.
    assert.equal(card.health, null, `${card.name} carries an unmeasured health`);
    assert.equal(card.health_source, null, `${card.name}: no value, no source`);
    assert.equal("health_derived" in card, false, "a flag is not a source");

    for (const [field, value] of stateClaims(card)) {
      if (!CLAIMS_WORK_IS_HAPPENING.has(value.toLowerCase())) continue;
      claimsSeen += 1;
      assert.ok(
        card.run_state && isRunning(card.run_state),
        `${card.name}.${field} = "${value}" while run_state is `
        + `"${card.run_state}" — a second opinion about whether work is happening`,
      );
    }
  }

  assert.ok(claimsSeen > 0, "no team card claimed work — the fixture proves nothing");
});

test("the literal 'Active' is gone from the executor path, not just the hire path", () => {
  // `buildTeamView` is the producer the hire cards inherit from, so the literal
  // has to die HERE or it comes back the next time a card matches an executor.
  // Distinct executors, so `buildTeamView` emits one card each rather than
  // collapsing them onto the newest mission of a shared executor.
  const team = buildTeamView(
    [
      strandedMachineMission("s1"),
      { ...heldMachineMission("h1"), executor: "cli://codex" },
    ],
    [],
    { h1: [{ seq: 0, kind: "command" }] },
    [],
  );
  const stranded = team.find((c) => c.mission_id === "s1");
  const held = team.find((c) => c.mission_id === "h1");

  // DISTINGUISHING OBSERVABLE: the word, and the row it now cites.
  assert.equal(stranded.eta, "No worker", "open work nobody holds is not 'Active'");
  assert.equal(stranded.eta_source, "mission_run_state:s1");
  assert.equal(stranded.run_state, RUN_STATE.STALLED);

  // THE PAIR: identical mission, lease held — the word moves, and only then.
  assert.equal(held.eta, "Working");
  assert.equal(held.run_state, RUN_STATE.WORKING);
  assert.equal(held.eta_source, "mission_run_state:h1");

  for (const card of team) assert.notEqual(card.eta, "Active");
});

test("a mission that stopped still says so — the fix does not mute the true words", () => {
  // §38 cuts both ways: terminal status is a FACT about the row, and a card
  // that can no longer report it has traded one untruth for another.
  const cards = buildMissionControl(
    [
      { ...cloudMission("done"), status: "completed", closed_at: iso(3600000) },
      { ...cloudMission("bad"), status: "failed", closed_at: iso(3600000) },
      { ...strandedMachineMission("stop"), status: "refused", closed_at: iso(3600000) },
    ],
    {}, [], [],
  );
  const by = Object.fromEntries(cards.map((c) => [c.mission_id, c]));

  assert.equal(by.done.status_label, "Done");
  assert.equal(by.done.run_state, RUN_STATE.COMPLETED);
  assert.equal(by.bad.status_label, "Failed");
  assert.equal(by.bad.run_state, RUN_STATE.BLOCKED);
  assert.equal(by.stop.status_label, "Stopped safely");
  assert.equal(by.stop.run_state, RUN_STATE.BLOCKED);
  assert.equal(missionState(by.bad), "blocked");
  assert.equal(missionState(by.done), "done", "completed must not invert to Waiting (G5)");
  assert.notEqual(missionState(by.done), "waiting");
});

test("'On track' was a claim about a trajectory nobody measured", () => {
  // A `running` cloud row with an empty ledger. `statusLabel` called that
  // "On track"; the derivation calls it what it is.
  const [card] = buildMissionControl([cloudMission("m1")], {}, [], []);
  assert.notEqual(card.status_label, "On track");
  assert.equal(card.status_label, "Ready");
  assert.equal(card.run_state, RUN_STATE.READY);
  assert.equal(missionState(card), "waiting");

  // The same row once something is written to its ledger.
  const [live] = buildMissionControl(
    [cloudMission("m1")],
    { m1: [{ seq: 0, kind: "command" }] },
    [], [],
  );
  assert.equal(live.status_label, "Working");
  assert.equal(live.run_state, RUN_STATE.WORKING);
  assert.equal(missionState(live), "working");
});

test("the mission card and the employee card beside it cannot disagree", () => {
  // The original defect in one sentence: two surfaces, two answers, one
  // workspace. Same snapshot, same mission — one derivation, so one answer.
  const snapshot = mixedCompany();
  for (const teamCard of snapshot.team) {
    if (!teamCard.mission_id) continue;
    const missionCard = snapshot.missions.find((c) => c.mission_id === teamCard.mission_id);
    if (!missionCard) continue;
    // The employee card may be downgraded further by its OWN worker being
    // offline (hireRunState), so it may not claim MORE than the mission does.
    if (employeeState(teamCard) === "working") {
      assert.equal(
        missionCard.run_state,
        RUN_STATE.WORKING,
        `${teamCard.name} reads Working while its mission card says `
        + `"${missionCard.run_state}"`,
      );
    }
  }
});
