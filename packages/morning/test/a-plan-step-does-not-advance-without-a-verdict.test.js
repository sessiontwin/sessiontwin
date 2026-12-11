/**
 * THE MULTI-STEP PLAN LOOP, RUN END TO END, LOCALLY, AT ZERO COST.
 *
 * W4 (`w4-cloud-consume-run-report-round-trip.test.js`) proved the MACHINE
 * side: a queued mission → the real `watchOnce` claim path → a real governed
 * `stwin run` → close carrying the lease token and the signed ledger head. Its
 * own boundary block names what it could not prove, and it names it honestly:
 *
 *   · the local fake STUBS `/verify` to `passed:false` and instead records
 *     `verdicts:[{passed:true}]` on CLOSE — the live plane does the opposite,
 *     so the VERDICT-WRITE path was never exercised;
 *   · the mission was hand-seeded "as if advance had run", so the
 *     ADVANCE/ENQUEUE path was never exercised either.
 *
 * Those are the two links this file runs. Meanwhile sessiontwin gained a
 * MULTI-STEP plan loop — `objectives.plan`, `observeObjectivePlanAdvance`,
 * per-step dedupe keys, and a terminal close that requires the LAST step's
 * mission to carry a passing Verdict — which had never run end to end at all,
 * only in unit tests against hand-written rows.
 *
 * WHAT RUNS HERE
 *
 *   a 2-step objective with a stored plan
 *     → advance enqueues STEP 1              (observeObjectivePlanAdvance)
 *     → a real `morning` worker child claims it and runs a real governed
 *       `stwin run` in a real scratch git repo   (watchOnce, real ledger,
 *                                                EffectProposed→Authorized→
 *                                                Resolved, independent PASS)
 *     → close + steps reach the plane, close mints NO verdict
 *     → the worker's own `/verify` call writes a REAL Verdict
 *                                                (decideVerdictRow over the
 *                                                 STORED steps)
 *     → advance enqueues STEP 2   ← THE TRANSITION NOTHING HAD EXERCISED
 *     → a second real governed run, a second Verdict
 *     → advance closes the objective "achieved", citing BOTH verdict ids
 *                                                (observeObjectiveClose)
 *
 * EVERY DECISION IS THE PRODUCT'S. The plane in `helpers/plan-plane.mjs`
 * imports the live TypeScript straight out of `sessiontwin/supabase/functions/
 * _shared/` (Node 22 type-stripping, the technique the supabase suite uses).
 * Nothing here re-implements a verdict rule or an advance rule; the harness
 * only holds rows and calls those functions with the reads the live `advance`
 * performs.
 *
 * COST: $0. The participant is `demo/participant.js` — a scripted program, not
 * a model. `watchOnce({demo:true})` is the only branch that can reach it (see
 * the W4 header for why), and it skips exactly two production gates —
 * `doctor(repo)` readiness and `recordRun` licensing. It changes NOTHING about
 * claim, steps, close, verify or advance.
 *
 * WHAT IS STILL NOT PROVEN is asserted, not narrated, in the boundary block at
 * the bottom.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { startPlanPlane } from "./helpers/plan-plane.mjs";
import { siblingPath, siblingSkip } from "./helpers/sibling.mjs";
import {
  newFixtureMachine,
  regress,
  isFixed,
  runWorker,
  cleanupTempDirs,
  mustHaveRun,
} from "./helpers/overnight.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";


/** The stwin ledger of the mission that just ran, body normalised. */
function events(repo) {
  return readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8")
    .split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .map((e) => ({ ...e, body: e.data ?? e.payload ?? {} }));
}

let plane;
let machine;
const closeBodies = [];
const observed = [];
const run = {};
let objective;
let d0;
let clockA;
let clockB;
let inflightSkip;
let step2Enqueue;
let unverifiedAdvance;
let v2;
let finalClose;
let afterClose;
/* Snapshots. The plane is live and mutable, so a state assertion written
 * against `plane.*` at assertion time reads the END of the story, not the
 * moment under test. Every "at this point" fact is frozen here. */
const snap = {};

/* The whole file runs the plane's live decision modules (helpers/plan-plane.mjs).
 * Without the sibling they cannot load: a HARNESS failure, or — only in a run
 * that declared the siblings absent — every test here skips, naming the file. */
const PLANE_SKIP = siblingSkip("supabase", "functions", "_shared", "verdict-write.ts");

