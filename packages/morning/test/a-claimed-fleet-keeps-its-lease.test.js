/**
 * A CLAIMED FLEET KEEPS ITS LEASE (audit F68, 2026-09-29).
 *
 * `runMission` renews its claim every 12 s (`syncDelta` -> `cloudClaim`), so a
 * single mission that works for an hour is never offered to anyone else.
 * `runClaimedFleet` made no renew at all while `runFleet` worked: the plane
 * treats `leased_at` older than MACHINE_CLAIM_TTL_SECONDS = 900 as expired
 * (claim.ts `leaseRulesAllowClaim`, fleet-streams.ts
 * `isClaimableFleetMission`), so any fleet longer than fifteen minutes was
 * listed by `pending` and claimable by a second worker on the same repo while
 * the first was still running its streams. Every stream then ran twice, and
 * the first worker's close was refused.
 *
 * And a heartbeat alone would not have been enough: `runFleet` ran
 * `stwin fleet run` through `spawnSync`, which blocks the event loop for the
 * whole fleet — a `setInterval` beside it never fires. The last case here runs
 * a real two-stream fleet and counts timer ticks during it.
 *
 * Each case is red on the code before the fix:
 *   - no renew reaches the cloud during fleet work;
 *   - a lease reassigned mid-fleet is never noticed, the fleet runs on, and
 *     the close is attempted with a token that holds nothing;
 *   - there is no renew cadence at all to compare against the TTL;
 *   - zero timer ticks happen while a real fleet runs.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as fleetClaim from "../lib/fleet-claim.js";
import { runFleet } from "../lib/fleet.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, cleanupTempDirs } from "./helpers/overnight.mjs";
import { applyParticipantEnv } from "./helpers/participant-env.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";
applyParticipantEnv();

const { runClaimedFleet, fleetStreamsPath } = fleetClaim;
const HERE = dirname(fileURLToPath(import.meta.url));
const TTL_MS = 900_000; // MACHINE_CLAIM_TTL_SECONDS on the plane

let cloud;
const prevHome = process.env.HOME;
before(async () => { cloud = await startFakeCloud(); });
after(async () => { process.env.HOME = prevHome; await cloud.close(); cleanupTempDirs(); });

function claimedFleet(id, token) {
  const m = cloud.addMission({ id, goal: "split the migration", executor: "cli://claude-code", doneWhen: "node-test" });
  m.lease_holder = token;
  m.leased_at = new Date(Date.now() - 60_000).toISOString();
  return {
    m,
    claimed: {
      mission_id: m.id, claim_token: token, goal: m.goal, done_when: "node-test",
      executor: "cli://claude-code", fleet: true,
      streams: [
        { id: "alpha", goal: "a", path_prefix: "src/alpha", done_when: "node-test" },
        { id: "beta", goal: "b", path_prefix: "src/beta", done_when: "node-test" },
      ],
    },
  };
}

function common(machine) {
  return {
    repo: machine.repo,
    executorUri: "cli://claude-code",
    failover: "claude-code",
    canRead: () => ({ verdict: "ok", user: null, reason: null }),
    writeStreams: (repo, id) => fleetStreamsPath(repo, id),
    archiveLedger: () => ({ archived: false }),
    readEvents: () => [],
    snapshotFn: () => ({ passed: true, status: "completed", summary: "fleet verified" }),
    saveState: () => {},
    machineId: "mac-test:fleet-repo",
    tools: ["claude-code"],
  };
}

describe("a claimed fleet keeps its lease while its streams run", () => {
  it("renews the claim, with its token and machine id, while runFleet works", { timeout: 30_000 }, async () => {
    const machine = newFixtureMachine("fleet-hb");
    process.env.HOME = machine.home;
    saveCloudConfig({ workspace_id: "ws-fleet", api_base: cloud.apiBase, token: cloud.token });
    const token = "morning:fleet:1";
    const { m, claimed } = claimedFleet("m-fleet-hb", token);
    const leasedBefore = m.leased_at;
    const renews = [];
    cloud.onAction("claim", (body) => { if (body.mission_id === m.id) renews.push(body); return null; });

    const out = await runClaimedFleet({
      ...common(machine),
      claimed,
      renewEveryMs: 100,
      runFleetFn: async () => {
        await new Promise((r) => setTimeout(r, 1_500)); // the streams are working
        return { ok: true, phase: "COMPLETE", exit: 0, report: "  2/2 streams verified · 0 quarantined · 0 failed\n" };
      },
    });

    cloud.clearChaos();
    assert.ok(renews.length >= 2,
      `${renews.length} lease renews in 1.5 s of fleet work at a 100 ms cadence — leased_at stayed ${leasedBefore};`
      + " at 900 s the plane re-offers this fleet to another worker");
    for (const r of renews) {
      assert.equal(r.claim_token, token, "a renew must carry the claim token, or it is a fresh claim");
      assert.equal(r.machine_id, "mac-test:fleet-repo", "a renew must keep the Environment's last_seen fresh");
    }
    assert.ok(m.leased_at > leasedBefore || m.status === "completed",
      "the cloud's leased_at never moved during the fleet");
    assert.equal(out.phase, "COMPLETE", JSON.stringify(out));
  });

  it("stops the fleet and does not close when the lease is reassigned mid-run", { timeout: 30_000 }, async () => {
    const machine = newFixtureMachine("fleet-lost");
    process.env.HOME = machine.home;
    saveCloudConfig({ workspace_id: "ws-fleet", api_base: cloud.apiBase, token: cloud.token });
    const token = "morning:fleet:2";
    const { m, claimed } = claimedFleet("m-fleet-lost", token);
    let closes = 0;
    let sawSignal = false;

    const out = await runClaimedFleet({
      ...common(machine),
      claimed,
      renewEveryMs: 100,
      close: async () => { closes += 1; return { ok: true, status: "completed" }; },
      pushSteps: async () => ({ ok: true }),
      runFleetFn: async ({ signal } = {}) => {
        sawSignal = Boolean(signal);
        setTimeout(() => cloud.reassign(m.id), 200); // TTL passed; another worker took it
        const aborted = await new Promise((resolve) => {
          const t = setTimeout(() => resolve(false), 5_000);
          signal?.addEventListener("abort", () => { clearTimeout(t); resolve(true); }, { once: true });
        });
        return aborted
          ? { ok: false, phase: "FAILED", exit: 130, report: "" }
          : { ok: true, phase: "COMPLETE", exit: 0, report: "  2/2 streams verified · 0 quarantined · 0 failed\n" };
      },
    });

    assert.ok(sawSignal, "runFleet was given no abort signal, so a lost lease cannot stop the streams");
    assert.equal(out.lease_lost, true,
      `a fleet whose lease went to another worker reported ${JSON.stringify({ ok: out.ok, phase: out.phase })}`);
    assert.equal(out.phase, "lease-lost");
    assert.equal(out.lease_lost_when, "mid-run");
    assert.equal(closes, 0, "closed a mission with a token that no longer holds it — the plane answers 403");
  });

  it("renews well inside the plane's 900 s TTL by default", () => {
    const every = fleetClaim.FLEET_LEASE_RENEW_MS;
    assert.equal(typeof every, "number", "runClaimedFleet has no renew cadence at all");
    assert.ok(every > 0 && every * 10 <= TTL_MS,
      `a ${every} ms renew cadence leaves fewer than ten chances inside the ${TTL_MS} ms TTL`);
  });
});

/* stwin's two-stream fleet fixture, as morning's own copy: the suite runs it
 * with or without a stwin checkout beside morning. fleet-run.test.js holds the
 * copy byte-equal to stwin's whenever that checkout is there. */
