/**
 * `morning run --employee <agent_id>` reaches the cloud's `start` wire body
 * verbatim — and a name the cloud REFUSES stops the run rather than falling
 * back to an unbound one.
 *
 * sessiontwin `3283acd` ("A run the founder starts themselves can now bind an
 * employee, the same way a claim does") gave the `report` handler's START
 * action an optional `agent_id`, validated against THIS workspace's `agents`
 * BEFORE `reserve_mission_run`, refusing with `blocked:{missing,why,do}` on a
 * 404/400 rather than silently ignoring it. Before this file, `morning run`
 * was — in `lib/knowledge-pack.js`'s own words — "unbound run — no employee:
 * no role and no skills reached the agent" on every invocation; there was no
 * argument through which an operator could name one.
 *
 * THE MECHANISM UNDER TEST, END TO END, same harness as
 * `test/a-bespoke-local-done-when-is-never-relayed-to-the-cloud.test.js`:
 * `runMission` really reaches `cloudStart` (a real `ensureInit`/`ensureStarted`
 * against a real git fixture, not a stub), the fake cloud's `start` handler
 * captures the exact wire body, and — for the two body-shape assertions — the
 * run is stopped immediately afterward with a pre-aborted `AbortSignal`, so no
 * real participant is ever launched. For the refusal assertion, the fake cloud
 * answers `start` with the cloud's own 404 + `blocked` shape and the run must
 * stop there BY ITSELF — no abort needed, because the refusal is the thing
 * under test.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { runMission } from "../lib/run.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, cleanupTempDirs } from "./helpers/overnight.mjs";
import { applyParticipantEnv } from "./helpers/participant-env.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

let cloud;
let prevHome;

before(async () => {
  applyParticipantEnv();
  cloud = await startFakeCloud();
});

after(async () => {
  if (cloud) await cloud.close();
  cleanupTempDirs();
});

/**
 * Run a fresh, non-claimed local mission far enough to hit `cloudStart`.
 * `abort: true` stops it right after (via a pre-aborted signal, before any
 * participant would launch) — used for the two body-shape assertions, where
 * the fake cloud accepts the start and the interesting fact is already on the
 * wire. `abort: false` lets `runMission` run to whatever it does with the
 * fake cloud's real answer — used for the refusal assertion, where the
 * interesting fact is what `runMission` returns.
 */
async function runLocalMissionAndCaptureStart({ name, employee, abort = true, respondToStart }) {
  const machine = newFixtureMachine(name);
  prevHome = process.env.HOME;
  process.env.HOME = machine.home;
  saveCloudConfig({ workspace_id: `ws-${name}`, api_base: cloud.apiBase, token: cloud.token });

  const starts = [];
  // ONE registration. A second `cloud.onAction("start", …)` call (chaos is a
  // Map keyed by action) would silently REPLACE this one rather than compose
  // with it — measured while writing this file: a caller-supplied refusal
  // hook registered before this helper ran was overwritten by this line,
  // "start" fell through to the fake cloud's normal 200, and the run sailed
  // past the refusal into launching a real participant. `respondToStart` is
  // how a caller injects a forced response without a second registration.
  cloud.onAction("start", (body) => {
    starts.push(body);
    return respondToStart ? respondToStart(body) : null; // default: fall through to real handling
  });

  const ac = new AbortController();
  if (abort) ac.abort(); // stwinAsync sees signal.aborted and never spawns

  const out = await runMission({
    repo: machine.repo,
    goal: `prove --employee reaches the wire for ${name}`,
    demo: false,
    cloud: true,
    executorUri: "cli://claude-code",
    signal: ac.signal,
    agentId: employee,
  });

  process.env.HOME = prevHome;

  return { out, starts };
}

describe("--employee reaches the start body verbatim", () => {
  it("(1) --employee <id> puts agent_id on the start body verbatim", { timeout: 60_000 }, async () => {
    const { out, starts } = await runLocalMissionAndCaptureStart({
      name: "employee-named",
      employee: "ag_ada",
    });

    assert.equal(out.phase, "abort",
      `must reach the post-cloudStart abort point, not fail earlier: ${out.error}`);
    assert.equal(starts.length, 1, `expected exactly one cloudStart call, got ${starts.length}`);
    assert.equal(starts[0].agent_id, "ag_ada",
      "the operator's --employee value must reach the wire under the key agent_id, verbatim");
  });

  it("(2) without --employee, agent_id is absent from the body entirely", { timeout: 60_000 }, async () => {
    const { out, starts } = await runLocalMissionAndCaptureStart({
      name: "employee-absent",
      employee: null,
    });

    assert.equal(out.phase, "abort", `must reach the post-cloudStart abort point: ${out.error}`);
    assert.equal(starts.length, 1, `expected exactly one cloudStart call, got ${starts.length}`);
    assert.equal("agent_id" in starts[0], false,
      "an unbound run must never send agent_id:null — the key itself must be absent");
  });
});

describe("a cloud refusal of a named employee stops the run", () => {
  it("(3) a 404 with blocked stops the run — no unbound fallback, no participant launched", { timeout: 60_000 }, async () => {
    const BLOCKED = {
      missing: "the employee this run named",
      why: "No agents row with that id belongs to this workspace, so the cloud has "
        + "nothing to read a role or a skill grant from",
      do: "Send the agent_id of an active employee of this workspace, or omit "
        + "agent_id and accept an unbound run",
    };
    // Deliberately NOT aborted: the refusal itself must stop the run, without
    // this test needing to prove it by killing the process out from under it.
    const { out, starts } = await runLocalMissionAndCaptureStart({
      name: "employee-refused",
      employee: "ag_ghost",
      abort: false,
      respondToStart: (body) => (body.agent_id
        ? { code: 404, json: { error: "agent not found in this workspace", blocked: BLOCKED } }
        : null), // fall through — should never be reached in this test
    });

    assert.equal(starts.length, 1, `expected exactly one cloudStart call, got ${starts.length}`);
    assert.equal(starts[0].agent_id, "ag_ghost");

    assert.equal(out.ok, false, "a refused employee must not be reported as a successful run");
    assert.equal(out.phase, "employee",
      `must stop at the employee refusal, not fall through to an unbound run: phase=${out.phase}`);
    assert.deepEqual(out.blocked, BLOCKED,
      "the operator must see the cloud's own missing/why/do, verbatim");
    // No other refusal phase in runMission sets an explicit mission_id: null
    // (phase: "doctor"/"init"/"hooks"/"knowledge"/"start" all simply omit the
    // key) — matching that convention rather than inventing a new one here.
    assert.ok(!out.mission_id, "no mission_id — this run must not look bound to anything");

    // No participant launched: the run returned at the cloudStart refusal
    // WITHOUT the pre-aborted signal this file's other two tests need to make
    // that true by force — so the refusal itself, not an external kill, is
    // what stopped it before any spawn. Confirmed structurally: the `phase:
    // "employee"` return sits textually above `supervisionCeilings()`/
    // `runArgs`, the code that builds the argv `stwinAsync` would spawn.
    const run = readFileSync(new URL("../lib/run.js", import.meta.url), "utf8");
    const refusalAt = run.indexOf('phase: "employee"');
    const spawnBuildAt = run.indexOf("const c = supervisionCeilings();");
    assert.ok(refusalAt > 0 && spawnBuildAt > 0 && refusalAt < spawnBuildAt,
      "the employee refusal must return before the participant launch is ever assembled");
  });
});
