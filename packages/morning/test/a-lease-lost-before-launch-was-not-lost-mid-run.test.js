/**
 * A LEASE LOST BEFORE LAUNCH WAS NOT LOST MID-RUN.
 *
 * `runMission` (lib/run.js) knows three moments at which a claimed mission's
 * lease can be lost — "before launch" (the first renew, which gates the
 * participant), "mid-run" (the heartbeat interval) and "after the run" (the
 * post-run sync) — and it already carried the first and last as words. Two
 * places threw that knowledge away:
 *
 * 1. `runMission` itself. `leaseLostWhen` starts at "mid-run" and was moved to
 *    "before launch" only on the unconfirmed-renew path. A DEFINITIVE 409 on the
 *    very first renew set `leaseLost` and left the word alone, so a run that
 *    never launched a participant reported
 *        "claim lease lost mid-run: mission already claimed by another machine".
 *
 * 2. `watchOnce` (lib/watch.js). Whatever runMission said, the release reason it
 *    recorded in the local claim began with a hard-coded "lease lost mid-run:",
 *    so a claim lost before launch was written down as
 *        "lease lost mid-run: claim lease lost before launch: lease unconfirmed …"
 *    — a sentence that contradicts itself, in the record `morning status` and a
 *    later cycle read.
 *
 * No new word is introduced. The three phrases are the ones run.js already
 * printed; the fix carries the one that is true to the caller that records it.
 *
 * The observables are the run's own `error` / `lease_lost_when`, and the
 * `release_reason` in the claim file the real worker process wrote. The demo
 * participant fixes `src/math.py`, so "never launched" is read from the file,
 * not inferred from a flag.
 */
import { it, before, after, mock } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { runMission, cloudStatePath } from "../lib/run.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { persistClaimLocally } from "../lib/watch.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import {
  newFixtureMachine, isFixed, cleanupTempDirs, runWorker, mustHaveRun,
} from "./helpers/overnight.mjs";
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

const REFUSAL = { code: 409, json: { error: "mission already claimed by another machine", claimed: true } };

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

/** The local claim file a worker process wrote under its own $HOME. */
function claimFileOf(machine) {
  const saved = process.env.HOME;
  process.env.HOME = machine.home;
  try {
    return JSON.parse(readFileSync(cloudStatePath(machine.repo), "utf8"));
  } finally {
    process.env.HOME = saved;
  }
}

describe("runMission names the moment a lease was lost", () => {
  it("a definitive 409 on the very first renew → 'before launch', and nothing launched", { timeout: 120_000 }, async () => {
    const token = "morning:first-409:1";
    const { machine, m, goal } = claimedFixture("first-409", token);
    assert.equal(isFixed(machine), false, "harness — the fixture must start broken, or 'never ran' proves nothing");

    cloud.onAction("claim", () => {
      cloud.reassign(m.id);
      return REFUSAL;
    });

    const out = await runMission({
      repo: machine.repo, goal, doneWhen: null, provenance: "remote",
      demo: true, cloud: true, claimedMissionId: m.id, claimToken: token,
    });

    const claims = cloud.calls("claim");
    assert.ok(claims.length >= 1 && claims[0].code === 409,
      "harness — the first renew must really have been answered 409");
    assert.equal(isFixed(machine), false, "harness — a first-renew 409 must not launch the participant");
    assert.equal(out.phase, "lease-lost", `${out.phase} ${out.error ?? ""}`);
    assert.equal(out.lease_lost, true);
    assert.match(out.error, /^claim lease lost before launch: /,
      `a run that never launched reported its loss as: ${out.error}`);
    assert.doesNotMatch(out.error, /mid-run/, `nothing ran, so nothing was lost mid-run: ${out.error}`);
    assert.equal(out.lease_lost_when, "before launch",
      "the moment must travel as a field, so the caller that records the release need not guess it");
  });

  it("a 409 learned by the post-run sync → 'after the run' travels to the caller too", { timeout: 120_000 }, async () => {
    // The interval is frozen so the ONLY renew after launch is the post-run one
    // (same reason as a-lease-nobody-confirmed-launches-nothing.test.js).
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const token = "morning:post-run-when:1";
      const { machine, m, goal } = claimedFixture("post-run-when", token);
      cloud.onAction("claim", () => {
        if (!isFixed(machine)) return null;
        cloud.reassign(m.id);
        return REFUSAL;
      });

      const out = await runMission({
        repo: machine.repo, goal, doneWhen: null, provenance: "remote",
        demo: true, cloud: true, claimedMissionId: m.id, claimToken: token,
      });

      assert.equal(isFixed(machine), true, "harness — the participant must really have run");
      assert.equal(out.phase, "lease-lost", `${out.phase} ${out.error ?? ""}`);
      assert.match(out.error, /^claim lease lost after the run: /);
      assert.equal(out.lease_lost_when, "after the run");
    } finally {
      mock.timers.reset();
    }
  });
});

