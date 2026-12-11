/**
 * ACCEPTANCE — THE WHOLE CHAIN, DRIVEN.
 *
 *   engineering mission PASSES
 *     → the Twin folds and records product_changed
 *       → a content follow-up is PROPOSED as a question and nothing else
 *         → the founder approves
 *           → the objective is admitted, carrying a one-step plan
 *             → the worker's ContextPack says what shipped and WHY it exists
 *               → the content mission is verified and an outcome is recorded
 *                 → the Twin folds again and knows both happened
 *
 * WHAT THIS TEST IS AND IS NOT. It drives the REAL modules — foldCompany,
 * diffTwin, matchSubscriptions, admissionFor, compileContextPack,
 * missionOutcomeRow — over an in-memory set of rows shaped exactly like the
 * plane's. Nothing is stubbed except the storage.
 *
 * It therefore proves the LOGIC of the loop and it does NOT prove the loop ran
 * against Supabase, that a model wrote anything, or that a grader graded it.
 * Those are the live run, they need the migrations pushed, and this file
 * deliberately does not pretend to cover them. A green tick here is
 * "the chain is correct", never "the chain has happened".
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

const { foldCompany, diffTwin, twinDigest } = await load("functions/_shared/twin-fold.ts");
const { matchSubscriptions, admissionFor, subscriptionApprovalPattern } =
  await load("functions/_shared/department-subscriptions.ts");
const { compileContextPack } = await load("functions/_shared/context-pack.ts");
const { missionOutcomeRow } = await load("functions/_shared/mission-outcome-write.ts");

/** The plane, in memory. Only what the fold reads. */
function newPlane() {
  return {
    missions: [], verdicts: [], objectives: [], approvals: [],
    agents: [
      { id: "eng-1", department_id: "engineering", status: "active" },
      { id: "writer-1", department_id: "content", status: "active" },
    ],
    repositories: [{ id: "r1", full_name: "acme/app", default_branch: "main", language: "JavaScript", has_tests: true }],
    company_maps: [],
    inference: null,
    snapshots: [],
  };
}

/** One `advance` tick, as the handler performs it: fold, diff, write-if-changed. */
async function tick(plane) {
  const state = foldCompany(plane);
  const digest = await twinDigest(state);
  const prev = plane.snapshots[plane.snapshots.length - 1] || null;
  if (prev && prev.digest === digest) return { unchanged: true, deltas: [], seq: prev.seq, digest };
  const deltas = diffTwin(prev?.state || null, state);
  const seq = (prev?.seq || 0) + 1;
  plane.snapshots.push({ seq, digest, prev_digest: prev?.digest || null, state, deltas });
  return { unchanged: false, deltas, seq, digest };
}

const CONTENT_SUB = {
  id: "sub-content",
  on_delta: "product_changed",
  department_id: "content",
  status: "active",
  title_template: "Write up what shipped in {{repo}}",
  goal_template: "Verdict {{subject_id}} passed on engineering mission {{mission_id}} in {{repo}}. "
    + "Write docs/content/RUNBOOK.md against the brief in docs/content/.",
  done_when: "proof-note",
};

