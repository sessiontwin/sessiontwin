/**
 * §14 OVERNIGHT — what the crash matrix could not see.
 *
 * THE FOUNDER TEST: if the Founder closes the laptop, can the company keep doing
 * useful, GOVERNED, VERIFIABLE work? The crash matrix proved recovery across ten
 * kill points. Every one of its machines got a FRESH repo — and that is exactly
 * what hid the worst defect in this package:
 *
 *   nothing had ever asked one repo to run a SECOND mission.
 *
 * A real overnight queue is many missions against a few repos. Measured on this
 * machine, 2026-08-10, before the fix in `ensureStarted`:
 *
 *   mission 1  "FIRST GOAL alpha"  → COMPLETE · VERIFIED   (it really ran)
 *   the repo regresses
 *   mission 2  "SECOND GOAL beta — fix the regression"
 *              → claimed · **0 participant launches** · nothing executed
 *              → closed in the cloud as completed / passed:true, carrying
 *                 mission one's summary "FIRST GOAL alpha · COMPLETE · VERIFIED"
 *              → the regression untouched
 *
 * Every later mission drains the same way, so the whole queue reports green
 * having done nothing. §19: *an agent's claim of success must never become proof
 * of success* — here not even an agent claimed it. A stale ledger did.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 2026-08-16 — WHY OV1/OV2/OV4 NOW EXPECT A RUN WHERE THEY ONCE EXPECTED A REFUSAL
 *
 * The first fix for the defect above was a REFUSAL: `ensureStarted` saw a ledger
 * that already named a mission and would not start a second one, whatever state
 * that ledger was in. Safe, and — for a COMPLETED leftover — permanently stuck:
 * watch claimed the next cloud row, refused to start it, released, claimed it
 * again, cycling Ready↔Working forever until a human moved `.stwin/` by hand. An
 * overnight queue that needs a human between every two missions is not one.
 *
 * `archiveTerminalLedger` (lib/run.js) is the narrower rule that replaced it,
 * and it turns on exactly one distinction:
 *
 *   ledger phase COMPLETED / ABANDONED → `.stwin` is MOVED to
 *       `<repo>/.git/morning/archives/<phase>-<id>-<ts>` — out of the working
 *       tree, so nothing that walks the tree reads yesterday's evidence as
 *       today's context — and the next mission starts on a ledger of its own.
 *   ledger phase EXECUTING / VERIFYING / anything else → UNTOUCHED, and the
 *       start is refused exactly as before.
 *
 * So OV1/OV2, which pinned "refused", were pinning the OLD mechanism — mission
 * two now legitimately runs. What they must still pin is the LAW, which did not
 * move (THE-COMPANY.md §21: *the system must never manufacture PASS*):
 *
 *   · mission two does its OWN work    — the repo really changes (isFixed), and
 *                                        its own ledger holds its own launch
 *   · mission two gets its OWN verdict — one verdict, its own goal in the
 *                                        summary, never mission one's
 *   · nothing of mission one's leaks   — mission one's ledger is in the archive
 *                                        directory, not in the live one
 *   · the guard still exists           — OV4 holds the other half of the
 *                                        distinguishing pair: a LIVE ledger is
 *                                        still refused and the lease still goes
 *                                        back, no close, no verdict
 *
 * Every one of those goes red again the moment a change lets mission two inherit
 * mission one's ledger, whether by not archiving, by archiving a live ledger, or
 * by closing mission two from evidence it did not produce.
 *
 * MEASURED THE SAME DAY, OPEN, AND DELIBERATELY NOT ASSERTED HERE: mission two
 * closes with ZERO steps pushed to the cloud. `runMission` snapshots
 * `beforeCount = readLocalEvents(repo).length` (lib/run.js ~985) BEFORE calling
 * `ensureStarted`, which is what archives — so the step cursor starts at mission
 * one's event count (27) while mission two's fresh ledger restarts at 0, and the
 * whole delta is skipped. The verdict is still mission two's own and still
 * earned by a real done-when verification, so the law above holds; but §21's
 * verifier "checks evidence", and for the second mission on a repo there is
 * none in the cloud to check. That is a lib/ defect, not a test expectation, so
 * it is reported rather than pinned green here.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * These are real processes against a real HTTP cloud. Nothing is mocked: the
 * assertions read what the cloud committed and what the repo actually contains.
 */