const FLEET_FIXTURE = new URL("./fixtures/fleet/two-streams.json", import.meta.url);

describe("runFleet leaves the event loop free while the streams run", () => {
  it("a timer beside a real fleet ticks — the heartbeat can fire", {
    timeout: 120_000,
  }, async () => {
    const repo = mkdtempSync(join(tmpdir(), "morning-fleet-loop-"));
    const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
    g("init", "-q");
    g("config", "user.email", "f@t.dev");
    g("config", "user.name", "morning");
    g("config", "commit.gpgsign", "false");
    writeFileSync(join(repo, "readme.txt"), "morning fleet\n");
    g("add", "-A");
    g("commit", "-q", "-m", "init");
    const streams = join(repo, "streams.json");
    writeFileSync(streams, readFileSync(FLEET_FIXTURE));
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 25);
    try {
      const started = Date.now();
      const result = await runFleet({ repo, streamsFile: streams, cloud: false });
      const ms = Date.now() - started;
      clearInterval(timer);
      // Harness assertion: a fleet that did not run proves nothing about the loop.
      assert.equal(result.ok, true, result.error || result.report);
      assert.ok(ticks >= 4,
        `${ticks} timer ticks in ${ms} ms of \`stwin fleet run\` — the event loop was blocked,`
        + " so no lease heartbeat could have fired while the streams worked");
    } finally {
      clearInterval(timer);
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
