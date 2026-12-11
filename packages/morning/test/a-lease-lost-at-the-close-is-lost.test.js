/**
 * Audit F71 — A LEASE LOST AT THE CLOSE IS LOST.
 *
 * `runMission` stops pushing after a definitive refusal learned by the post-run
 * renew ("after the run"). But the lease can be reassigned between that renew
 * and the close itself, and then `syncToCloud` returns `{ ok:false, lost:true }`.
 * runMission ignored `lost`: it persisted `pending_error` for a lease another
 * machine now holds — the very thing the post-run branch says "would wedge the
 * next flushPendingCloud" — and returned phase COMPLETE with no `lease_lost`,
 * so `morning watch` kept the claim and retried a close that can only 403.
 *
 * The close hook below reassigns the mission and answers 409, exactly the
 * refusal the renew path already treats as definitive.
 */
import { it, before, after, mock } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { runMission, cloudStatePath } from "../lib/run.js";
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

describe("runMission — a lease lost at the close", () => {
  it("returns lease-lost and persists no pending_error for a lease it no longer holds", { timeout: 120_000 }, async () => {
    // Frozen interval: the only renew after launch is the post-run one, which
    // this test lets through — the loss is learned at the close alone.
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      cloud.clearChaos();
      const machine = newFixtureMachine("close-409");
      process.env.HOME = machine.home;
      saveCloudConfig({ workspace_id: "ws-close-409", api_base: cloud.apiBase, token: cloud.token });
      const goal = "fix divide() by zero (close-409)";
      const token = "morning:close-409:1";
      const m = cloud.addMission({ id: "m-close-409", goal, executor: "cli://script", doneWhen: "unittest" });
      m.lease_holder = token;
      m.leased_at = new Date().toISOString();
      persistClaimLocally(machine.repo, { mission_id: m.id, claim_token: token }, goal);

      cloud.onAction("close", () => {
        cloud.reassign(m.id);
        return { code: 409, json: { error: "claim lease lost — reclaim before closing" } };
      });

      const out = await runMission({
        repo: machine.repo, goal, doneWhen: null, provenance: "remote",
        demo: true, cloud: true, claimedMissionId: m.id, claimToken: token,
      });

      assert.equal(isFixed(machine), true, "harness — the participant must really have run");
      const closes = cloud.calls("close");
      assert.ok(closes.length >= 1 && closes.at(-1).code === 409,
        "harness — the close must really have been answered 409");

      const state = JSON.parse(readFileSync(cloudStatePath(machine.repo), "utf8"));
      assert.equal(state.pending_error, undefined,
        `pending_error persisted for a lease another machine now holds: ${state.pending_error}`);
      assert.equal(out.phase, "lease-lost", `OUT ${JSON.stringify({ phase: out.phase, error: out.error })}`);
      assert.equal(out.lease_lost, true);
      assert.equal(out.lease_lost_when, "after the run");
      assert.match(out.error, /^claim lease lost after the run: /);
    } finally {
      mock.timers.reset();
    }
  });
});
