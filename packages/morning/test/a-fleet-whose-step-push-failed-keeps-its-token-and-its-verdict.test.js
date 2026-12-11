/**
 * A claimed fleet whose STEP push failed keeps its claim token and its fleet
 * verdict, and its retry pushes the remaining steps and then the fleet's own
 * close, with the token (debt S1 remainder).
 *
 * `debt S1` fixed the close half: a fleet close that did not land records its
 * token and its body, and `flushPendingCloud` re-sends them through
 * `retryRecordedClose`. The review showed the other site the register names —
 * the `saveState` after a failed fleet STEP push (`pending_phase: "steps"`) —
 * still replaced the whole claim file with no `claim_token` and no
 * `pending_close`. Probed on that tree: `runClaimedFleet` with `pushSteps`
 * failing left `{phase: "steps", token: null, pending_close: null}`, and
 * `flushPendingCloud` then went to `syncToCloud` and sent a tokenless close,
 * which the plane refuses with "claim_token required". The same S1 failure —
 * a tokenless retry through the single-mission `stwin report` grader — at the
 * other site.
 *
 * THE OBSERVABLE is what reaches the plane on the retry: the steps that did
 * not land, then one close, every call carrying the claim token, the close
 * body being the fleet verdict the run computed.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { flushPendingCloud, loadCloudState, saveCloudState } from "../lib/run.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { runClaimedFleet, fleetStreamsPath } from "../lib/fleet-claim.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, cleanupTempDirs } from "./helpers/overnight.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

let cloud;
const prevHome = process.env.HOME;
before(async () => { cloud = await startFakeCloud(); });
after(async () => { process.env.HOME = prevHome; await cloud.close(); cleanupTempDirs(); });

/** Events the run leaves in the ledger: two map to mission steps. */
const LEDGER = [
  { type: "MissionCreated", data: { goal: "split" } },
  { type: "EffectProposed", data: { kind: "file.read", target: { path: "src/alpha/a.js" } } },
];

/** A partial fleet (1 of 2 streams verified) whose runtime snapshot claims a pass. */
async function fleetWhoseStepPushFailed(label) {
  const machine = newFixtureMachine(`fleet-steps-${label}`);
  process.env.HOME = machine.home;
  saveCloudConfig({ workspace_id: "ws-fleet", api_base: cloud.apiBase, token: cloud.token });
  const token = `morning:fleet-steps:${label}`;
  const m = cloud.addMission({ id: `m-fleet-steps-${label}`, goal: "split", executor: "cli://claude-code", doneWhen: "node-test" });
  m.lease_holder = token;
  m.leased_at = new Date().toISOString();
  saveCloudState(machine.repo, { mission_id: m.id, claimed: true, claim_token: token, executor: "cli://claude-code" });
  let ran = 0;
  let pushAttempts = 0;
  let closeAttempts = 0;
  const out = await runClaimedFleet({
    repo: machine.repo,
    claimed: {
      mission_id: m.id, claim_token: token, goal: m.goal, done_when: "node-test",
      executor: "cli://claude-code", fleet: true,
      streams: [
        { id: "alpha", goal: "a", path_prefix: "src/alpha", done_when: "node-test" },
        { id: "beta", goal: "b", path_prefix: "src/beta", done_when: "node-test" },
      ],
    },
    executorUri: "cli://claude-code",
    failover: "claude-code",
    canRead: () => ({ verdict: "ok", user: null, reason: null }),
    writeStreams: (repo, id) => fleetStreamsPath(repo, id),
    archiveLedger: () => ({ archived: false }),
    runFleetFn: async () => { ran += 1; return { ok: false, phase: "FAILED", exit: 1, report: "  1/2 streams verified · 0 quarantined · 1 failed\n" }; },
    readEvents: () => (ran ? LEDGER : []),
    snapshotFn: () => ({ passed: true, status: "completed", summary: "runtime saw a pass" }),
    pushSteps: async () => { pushAttempts += 1; throw new TypeError("fetch failed"); },
    close: async () => { closeAttempts += 1; return { ok: true, status: "failed" }; },
  });
  assert.equal(ran, 1, "harness: the streams must really have run");
  assert.equal(pushAttempts, 1, "harness: the first step push must have been attempted");
  assert.equal(closeAttempts, 0, "harness: no close may be sent while evidence is still unpushed");
  return { machine, m, token, out };
}

