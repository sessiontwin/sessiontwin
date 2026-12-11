/**
 * A LEASE NOBODY CONFIRMED LAUNCHES NOTHING — AND A LEASE THE CLOUD TOOK BACK
 * CLOSES NOTHING.
 *
 * Two holes in `runMission`'s `syncDelta` (lib/run.js), both about what a
 * claimed mission does with a lease it cannot prove it holds.
 *
 * 1. BEFORE LAUNCH. The first renew-by-claim ran inside `try { } catch { }`
 *    whose comment read "transient — next interval retries, we still hold the
 *    lease". A thrown renew (ECONNRESET, "fetch failed") therefore launched a
 *    real participant on a lease nobody had confirmed. Measured in this suite
 *    on 2026-09-28 (see the header of
 *    the-fake-cloud-never-hands-back-a-socket-it-will-reap.test.js): a reaped
 *    socket ate the first renew, the participant launched, and a run that
 *    should have ended `lease-lost` ended `FAILED`. The shared fake was fixed
 *    so the RACE stops happening in the harness; the PRODUCT still launched on
 *    an unanswered renew. Here the transport failure is injected on purpose
 *    (`{ drop: true }`, the fake destroys the socket unanswered) and the
 *    observable is the one that matters: did the participant do the work?
 *
 * 2. AFTER THE RUN. The code's own comment says of a lost lease "Do NOT push
 *    steps or close — we hold nothing to close with". That held for a loss
 *    learned mid-run. A definitive 409 learned by the POST-run sync set
 *    `leaseLost` and then fell through to `syncToCloud`, which pushed steps
 *    and sent close on a token that held nothing. Here the cloud reassigns the
 *    lease and answers the post-run renew 409; the observable is the fake's own
 *    request log after that 409.
 *
 * Both run the real demo participant (cli://script) against the real stwin,
 * so "launched" is not inferred from a flag: the demo participant fixes
 * `src/math.py`, and `isFixed()` reads the file.
 */
import { it, before, after, mock } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

import { runMission, loadCloudState } from "../lib/run.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { persistClaimLocally } from "../lib/watch.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, isFixed, cleanupTempDirs } from "./helpers/overnight.mjs";
import { applyParticipantEnv } from "./helpers/participant-env.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

let cloud;
const prevHome = process.env.HOME;

before(async () => {
  applyParticipantEnv();
  cloud = await startFakeCloud();
});

after(async () => {
  process.env.HOME = prevHome;
  if (cloud) await cloud.close();
  cleanupTempDirs();
});

/** A claimed machine_queue mission, held by `token`, with the local claim written the way `morning watch` writes it. */
function claimedFixture(name, token) {
  cloud.clearChaos();
  const machine = newFixtureMachine(name);
  process.env.HOME = machine.home;
  saveCloudConfig({ workspace_id: `ws-${name}`, api_base: cloud.apiBase, token: cloud.token });
  const goal = `fix divide() by zero (${name})`;
  const m = cloud.addMission({ id: `m-${name}`, goal, executor: "cli://script", doneWhen: "unittest" });
  m.lease_holder = token;
  m.leased_at = new Date().toISOString();
  persistClaimLocally(machine.repo, { mission_id: m.id, claim_token: token }, goal);
  return { machine, m, goal };
}