before(async function () {
  if (PLANE_SKIP) return;
  plane = await startPlanPlane();
  plane.onAction("close", (body) => {
    closeBodies.push(JSON.parse(JSON.stringify(body)));
    return null; // fall through to normal handling
  });

  machine = newFixtureMachine("plan2");

  // ── The founder states an objective and attaches THEIR two steps. ───────────
  objective = plane.createObjective({
    statement: "divide() must refuse zero, twice over",
    plan: [
      { title: "step one", goal: "fix divide() to raise on zero", done_when: "unittest" },
      { title: "step two", goal: "fix divide() to raise on zero again", done_when: "unittest" },
    ],
  });

  // ── Two racing clocks read the SAME empty state. ─────────────────────────
  // Both compute observeObjectivePlanAdvance's decision, both compute
  // advanceDedupeKey from it, and the key is a pure function of DB state — so
  // the second insert must collapse onto the first, not double-enqueue.
  d0 = plane.decide(objective.id);
  clockA = plane.enqueue(objective.id, d0);
  clockB = plane.enqueue(objective.id, d0);

  // ── And the ordinary in-flight guard, one layer above the key. ───────────
  inflightSkip = plane.advance(objective.id);

  // ── STEP 1 · a real worker, a real governed run, the worker's own verify. ─
  run.one = await runWorker(machine, plane, { mode: "watch-once", timeoutMs: 180_000 });
  observed.push({ step: 1, ledger: events(machine.repo).map((e) => e.type) });

  // ── THE TRANSITION. Step 1 is completed AND carries a PASS Verdict, so the
  //    pointer moves and step 2 — the founder's second contract — is enqueued.
  step2Enqueue = plane.advance(objective.id);
  snap.objectiveAtTransition = plane.objectives.get(objective.id).status;
  snap.verdictsAtTransition = plane.verdicts.map((v) => v.id);

  // The fixture holds exactly one repairable defect. Step 2 is new work on the
  // same repo, so the harness puts the defect back; `stwin start` refuses a
  // contract that cannot fail, and a green repo would give step 2 nothing to do.
  regress(machine);

  // ── STEP 2 · run it with the independent verifier HELD. ──────────────────
  // A close with no Verdict behind it is the exact state the negative needs,
  // and it is a state the live plane reaches every time verify is slow, down,
  // or refuses: `syncToCloud` treats a failed verify as UNVERIFIED, never as a
  // lost close.
  plane.holdVerify(true);
  run.two = await runWorker(machine, plane, { mode: "watch-once", timeoutMs: 180_000 });
  observed.push({ step: 2, ledger: events(machine.repo).map((e) => e.type) });

  // NEGATIVE: with step 2 unverified the objective must NOT close.
  snap.step2VerdictsWhileHeld = plane.verdicts.filter((v) => v.mission_id === step2Enqueue.mission_id).length;
  snap.step2CloseMintedVerdicts = plane.mission(step2Enqueue.mission_id).verdicts.length;
  unverifiedAdvance = plane.advance(objective.id);
  snap.objectiveWhileUnverified = plane.objectives.get(objective.id).status;
  snap.step2StepRequests = plane.calls("steps").filter((l) => l.mission_id === step2Enqueue.mission_id);
  snap.step2Steps = [...plane.mission(step2Enqueue.mission_id).steps];
  snap.step1Steps = [...plane.mission(clockA.mission_id).steps];

  // ── The independent verifier comes back. Same function, same wire. ───────
  plane.holdVerify(false);
  v2 = await plane.verifyOverWire(
    [...plane.missions.values()].find((m) => m.dedupe_key === `obj-step:${objective.id}:1`).id,
  );

  // ── Terminal close, on evidence: both steps verified. ────────────────────
  finalClose = plane.advance(objective.id);
  afterClose = plane.advance(objective.id);
});

after(async () => {
  if (plane) {
    process.stdout.write("\n──────── OBSERVED SEQUENCE (printed by the run) ────────\n");
    for (const row of plane.journal) process.stdout.write(`${JSON.stringify(row)}\n`);
    process.stdout.write("──────── stwin ledger per step ────────\n");
    for (const o of observed) process.stdout.write(`${JSON.stringify(o)}\n`);
    process.stdout.write("──────── plane rows ────────\n");
    process.stdout.write(`verdicts: ${JSON.stringify(plane.verdicts)}\n`);
    process.stdout.write(`objective: ${JSON.stringify([...plane.objectives.values()])}\n`);
    for (const m of plane.missions.values()) {
      process.stdout.write(`mission: ${JSON.stringify({
        id: m.id, objective_id: m.objective_id, dedupe_key: m.dedupe_key,
        status: m.status, goal: m.goal, done_when: m.done_when, summary: m.summary,
        steps: m.steps.length, verdicts_minted_by_close: m.verdicts.length,
      })}\n`);
    }
    process.stdout.write("────────────────────────────────────────────────────────\n");
    await plane.close();
  }
  cleanupTempDirs();
});

