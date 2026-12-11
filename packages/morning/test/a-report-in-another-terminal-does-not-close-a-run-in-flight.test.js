/**
 * A REPORT IN ANOTHER TERMINAL DOES NOT CLOSE A RUN IN FLIGHT.
 *
 * A mission `morning run` opened with `cloudStart` holds no lease, so its
 * record in `~/.morning/claims/<repo>.json` reads `claimed: false` for the
 * whole run. `flushPendingCloud`'s only in-flight guard was for CLAIMED
 * missions, so `morning report` in a second terminal (or a `morning watch`
 * cycle) called `syncToCloud` mid-run: the cloud mission was closed with the
 * partial ledger's `inconclusive` and `/verify` was asked, and the running
 * mission's next step push was refused (audit morning-run-3).
 *
 *   R1  the record `runMission` writes for a self-started mission names its
 *       runner (pid and process identity) — the wiring, through the real
 *       runMission against a fake plane.
 *   R2  `flushPendingCloud` in ANOTHER process, while this process (the
 *       runner) is alive: skipped "run in flight", no close, no /verify.
 *   R3  the runner died: the close is still owed and still sent — the guard
 *       is not a way for a crashed run to leave its mission open for ever.
 *
 * RED WITHOUT THE FIX: R1 finds no runner; R2's child process closes the
 * mission and asks /verify.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { runMission, flushPendingCloud, loadCloudState, saveCloudState } from "../lib/run.js";
import { saveCloudConfig } from "../lib/cloud.js";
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

/** `morning report`'s flush, from a second process — the second terminal. */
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
      try { resolve(JSON.parse(out)); } catch { reject(new Error(`flush child exit ${code}: ${err || out}`)); }
    });
  });
}

/** A pid that answered once and has exited: a runner that crashed. */
function deadPid() {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    c.on("close", () => resolve(c.pid));
  });
}

/** A local run that opened its cloud mission and reached its participant launch. */
async function startedLocalRun(name) {
  const machine = newFixtureMachine(name);
  process.env.HOME = machine.home;
  saveCloudConfig({ workspace_id: `ws-${name}`, api_base: cloud.apiBase, token: cloud.token });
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
  assert.equal(r.phase, "abort", `harness — the run must reach its participant launch: ${r.error}`);
  assert.equal(cloud.calls("start").length - startsBefore, 1, "harness — the run must have opened a cloud mission");
  const state = loadCloudState(machine.repo);
  assert.equal(state.closed, false, "harness — the mission is still open");
  assert.ok(!state.claimed && !state.pending_error, "harness — the shape of a self-started run in flight");
  return { machine, state };
}

const closesFor = (id) => cloud.calls("close").filter((c) => c.mission_id === id).length;
// `/verify` carries no `action`; it is logged with `action: null`.
const verifiesFor = (id) => cloud.calls(null).filter((c) => c.mission_id === id).length;

describe("a self-started mission in flight is not closed by another process", () => {
  it("R1 + R2: the record names its runner, and a flush from another process skips it", { timeout: 120_000 }, async () => {
    const { machine, state } = await startedLocalRun("flush-in-flight");
    assert.equal(state.runner?.pid, process.pid,
      `the record of a self-started run must name the process running it: ${JSON.stringify(state.runner)}`);

    const closesBefore = closesFor(state.mission_id);
    const otherBefore = verifiesFor(state.mission_id);
    const flush = await flushFromAnotherProcess(machine.repo);
    assert.equal(flush.skipped, true, `a report in another terminal closed a run in flight: ${JSON.stringify(flush)}`);
    assert.match(flush.reason, /run in flight/);
    assert.equal(closesFor(state.mission_id) - closesBefore, 0, "the plane was asked to close the running mission");
    assert.equal(verifiesFor(state.mission_id) - otherBefore, 0, "the plane was asked to verify the running mission");
    assert.equal(loadCloudState(machine.repo).closed, false);
  });

  it("R3: a runner that died still owes its close, and the flush sends it", { timeout: 120_000 }, async () => {
    const { machine, state } = await startedLocalRun("flush-dead-runner");
    saveCloudState(machine.repo, { ...state, runner: { pid: await deadPid() } });

    const flush = await flushFromAnotherProcess(machine.repo);
    assert.notEqual(flush.skipped, true, `a crashed run's mission was left open: ${JSON.stringify(flush)}`);
    assert.equal(closesFor(state.mission_id) >= 1, true, "the owed close was never sent");
    assert.equal(loadCloudState(machine.repo).closed, flush.ok === true);
  });

  it("R3b: the runner's own process is never a run in flight to itself", { timeout: 120_000 }, async () => {
    const { machine, state } = await startedLocalRun("flush-own-runner");
    assert.equal(state.runner?.pid, process.pid, "harness — this process is the runner");
    const flush = await flushPendingCloud(machine.repo);
    assert.doesNotMatch(String(flush.reason || ""), /run in flight/,
      "a runMission that returned without its close must still be closable by its own process");
    assert.equal(closesFor(state.mission_id) >= 1, true, "the owed close was never sent");
  });
});