describe("before launch: a renew that never got an answer must not launch a participant", () => {
  it("every renew dropped on the wire → lease-lost, bounded retries, the participant never ran", { timeout: 120_000 }, async () => {
    const token = "morning:unconfirmed:1";
    const { machine, m, goal } = claimedFixture("unconfirmed", token);
    assert.equal(isFixed(machine), false, "harness — the fixture must start broken, or 'never ran' proves nothing");

    cloud.onAction("claim", () => ({ drop: true }));

    const out = await runMission({
      repo: machine.repo, goal, doneWhen: null, provenance: "remote",
      demo: true, cloud: true, claimedMissionId: m.id, claimToken: token,
    });

    const claims = cloud.calls("claim");
    assert.ok(claims.length >= 1 && claims.every((c) => c.dropped),
      "harness — the renew must really have been attempted and really dropped");
    assert.ok(claims.length >= 2,
      `an unanswered renew must be RETRIED before giving up, not judged on one attempt — saw ${claims.length}`);
    assert.ok(claims.length <= 5, `the retry must be bounded — saw ${claims.length} renew attempts`);

    assert.equal(isFixed(machine), false,
      "a participant launched on a lease nobody confirmed — the demo participant fixed src/math.py");
    assert.equal(out.phase, "lease-lost", `an unconfirmed lease must stop the run before launch: ${out.phase} ${out.error ?? ""}`);
    assert.equal(out.lease_lost, true, "watch reads `lease_lost` to drop the local claim instead of resuming it");
    assert.match(out.error, /unconfirmed/, "the refusal must say the lease was unconfirmed, not that it was reassigned");
    assert.equal(cloud.calls("close").length, 0, "nothing ran, so nothing may be closed");
    assert.equal(m.status, "running", "the cloud mission must be left for its lease to expire, not closed");
  });

  it("one dropped renew, then an answer → the retry confirms the lease and the mission runs", { timeout: 120_000 }, async () => {
    const token = "morning:recovered:1";
    const { machine, m, goal } = claimedFixture("recovered", token);

    let dropped = 0;
    cloud.onAction("claim", () => {
      if (dropped === 0) { dropped += 1; return { drop: true }; }
      return null; // fall through to the fake's real heartbeat
    });

    const out = await runMission({
      repo: machine.repo, goal, doneWhen: null, provenance: "remote",
      demo: true, cloud: true, claimedMissionId: m.id, claimToken: token,
    });

    assert.equal(dropped, 1, "harness — the first renew must really have been dropped");
    assert.ok(cloud.calls("claim").some((c) => c.code === 200), "harness — a later renew must really have been answered");
    assert.equal(out.phase, "COMPLETE", `a lease confirmed on retry must run normally: ${out.phase} ${out.error ?? ""}`);
    assert.equal(isFixed(machine), true, "the participant must have run once the lease was confirmed");
    assert.equal(m.status, "completed");
  });
});

describe("after the run: a 409 on the post-run sync stops every further push and the close", () => {
  it("the lease is reassigned during the run → no steps and no close after the 409", { timeout: 120_000 }, async () => {
    // The mid-run heartbeat (setInterval, 12s) is frozen so the ONLY renew
    // after launch is the post-run sync's. Without this, a slow machine could
    // learn the loss mid-run, take the already-correct mid-run branch, and
    // this test would pass on the unfixed code for the wrong reason.
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const token = "morning:post-run:1";
      const { machine, m, goal } = claimedFixture("post-run-409", token);

      let refusedAt = -1;
      cloud.onAction("claim", () => {
        // The participant has done its work only once the run is over (the
        // interval is frozen, so nothing renews in between). From here the
        // cloud has given the mission to another machine.
        if (!isFixed(machine)) return null;
        if (refusedAt < 0) {
          cloud.reassign(m.id);
          refusedAt = cloud.log.length; // index this 409 will be logged at
        }
        return { code: 409, json: { error: "mission already claimed by another machine", claimed: true } };
      });

      const out = await runMission({
        repo: machine.repo, goal, doneWhen: null, provenance: "remote",
        demo: true, cloud: true, claimedMissionId: m.id, claimToken: token,
      });

      assert.equal(isFixed(machine), true, "harness — the participant must really have run");
      assert.ok(refusedAt >= 0, "harness — the post-run renew must really have been refused");
      const afterRefusal = cloud.log.slice(refusedAt + 1);
      const pushed = afterRefusal.filter((l) => l.action === "steps" || l.action === "close");
      assert.deepEqual(pushed.map((l) => l.action), [],
        "after a definitive 409 the worker pushed on a token that holds nothing");
      assert.equal(out.phase, "lease-lost", `the run must end lease-lost: ${out.phase} ${out.error ?? ""}`);
      assert.equal(out.lease_lost, true);
      assert.match(out.error, /already claimed/);
      const state = loadCloudState(machine.repo);
      assert.equal(state?.pending_error, undefined,
        "no pending_error may be persisted for a lease we no longer hold — it would wedge flushPendingCloud");
    } finally {
      mock.timers.reset();
    }
  });
});
