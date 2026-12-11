/**
 * A STEP REFUSAL THAT DOES NOT NAME THE LEASE IS NOT A LOST LEASE.
 *
 * `syncDeltaOnce` (lib/run.js runMission) renews a held lease, then pushes the
 * ledger delta. `pushCloudDelta` marks any 403/404/409 on the push `lost`
 * (isDefinitiveClaimLoss), and syncDeltaOnce read every such `lost` as "the
 * lease is someone else's now" and aborted the run — even when the renew a
 * moment earlier had just been answered ok, and the refusal said nothing about
 * the lease (audit morning-run-3, the syncDeltaOnce half).
 *
 * The fix splits the two shapes:
 *   - lease HELD: the renew is the authority on the lease. A step refusal
 *     stops the run only when its words name the lease.
 *   - NO lease (a mission this process started with cloudStart): a refused
 *     push is how a mission closed or cancelled in Mission Control stops the
 *     run. Unchanged — any definitive refusal still stops it.
 *
 *   S1  held lease, renew ok, every step push refused 409 with words that do
 *       not name the lease: the participant runs (src/math.py is fixed) and
 *       the run does not report a lost lease.
 *   S2  control — held lease, step push refused 403 with the plane's own
 *       lease words: still a lost lease before launch, nothing ran.
 *   S3  control — no lease (self-started), step push refused 409 "mission
 *       already closed": the run still stops, before launch.
 *
 * RED WITHOUT THE FIX: S1 reports phase lease-lost and the fixture stays
 * broken; S2 and S3 are green either way (they pin what must not change).
 */
import { it, before, after } from "node:test";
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

const refusedSteps = (m) => cloud.calls("steps").filter((c) => c.mission_id === m.id && c.code >= 400);
const okClaims = (m) => cloud.calls("claim").filter((c) => c.mission_id === m.id && c.code === 200);

describe("a step push refused for a reason that is not the lease", () => {
  it("S1: held lease, renew ok, steps refused 409 without lease words — the run is not stopped as lease-lost", { timeout: 180_000 }, async () => {
    const token = "morning:steps-non-lease:1";
    const { machine, m, goal } = claimedFixture("steps-non-lease", token);
    assert.equal(isFixed(machine), false, "harness — the fixture must start broken, or 'it ran' proves nothing");
    cloud.onAction("steps", () => ({ code: 409, json: { error: "step rejected: duplicate seq" } }));

    const out = await runMission({
      repo: machine.repo, goal, doneWhen: null, provenance: "remote",
      demo: true, cloud: true, claimedMissionId: m.id, claimToken: token,
    });

    assert.ok(okClaims(m).length >= 1, "harness — the renew must have been answered ok, so the lease was held");
    assert.ok(refusedSteps(m).length >= 1, "harness — a step push must really have been refused");
    assert.notEqual(out.phase, "lease-lost",
      `a step refusal that names no lease was read as a lost lease: ${out.phase} ${out.error ?? ""}`);
    assert.notEqual(out.lease_lost, true);
    assert.equal(isFixed(machine), true, "the participant never ran — the run was stopped by a refusal that was not about the lease");
    const state = loadCloudState(machine.repo);
    assert.equal(state?.closed, false, "harness — every step push was refused, so nothing can have been closed");
    assert.match(String(state?.pending_error || ""), /duplicate seq/,
      "the refused push left no pending_error — its close is not owed to the next flush, it is dropped");
  });

  it("S2: control — held lease, steps refused with the plane's lease words — still lease-lost before launch", { timeout: 180_000 }, async () => {
    const token = "morning:steps-lease-words:1";
    const { machine, m, goal } = claimedFixture("steps-lease-words", token);
    cloud.onAction("steps", () => ({
      code: 403,
      json: { error: "claim_token required — this mission is leased to another machine" },
    }));

    const out = await runMission({
      repo: machine.repo, goal, doneWhen: null, provenance: "remote",
      demo: true, cloud: true, claimedMissionId: m.id, claimToken: token,
    });

    assert.ok(refusedSteps(m).length >= 1, "harness — a step push must really have been refused");
    assert.equal(out.phase, "lease-lost", `${out.phase} ${out.error ?? ""}`);
    assert.equal(out.lease_lost_when, "before launch");
    assert.equal(isFixed(machine), false, "a lost lease launched the participant anyway");
  });

  it("S3: control — no lease (self-started), steps refused 409 'mission already closed' — the run still stops", { timeout: 180_000 }, async () => {
    cloud.clearChaos();
    const machine = newFixtureMachine("steps-no-lease");
    process.env.HOME = machine.home;
    saveCloudConfig({ workspace_id: "ws-steps-no-lease", api_base: cloud.apiBase, token: cloud.token });
    cloud.onAction("start", (body) => {
      const created = cloud.addMission({ goal: body.goal, executor: body.executor, repo: body.repo, kind: null });
      const minted = `morning:local-start:${created.id}`;
      created.lease_holder = minted;
      created.leased_at = new Date().toISOString();
      return { code: 200, json: { ok: true, mission_id: created.id, claim_token: minted } };
    });
    cloud.onAction("steps", () => ({ code: 409, json: { error: "mission already closed" } }));
    const startsBefore = cloud.calls("start").length;

    const out = await runMission({
      repo: machine.repo,
      goal: "a local goal (steps-no-lease)",
      doneWhen: "npm test",
      demo: false,
      cloud: true,
      executorUri: "cli://claude-code",
    });

    assert.equal(cloud.calls("start").length - startsBefore, 1, `harness — the run must have opened a cloud mission: ${out.phase} ${out.error ?? ""}`);
    const state = loadCloudState(machine.repo);
    assert.equal(state?.claimed, false, "harness — a self-started mission holds no lease");
    assert.equal(out.phase, "lease-lost",
      `a mission closed in Mission Control no longer stops a local run: ${out.phase} ${out.error ?? ""}`);
    assert.equal(out.lease_lost_when, "before launch");
  });
});
