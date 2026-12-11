/**
 * A claimed fleet whose close failed is retried with its own token and its own
 * fleet verdict, or given up; never re-closed tokenless through the
 * single-mission grader (debt S1, the fleet sibling of audit F72).
 *
 * `runClaimedFleet` wrote its pending-close record with `saveCloudState`, which
 * replaces the whole claim file. The record carried no `claim_token` and no
 * close body. `flushPendingCloud` (run by `watchOnceLocked` straight after the
 * fleet returns, and at the top of every watch cycle) then sent the mission to
 * `syncToCloud`: tokenless, graded by `stwin report`'s snapshot instead of
 * `fleetCloseOutcome`. So a partial fleet (1 of 2 streams verified) whose
 * runtime snapshot said `passed: true` would be re-closed as a pass if the
 * plane ever accepted it, and against a plane that requires the token it
 * earned a 403 every cycle, forever, because nothing marked it abandoned.
 *
 * THE OBSERVABLE is what reaches the plane on the retry: one close, carrying
 * the claim token, whose body is the fleet verdict the first attempt computed.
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

/** A partial fleet (1 of 2 streams verified) whose runtime snapshot claims a pass. */
async function fleetWhoseCloseFailed(label) {
  const machine = newFixtureMachine(`fleet-close-${label}`);
  process.env.HOME = machine.home;
  saveCloudConfig({ workspace_id: "ws-fleet", api_base: cloud.apiBase, token: cloud.token });
  const token = `morning:fleet:${label}`;
  const m = cloud.addMission({ id: `m-fleet-close-${label}`, goal: "split", executor: "cli://claude-code", doneWhen: "node-test" });
  m.lease_holder = token;
  m.leased_at = new Date().toISOString();
  // What watch.js records when it claims: the token is on disk before the run.
  saveCloudState(machine.repo, { mission_id: m.id, claimed: true, claim_token: token, executor: "cli://claude-code" });
  let ran = 0;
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
    readEvents: () => (ran ? [{ type: "MissionCreated", data: { goal: "split" } }] : []),
    snapshotFn: () => ({ passed: true, status: "completed", summary: "runtime saw a pass" }),
    pushSteps: async () => ({ ok: true }),
    close: async () => { closeAttempts += 1; throw new TypeError("fetch failed"); },
  });
  assert.equal(ran, 1, "harness: the streams must really have run");
  assert.equal(closeAttempts, 1, "harness: the first close must have been attempted");
  return { machine, m, token, out };
}

describe("a claimed fleet whose close failed", () => {
  it("keeps its claim token and its fleet verdict on the pending record", { timeout: 60_000 }, async () => {
    const { machine, m, token, out } = await fleetWhoseCloseFailed("record");
    assert.equal(out.cloud?.ok, false);
    const st = loadCloudState(machine.repo);
    assert.equal(st.closed, false);
    assert.equal(st.pending_phase, "close");
    assert.equal(st.claim_token, token, "the pending fleet close dropped the claim token its retry needs");
    assert.equal(st.pending_close?.mission_id, m.id, "the fleet close body was not recorded");
    assert.equal(st.pending_close?.passed, false, "the recorded close must be the fleet verdict (partial = not passed)");
    assert.equal(st.pending_close?.claimToken, undefined, "the token is recorded once, beside the body, not inside it");
  });

  it("the retry re-sends the fleet's own close, with its token, exactly once", { timeout: 60_000 }, async () => {
    const { machine, m, token } = await fleetWhoseCloseFailed("retry");
    const stepsBefore = cloud.calls("steps").length;
    const bodies = [];
    cloud.onAction("close", (body) => { if (body.mission_id === m.id) bodies.push(body); return null; });
    const r1 = await flushPendingCloud(machine.repo);
    const r2 = await flushPendingCloud(machine.repo);
    cloud.clearChaos();
    const closes = cloud.calls("close").filter((c) => c.mission_id === m.id);
    assert.equal(closes.filter((c) => !c.claim_token).length, 0, `tokenless closes sent: ${closes.filter((c) => !c.claim_token).length}`);
    assert.equal(closes.length, 1, `${closes.length} closes for one pending fleet`);
    assert.equal(closes[0].claim_token, token);
    assert.equal(bodies[0]?.passed, false, "a partial fleet was re-graded by the single-mission grader as a pass");
    assert.match(String(bodies[0]?.summary), /FLEET 1\/2 streams verified/, "the retry must be the fleet's own close, not a stwin report");
    assert.equal(bodies[0]?.runtime_snapshot?.fleet, true);
    assert.equal(cloud.calls("steps").length, stepsBefore, "the steps already landed; the retry is the close alone");
    assert.equal(r1.ok, true, r1.error);
    assert.equal(r2.reason, "nothing pending");
    assert.equal(m.status, "failed");
    const st = loadCloudState(machine.repo);
    assert.equal(st.closed, true);
    assert.equal(st.claim_token, undefined, "a landed close keeps no token");
    assert.equal(st.pending_close, undefined);
  });

  it("a retry the plane refuses for good is abandoned, not re-sent every cycle", { timeout: 60_000 }, async () => {
    const { machine, m } = await fleetWhoseCloseFailed("lost");
    m.lease_holder = "morning:someone-else";
    const r1 = await flushPendingCloud(machine.repo);
    const r2 = await flushPendingCloud(machine.repo);
    const r3 = await flushPendingCloud(machine.repo);
    const closes = cloud.calls("close").filter((c) => c.mission_id === m.id);
    assert.equal(r1.ok, false);
    assert.equal(r1.lost, true);
    assert.equal(closes.length, 1, `${closes.length} closes for one refused fleet: it loops every watch cycle`);
    assert.equal(r2.skipped, true);
    assert.equal(r3.skipped, true);
    assert.equal(loadCloudState(machine.repo).abandoned, true);
  });
});