describe("watch records the release reason with the moment runMission named", () => {
  /**
   * The real `watchOnce` in a real worker process: pending → claim (mint) →
   * claim (confirm) → runMission's first renew. Only claims that carry a token
   * AFTER the confirm are refused, so the claim and confirm are the fake's own
   * and the loss lands exactly on the renew that gates the launch.
   */
  async function workerLosingTheFirstRenew(name, refuse) {
    cloud.clearChaos();
    const machine = newFixtureMachine(name);
    const m = cloud.addMission({ id: `m-${name}`, goal: `fix divide() by zero (${name})`, executor: "cli://script", doneWhen: "unittest" });
    let tokenCalls = 0;
    cloud.onAction("claim", (body) => {
      if (!body.claim_token || body.mission_id !== m.id) return null; // the mint
      tokenCalls += 1;
      if (tokenCalls === 1) return null; // the confirm
      return refuse(m);
    });
    const run = await runWorker(machine, cloud, { mode: "watch-once", timeoutMs: 120_000 });
    mustHaveRun(run, assert);
    assert.ok(tokenCalls >= 2,
      `harness — the confirm and at least one renew must really have reached the cloud (saw ${tokenCalls})\n${run.stderr}`);
    return { machine, m, run };
  }

  it("a first-renew 409 → release_reason 'lease lost before launch: …'", { timeout: 150_000 }, async () => {
    const { machine, run } = await workerLosingTheFirstRenew("watch-409", (m) => {
      cloud.reassign(m.id);
      return REFUSAL;
    });

    assert.equal(isFixed(machine), false, "harness — nothing may have launched");
    assert.equal(run.result?.phase, "lease-lost", `watch result: ${JSON.stringify(run.result)}`);
    const state = claimFileOf(machine);
    assert.equal(state.abandoned, true, "harness — watch must have taken the lease-lost branch");
    assert.match(String(state.release_reason), /^lease lost before launch: /,
      `recorded release reason: ${state.release_reason}`);
    assert.doesNotMatch(String(state.release_reason), /mid-run/,
      `a claim lost before launch was recorded as lost mid-run: ${state.release_reason}`);
  });

  it("an unconfirmed first renew → the reason no longer reads 'mid-run: … before launch'", { timeout: 150_000 }, async () => {
    const { machine, run } = await workerLosingTheFirstRenew("watch-unconfirmed", () => ({ drop: true }));

    assert.equal(isFixed(machine), false, "harness — nothing may have launched");
    assert.equal(run.result?.phase, "lease-lost", `watch result: ${JSON.stringify(run.result)}`);
    const state = claimFileOf(machine);
    assert.equal(state.abandoned, true, "harness — watch must have taken the lease-lost branch");
    assert.match(String(state.release_reason), /^lease lost before launch: .*unconfirmed/,
      `recorded release reason: ${state.release_reason}`);
    assert.doesNotMatch(String(state.release_reason), /mid-run/,
      `the recorded reason contradicts itself: ${state.release_reason}`);
  });
});
