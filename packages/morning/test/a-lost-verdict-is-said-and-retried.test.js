/**
 * A VERDICT THE PLANE DID NOT WRITE IS SAID, KEPT, AND ASKED FOR AGAIN.
 *
 * `syncToCloud` closes a mission (the worker's report) and then calls
 * `cloudVerify` — the second principal, the independent Verdict writer. It
 * kept the answer only as `verify` on its return value, and nothing read it:
 * a 503 from `/verify` (the plane's own answer while the `verdicts` table or
 * its columns are missing, and any transient failure) printed nothing,
 * persisted nothing, and was never asked again. The close had landed, so the
 * state file said `closed: true`, and `flushPendingCloud` skips a closed
 * mission as "nothing pending". The mission stayed without a Verdict for
 * ever, and the only person who could notice was one reading the dashboard
 * for a row that never came.
 *
 * The Verdict is the product. Three things are pinned here:
 *
 *   1. a failed verify is said in one line, naming the plane's answer and
 *      what happens next, and the close is still recorded as landed;
 *   2. it is persisted as `pending_verify`, and the next flush asks `/verify`
 *      again — exactly once, without re-sending steps or the close;
 *   3. a definitive refusal (404: the plane has no such mission) is not asked
 *      again on every watch cycle — it is marked abandoned.
 *
 * The input that would make (2) stop being a check: a flush that never
 * reaches `/verify` because nothing was pending — so the count of verify
 * requests BEFORE the flush is asserted, and the count AFTER must be exactly
 * one higher, not merely non-zero.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

import { runMission, flushPendingCloud, loadCloudState, saveCloudState } from "../lib/run.js";
import { persistClaimLocally } from "../lib/watch.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, cleanupTempDirs } from "./helpers/overnight.mjs";
import { applyParticipantEnv } from "./helpers/participant-env.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const UNAVAILABLE = "verdicts table missing — fail closed";

let cloud;
let verifyAnswers = [];
const writeVerdictCalls = [];
const prevHome = process.env.HOME;

/** Every `/verify` request the fake received (they carry no `action`). */
const verifyRequests = () => cloud.log.filter((l) => l.action === null);

before(async () => {
  applyParticipantEnv();
  cloud = await startFakeCloud({
    evidence: {
      coerceStepKind: (kind) => String(kind || "note"),
      // The caller's writer IS the plane's verify decision. Each test queues
      // the answers it needs; an empty queue writes a Verdict.
      writeVerdict: (body, mission) => {
        writeVerdictCalls.push({ mission_id: mission.id, body });
        const next = verifyAnswers.shift();
        if (next) return next;
        return { code: 200, json: { ok: true, verified: true, verdict: "PASS", verdict_id: `iv-${mission.id}`, verifier: "fn://verify" } };
      },
    },
  });
});

after(async () => {
  process.env.HOME = prevHome;
  if (cloud) await cloud.close();
  cleanupTempDirs();
});

async function captureStderr(fn) {
  const lines = [];
  const orig = console.error;
  console.error = (...args) => { lines.push(args.map(String).join(" ")); orig(...args); };
  try {
    return { out: await fn(), lines };
  } finally {
    console.error = orig;
  }
}

