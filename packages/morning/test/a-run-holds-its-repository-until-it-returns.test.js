/**
 * A RUN HOLDS ITS REPOSITORY UNTIL IT RETURNS, AND A FLUSH SEES IT.
 *
 * Remainder of audit morning-run-3. e69be2b made `runMission` write its
 * runner's identity on the record of a self-started mission, and
 * `flushPendingCloud` skip that record while the runner lives. A record with
 * NO runner — written by a version before e69be2b, or one whose runner write
 * failed — still read as "a run that died before its close", so `morning
 * report` in another terminal closed it mid-run `inconclusive` and asked
 * /verify. And `runMission` gave the repo lock back right after
 * `ensureStarted`, so for the rest of a standalone `morning run` nothing
 * outside the process could see the repository was in use.
 *
 *   L1  wiring — a standalone runMission (lock not held by the caller) holds
 *       the repo lock while its run is in flight (observed from inside the
 *       fake plane, at the pre-launch step push, after ensureStarted), and
 *       has given it back once it returns.
 *   L2  control — a caller that already holds the lock (a watchLoop) still
 *       holds it after runMission returns: nothing it did not take is released.
 *   F1  a runner-less record, while a live process (this one) holds the repo
 *       lock: `flushPendingCloud` in ANOTHER process skips it "run in flight",
 *       with no close and no /verify.
 *   F2  control — the same runner-less record with no live holder: the close
 *       is owed and still sent (a crashed run is not left open for ever).
 *
 * RED WITHOUT THE FIX: L1 sees no lock at the step push; F1's child process
 * closes the mission and asks /verify.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { runMission, loadCloudState, saveCloudState } from "../lib/run.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { acquireRepoLock, releaseRepoLock, holdsRepoLock } from "../lib/repo-lock.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, cleanupTempDirs } from "./helpers/overnight.mjs";
import { applyParticipantEnv } from "./helpers/participant-env.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const RUN_JS = join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "run.js");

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

function onStart() {
  cloud.onAction("start", (body) => {
    const created = cloud.addMission({ goal: body.goal, executor: body.executor, repo: body.repo, kind: null });
    const minted = `morning:local-start:${created.id}`;
    created.lease_holder = minted;
    created.leased_at = new Date().toISOString();
    return { code: 200, json: { ok: true, mission_id: created.id, claim_token: minted } };
  });
}

function flushFromAnotherProcess(repo) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      "--input-type=module", "-e",
      `const { flushPendingCloud } = await import(${JSON.stringify(RUN_JS)});
       const r = await flushPendingCloud(process.argv[1]);
       process.stdout.write(JSON.stringify(r));`,
      repo,
    ], { env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", reject);
    child.on("close", (code) => {
      try { resolve(JSON.parse(out)); } catch { reject(new Error(`HARNESS — flush child exit ${code}: ${err || out}`)); }
    });
  });
}

/**
 * A local run that opened its cloud mission and reached its participant launch.
 * `onStepPush` runs inside the fake plane at the pre-launch step push — after
 * ensureStarted, while runMission is still in flight.
 */
async function startedLocalRun(name, { onStepPush = null } = {}) {
  cloud.clearChaos();
  onStart();
  const machine = newFixtureMachine(name);
  process.env.HOME = machine.home;
  saveCloudConfig({ workspace_id: `ws-${name}`, api_base: cloud.apiBase, token: cloud.token });
  let pushes = 0;
  if (onStepPush) {
    cloud.onAction("steps", () => {
      pushes += 1;
      onStepPush(machine);
      return null;
    });
  }
  const startsBefore = cloud.calls("start").length;
  const ac = new AbortController();
  ac.abort(); // `stwinAsync` checks the signal before it spawns: no participant runs
  const r = await runMission({
    repo: machine.repo,
    goal: `a local goal (${name})`,
    doneWhen: "npm test",
    demo: false,
    cloud: true,
    executorUri: "cli://claude-code",
    signal: ac.signal,
  });
  assert.equal(r.phase, "abort", `HARNESS — the run must reach its participant launch: ${r.phase} ${r.error ?? ""}`);
  assert.equal(cloud.calls("start").length - startsBefore, 1, "HARNESS — the run must have opened a cloud mission");
  if (onStepPush) assert.ok(pushes >= 1, "HARNESS — no step push happened while the run was in flight");
  const state = loadCloudState(machine.repo);
  assert.equal(state.closed, false, "HARNESS — the mission is still open");
  assert.ok(!state.claimed && !state.pending_error, "HARNESS — the shape of a self-started run in flight");
  return { machine, state };
}