describe("a claimed fleet whose step push failed", () => {
  it("keeps its claim token, its fleet verdict and its unpushed steps on the pending record", { timeout: 60_000 }, async () => {
    const { machine, m, token, out } = await fleetWhoseStepPushFailed("record");
    assert.equal(out.ok, false);
    assert.equal(out.phase, "cloud");
    const st = loadCloudState(machine.repo);
    assert.equal(st.closed, false);
    assert.equal(st.pending_phase, "steps");
    assert.equal(st.claim_token, token, "the pending fleet record dropped the claim token its retry needs");
    assert.equal(st.pending_close?.mission_id, m.id, "the fleet close body was not recorded");
    assert.equal(st.pending_close?.passed, false, "the recorded close must be the fleet verdict (partial = not passed)");
    assert.match(String(st.pending_close?.summary), /FLEET 1\/2 streams verified/);
    assert.equal(st.pending_close?.claimToken, undefined, "the token is recorded once, beside the body, not inside it");
    assert.equal(st.pending_steps?.length, 2, "the steps that did not land must be recorded for the retry");
    assert.ok(st.pending_steps.every((s) => s.payload?.fleet === true));
  });

  it("the retry pushes the remaining steps, then the fleet's own close, all with its token", { timeout: 60_000 }, async () => {
    const { machine, m, token } = await fleetWhoseStepPushFailed("retry");
    const bodies = [];
    cloud.onAction("close", (body) => { if (body.mission_id === m.id) bodies.push(body); return null; });
    const r1 = await flushPendingCloud(machine.repo);
    const r2 = await flushPendingCloud(machine.repo);
    cloud.clearChaos();
    const steps = cloud.calls("steps").filter((c) => c.mission_id === m.id);
    const closes = cloud.calls("close").filter((c) => c.mission_id === m.id);
    const tokenless = [...steps, ...closes].filter((c) => !c.claim_token).length;
    assert.equal(tokenless, 0, `tokenless calls sent: ${tokenless}`);
    assert.equal(steps.length, 1, `${steps.length} step pushes for one recorded chunk`);
    assert.equal(steps[0].steps, 2, "the retry must push exactly the steps that did not land");
    assert.equal(closes.length, 1, `${closes.length} closes for one pending fleet`);
    assert.equal(closes[0].claim_token, token);
    assert.equal(bodies[0]?.passed, false, "a partial fleet was re-graded by the single-mission grader as a pass");
    assert.match(String(bodies[0]?.summary), /FLEET 1\/2 streams verified/, "the retry must be the fleet's own close, not a stwin report");
    assert.equal(bodies[0]?.runtime_snapshot?.fleet, true);
    assert.ok(m.steps.filter((s) => s?.payload?.fleet === true).length >= 2, "the fleet's steps must have been stored");
    assert.equal(r1.ok, true, r1.error);
    assert.equal(r2.reason, "nothing pending");
    assert.equal(m.status, "failed");
    const st = loadCloudState(machine.repo);
    assert.equal(st.closed, true);
    assert.equal(st.claim_token, undefined, "a landed close keeps no token");
    assert.equal(st.pending_close, undefined);
    assert.equal(st.pending_steps, undefined);
  });

  it("a step retry the plane refuses for good is abandoned, not re-sent every cycle", { timeout: 60_000 }, async () => {
    const { machine, m } = await fleetWhoseStepPushFailed("lost");
    m.lease_holder = "morning:someone-else";
    const r1 = await flushPendingCloud(machine.repo);
    const r2 = await flushPendingCloud(machine.repo);
    const r3 = await flushPendingCloud(machine.repo);
    const steps = cloud.calls("steps").filter((c) => c.mission_id === m.id);
    const closes = cloud.calls("close").filter((c) => c.mission_id === m.id);
    assert.equal(r1.ok, false);
    assert.equal(r1.lost, true);
    assert.equal(steps.length, 1, `${steps.length} step pushes for one refused fleet: it loops every watch cycle`);
    assert.equal(closes.length, 0, "no close may follow evidence the plane refused");
    assert.equal(r2.skipped, true);
    assert.equal(r3.skipped, true);
    assert.equal(loadCloudState(machine.repo).abandoned, true);
  });
});