import { it, before, beforeEach, afterEach, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { join, basename } from "node:path";
import { readFileSync, readdirSync, existsSync, rmSync } from "node:fs";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import {
  newFixtureMachine, regress, isFixed, runWorker, mustHaveRun, ledger,
  tempDir, cleanupTempDirs, writeParticipant, PARTICIPANTS, startLockHolder,
} from "./helpers/overnight.mjs";
import { loadCloudState, cloudStatePath } from "../lib/run.js";

// Every credential this suite creates stays in its temp $HOME.
process.env.MORNING_CREDENTIAL_STORE = "file";

function underHome(machine, fn) {
  const prev = process.env.HOME;
  process.env.HOME = machine.home;
  try {
    return fn();
  } finally {
    process.env.HOME = prev;
  }
}

function claimState(machine) {
  return underHome(machine, () => loadCloudState(machine.repo));
}

/**
 * The archived ledgers `archiveTerminalLedger` leaves behind, as ABSOLUTE
 * paths. Yesterday's evidence, moved aside — never deleted, so an operator can
 * still read what the previous mission actually did.
 *
 * They live in `<repo>/.git/morning/archives`, OUT of the working tree, and
 * `archivesInTree` below is the other half of that: whatever is kept, nothing
 * that walks the tree may find it. See
 * test/an-archived-ledger-leaves-the-working-tree.test.js.
 */
function archives(machine) {
  const root = join(machine.repo, ".git", "morning", "archives");
  if (!existsSync(root)) return [];
  return readdirSync(root).map((n) => join(root, n));
}

/** An archived ledger left where the next mission's tools can read it. */
function archivesInTree(machine) {
  return readdirSync(machine.repo).filter((n) => n.startsWith(".stwin.") && n !== ".stwin");
}

/** Read a ledger out of an ARCHIVED directory, normalised like `ledger()`. */
function ledgerAt(dir) {
  const p = join(dir, "events.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean)
    .map((e) => ({ ...e, data: e.data ?? e.payload ?? {} }));
}

/**
 * Every RUNTIME mission a ledger claims to hold, as `{id, goal}`.
 *
 * The id is stwin's own `mi_…`, which is what makes two nights of the SAME goal
 * sentence distinguishable at all (OV2). Reading the goal alone would let a
 * repeat of last night's sentence look like last night's mission.
 */
function missionsIn(events) {
  return events
    .filter((e) => e.type === "MissionCreated")
    .map((e) => ({ id: e.data?.id ?? null, goal: String(e.data?.goal ?? "") }));
}

/**
 * EVERYTHING this mission's row in the cloud actually says — every step, every
 * verdict, no exclusions.
 *
 * It used to exclude `GraphIndexed`, because one really did carry the previous
 * mission's words (see `assertOnlyGraphContextBleed`, retired 2026-08-22 with
 * the fix in `archiveTerminalLedger`). A carve-out in the thing that reads the
 * evidence is a carve-out in the assertion, so there is none.
 */
function cloudPayload(mission) {
  return JSON.stringify({ steps: mission.steps, verdicts: mission.verdicts });
}

/**
 * NOT ONE STEP OF THIS MISSION'S EVIDENCE MENTIONS THE PREVIOUS ONE.
 *
 * MEASURED 2026-08-22: this was, for one day, a narrower rule. Mission two's
 * row really did carry a step of mission one's words —
 *
 *   kind=note  GraphIndexed  "- MISSION mi_… — FIRST GOAL alpha —
 *                             .stwin.completed-…/brief.md:L1  [6 links]"
 *
 * — because `archiveTerminalLedger` left the finished ledger in the WORKING
 * TREE, where the code-graph indexer walked it. It was pinned rather than
 * hidden (`assertOnlyGraphContextBleed`: kind=note, GraphIndexed, citing a
 * `.stwin.completed-` path) so it could not widen silently. The archive now
 * leaves the tree, so the pin is gone and the plain rule is back.
 *
 * `nonEmpty` is not decoration: mission two pushed ZERO steps once (the cursor
 * defect in test/every-mission-syncs-its-own-evidence.test.js), and a negative
 * over an empty array is green for the worst reason there is.
 */
function assertNothingOfTheOtherMission(mission, needle, assert) {
  assert.ok(mission.steps.length > 0, "HARNESS: no evidence at all — the check below is vacuous");
  const leaking = mission.steps.filter((s) => JSON.stringify(s).includes(needle));
  assert.deepEqual(
    leaking.map((s) => JSON.stringify(s).slice(0, 300)), [],
    `a step carries the previous mission's words (${needle})`,
  );
}

describe("§14 overnight — a mission's verdict is its own, or there is none", () => {
  let cloud;

  beforeEach(async () => { cloud = await startFakeCloud(); });
  afterEach(async () => { await cloud.close(); });
  after(() => cleanupTempDirs());

  /**
   * The control for the two refusals below (rule 4: a guard that cannot go red
   * for the healthy case is pinning a constant). One mission, one repo, all the
   * way through — this must keep working, or the "fix" is just a refusal.
   */
  it("OV0 CONTROL one mission on a fresh repo still runs and closes COMPLETE", async () => {
    const a = newFixtureMachine("ov0");
    cloud.addMission({ id: "m-ov0", goal: "fix divide()" });

    const run = await runWorker(a, cloud);
    mustHaveRun(run, assert);
    assert.equal(run.result?.ok, true, `mission must complete: ${run.result?.error}`);

    const m = cloud.mission("m-ov0");
    assert.equal(m.status, "completed");
    assert.equal(m.verdicts.length, 1);
    assert.equal(m.verdicts[0].passed, true);
    assert.ok(m.steps.length > 0, "evidence reached the cloud");
    assert.equal(isFixed(a), true, "the participant really changed the repo");
  });

  it("OV1 a second mission is never closed from the first mission's ledger — the terminal one is archived and mission two earns a verdict of its own", async () => {
    // WHAT CHANGED, AND WHY (see the file header). This test used to assert
    // `m2.status === "running"` — a refusal. `archiveTerminalLedger` replaced the
    // blanket refusal with a phase test, so a COMPLETED leftover is moved aside
    // and mission two runs. The defect this test was written for is unchanged and
    // still fully covered below: mission two must do its own work and be graded
    // on its own ledger. What is no longer acceptable is the QUEUE being wedged.
    const FIRST = "FIRST GOAL alpha";
    const SECOND = "SECOND GOAL beta — fix the regression";
    const a = newFixtureMachine("ov1");
    cloud.addMission({ id: "m-first", goal: FIRST });

    const first = await runWorker(a, cloud);
    mustHaveRun(first, assert, "first worker");
    assert.equal(cloud.mission("m-first").status, "completed", "mission one really ran");
    assert.equal(isFixed(a), true, "mission one really changed the repo");
    const [runtimeOne] = missionsIn(ledger(a));
    assert.equal(runtimeOne.goal, FIRST, "mission one's ledger is mission one's");
    assert.ok(runtimeOne.id, "and it has a runtime mission id of its own");

    // The repo regresses — the ordinary life of a repository between two nights.
    regress(a);
    assert.equal(isFixed(a), false);
    assert.deepEqual(archives(a), [], "nothing has been archived yet");
    assert.deepEqual(archivesInTree(a), [], "and nothing archived is in the tree");

    cloud.addMission({ id: "m-second", goal: SECOND });
    const second = await runWorker(a, cloud);
    mustHaveRun(second, assert, "second worker");
    assert.equal(second.result?.ok, true, `mission two must run: ${second.result?.error}`);
    assert.equal(second.result?.mission_id, "m-second");

    // THE MECHANISM, named. Exactly one archive, holding mission ONE's ledger,
    // and a LIVE ledger holding exactly one mission — mission two's, with a
    // different runtime id. Every later assertion rests on this separation, so
    // it is checked rather than assumed.
    const moved = archives(a);
    assert.equal(moved.length, 1, `exactly one ledger was archived, saw ${JSON.stringify(moved)}`);
    assert.match(basename(moved[0]), /^completed-/, "a COMPLETED ledger is archived as completed");
    assert.deepEqual(
      archivesInTree(a), [],
      "the archive is out of the working tree — nothing that walks it can read mission one",
    );
    assert.deepEqual(
      missionsIn(ledgerAt(moved[0])).map((m) => m.goal), [FIRST],
      "yesterday's evidence is kept, and it is still yesterday's",
    );
    const runtimeTwo = missionsIn(ledger(a));
    assert.equal(runtimeTwo.length, 1, "the live ledger holds exactly one mission");
    assert.equal(runtimeTwo[0].goal, SECOND, "and it is mission two's");
    assert.notEqual(
      runtimeTwo[0].id, runtimeOne.id,
      "a NEW runtime mission — not mission one's, renamed",
    );

    // THE WORK. This is the observable the original defect failed on: mission two
    // was closed green with **0 participant launches** and the regression still
    // in the tree. Both halves are pinned — the ledger says a participant ran,
    // and the file on disk says what it did.
    assert.ok(
      ledger(a).filter((e) => e.type === "ParticipantLaunchResult").length >= 1,
      "mission two launched a participant of its own",
    );
    assert.equal(isFixed(a), true, "and the regression mission two was given is actually fixed");

    // THE VERDICT IS ITS OWN. `passed:true` alone would have been satisfied by
    // the broken run too — what distinguishes them is WHOSE sentence the cloud
    // was handed. Before the fix this row read
    // "FIRST GOAL alpha · COMPLETE · VERIFIED".
    const m2 = cloud.mission("m-second");
    assert.equal(m2.status, "completed");
    assert.equal(m2.verdicts.length, 1, "exactly one verdict — not zero, not a second one");
    assert.equal(m2.verdicts[0].passed, true);
    assert.ok(
      m2.verdicts[0].summary.includes(SECOND),
      `mission two's verdict must be about mission two: ${JSON.stringify(m2.verdicts[0].summary)}`,
    );
    // Rule 4: the negative below can only fail honestly because the positive
    // above proves the payload is not simply empty.
    assert.equal(cloudPayload(m2).includes(SECOND), true, "mission two's row says mission two's words");
    assert.equal(
      cloudPayload(m2).includes(FIRST), false,
      "not one syllable of mission one's ledger may appear on mission two's row",
    );
    // …including the code context it was handed, which is where mission one's
    // brief used to arrive from the archive left beside the live ledger.
    assert.ok(m2.steps.length > 0, "mission two pushed evidence of its own");
    assertNothingOfTheOtherMission(m2, FIRST, assert);

    // And mission one was closed once and left alone — an archive is not a reopen.
    assert.equal(cloud.mission("m-first").verdicts.length, 1);
    assert.equal(cloud.calls("close").filter((c) => c.mission_id === "m-first").length, 1);
    assert.equal(
      cloud.calls("close").filter((c) => c.mission_id === "m-second").length, 1,
      "mission two is closed exactly once, by the run that did it",
    );

    // LIVENESS: the lease is not held after a terminal close, and this machine's
    // local state names the mission it actually finished.
    assert.equal(m2.lease_holder, null, "a closed mission holds no lease");
    assert.equal(claimState(a).closed, true);
    assert.equal(claimState(a).local_mission_for, "m-second");

    // THE POINT OF THE WHOLE FILE: a queue is many missions against a few repos.
    // The old refusal wedged here forever; a broken archive would drain green.
    // Night three, on the same repo, must be night three's.
    regress(a);
    cloud.addMission({ id: "m-third", goal: "THIRD GOAL gamma — fix it again" });
    const third = await runWorker(a, cloud);
    mustHaveRun(third, assert, "third worker");
    assert.equal(third.result?.ok, true, `the queue keeps draining: ${third.result?.error}`);
    const m3 = cloud.mission("m-third");
    assert.equal(m3.verdicts.length, 1);
    assert.equal(cloudPayload(m3).includes("THIRD GOAL gamma"), true);
    assert.equal(cloudPayload(m3).includes(FIRST), false, "still nothing of mission one's");
    assert.equal(cloudPayload(m3).includes(SECOND), false, "and nothing of mission two's");
    assert.equal(isFixed(a), true, "the third mission did its own work too");
    assert.equal(archives(a).length, 2, "two nights archived, two nights kept");
  });

  it("OV2 the SAME goal queued twice does not inherit the first mission's verdict — identity is the mission id, not the sentence", async () => {
    // A Founder enqueues "run the nightly suite" every night. Comparing goal
    // TEXT would hand night two the verdict night one earned.
    //
    // WHAT CHANGED (see the file header): this used to assert night two was
    // REFUSED. `archiveTerminalLedger` moves night one's COMPLETED ledger aside,
    // so night two runs — which is the whole point of a nightly queue. The law
    // is untouched and is what is pinned here: with the goal SENTENCE identical
    // in both rows, only the runtime mission id and night two's own work can
    // tell the two nights apart, so those are the observables. If anything ever
    // hands night two night one's ledger, the ids collide and this goes red.
    const SAME = "run the nightly suite";
    const a = newFixtureMachine("ov2");
    cloud.addMission({ id: "m-night-1", goal: SAME });

    const first = await runWorker(a, cloud);
    mustHaveRun(first, assert, "night one");
    assert.equal(cloud.mission("m-night-1").status, "completed");
    const [nightOne] = missionsIn(ledger(a));
    assert.ok(nightOne?.id, "night one has a runtime mission id");

    regress(a);
    assert.equal(isFixed(a), false);
    cloud.addMission({ id: "m-night-2", goal: SAME });
    const second = await runWorker(a, cloud);
    mustHaveRun(second, assert, "night two");
    assert.equal(second.result?.ok, true, `night two must run: ${second.result?.error}`);
    assert.equal(second.result?.mission_id, "m-night-2");

    // IDENTITY IS THE MISSION ID. Two nights, one sentence, two runtime missions
    // — night one's is in the archive, night two's is the live ledger, and they
    // are different missions. This is the assertion the goal text cannot make.
    const moved = archives(a);
    assert.equal(moved.length, 1, `night one's ledger was archived, saw ${JSON.stringify(moved)}`);
    const archivedOne = missionsIn(ledgerAt(moved[0]));
    assert.deepEqual(archivedOne.map((m) => m.id), [nightOne.id], "the archive holds night ONE");
    const nightTwo = missionsIn(ledger(a));
    assert.equal(nightTwo.length, 1, "the live ledger holds exactly one mission");
    assert.equal(nightTwo[0].goal, SAME);
    assert.notEqual(
      nightTwo[0].id, nightOne.id,
      "night two is a NEW runtime mission — the same sentence is not the same mission",
    );

    // NIGHT TWO'S VERDICT IS EARNED, NOT INHERITED. The summaries are identical
    // strings here (identical goals), so the summary proves nothing — what does
    // is that night two launched its own participant and the regression it was
    // given is gone.
    assert.ok(
      ledger(a).filter((e) => e.type === "ParticipantLaunchResult").length >= 1,
      "night two launched a participant of its own",
    );
    assert.ok(
      ledger(a).filter((e) => e.type === "VerificationVerdict").length >= 1,
      "and was verified on its own ledger",
    );
    assert.equal(isFixed(a), true, "the regression night two was queued for is actually fixed");

    const m2 = cloud.mission("m-night-2");
    assert.equal(m2.status, "completed");
    assert.equal(m2.verdicts.length, 1, "one verdict, minted by the run that earned it");
    assert.equal(
      cloud.mission("m-night-1").verdicts.length, 1,
      "and night one's verdict count is unchanged — night two did not re-close it",
    );
    assert.equal(cloud.calls("close").filter((c) => c.mission_id === "m-night-2").length, 1);
  });

  it("OV3 CONTROL a genuine resume of the SAME mission still closes it — the binding permits recovery, it does not forbid work", async () => {
    // The liveness half of OV1/OV2. A worker that crashed after its own local
    // mission was created must be able to come back and finish it — otherwise
    // the refusal above would strand every crash instead of every duplicate.
    const a = newFixtureMachine("ov3");
    cloud.addMission({ id: "m-resume", goal: "fix divide()" });

    // Die after the lease is confirmed: the local runtime mission does not exist
    // yet, but the claim does. The resume must create and finish it.
    const crashed = await runWorker(a, cloud, { crashAt: "after:claim#2" });
    assert.equal(crashed.killed, true, "worker must die by SIGKILL, not return");
    const token = claimState(a).claim_token;
    assert.ok(token, "claim survived the crash");

    const resumed = await runWorker(a, cloud);
    mustHaveRun(resumed, assert, "resuming worker");
    assert.equal(resumed.result?.ok, true, `resume must finish the work: ${resumed.result?.error}`);

    const m = cloud.mission("m-resume");
    assert.equal(m.status, "completed");
    assert.equal(m.verdicts.length, 1, "closed exactly once across the crash");
    assert.equal(isFixed(a), true, "the resumed mission really did the work");
    assert.equal(
      claimState(a).local_mission_for, "m-resume",
      "the runtime mission is recorded as belonging to this cloud mission",
    );
  });

  it("OV4 a LIVE ledger is refused before any claim, never archived, and never leaves a dangling release to close", async () => {
    // `releaseClaim` clears `claimed` but leaves mission_id with closed:false —
    // which read to flushPendingCloud as "a local mission awaiting its close",
    // so every pre-flight refusal that releases fell through to syncToCloud and
    // graded the NEW mission from whatever ledger this repo happened to hold.
    // Measured 2026-08-10: only the 403 earned by the just-cleared token stopped
    // it landing. That is luck, not a guard.
    //
    // WHAT CHANGED (see the file header). This test used to reach the refusal by
    // running mission one to COMPLETION and offering a second — and that leftover
    // is now archived, so mission two runs (OV1 covers it). The refusal it exists
    // to test did not go away; it narrowed to NON-TERMINAL ledgers, and this is
    // now the other half of `archiveTerminalLedger`'s distinguishing pair:
    //
    //     OV1: leftover phase COMPLETED → archived, mission two runs.
    //     OV4: leftover phase EXECUTING → untouched, mission two refused.
    //
    // If a change ever let the archive touch a live ledger, this test goes red —
    // which is exactly the guard that must not weaken: an EXECUTING ledger is
    // another mission's work IN FLIGHT, and grading a new mission from it (or
    // moving it out from under the process writing it) is the §21 violation.
    const a = newFixtureMachine("ov4");
    cloud.addMission({ id: "m-ov4-first", goal: "FIRST" });

    // Die mid-run, so `.stwin` is left EXECUTING rather than COMPLETED.
    const crashed = await runWorker(a, cloud, { crashAt: "after:steps#1" });
    assert.equal(crashed.killed, true, "the first worker must die by SIGKILL, not return");
    assert.deepEqual(
      missionsIn(ledger(a)).map((m) => m.goal), ["FIRST"],
      "the repo is left holding mission one's live ledger",
    );

    // Drop this machine's binding to that ledger. With it, the next cycle would
    // legitimately RESUME mission one (that liveness is OV3's job). Without it,
    // the repo holds a live mission this machine has no record of — a human's
    // `stwin start`, or a second machine on a shared filesystem, which is the
    // case `ensureStartedLocked`'s refusal is written for.
    underHome(a, () => rmSync(cloudStatePath(a.repo), { force: true }));
    assert.equal(claimState(a), null, "the binding is gone");

    cloud.addMission({ id: "m-ov4-second", goal: "SECOND" });
    const refused = await runWorker(a, cloud);
    mustHaveRun(refused, assert);
    assert.equal(refused.result?.phase, "start");
    assert.match(String(refused.result?.error || ""), /already holds a different mission/i);
    assert.match(String(refused.result?.error || ""), /EXECUTING/, "and it names the phase it would not touch");
    assert.ok(refused.result?.blocked?.do, "a refusal must name the way out (rule 7)");

    // THE LEDGER WAS NOT MOVED. A live mission's evidence stays where its own
    // process is still writing it.
    assert.deepEqual(archives(a), [], "a live ledger is never archived");
    assert.deepEqual(
      missionsIn(ledger(a)).map((m) => m.goal), ["FIRST"],
      "and mission one's ledger is still the live one",
    );

    /* THE BRAKE (added this session, `lib/run.js` `localLedgerOccupant`, wired
     * in `watchOnceLocked` BEFORE `cloudPending`/`cloudClaim`) SUPERSEDES what
     * this test used to pin here. Before it: "m-ov4-second" was claimed off
     * the queue, confirmed, and only THEN refused at `start`, so a lease was
     * taken and handed back, and the local claim file was left in the
     * `mission_id` set / `claimed:false` / `closed:false` / `released_at`
     * shape that `flushPendingCloud`'s 2026-08-10 fix had to learn to read as
     * "not mine to close". That fix stays exactly as it is — nothing here
     * removes it — but the brake means this specific path can no longer
     * PRODUCE that shape at all: a repo whose ledger is already occupied is
     * refused before "m-ov4-second" is ever fetched from the queue, so there
     * is no claim, no lease, no release, and no local claim file to leave
     * behind. That is a stronger guarantee than the one this test used to
     * measure, not a different one — see the BRAKE's own suite,
     * a-worker-that-cannot-start-does-not-keep-claiming.test.js, for the
     * direct proof against the fake cloud's request log. */
    assert.equal(
      cloud.calls("claim").filter((c) => c.mission_id === "m-ov4-second").length, 0,
      "the brake means this mission was never claimed, so there is nothing to release",
    );
    assert.equal(
      cloud.calls("release").filter((c) => c.mission_id === "m-ov4-second").length, 0,
      "nothing was claimed, so nothing needed to be released",
    );
    assert.equal(
      cloud.calls("close").filter((c) => c.mission_id === "m-ov4-second").length, 0,
      "and certainly nothing this machine never held was ever closed",
    );
    assert.equal(cloud.mission("m-ov4-second").lease_holder, null, "still sitting in the queue, untouched");

    // No local claim record was ever written for the refused mission — the
    // dangerous half-state above simply cannot exist for this path any more.
    assert.equal(claimState(a), null, "no local claim record — the claim never happened");

    // A LATER cycle must not resurrect it either: the same ledger occupant is
    // still there, so the same brake fires again.
    const nextCycle = await runWorker(a, cloud, { exitAt: "after:claim#1" });
    mustHaveRun(nextCycle, assert, "next cycle");
    assert.equal(nextCycle.result?.phase, "start", JSON.stringify(nextCycle.result));
    assert.equal(
      cloud.calls("close").filter((c) => c.mission_id === "m-ov4-second").length, 0,
      "still no close on the next cycle",
    );
    assert.equal(cloud.mission("m-ov4-second").verdicts.length, 0);
    assert.equal(isFixed(a), false, "and nothing was executed for mission two");
  });
});

describe("§14 overnight — CP6: two direct watchOnce() callers cannot both run the mission", () => {
  let cloud;

  beforeEach(async () => { cloud = await startFakeCloud(); });
  afterEach(async () => { await cloud.close(); });
  after(() => cleanupTempDirs());

  it("OV10 CP6 CLOSED for one machine — watchOnce() in a second PROCESS is refused while another holds the lock", async () => {
    // The crash matrix left this OPEN with the exact interleaving: two processes
    // that both call `watchOnce()` directly (library use, not the `morning watch`
    // CLI, which goes through watchLoop's lock) each renew the SAME claim_token,
    // and the cloud answers `already_claimed` to both — renewal is LWW, there is
    // no CAS and no fencing token, so nothing downstream can tell them apart.
    // Two supervisors then run the same mission against the same repo.
    //
    // WHY A HOLDER AND NOT `Promise.all` OF TWO WORKERS. The first draft raced
    // two real workers and went red once, then green — a flake, and rule 3 says
    // an unexplained anomaly invalidates the run, so here is the explanation:
    // two processes started together do not necessarily OVERLAP. The first can
    // claim, run the whole mission and release before the second reaches
    // `acquireWatchLock`, and then both legitimately get the lock. That is
    // correct behaviour — mutual exclusion, not serialisation forever — so a
    // test asserting one refusal was asserting a timing coincidence. A live
    // holder makes the overlap a fact instead of a hope.
    const a = newFixtureMachine("ov10");
    cloud.addMission({ id: "m-ov10", goal: "fix divide()" });

    const holder = await startLockHolder(a, cloud);
    let blocked;
    try {
      blocked = await runWorker(a, cloud, { timeoutMs: 120_000 });
      mustHaveRun(blocked, assert, "blocked worker");
    } finally {
      // Our own child, by pid (rule 8).
      holder.kill("SIGKILL");
      await new Promise((r) => holder.once("exit", r));
    }

    // THE OBSERVABLE. Before the fix `watchOnce` took no lock at all: this
    // process claimed the mission and ran a second supervisor over the same repo.
    assert.equal(blocked.result?.phase, "lock", `watchOnce must refuse while another process holds the lock, got ${JSON.stringify(blocked.result)}`);
    assert.match(String(blocked.result?.error || ""), /another morning watch holds the lock/);

    // SAFETY: it never reached the cloud queue, so it cannot have taken the work.
    assert.equal(cloud.calls("claim").length, 0, "a locked-out process claims nothing");
    assert.equal(cloud.mission("m-ov10").lease_holder, null, "the mission is untouched");
    assert.equal(ledger(a).length, 0, "and no second runtime mission was created");

    // LIVENESS + the control (rule 4): with the holder dead, the very same call
    // proceeds and does the work. Without this, `return {phase:"lock"}` at the
    // top of watchOnce would satisfy every assertion above.
    const free = await runWorker(a, cloud, { timeoutMs: 180_000 });
    mustHaveRun(free, assert, "unblocked worker");
    assert.notEqual(free.result?.phase, "lock", "a dead holder must not strand the repo");
    assert.equal(free.result?.ok, true, `the mission must actually run: ${free.result?.error}`);
    assert.equal(cloud.mission("m-ov10").verdicts.length, 1, "closed exactly once");
    assert.equal(isFixed(a), true, "the work really happened");
  });
});

describe("§14 overnight — provider failure: 'it failed' and 'we could not tell' are different words", () => {
  let cloud;
  let scripts;

  before(() => { scripts = tempDir("overnight-participants-"); });
  beforeEach(async () => { cloud = await startFakeCloud(); });
  afterEach(async () => { await cloud.close(); });
  after(() => cleanupTempDirs());

  it("OV5 a provider that EXITS NON-ZERO is reported as failed, never as completed", async () => {
    const a = newFixtureMachine("ov5");
    const script = writeParticipant(scripts, "exits-non-zero", PARTICIPANTS.exitsNonZero);
    cloud.addMission({ id: "m-ov5", goal: "fix divide()" });

    const run = await runWorker(a, cloud, { env: { MORNING_DEMO_PARTICIPANT: script } });
    mustHaveRun(run, assert);

    const m = cloud.mission("m-ov5");
    assert.notEqual(m.status, "completed", "a provider that refused to work did not complete the mission");
    assert.equal(
      m.verdicts.every((v) => v.passed === false), true,
      "no PASS may be minted for a provider that exited 3",
    );
    assert.equal(isFixed(a), false, "and the repo is untouched, which is the ground truth");

    // The DISTINGUISHING observable: the ledger says this launch ENDED, with a
    // code. That is what separates it from the hang below.
    const launches = ledger(a).filter((e) => e.type === "ParticipantLaunchResult");
    assert.ok(launches.length >= 1, "the launch is on the ledger");
    assert.equal(launches[0].data.reason, "exit", "an exit is recorded as an exit");
    assert.equal(launches[0].data.exitCode, 3, "with the code the provider actually returned");
  });

  it("OV6 a provider that HANGS is reported as a stall — never as an exit code, never as PASS", async () => {
    const a = newFixtureMachine("ov6");
    const script = writeParticipant(scripts, "hangs", PARTICIPANTS.hangs);
    cloud.addMission({ id: "m-ov6", goal: "fix divide()" });

    const run = await runWorker(a, cloud, {
      timeoutMs: 180_000,
      env: {
        MORNING_DEMO_PARTICIPANT: script,
        // The ceiling under test. `runMission` used to hardcode 120000 with no
        // name; a suite cannot prove a two-minute rule in a two-minute test.
        MORNING_STALL_MS: "4000",
        MORNING_MAX_WAIT_MS: "4000",
        MORNING_LAUNCH_TIMEOUT_MS: "20000",
      },
    });
    mustHaveRun(run, assert);

    const m = cloud.mission("m-ov6");
    assert.notEqual(m.status, "completed", "a hung provider never completes a mission");
    assert.equal(m.verdicts.every((v) => v.passed === false), true, "and never earns a PASS");

    // THE DISTINCTION THIS TEST EXISTS FOR. A hang must not be reported with the
    // vocabulary of a failure the provider chose: there is no exit code, because
    // the provider never returned one. Reporting `exit 0` or `exit 1` here would
    // be the runtime inventing an outcome it did not observe.
    const launches = ledger(a).filter((e) => e.type === "ParticipantLaunchResult");
    assert.ok(launches.length >= 1, "the launch is on the ledger");
    const first = launches[0].data;
    assert.ok(
      first.reason === "stall" || first.reason === "timeout",
      `a hang must be reported as stall/timeout, got ${JSON.stringify(first.reason)}`,
    );
    assert.equal(first.exitCode, null, "we could not tell — so no exit code is invented");
    assert.equal(first.signal, "SIGKILL", "the runtime is the one that ended it, and says so");
    assert.equal(isFixed(a), false);
  });

  it("OV7 a provider whose result object is malformed reports UNMEASURED cost, never $0", async () => {
    // `tokensFrom`/`costUsd` return null rather than 0 for exactly this reason:
    // an unmeasured spend displayed as zero is indistinguishable from a free
    // mission, which is how a budget dimension stops being enforced while still
    // appearing on the dashboard.
    const a = newFixtureMachine("ov7");
    const script = writeParticipant(scripts, "malformed", PARTICIPANTS.malformedResult);
    cloud.addMission({ id: "m-ov7", goal: "fix divide()" });

    const run = await runWorker(a, cloud, { env: { MORNING_DEMO_PARTICIPANT: script } });
    mustHaveRun(run, assert);

    const launches = ledger(a).filter((e) => e.type === "ParticipantLaunchResult");
    assert.ok(launches.length >= 1);
    const d = launches[0].data;
    /* This test was GREEN on 2026-08-11 while its participant never executed a
     * line. The uid-502 provisioning made every participant in this file die at
     * `Cannot find module`, and a participant that never started also reports
     * null cost and null tokens — so the three assertions below were satisfied
     * by the wrong thing entirely, and the file's other ten tests went red
     * around it. `mustHaveRun` did not catch it: `ran` means the WORKER reached
     * the cloud, which happens before the participant is launched.
     *
     * The malformed script chooses exit 0. A loader failure is exit 1. Pinning
     * the exit code is what makes this test able to fail when the provider it
     * claims to be testing was never run. */
    assert.equal(
      d.exitCode, 0,
      `the malformed-result participant exits 0; this launch exited ${d.exitCode}, `
      + "so the fixture never ran and this test proves nothing about accounting",
    );
    assert.equal(d.costUsd, null, "unparseable accounting is unmeasured, not free");
    assert.equal(d.tokens, null, "unparseable accounting is unmeasured, not zero");
    assert.equal(d.sessionId, null, "a session id that is not a UUID never reaches an argv");
    // A BudgetConsumed event would assert a spend nobody measured.
    assert.equal(
      ledger(a).filter((e) => e.type === "BudgetConsumed").length, 0,
      "no budget event may be written for a launch that reported nothing",
    );
  });
});

describe("§14 overnight — the cloud goes away, and the operator cancels", () => {
  let cloud;

  beforeEach(async () => { cloud = await startFakeCloud(); });
  afterEach(async () => { cloud.clearChaos(); await cloud.close(); });
  after(() => cleanupTempDirs());

  it("OV8 the cloud is unreachable for a window mid-run — the mission still closes exactly once", async () => {
    const a = newFixtureMachine("ov8");
    cloud.addMission({ id: "m-ov8", goal: "fix divide()" });

    // A partition SHORTER than the lease TTL: 5xx on every step push for a
    // window, then the network comes back. The worker must not release a lease
    // it still holds, must not abandon the mission, and must not double-close.
    let stepCalls = 0;
    cloud.onAction("steps", () => {
      stepCalls += 1;
      return stepCalls <= 3 ? { code: 503, json: { error: "upstream unavailable" } } : null;
    });

    const run = await runWorker(a, cloud, { timeoutMs: 180_000 });
    mustHaveRun(run, assert);
    assert.ok(stepCalls > 3, `the partition must actually have been hit, saw ${stepCalls} step calls`);

    const m = cloud.mission("m-ov8");
    assert.equal(m.verdicts.length, 1, "exactly one verdict despite the partition");
    assert.equal(m.status, "completed");
    assert.ok(m.steps.length > 0, "evidence survived the outage");
    assert.equal(isFixed(a), true, "and the work itself was done");

    // A 503 is transient — it must never be mistaken for a lost lease.
    assert.equal(claimState_(a).abandoned ?? false, false, "a network blip is not a lost claim");
    assert.equal(cloud.calls("release").length, 0, "never hand back a lease we still hold");
  });

  it("OV9 a cancel that lands mid-run stops the work, hands the lease back, and closes nothing", async () => {
    const a = newFixtureMachine("ov9");
    const scripts = tempDir("overnight-cancel-");
    const script = writeParticipant(scripts, "hangs", PARTICIPANTS.hangs);
    cloud.addMission({ id: "m-ov9", goal: "fix divide()" });

    const run = await runWorker(a, cloud, {
      mode: "abort-mid-run",
      timeoutMs: 180_000,
      env: {
        MORNING_DEMO_PARTICIPANT: script,
        ABORT_AFTER_MS: "2500",
        MORNING_STALL_MS: "60000",       // the STALL must not be what stops it
        MORNING_LAUNCH_TIMEOUT_MS: "60000",
      },
    });
    mustHaveRun(run, assert);
    assert.ok(run.trace.some((t) => t.aborting), "the cancel really fired");

    assert.equal(run.result?.aborted, true, "the cycle reports it was cancelled");
    assert.equal(run.result?.phase, "abort");

    const m = cloud.mission("m-ov9");
    // SAFETY: a cancelled mission is not a failed one and is certainly not a
    // completed one. Nothing may be minted from work that was interrupted.
    assert.equal(m.verdicts.length, 0, "a cancel mints no verdict");
    assert.notEqual(m.status, "completed");
    // LIVENESS: the lease goes back so the work is not stranded on a laptop
    // whose lid just closed.
    assert.equal(m.lease_holder, null, "cancelled work returns to the queue");
    assert.equal(claimState_(a).claimed, false, "local claim cleared");
  });
});

function claimState_(machine) {
  const prev = process.env.HOME;
  process.env.HOME = machine.home;
  try {
    return loadCloudState(machine.repo) || {};
  } finally {
    process.env.HOME = prev;
  }
}