describe("a plan step does not advance without a Verdict", { skip: PLANE_SKIP }, () => {
  it("the plane's decisions are the LIVE functions, not this harness's opinion", () => {
    // If these ever stop being importable the whole file is worthless, so the
    // identity of the decider is the first assertion.
    assert.equal(typeof plane.modules.vw.decideVerdictRow, "function");
    assert.equal(typeof plane.modules.obs.observeObjectivePlanAdvance, "function");
    assert.equal(typeof plane.modules.obs.advanceDedupeKey, "function");
    assert.equal(typeof plane.modules.obs.observeObjectiveClose, "function");
    assert.equal(plane.modules.vw.VERIFIER, "fn://verify");
  });

  it("STEP 1 · advance enqueues the founder's first step, with their contract", () => {
    assert.equal(d0.action, "enqueue");
    assert.equal(d0.reason, "plan_step");
    assert.equal(d0.step_index, 0);
    assert.equal(d0.step_count, 2);
    assert.equal(clockA.event, "advance.enqueued");
    assert.equal(clockA.dedupe_key, `obj-step:${objective.id}:0`);
    // The goal and done_when are the STEP's, not the objective statement's.
    assert.equal(clockA.goal, "fix divide() to raise on zero");
    assert.equal(clockA.done_when, "unittest");
  });

  it("NEGATIVE · two racing clocks mint ONE mission (same dedupe key)", () => {
    assert.equal(clockB.event, "advance.deduped");
    assert.equal(clockB.dedupe_key, clockA.dedupe_key,
      "the two clocks computed different keys — the key is not a pure function of state");
    assert.equal(clockB.existing_mission_id, clockA.mission_id);
    // And the guard one layer up: a plain advance while step 1 runs is a skip.
    assert.equal(inflightSkip.event, "advance.skipped");
    assert.match(inflightSkip.why, /active machine_queue/);
    const step0 = [...plane.missions.values()].filter((m) => m.dedupe_key === `obj-step:${objective.id}:0`);
    assert.equal(step0.length, 1, `step 1 was enqueued ${step0.length} times`);
  });

  it("STEP 1 · a REAL governed run happened, with an independent PASS in the ledger", () => {
    mustHaveRun(run.one, assert, "step-1 worker");
    assert.equal(run.one.code, 0, `worker exited non-zero\n${run.one.stderr}`);
    assert.equal(run.one.result?.ok, true, JSON.stringify(run.one.result));
    assert.equal(run.one.result.phase, "COMPLETE");
    assert.equal(run.one.result.mission_id, clockA.mission_id);

    const evs = observed[0].ledger;
    for (const t of ["EffectProposed", "EffectAuthorized", "EffectResolved", "VerificationVerdict", "MissionCompleted"]) {
      assert.ok(evs.includes(t), `step 1 ledger has no ${t}: ${evs.join(",")}`);
    }
  });

  it("STEP 1 · close minted NO verdict; /verify did — from the STORED steps", () => {
    const m1 = plane.mission(clockA.mission_id);
    assert.equal(m1.status, "completed");
    assert.equal(m1.verdicts.length, 0,
      "close minted a verdict — the plane is lying the way the legacy fake lies");
    assert.equal(closeBodies.length >= 1, true);
    assert.equal(closeBodies[0].mission_id, clockA.mission_id);
    assert.ok(closeBodies[0].local_head?.keyed, "the close carried no keyed head");

    // The Verdict the worker's own cloudVerify call produced.
    const v1 = plane.verdicts.find((v) => v.mission_id === clockA.mission_id);
    assert.ok(v1, "no Verdict row exists for step 1's mission");
    assert.equal(v1.passed, true, `step 1 Verdict did not pass: ${JSON.stringify(v1)}`);
    assert.equal(v1.unbound, false, "the Verdict is unbound — the head did not bind it");
    assert.equal(v1.attempt, 1);
    assert.equal(v1.head_authenticated, false,
      "head_authenticated flipped true — the cloud still holds no per-machine head key");
    assert.equal(v1.binding, closeBodies[0].local_head.hash,
      "the Verdict is bound to a hash that is not the head the worker cited");

    // It is independent evidence because a kind=verify step named a real
    // verifier — the thing verdict-write.ts fails closed on.
    const stored = plane.mission(clockA.mission_id).steps;
    const evidence = stored.filter((s) => s.kind === "verify" && s.payload.stwin_type === "VerificationVerdict");
    assert.equal(evidence.length >= 1, true, "no kind=verify VerificationVerdict step reached storage");
    assert.equal(evidence[0].payload.verifier, "independent-verifier");
    assert.ok(stored.some((s) => s.kind === "ledger_head"), "close filed no ledger_head citation");
  });

  it("THE TRANSITION · step 1 verified → advance enqueues STEP 2", () => {
    assert.equal(step2Enqueue.event, "advance.enqueued",
      `advance did not move to step 2: ${JSON.stringify(step2Enqueue)}`);
    assert.equal(step2Enqueue.reason, "plan_step");
    assert.equal(step2Enqueue.step_index, 1);
    assert.equal(step2Enqueue.step, "2/2");
    assert.equal(step2Enqueue.dedupe_key, `obj-step:${objective.id}:1`);
    assert.notEqual(step2Enqueue.dedupe_key, clockA.dedupe_key);
    assert.equal(step2Enqueue.goal, "fix divide() to raise on zero again",
      "step 2 did not carry the founder's SECOND contract");
    assert.equal(snap.objectiveAtTransition, "executing",
      "the objective closed early — a PASS on step 1 of 2 must not close it");
    assert.equal(snap.verdictsAtTransition.length, 1,
      "step 2 was enqueued on something other than exactly one PASS Verdict");
  });

  it("STEP 2 · a second REAL governed run, its own ledger, its own work", () => {
    mustHaveRun(run.two, assert, "step-2 worker");
    assert.equal(run.two.code, 0, `worker exited non-zero\n${run.two.stderr}`);
    assert.equal(run.two.result?.ok, true, JSON.stringify(run.two.result));
    assert.equal(run.two.result.mission_id, step2Enqueue.mission_id,
      "the second worker ran a different mission than advance enqueued");
    assert.equal(isFixed(machine), true, "step 2 did not actually repair the regression");
    const evs = observed[1].ledger;
    for (const t of ["EffectProposed", "EffectResolved", "VerificationVerdict", "MissionCompleted"]) {
      assert.ok(evs.includes(t), `step 2 ledger has no ${t}: ${evs.join(",")}`);
    }
  });

  it("REGRESSION · the SECOND mission on a repo pushes its own evidence", () => {
    /* Measured by this file on 2026-08-22, before the fix in lib/run.js:
     * mission two made ZERO `steps` requests. `beforeCount` was reset to 0 when
     * `ensureStarted` archived the terminal ledger, but `lastSynced` still came
     * from `syncStartIndex(prior)` — mission one's `last_synced_index` (27) —
     * so `pushCloudDelta` saw `events.length (27) <= 27` and sent nothing.
     *
     * On the live plane that is fatal to THIS loop, not merely untidy:
     * `verdict-write.ts` reads the independent VerificationVerdict out of
     * STORED steps, so mission two got `no_independent_evidence` (409), no
     * Verdict row existed, and `observeObjectivePlanAdvance` waited forever at
     * "waiting for a Verdict". A multi-step plan could never finish. */
    assert.ok(snap.step2StepRequests.length >= 1,
      "the second mission made NO steps request — the archive/cursor defect is back");
    assert.ok(snap.step2Steps.length > 1, "step 2 pushed no evidence of its own");
    assert.equal(snap.step2Steps.length, snap.step1Steps.length,
      `step 2 pushed ${snap.step2Steps.length} steps, step 1 pushed ${snap.step1Steps.length}`);
    const ev = snap.step2Steps.filter((s) => s.kind === "verify" && s.payload.stwin_type === "VerificationVerdict");
    assert.equal(ev.length, 1, "step 2's own independent VerificationVerdict never reached storage");
    assert.equal(ev[0].payload.verifier, "independent-verifier");
  });

  it("NEGATIVE · step 2 completed but UNVERIFIED does not close the objective", () => {
    assert.equal(snap.step2VerdictsWhileHeld, 0,
      "a Verdict existed while the verifier was held — the harness did not hold it");
    assert.equal(snap.step2CloseMintedVerdicts, 0, "close minted a verdict for step 2");
    assert.equal(unverifiedAdvance.event, "advance.skipped",
      `advance did something other than skip: ${JSON.stringify(unverifiedAdvance)}`);
    assert.match(unverifiedAdvance.why, /waiting for a Verdict/);
    assert.match(unverifiedAdvance.why, /step 2\/2/);
    assert.equal(snap.objectiveWhileUnverified, "executing",
      "the objective closed on the worker's own report");
  });

  it("STEP 2 · the independent verifier writes the second Verdict", () => {
    assert.equal(v2.status, 200, JSON.stringify(v2.json));
    assert.equal(v2.json.passed, true, JSON.stringify(v2.json));
    assert.equal(v2.json.unbound, false);
    assert.equal(v2.json.verifier, "fn://verify");
    assert.equal(plane.mission(step2Enqueue.mission_id).verdicts.length, 0,
      "close minted a verdict for step 2");
  });

  it("TERMINAL · advance closes the objective achieved, citing BOTH verdict ids", () => {
    assert.equal(finalClose.event, "advance.closed", JSON.stringify(finalClose));
    assert.equal(finalClose.to, "achieved");
    const ids = plane.verdicts.map((v) => v.id);
    assert.deepEqual(finalClose.verdict_ids, ids,
      `close cited ${JSON.stringify(finalClose.verdict_ids)} but the plane holds ${JSON.stringify(ids)}`);
    assert.equal(finalClose.verdict_ids.length, 2, "a 2-step plan closed on fewer than 2 Verdicts");
    assert.match(finalClose.why, /all 2 plan steps/);
    const obj = plane.objectives.get(objective.id);
    assert.equal(obj.status, "achieved");
    assert.deepEqual(obj.outcome_evidence.verdict_ids, finalClose.verdict_ids);
    // Idempotent: a second tick on a closed objective changes nothing.
    assert.equal(afterClose.event, "advance.close_raced");
    assert.equal(plane.objectives.get(objective.id).status, "achieved");
  });

  it("the whole run cost nothing but CPU — the participant was a script", () => {
    // `cli://script` is only reachable through the demo branch; a production
    // claim refuses it (executor-ready.js). No model was called, so this file
    // is safe to run in a loop.
    for (const m of plane.missions.values()) assert.equal(m.executor, "cli://script");
    assert.equal(run.one.stdout.includes("demo-agent:") || run.one.trace.length > 0, true);
  });
});