const closesFor = (id) => cloud.calls("close").filter((c) => c.mission_id === id).length;
const verifiesFor = (id) => cloud.calls(null).filter((c) => c.mission_id === id).length;

/** The record shape a version before the runner field wrote. */
function withoutRunner(machine, state) {
  const { runner, ...legacy } = state;
  assert.ok(runner, "HARNESS — this version's record names a runner; removing it is what makes it legacy-shaped");
  saveCloudState(machine.repo, legacy);
  assert.equal(loadCloudState(machine.repo).runner, undefined, "HARNESS — the runner field is still on the record");
}

describe("a standalone run holds its repository for the whole run", () => {
  it("L1: the lock is held mid-run (after ensureStarted) and given back on return", { timeout: 120_000 }, async () => {
    const seen = [];
    const { machine } = await startedLocalRun("lock-mid-run", {
      onStepPush: (m) => seen.push(holdsRepoLock(m.repo)),
    });
    assert.deepEqual(seen.filter((x) => x !== true), [],
      `runMission had let go of the repository while its run was in flight: ${JSON.stringify(seen)}`);
    assert.equal(holdsRepoLock(machine.repo), false, "runMission returned still holding the repository");
  });

  it("L2: control — a caller that already holds the lock still holds it afterwards", { timeout: 120_000 }, async () => {
    cloud.clearChaos();
    onStart();
    const machine = newFixtureMachine("lock-held-by-caller");
    process.env.HOME = machine.home;
    saveCloudConfig({ workspace_id: "ws-lock-held-by-caller", api_base: cloud.apiBase, token: cloud.token });
    assert.equal(acquireRepoLock(machine.repo).ok, true, "HARNESS — could not take the repo lock as the caller");
    try {
      const ac = new AbortController();
      ac.abort();
      const r = await runMission({
        repo: machine.repo, goal: "a local goal (lock-held-by-caller)", doneWhen: "npm test",
        demo: false, cloud: true, executorUri: "cli://claude-code", signal: ac.signal,
      });
      assert.equal(r.phase, "abort", `HARNESS — ${r.phase} ${r.error ?? ""}`);
      assert.equal(holdsRepoLock(machine.repo), true, "runMission released a lock its caller (a watch loop) holds");
    } finally {
      releaseRepoLock(machine.repo);
    }
  });
});

describe("a runner-less record is not closed while its repository is held", () => {
  it("F1: a live holder of the repo lock → another process's flush skips it, no close, no /verify", { timeout: 120_000 }, async () => {
    const { machine, state } = await startedLocalRun("runnerless-held");
    withoutRunner(machine, state);
    assert.equal(acquireRepoLock(machine.repo).ok, true, "HARNESS — could not hold the repo lock as the in-flight run");
    try {
      const closesBefore = closesFor(state.mission_id);
      const verifiesBefore = verifiesFor(state.mission_id);
      const flush = await flushFromAnotherProcess(machine.repo);
      assert.equal(flush.skipped, true,
        `a report in another terminal closed a runner-less run in flight: ${JSON.stringify(flush)}`);
      assert.match(flush.reason, /run in flight/);
      assert.equal(closesFor(state.mission_id) - closesBefore, 0, "the plane was asked to close the running mission");
      assert.equal(verifiesFor(state.mission_id) - verifiesBefore, 0, "the plane was asked to verify the running mission");
    } finally {
      releaseRepoLock(machine.repo);
    }
  });

  it("F2: control — no live holder → the runner-less record's close is still owed and sent", { timeout: 120_000 }, async () => {
    const { machine, state } = await startedLocalRun("runnerless-free");
    withoutRunner(machine, state);
    assert.equal(holdsRepoLock(machine.repo), false, "HARNESS — nothing may hold the repository in this arm");
    const flush = await flushFromAnotherProcess(machine.repo);
    assert.notEqual(flush.skipped, true, `a crashed runner-less run was left open: ${JSON.stringify(flush)}`);
    assert.ok(closesFor(state.mission_id) >= 1, "the owed close was never sent");
  });
});