describe("a Verdict the plane did not write is not lost in silence", () => {
  it("a 503 from /verify is said, kept as pending_verify, and the next flush asks once", { timeout: 180_000 }, async () => {
    const machine = newFixtureMachine("lost-verdict");
    process.env.HOME = machine.home;
    saveCloudConfig({ workspace_id: "ws-lost-verdict", api_base: cloud.apiBase, token: cloud.token });

    const GOAL = "fix divide() by zero";
    const m = cloud.addMission({ id: "m-V", goal: GOAL, executor: "cli://script", doneWhen: "unittest" });
    const token = "morning:lost-verdict:1";
    m.lease_holder = token;
    m.leased_at = new Date().toISOString();
    persistClaimLocally(machine.repo, { mission_id: m.id, claim_token: token }, GOAL);

    verifyAnswers = [{ code: 503, json: { error: UNAVAILABLE, reason: "verdicts_table_missing" } }];
    const verifyBefore = verifyRequests().length;

    const { out, lines } = await captureStderr(() => runMission({
      repo: machine.repo, goal: GOAL, doneWhen: null, provenance: "remote",
      demo: true, cloud: true, claimedMissionId: m.id, claimToken: token,
    }));
    assert.equal(out.ok, true, `harness — the mission must really complete: ${out.error}`);
    assert.equal(m.status, "completed", "harness — the close must really have landed on the plane");
    assert.equal(verifyRequests().length - verifyBefore, 1, "harness — the run must have asked /verify once");
    assert.equal(writeVerdictCalls.length, 1, "harness — the plane's writer must have answered the 503");

    // 1. Said, in one line, with the plane's answer and the next step.
    const said = lines.filter((l) => /Verdict/.test(l) && /503/.test(l));
    assert.equal(said.length, 1, `exactly one line must name the lost Verdict and the plane's 503 — got:\n${lines.join("\n")}`);
    assert.match(said[0], /verdicts table missing/, "the line must carry the plane's own words");
    assert.match(said[0], /morning (watch|report)/, "the line must name the step that asks again");

    // The close is still the close: landed, and the claim no longer on disk.
    const state = loadCloudState(machine.repo);
    assert.equal(state.closed, true, "the close landed — a lost Verdict must not unrecord it");
    assert.ok(!state.claimed, "a closed mission is no longer claimed");
    assert.equal(state.claim_token, undefined, "a closed mission's claim token must not stay on disk");

    // 2. Kept.
    assert.ok(state.pending_verify, "the lost Verdict must be persisted, not discarded");
    assert.equal(state.pending_verify.mission_id, m.id);
    assert.equal(state.pending_verify.status, 503);
    assert.equal(state.pending_verify.reason, "verdicts_table_missing");
    assert.match(state.pending_verify.error, /verdicts table missing/);

    // …and asked again, once, by the next flush — nothing else re-sent.
    const stepsBefore = cloud.calls("steps").length;
    const closesBefore = cloud.calls("close").length;
    const verifyMid = verifyRequests().length;
    const flush = await flushPendingCloud(machine.repo);
    assert.equal(verifyRequests().length - verifyMid, 1, "the next flush must ask /verify exactly once");
    assert.equal(flush.ok, true, `the retried verify must land: ${flush.error}`);
    assert.equal(cloud.calls("steps").length, stepsBefore, "a verify retry must not re-send steps");
    assert.equal(cloud.calls("close").length, closesBefore, "a verify retry must not re-send the close");
    assert.equal(writeVerdictCalls.at(-1).mission_id, m.id);

    const healed = loadCloudState(machine.repo);
    assert.equal(healed.pending_verify, undefined, "a written Verdict clears what was pending");
    assert.equal(healed.closed, true);

    const verifyAfter = verifyRequests().length;
    const again = await flushPendingCloud(machine.repo);
    assert.equal(again.skipped, true, "nothing is pending once the Verdict is written");
    assert.equal(verifyRequests().length, verifyAfter, "a written Verdict is not asked for again");
  });

  it("a definitive 404 on the retry is marked abandoned, not asked every cycle", { timeout: 60_000 }, async () => {
    const machine = newFixtureMachine("lost-verdict-gone");
    process.env.HOME = machine.home;
    saveCloudConfig({ workspace_id: "ws-lost-verdict-gone", api_base: cloud.apiBase, token: cloud.token });

    // A closed mission the plane no longer has (the fake answers 404).
    saveCloudState(machine.repo, {
      mission_id: "m-gone",
      goal: "closed, Verdict lost, mission since removed",
      closed: true,
      status: "completed",
      pending_verify: { mission_id: "m-gone", error: UNAVAILABLE, status: 503, reason: "verdicts_table_missing" },
    });

    const before1 = verifyRequests().length;
    const first = await flushPendingCloud(machine.repo);
    assert.equal(verifyRequests().length - before1, 1, "harness — the retry must really have asked /verify");
    assert.equal(first.ok, false, "a 404 is not a written Verdict");
    const state = loadCloudState(machine.repo);
    assert.equal(state.pending_verify?.abandoned, true, "a definitive 404 must mark the lost Verdict abandoned");
    assert.equal(state.pending_verify?.status, 404);

    const before2 = verifyRequests().length;
    await flushPendingCloud(machine.repo);
    assert.equal(verifyRequests().length, before2, "an abandoned verify must not be asked again");
  });
});
