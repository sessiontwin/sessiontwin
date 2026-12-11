/**
 * A LOCAL RUN AFTER A CLAIM RESUMES ITS OWN MISSION — IT DOES NOT OPEN A SECOND.
 *
 * The cloud state file (`~/.morning/claims/<repo>.json`) is one record per
 * repo, and every write to it is a merge: `persistCloudProgress` spreads the
 * previous record and lays this mission's fields over it. Two fields were
 * never laid over:
 *
 *   · a CLAIMED mission that closed kept `claimed: true` and its
 *     `claim_token` on disk — the close wrote `closed: true` and nothing else;
 *   · the next local `morning run` (the `cloudStart` branch) wrote its own
 *     `mission_id` over that record and inherited `claimed: true` with it.
 *
 * `runMission`'s resume gate reads `!prior.claimed` to tell "my own local
 * mission, interrupted" from "a claim watch must finish". So an interrupted
 * local run — Ctrl-C, a closed laptop — was never resumed: the next run
 * failed the gate, called `cloudStart` again, and left the first mission open
 * on the plane for ever. Each orphan is a mission row that never gets a
 * Verdict, and on the free tier each one spends a run.
 *
 * Test 1 is the whole defect, end to end: the state a closed claim leaves,
 * then the same local goal twice, each interrupted before its participant
 * launches. One `start` call, one mission id.
 *
 * Test 2 is the other half of the same leak, at the close: a claimed mission
 * whose close lands through `flushPendingCloud` must not leave the claim on
 * disk either. `retryRecordedClose` already clears the token on a landed close;
 * this pins the ordinary flush to the same rule.
 *
 * The input that would make test 1 stop being a check: a run that never
 * reaches `cloudStart` (not linked, or a refusal before it). Then zero second
 * starts would "pass" for the wrong reason — so the first run's single start
 * call is asserted as a harness fact before anything else.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

import { runMission, flushPendingCloud, loadCloudState, saveCloudState } from "../lib/run.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, cleanupTempDirs } from "./helpers/overnight.mjs";
import { applyParticipantEnv } from "./helpers/participant-env.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

let cloud;
const prevHome = process.env.HOME;

before(async () => {
  applyParticipantEnv();
  cloud = await startFakeCloud();
  // The live `start` action mints a claim token for a self-started mission
  // (`mintClaimToken("local-start")`, kind null). The fake's default does not;
  // mirror the live shape so steps authenticate the way they do in production.
  cloud.onAction("start", (body) => {
    const created = cloud.addMission({ goal: body.goal, executor: body.executor, repo: body.repo, kind: null });
    const minted = `morning:local-start:${created.id}`;
    created.lease_holder = minted;
    created.leased_at = new Date().toISOString();
    return { code: 200, json: { ok: true, mission_id: created.id, claim_token: minted } };
  });
});

after(async () => {
  process.env.HOME = prevHome;
  if (cloud) await cloud.close();
  cleanupTempDirs();
});

describe("a closed claim does not make the next local run a stranger to its own mission", () => {
  it("an interrupted local run is resumed, not started again", { timeout: 120_000 }, async () => {
    const machine = newFixtureMachine("local-after-claim");
    process.env.HOME = machine.home;
    saveCloudConfig({ workspace_id: "ws-local-after-claim", api_base: cloud.apiBase, token: cloud.token });

    // Exactly what a closed claimed mission leaves on disk today.
    saveCloudState(machine.repo, {
      mission_id: "m-A",
      goal: "the claimed mission that already closed",
      claimed: true,
      claim_token: "tok-A",
      closed: true,
      status: "completed",
    });

    const GOAL = "a local goal, interrupted twice";
    const startsBefore = cloud.calls("start").length;

    const runOnce = async () => {
      const ac = new AbortController();
      ac.abort(); // `stwinAsync` checks the signal before it spawns: no participant runs
      return runMission({
        repo: machine.repo,
        goal: GOAL,
        doneWhen: "npm test",
        demo: false,
        cloud: true,
        executorUri: "cli://claude-code",
        signal: ac.signal,
      });
    };

    const first = await runOnce();
    assert.equal(first.phase, "abort", `harness — the first run must reach its participant launch: ${first.error}`);
    assert.equal(cloud.calls("start").length - startsBefore, 1,
      "harness — the first local run must really have opened a cloud mission");
    const afterFirst = loadCloudState(machine.repo);
    const missionB = afterFirst.mission_id;
    assert.notEqual(missionB, "m-A", "harness — the first run must own a mission of its own");

    const second = await runOnce();
    assert.equal(second.phase, "abort", `the second run must reach its participant launch too: ${second.error}`);

    assert.equal(cloud.calls("start").length - startsBefore, 1,
      "the second run of the same interrupted local goal must resume its mission, not open another — "
      + "every extra start is a mission left open on the plane for ever");
    assert.equal(loadCloudState(machine.repo).mission_id, missionB,
      "the state file must still name the first run's mission");
    assert.equal(second.mission_id, missionB, "the second run must report the mission it resumed");

    // The cause, pinned beside the symptom: the record the first run wrote.
    assert.ok(!afterFirst.claimed,
      "a mission this machine STARTED is not a claim — it inherited `claimed: true` from the closed one");
    assert.notEqual(afterFirst.claim_token, "tok-A",
      "a self-started mission must not carry the closed claim's token");
  });

  it("a claimed mission closed by flushPendingCloud leaves no claim and no token behind", { timeout: 120_000 }, async () => {
    const machine = newFixtureMachine("flush-clears-claim");
    process.env.HOME = machine.home;
    saveCloudConfig({ workspace_id: "ws-flush-clears-claim", api_base: cloud.apiBase, token: cloud.token });

    const m = cloud.addMission({ id: "m-F", goal: "claimed, close retried", executor: "cli://script" });
    m.lease_holder = "tok-F";
    m.leased_at = new Date().toISOString();

    // A claimed mission whose first close failed: the one state flush retries.
    saveCloudState(machine.repo, {
      mission_id: "m-F",
      goal: "claimed, close retried",
      claimed: true,
      claim_token: "tok-F",
      closed: false,
      executor: "cli://script",
      before_count: 0,
      last_synced_index: 0,
      pending_error: "close timed out",
      pending_phase: "close",
    });

    const flush = await flushPendingCloud(machine.repo);
    assert.equal(flush.ok, true, `harness — the retried close must land: ${flush.error}`);
    assert.equal(m.status === "completed" || m.status === "failed", true, "harness — the fake must hold the mission closed");

    const state = loadCloudState(machine.repo);
    assert.equal(state.closed, true);
    assert.ok(!state.claimed, "a closed mission is no longer claimed — the flag outlived the close");
    assert.equal(state.claim_token, undefined, "a closed mission's claim token must not stay on disk");
  });
});