// ---------------------------------------------------------------------------
// THE HONEST BOUNDARY — what this proof still does NOT establish.
// ---------------------------------------------------------------------------
describe("boundary — what the plan-loop proof does not reach", { skip: PLANE_SKIP }, () => {
  it("Postgres is not here: no RLS, no missions_dedupe_uq, no claim RPCs", () => {
    // The DECISIONS are the product's; the STORAGE is this harness's Map. So
    // the dedupe proof above is "both clocks computed the same key and the
    // pre-read collapsed them" — NOT "the unique index rejected the second
    // insert". On the live plane the index is the backstop when both clocks
    // pass the pre-read simultaneously, and that race cannot be run here.
    assert.equal(plane.missions instanceof Map, true);
    assert.equal(typeof plane.modules.obs.advanceDedupeKey, "function");
  });

  it("the lease is compared raw here; the live plane compares a DIGEST", () => {
    const claim = readFileSync(siblingPath("supabase", "functions", "_shared", "claim.ts"), "utf8");
    assert.match(claim, /digestClaimToken/);
    assert.match(claim, /claimTokenMatchesStored/);
    // The fake stores the raw token as lease_holder and string-compares.
    // Wire-compatible; the digest/RPC lease path stays unexercised.
  });

  it("the missions carry repo:null, which the LIVE claim gate would refuse", () => {
    for (const m of plane.missions.values()) {
      assert.equal(m.repo, null,
        "the harness now sets a repo — the repo-gating divergence note is stale");
    }
    // repoMatchesMission("", have) === false, so the live plane would place
    // these in repo_mismatched. advance itself also refuses to enqueue without
    // a REGISTERED repo (workspace/index.ts resolveMachineRepo /
    // isRegisteredRepo) — that gate, `reserve_mission_run` billing, and
    // `pickAgentForObjective` staffing are all upstream of the decision under
    // test and are not run here.
  });

  it("no escalation/retry branch of the plan loop was exercised", () => {
    // Every run in this file passed first time. plan_step_retry, the per-step
    // escalation patterns ("… (step 2/2)"), and the founder's deny → objective
    // "failed" close have unit tests but no end-to-end run.
    const reasons = plane.journal.filter((r) => r.event === "advance.enqueued").map((r) => r.reason);
    assert.deepEqual([...new Set(reasons)], ["plan_step"]);
  });

  it("the cloud clock that CALLS advance is not here", () => {
    // pg_cron → workspace `advance` is the live trigger. This file calls
    // advance directly, so the schedule, the Vault credential and the HTTP
    // hop are out of scope by construction.
    assert.equal(plane.calls("start").length, 0,
      "a mission was created through the report API — advance must be the only enqueuer");
  });
});
