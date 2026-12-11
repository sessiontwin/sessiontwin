/**
 * F67 (audit morning-worker-core, 2026-09-29): `pending_error` is per-MISSION meaning
 * ("a close we already attempted for a mission we DID run", run.js flush
 * header) but it lives on a per-REPO state file that every new claim spreads
 * forward (`persistClaimLocally` and `persistCloudProgress` both do
 * `...prior`). A new claim therefore inherits the previous mission's
 * `pending_error`, and `flushPendingCloud`'s guard
 *
 *     if (prior.claimed && !prior.pending_error) return skipped
 *     // "Never infer completion from a stale local ledger."
 *
 * no longer holds for it: a worker that crashes mid-run of the NEW mission
 * has that mission closed, on its next cycle, from whatever the local ledger
 * holds — with the new mission's own (valid) claim token.
 *
 * The prior pending_error here comes from the real scan arm: a scan whose
 * close failed on the wire (runClaimedScan persistClose(null) path).
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

import { flushPendingCloud, loadCloudState } from "../lib/run.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { persistClaimLocally } from "../lib/watch.js";
import { runClaimedScan } from "../lib/scan-claim.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, cleanupTempDirs } from "./helpers/overnight.mjs";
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

describe("a new claim inherits the previous mission's pending_error", () => {
  it("a crash mid-run of the new mission must not let flushPendingCloud close it from the stale ledger", { timeout: 60_000 }, async () => {
    const machine = newFixtureMachine("stale-pending");
    process.env.HOME = machine.home;
    saveCloudConfig({ workspace_id: "ws-stale", api_base: cloud.apiBase, token: cloud.token });

    // 1. A scan claim finishes its work but its close never reaches the cloud.
    const scan = await runClaimedScan({
      repo: machine.repo,
      claimed: { mission_id: "m-scan", claim_token: "morning:scan:1", goal: "repo scan" },
      readGraph: async () => null,
      pushSteps: async () => ({ ok: true }),
      uploadMap: async () => ({ ok: true }),
      close: async () => { throw new Error("fetch failed"); },
    });
    assert.equal(scan.phase, "scan-close", "harness — the scan close must really have failed");
    assert.ok(loadCloudState(machine.repo)?.pending_error, "harness — the scan left a pending_error");

    // 2. The next cycle claims a NEW machine_queue mission (watch's own persist).
    const token = "morning:m2:1";
    const m2 = cloud.addMission({ id: "m-two", goal: "second mission", executor: "cli://script", doneWhen: "unittest" });
    m2.lease_holder = token;
    m2.leased_at = new Date().toISOString();
    persistClaimLocally(machine.repo, { mission_id: m2.id, claim_token: token }, m2.goal);
    const st = loadCloudState(machine.repo);
    assert.equal(st.mission_id, "m-two");
    assert.equal(st.claimed, true);

    // 3. The worker dies mid-run (nothing more is written). Next cycle, first call:
    const closesBefore = cloud.calls("close").length;
    const flushed = await flushPendingCloud(machine.repo);

    const closedM2 = cloud.calls("close").slice(closesBefore).filter((c) => c.mission_id === "m-two");
    assert.deepEqual(closedM2, [],
      `flushPendingCloud closed the claimed, never-finished mission m-two from a stale ledger `
      + `(status now ${m2.status}; flush ${JSON.stringify({ ok: flushed.ok, skipped: flushed.skipped, status: flushed.status })}) `
      + `— inherited pending_error: ${JSON.stringify(st.pending_error)}`);
  });
});