describe("the chain", () => {
  it("runs end to end, and every gate holds on the way", async () => {
    const plane = newPlane();

    /* ── seq 1: an empty-ish company. NOTHING is proposed on a first fold. */
    const t1 = await tick(plane);
    assert.equal(t1.seq, 1);
    assert.deepEqual(t1.deltas, [], "seq 1 emits nothing — a new company is not a changed one");
    assert.equal(matchSubscriptions(t1.deltas, [CONTENT_SUB]).proposals.length, 0);

    /* ── engineering does the work. */
    plane.objectives.push({ id: "obj-eng", status: "executing", department_id: "engineering", updated_at: "2026-09-06T10:00:00Z" });
    plane.missions.push({
      id: "m-eng", status: "completed", kind: "machine_queue",
      objective_id: "obj-eng", agent_id: "eng-1", repo: "acme/app", updated_at: "2026-09-06T10:30:00Z",
    });
    const t2 = await tick(plane);
    assert.ok(t2.seq === 2 && !t2.unchanged, "the company changed, so a snapshot was written");
    assert.ok(
      !t2.deltas.some((d) => d.kind === "product_changed"),
      "A COMPLETED MISSION IS THE WORKER'S OWN ACCOUNT OF ITSELF — not a product change (§21)",
    );

    /* ── the verifier, which is not the worker, writes PASS. */
    plane.verdicts.push({
      id: "v-eng", mission_id: "m-eng", verdict: "PASS", attempt: 1,
      evidence: [{ kind: "verify", detail: "npm test" }], head_authenticated: true,
      created_at: "2026-09-06T10:35:00Z",
    });
    const t3 = await tick(plane);
    const productChanged = t3.deltas.find((d) => d.kind === "product_changed");
    assert.ok(productChanged, "a verified engineering PASS IS a product change");
    assert.equal(productChanged.subject_id, "v-eng");
    assert.equal(productChanged.facts.repo, "acme/app");
    assert.equal(productChanged.facts.department_source, "objective");

    /* ── PROPOSE. One question. No objective, no mission. */
    const { proposals } = matchSubscriptions(t3.deltas, [CONTENT_SUB]);
    assert.equal(proposals.length, 1);
    const proposal = proposals[0];
    assert.match(proposal.goal, /Verdict v-eng passed on engineering mission m-eng in acme\/app/);
    assert.equal(proposal.done_when, "proof-note");

    const objectivesBefore = plane.objectives.length;
    const missionsBefore = plane.missions.length;
    plane.approvals.push({
      id: "ap-1", pattern: proposal.pattern, question: proposal.question,
      kind: "judgment", answered: false, answer: null, answered_by: null, objective_id: null,
      proposal: {
        kind: "department_subscription", subscription_id: proposal.subscription_id,
        department_id: proposal.department_id, on_delta: proposal.on_delta,
        title: proposal.title, goal: proposal.goal, done_when: proposal.done_when, delta: proposal.delta,
      },
      created_at: "2026-09-06T10:36:00Z",
    });
    assert.equal(plane.objectives.length, objectivesBefore, "PROPOSING CREATED NO OBJECTIVE");
    assert.equal(plane.missions.length, missionsBefore, "and no mission");

    /* ── an unanswered card admits nothing, however many ticks pass. */
    for (let i = 0; i < 3; i++) {
      await tick(plane);
      assert.equal(admissionFor(plane.approvals[0]).ok, false, "an open question is not consent");
    }

    /* ── a MACHINE answer admits nothing either. §19. */
    plane.approvals[0] = { ...plane.approvals[0], answered: true, answer: "approve", answered_by: null };
    const machineTry = admissionFor(plane.approvals[0]);
    assert.equal(machineTry.ok, false);
    assert.equal(machineTry.refusal.reason, "not_human");
    assert.equal(plane.objectives.length, objectivesBefore, "still nothing created");

    /* ── the founder answers, in a browser. */
    plane.approvals[0] = { ...plane.approvals[0], answered_by: "human" };
    const admission = admissionFor(plane.approvals[0]);
    assert.equal(admission.ok, true);
    assert.equal(admission.admission.department_id, "content");

    /* ── ADMIT: one objective, carrying a one-step plan. */
    const stored = plane.approvals[0].proposal;
    plane.objectives.push({
      id: "obj-content", status: "open", department_id: "content", updated_at: "2026-09-06T11:00:00Z",
      plan: [{ goal: stored.goal, title: stored.title, done_when: stored.done_when }],
    });
    plane.approvals[0].objective_id = "obj-content";
    assert.equal(
      admissionFor(plane.approvals[0]).ok, false,
      "the link is the idempotency key — a second tick must not create a second objective",
    );
    assert.equal(admissionFor(plane.approvals[0]).refusal.reason, "already_admitted");

    /* ── the worker claims. The pack tells it what shipped and WHY it exists. */
    plane.missions.push({
      id: "m-content", status: "running", kind: "machine_queue",
      objective_id: "obj-content", agent_id: "writer-1", repo: "acme/app",
      done_when: "proof-note", goal: stored.goal, updated_at: "2026-09-06T11:05:00Z",
    });
    const twinNow = plane.snapshots[plane.snapshots.length - 1].state;
    const pack = compileContextPack({
      goal: stored.goal, doneWhen: "proof-note", departmentId: "content", missionId: "m-content",
      twin: twinNow, twinSeq: t3.seq, twinDigest: t3.digest,
      delta: stored.delta, policies: [], rulings: [], verifiedFromDepartment: "engineering",
    });
    assert.equal(pack.provenance.over_budget, false);
    assert.equal(pack.why_now.kind, "product_changed", "the worker is TOLD why this exists");
    assert.equal(pack.why_now.facts.mission_id, "m-eng");
    assert.deepEqual(pack.verified.map((v) => v.mission_id), ["m-eng"], "and what actually shipped");
    assert.equal(pack.verified[0].head_authenticated, true, "including whether the head was bound");
    assert.equal(pack.task.done_when, "proof-note");
    assert.deepEqual(pack.provenance.dropped, [], "nothing was dropped at this size");

    /* ── the content grader speaks. */
    plane.missions[1].status = "completed";
    plane.verdicts.push({
      id: "v-content", mission_id: "m-content", verdict: "PASS", attempt: 1,
      evidence: [{ kind: "verify", detail: "node --test a-document-a-reader-cannot-act-on-is-not-a-deliverable.test.js" }],
      head_authenticated: true, created_at: "2026-09-06T11:40:00Z",
    });

    /* ── the outcome is recorded, with NULL where nothing was measured. */
    const outcome = missionOutcomeRow({
      workspaceId: "w1", missionId: "m-content", employeeId: "writer-1",
      workflowKind: "machine_queue", verdict: "PASS",
      attemptCost: { wall_seconds: 812.5, input_tokens: 4000, output_tokens: 600 },
      humanTouches: 1,
    });
    assert.equal(outcome.verdict, "PASS");
    assert.equal(outcome.tokens, 4600);
    assert.equal(outcome.wall_clock_seconds, 813);
    assert.equal(outcome.cost_usd, null, "a subscription run has no metered dollars — NULL, not 0");
    assert.equal(outcome.regressions, null, "nothing measures what broke elsewhere");
    assert.equal(outcome.human_touches, 1, "the user was interrupted exactly once: to approve this");

    /* ── the Twin folds again and knows BOTH happened. */
    const t4 = await tick(plane);
    const finalState = plane.snapshots[plane.snapshots.length - 1].state;
    const verifiedIds = finalState.work.verified.map((v) => v.mission_id).sort();
    assert.deepEqual(verifiedIds, ["m-content", "m-eng"]);
    assert.ok(t4.deltas.some((d) => d.kind === "verdict_landed" && d.subject_id === "v-content"));

    /* ── AND THE LOOP DOES NOT EAT ITSELF. The content PASS must not become a
     * product change, or the content department subscribes to its own output
     * and writes about writing, for ever. */
    assert.ok(
      !t4.deltas.some((d) => d.kind === "product_changed"),
      "a verified DOCUMENT is not a verified product change",
    );
    assert.equal(
      matchSubscriptions(t4.deltas, [CONTENT_SUB]).proposals.length, 0,
      "so nothing is proposed off the back of the follow-up",
    );

    /* ── and the chain is a chain: every snapshot names its parent. */
    for (let i = 1; i < plane.snapshots.length; i++) {
      assert.equal(plane.snapshots[i].prev_digest, plane.snapshots[i - 1].digest);
    }
    assert.equal(plane.snapshots[0].prev_digest, null);
  });

  it("REPLAY: re-folding every step from the same rows reproduces every digest", async () => {
    /* This is the property that makes twin_snapshots a cache rather than a
     * source of truth. If it ever fails, the table has started holding
     * something the ledgers do not say. */
    const plane = newPlane();
    const digests = [];
    const steps = [
      () => {},
      () => {
        plane.objectives.push({ id: "obj-eng", status: "executing", department_id: "engineering", updated_at: "a" });
        plane.missions.push({ id: "m-eng", status: "completed", kind: "machine_queue", objective_id: "obj-eng", agent_id: "eng-1", repo: "acme/app", updated_at: "b" });
      },
      () => {
        plane.verdicts.push({ id: "v-eng", mission_id: "m-eng", verdict: "PASS", attempt: 1, evidence: [{}], head_authenticated: true, created_at: "c" });
      },
    ];
    const captured = [];
    for (const step of steps) {
      step();
      captured.push(JSON.parse(JSON.stringify({
        missions: plane.missions, verdicts: plane.verdicts, objectives: plane.objectives,
        approvals: plane.approvals, agents: plane.agents, repositories: plane.repositories,
        company_maps: plane.company_maps, inference: plane.inference,
      })));
      digests.push(await twinDigest(foldCompany(plane)));
    }
    for (let i = 0; i < captured.length; i++) {
      assert.equal(await twinDigest(foldCompany(captured[i])), digests[i], `step ${i} did not replay`);
    }
  });
});
