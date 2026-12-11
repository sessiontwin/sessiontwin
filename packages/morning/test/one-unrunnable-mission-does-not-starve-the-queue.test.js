/**
 * ONE MISSION THIS MAC CANNOT RUN MUST NOT STOP IT FROM CLAIMING THE ONES IT CAN.
 *
 * The plane's `pending` lists newest first (report/index.ts orders created_at
 * DESC) and passes any executor that does not start with `cli://`
 * (`executorClaimAllowed`, _shared/claim.ts). So a /formation hire with
 * `agent://secretary` puts a row at the HEAD of this repo's queue that no Mac
 * can run. `watchOnce` used to read `pending.missions[0]` only: executorOnPath
 * refused it, the cycle returned phase "doctor", and every older runnable
 * `cli://claude-code` mission for the repo was never claimed — every cycle,
 * with a heartbeat telling them to "Install/login secretary".
 *
 * The gate itself stays: a mission whose executor is not on this machine is
 * never claimed, and a queue holding ONLY such missions still reports the
 * doctor failure (the second test). What changes is that the gate is applied
 * per mission, not to the head alone.
 *
 * The pending answer is built here the way the plane builds it — non-cli://
 * passes, newest first — so the test does not depend on the other repository.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

function seedRepo() {
  const repo = tempDir("morning-headblock-");
  const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  git("init", "-q", ".");
  git("config", "user.email", "test@morning.dev");
  git("config", "user.name", "morning test");
  writeFileSync(join(repo, "f.txt"), "x\n");
  git("add", "-A");
  git("commit", "-qm", "seed");
  execFileSync(process.execPath, [join(ROOT, "node_modules", "stwin", "bin", "stwin.js"), "init", "--done-when", "false"], {
    cwd: repo, env: { ...process.env, STWIN_REPO: repo }, stdio: "ignore",
  });
  return repo;
}

/** The plane's shape of `pending`: every running, unleased machine row whose
 *  executor is not a cli:// the worker lacks — newest first. */
function planeShapedPending(cloud) {
  cloud.onAction("pending", (body) => {
    const tools = Array.isArray(body.tools) ? body.tools.map(String) : [];
    const queue = [...cloud.missions.values()]
      .filter((x) => x.status === "running" && x.kind === "machine_queue" && !x.lease_holder)
      .filter((x) => !String(x.executor).startsWith("cli://") || tools.includes(x.executor))
      .sort((a, b) => b.created_seq - a.created_seq);
    return {
      code: 200,
      json: {
        ok: true,
        count: queue.length,
        missions: queue.map((x) => ({
          mission_id: x.id, goal: x.goal, repo: x.repo, executor: x.executor, kind: x.kind,
        })),
      },
    };
  });
  // Stop at the claim: this is about WHICH mission is claimed, not the run.
  cloud.onAction("claim", () => ({ code: 409, json: { error: "mission already claimed by another machine", claimed: true } }));
}

async function cycle(tag, seed) {
  const cloud = await startFakeCloud();
  planeShapedPending(cloud);
  const repo = seedRepo();
  const stamp = `${tag}-${Date.now()}`;
  const { saveCloudConfig } = await import(`../lib/cloud.js?t=${stamp}`);
  const { watchOnce } = await import(`../lib/watch.js?t=${stamp}`);
  saveCloudConfig({ workspace_id: "ws-headblock", api_base: cloud.apiBase, token: cloud.token });
  seed(cloud);
  const out = await watchOnce({ repo, cloud: true });
  const claims = cloud.calls("claim").map((c) => c.mission_id);
  await cloud.close();
  return { out, claims };
}

describe("an unrunnable mission at the head of the queue", () => {
  let prevHome, prevPath;
  before(() => {
    prevHome = process.env.HOME;
    prevPath = process.env.PATH;
    const home = tempDir("morning-headblock-home-");
    process.env.HOME = home;
    // A `claude` on PATH, so cli://claude-code is honestly on this machine.
    const bin = join(home, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "claude"), "#!/bin/sh\necho 1.0.0\n");
    chmodSync(join(bin, "claude"), 0o755);
    process.env.PATH = `${bin}:/usr/bin:/bin`;
  });
  after(() => {
    process.env.HOME = prevHome;
    process.env.PATH = prevPath;
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("does not stop the older runnable mission from being claimed", async () => {
    const { out, claims } = await cycle("head", (cloud) => {
      cloud.addMission({ id: "m-runnable", goal: "Fix the login bug", executor: "cli://claude-code" }).created_seq = 1;
      cloud.addMission({ id: "m-chief-of-staff", goal: "Weekly board memo", executor: "agent://secretary" }).created_seq = 3;
      cloud.addMission({ id: "m-no-executor", goal: "Orphan row", executor: "" }).created_seq = 2;
    });
    assert.deepEqual(
      claims, ["m-runnable"],
      `the runnable mission must be the one claimed; got claims ${JSON.stringify(claims)}, `
        + `phase ${out.phase}, error ${out.error}`,
    );
    assert.ok(!claims.includes("m-chief-of-staff"), "a mission whose executor is not on this Mac is never claimed");
  });

  it("still refuses, and names the executor, when nothing queued is runnable here", async () => {
    const { out, claims } = await cycle("only", (cloud) => {
      cloud.addMission({ id: "m-chief-of-staff", goal: "Weekly board memo", executor: "agent://secretary" });
    });
    assert.deepEqual(claims, [], "nothing runnable -> no claim");
    assert.equal(out.ok, false);
    assert.equal(out.phase, "doctor");
    assert.match(out.error, /not ready for agent:\/\/secretary/);
  });
});
