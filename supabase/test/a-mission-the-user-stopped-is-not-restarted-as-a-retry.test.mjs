/**
 * A MISSION THE USER STOPPED IS NOT RESTARTED AS A RETRY.
 *
 * "Stop this mission" (MissionDetailView) says the stop is recorded, "not
 * that the work failed". `cancel_mission` writes `status: "failed"` — the only
 * terminal word this plane has — with the summary "Stopped by <their email>".
 * `advance` then read that row as a failure: on an objective whose only
 * mission the user stopped, the next tick (at most five minutes later) enqueued the
 * same work as an automatic retry (`obj-retry:<id>:2`) and reserved one of them
 * runs. Stopping that one too raised "This objective failed 2 times. The
 * manager is out of safe retries." Their two stops were counted as two failures,
 * and the stop control gave them no way to hold the work.
 *
 * Now their stop holds the work and asks them, once per stop: approve starts one
 * attempt, deny leaves it stopped. The card is not a super-agent escalation,
 * so a deny does not close the objective "failed" either — ending it stays
 * `cancel_objective`'s job. A mission that really failed is still retried
 * once, exactly as before.
 *
 * EXECUTED end to end: `test/harness/supabase-plane/founder-stop-holds-probe.mjs`
 * drives the real `cancel_mission` and `advance`. The plan-step observer, which
 * had the same rule, is driven directly below. `denoAvailable: false` is
 * NOT_MEASURED, never a quiet pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";

function stops() {
  const { denoAvailable, results } = planeProbeResults("founder-stop-holds");
  assert.ok(denoAvailable, NOT_MEASURED);
  return results;
}
const retries = (t) => (t?.missions || []).filter((m) => String(m.dedupe_key || "").startsWith("obj-retry:"));

it("control: a mission that really failed is still retried once", () => {
  const R = stops().realFailure;
  assert.equal(R.status, 200, JSON.stringify(R));
  assert.equal(retries(R).length, 1, JSON.stringify(R.missions));
  assert.equal(R.runsSpent, 1);
});

it("the tick after their stop starts nothing and spends no run", () => {
  const R = stops().stops;
  assert.equal(R.stop1, 200);
  assert.equal(R.afterStop1.status, 200, JSON.stringify(R.afterStop1));
  assert.deepEqual(retries(R.afterStop1), [],
    "advance re-enqueued the mission the user stopped as a retry: " + JSON.stringify(R.afterStop1.missions));
  assert.equal(R.afterStop1.runsSpent, 0, "a run was reserved for work the user stopped");
});

it("it asks their whether to start again — once, not every tick", () => {
  const R = stops().stops;
  assert.equal(R.afterStop1.openCards.length, 1, JSON.stringify(R.afterStop1.openCards));
  assert.match(R.afterStop1.openCards[0].question, /You stopped this objective's last mission/);
  assert.doesNotMatch(R.afterStop1.openCards[0].question, /failed/i);
  assert.equal(R.repeatTick.openCards.length, 1, "a second tick raised a second card");
  assert.deepEqual(retries(R.repeatTick), []);
});

it("an approve starts exactly one attempt", () => {
  const R = stops().stops;
  assert.ok(R.afterApprove, "HARNESS: the walk never reached the approve");
  assert.equal(retries(R.afterApprove).length, 1, JSON.stringify(R.afterApprove.missions));
  assert.equal(R.afterApprove.runsSpent, 1);
  assert.deepEqual(R.afterApprove.openCards, []);
});

it("a second stop is a second question, never 'failed 2 times'", () => {
  const R = stops().stops;
  assert.equal(R.stop2, 200, "HARNESS: the walk never stopped the second attempt");
  const cards = R.afterStop2.openCards.map((c) => c.question);
  assert.equal(cards.length, 1, JSON.stringify(cards));
  assert.doesNotMatch(cards[0], /failed 2 times|out of safe retries/, cards[0]);
  assert.equal(retries(R.afterStop2).length, 1, "a third attempt started without them");
});

it("a deny leaves it stopped: nothing starts, nothing is asked again, and the objective is not marked failed", () => {
  const R = stops().stops;
  assert.ok(R.afterDeny, "HARNESS: the walk never reached the deny");
  assert.equal(retries(R.afterDeny).length, 1, JSON.stringify(R.afterDeny.missions));
  assert.equal(R.afterDeny.runsSpent, 0);
  assert.deepEqual(R.afterDeny.openCards, []);
  assert.notEqual(R.afterDeny.objective, "failed", "them 'leave it stopped' closed the objective as a failure");
});

it("the plan-step observer holds their stop the same way", async () => {
  const obs = await import(pathToFileURL(join(ROOT, "functions/_shared/super-agent-observe-edge.ts")).href);
  const plan = [
    { goal: "g1", title: "First", done_when: "tests pass" },
    { goal: "g2", title: "Second", done_when: "tests pass" },
  ];
  const stopped = [{ id: "m1", status: "failed", summary: "Stopped by founder@example.com — not now" }];
  const d = obs.observeObjectivePlanAdvance(plan, stopped, []);
  assert.equal(d.action, "escalate", JSON.stringify(d));
  assert.match(d.question, /Step 1 of 2 \(First\): you stopped its mission/);
  const granted = obs.observeObjectivePlanAdvance(plan, stopped, [], {
    answeredEscalations: [{ id: "a1", pattern: d.pattern, answer: "approve" }],
  });
  assert.equal(granted.action, "enqueue", JSON.stringify(granted));
  const failedForReal = [{ id: "m1", status: "failed", summary: "tests failed" }];
  assert.equal(obs.observeObjectivePlanAdvance(plan, failedForReal, []).action, "enqueue",
    "a real failure on a step lost its one automatic retry");
});

it("a worker's own 'Stopped by …' summary is not their stop", async () => {
  const obs = await import(pathToFileURL(join(ROOT, "functions/_shared/super-agent-observe-edge.ts")).href);
  /* Rows without the `founder_stopped_at` column (from before TECH-DEBT E5)
   * are read by the sentence; a row that carries the column is decided by it
   * — their-stop-is-a-column-not-a-sentence.test.mjs holds both. */
  assert.equal(obs.founderStopped({ summary: "Stopped by founder@example.com — not now" }), true);
  assert.equal(obs.founderStopped({ summary: "Stopped by rate limit after 3 tries" }), false);
  assert.equal(obs.founderStopped({ summary: "tests failed" }), false);
  assert.equal(obs.founderStopped({ summary: "Stopped by founder@example.com — not now", founder_stopped_at: null }), false,
    "a row that carries the column is decided by it, not by a sentence a worker can write");
});
