/**
 * The three ways a persistent worker lies about itself, pinned.
 *
 * The companion suite (a-worker-that-is-not-running-must-not-report-that-it-is)
 * covers install, uninstall and the launchd/kernel split. This one covers the
 * states that only exist because the worker now OUTLIVES its terminal — a
 * machine that slept, a worker that was stopped, and a machine that has no
 * launchd at all:
 *
 *   1. A LONG MISSION IS NOT A SLEEP. The obvious way to detect suspension —
 *      wall time between cycles — reports "suspended 20m" whenever a mission
 *      takes twenty minutes. That is a self-report of something that did not
 *      happen, on the machine whose entire promise is honest self-reporting.
 *      The detector must key off timer OVERRUN, which only a frozen kernel
 *      produces.
 *
 *   2. WAKING UP HOLDING SOMETHING. A worker frozen past the lease TTL is
 *      carrying a lease the cloud has already expired. Resuming it manufactures
 *      the lease-outlived-its-holder state the run-state derivation exists to
 *      catch.
 *
 *   3. STOPPING IS NOT DROPPING. SIGTERM (logout, shutdown, `bootout`, an
 *      install that replaces the worker) must hand the lease back, including
 *      when the loop was idle rather than mid-mission.
 *
 * The clock is injected, not slept through: a test that waits 15 real minutes
 * to observe a TTL is a test nobody runs.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeCloud, TTL_MS } from "./helpers/fake-cloud.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

describe("a suspended worker must not resume a lease it cannot prove", () => {
  let repo;
  let home;
  let prevHome;
  let cloud;

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-sleep-home-"));
    repo = mkdtempSync(join(tmpdir(), "morning-sleep-repo-"));
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    prevHome = process.env.HOME;
    process.env.HOME = home;
    cloud = await startFakeCloud();
    const { saveCloudConfig } = await import(`../lib/cloud.js?t=sleep-cfg`);
    saveCloudConfig({ workspace_id: "ws-sleep", api_base: cloud.apiBase, token: cloud.token });
  });

  after(async () => {
    await cloud.close();
    process.env.HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });

  /** Claim a mission for real, then backdate the local record by `ageMs`. */
  async function claimThenAge(missionId, ageMs) {
    const { cloudClaim } = await import(`../lib/cloud.js?t=sleep-claim-${missionId}`);
    const { persistClaimLocally } = await import(`../lib/watch.js?t=sleep-claim-${missionId}`);
    const { loadCloudState, saveCloudState } = await import(`../lib/run.js?t=sleep-claim-${missionId}`);
    const claimed = await cloudClaim({
      missionId, repo: "sleep-repo", machineId: "mac:sleep", tools: ["cli://script"],
    });
    assert.equal(claimed.ok, true, `claim must succeed: ${claimed.error}`);
    persistClaimLocally(repo, claimed, "held across a suspension");
    const s = loadCloudState(repo);
    saveCloudState(repo, { ...s, claimed_at: new Date(Date.now() - ageMs).toISOString() });
    return claimed;
  }

  /**
   * Drive `watchLoop` for a bounded number of cycles against an injected clock,
   * and capture what the worker SAID while doing it.
   *
   * `cloud: false` makes each cycle inert: `watchOnceLocked` returns at its
   * cloud gate, above every path that touches a claim. That is deliberate — it
   * leaves the wake-up decision as the only thing in the loop that can move a
   * lease, so an assertion about the lease is an assertion about that decision
   * and not about whatever the rest of the cycle happened to do.
   *
   * `jumpMs` is how far the wall clock moves while the poll timer is awaited —
   * the one thing a frozen machine does that a busy one does not. `missionMs`
   * moves the clock during the cycle instead: a worker that is merely slow.
   */
  async function driveLoop({ cycles = 2, jumpMs = 0, missionMs = 0 }) {
    const { watchLoop } = await import(`../lib/watch.js?t=drive-${cycles}-${jumpMs}-${missionMs}`);
    let clock = Date.now();
    const ac = new AbortController();
    const said = [];
    const prevErr = console.error;
    console.error = (...a) => said.push(a.join(" "));
    let seen = 0;
    try {
      await watchLoop({
        repo,
        cloud: false,
        intervalMs: 1_000,
        suspensionMs: 90_000,
        signal: ac.signal,
        now: () => clock,
        onResult: () => {
          clock += missionMs;
          seen += 1;
          if (seen >= cycles) ac.abort();
        },
        sleepFn: async () => {
          clock += 1_000 + jumpMs;
        },
      });
    } finally {
      console.error = prevErr;
    }
    return said;
  }

  it("CONTROL a mission that took half an hour is not reported as a suspension", async () => {
    // Rule 4: if the detector cannot tell these apart it is not a detector — it
    // would announce a sleep every time the worker did a long piece of real work.
    cloud.addMission({ id: "m-slow", goal: "a long, honest mission" });
    await claimThenAge("m-slow", 60_000);

    const said = await driveLoop({ cycles: 2, jumpMs: 0, missionMs: 30 * 60_000 });

    assert.equal(
      said.filter((l) => l.includes("suspended")).length, 0,
      `30 minutes of work must not read as sleep:\n${said.join("\n")}`,
    );
    assert.equal(
      said.filter((l) => l.includes("lease TTL")).length, 0,
      "and nothing reconciled a claim that was never stale",
    );
  });

  it("a worker frozen past the lease TTL gives the claim back when it wakes", async () => {
    cloud.addMission({ id: "m-frozen", goal: "held across a closed lid" });
    const claimed = await claimThenAge("m-frozen", 60_000); // fresh when the lid closed
    assert.equal(cloud.mission("m-frozen").lease_holder, claimed.claim_token);

    // The poll timer was asked for 1s and came back two hours later.
    const said = await driveLoop({ cycles: 2, jumpMs: 2 * 60 * 60_000 });

    assert.ok(
      said.some((l) => /suspended for 7200s/.test(l)),
      `the worker must say how long it was frozen:\n${said.join("\n")}`,
    );
    assert.ok(
      said.some((l) => /past the 15m lease TTL/.test(l) && /released m-frozen/.test(l)),
      `and must name why the lease went back:\n${said.join("\n")}`,
    );

    // THE OBSERVABLE, on the cloud's side: the mission is claimable again.
    assert.equal(cloud.mission("m-frozen").lease_holder, null, "the expired lease must go back to the queue");
    assert.ok(
      cloud.log.some((c) => c.action === "release" && c.mission_id === "m-frozen"),
      "released through cloudRelease — not a second release path",
    );
  });

  it("CONTROL a short doze keeps the claim — the cloud decides, not the worker", async () => {
    // If waking always released, a worker whose laptop dozed for two minutes
    // would throw away live work every time the lid moved.
    cloud.addMission({ id: "m-doze", goal: "a two-minute doze" });
    await claimThenAge("m-doze", 30_000);
    assert.ok(2 * 60_000 < TTL_MS, "the doze is genuinely inside the TTL this asserts against");

    const said = await driveLoop({ cycles: 2, jumpMs: 2 * 60_000 }); // past 90s, inside 15m

    assert.ok(
      said.some((l) => l.includes("suspended")),
      `the suspension is still detected and still announced:\n${said.join("\n")}`,
    );
    assert.ok(
      said.some((l) => /still holding m-doze/.test(l) && /younger than the lease TTL/.test(l)),
      `…but the live lease is kept, and the worker says so:\n${said.join("\n")}`,
    );
    assert.equal(
      said.filter((l) => /past the 15m lease TTL/.test(l)).length, 0,
      "the wake-up must not have released it",
    );
    // It IS released at the very end — but by `stopHolding`, because the loop is
    // being stopped, which is a different decision reached for a different
    // reason. Naming which one released the lease is the point of the test.
    assert.ok(
      said.some((l) => /released m-doze back to the queue on the way out/.test(l)),
      `the release that did happen is the stop, not the wake:\n${said.join("\n")}`,
    );
  });

  it("SIGTERM while idle-but-holding hands the lease back on the way out", async () => {
    /* The gap: `watchOnceLocked` releases on abort only when the abort lands
     * DURING a mission. A cycle that stopped at `license`, or `release`, or an
     * unanswered resume returns with the claim still on this machine — and the
     * loop's own abort checks walked out past it. */
    cloud.addMission({ id: "m-sigterm", goal: "held when the worker was stopped" });
    const claimed = await claimThenAge("m-sigterm", 60_000); // fresh: reconcile will KEEP it
    assert.equal(cloud.mission("m-sigterm").lease_holder, claimed.claim_token);

    const { watchLoop } = await import(`../lib/watch.js?t=sigterm`);
    const ac = new AbortController();
    ac.abort(); // launchd's SIGTERM, already delivered

    const prevErr = console.error;
    console.error = () => {};
    let out;
    try {
      out = await watchLoop({ repo, intervalMs: 1_000, signal: ac.signal });
    } finally {
      console.error = prevErr;
    }

    assert.equal(out.stopped, true);
    assert.equal(out.released, true, "stopping is not dropping");
    assert.equal(out.mission_id, "m-sigterm");
    assert.equal(cloud.mission("m-sigterm").lease_holder, null, "another machine can take it now");
  });

  it("CONTROL stopping with nothing held reports no release", async () => {
    // Rule 4: `released` must be able to be absent, or it is decoration.
    const { watchLoop, openClaim } = await import(`../lib/watch.js?t=sigterm-empty`);
    assert.equal(openClaim(repo), null, "precondition: this repo holds nothing");

    const ac = new AbortController();
    ac.abort();
    const out = await watchLoop({ repo, intervalMs: 1_000, signal: ac.signal });

    assert.equal(out.stopped, true);
    assert.equal(out.released, undefined, "no claim, no release claimed");
    assert.equal(out.mission_id, undefined);
  });
});

describe("doctor does not prescribe launchd to a machine that has none", () => {
  let repo;

  before(() => {
    repo = mkdtempSync(join(tmpdir(), "morning-platform-repo-"));
    mkdirSync(join(repo, ".stwin"), { recursive: true });
  });

  after(() => rmSync(repo, { recursive: true, force: true }));

  it("on a non-macOS machine the finding stays but the remedy is one that exists", async () => {
    const { workerChecks } = await import(`../lib/watch.js?t=platform-linux`);
    const checks = workerChecks(repo, { platform: "linux", launchctl: () => ({ ok: false, unavailable: true, status: 1, stdout: "", stderr: "" }) });
    const shift = checks.find((c) => c.name === "Worker on shift");

    // The exposure is real on every platform, so it is still a warning.
    assert.equal(shift.ok, false);
    assert.equal(shift.state, "warn");
    assert.match(shift.detail, /macOS\/launchd only/);
    assert.match(shift.detail, /this machine is linux/);
    // But `morning watch install` would REFUSE this operator, and telling them
    // to run it reads as "you forgot a step" when the step does not exist here.
    assert.doesNotMatch(shift.fix, /morning watch install/);
    assert.match(shift.fix, /systemd|supervisor/);

    // §38: the claim register survives the platform branch rather than vanishing.
    assert.ok(checks.find((c) => c.name === "Worker last claim"), "the claim finding is still reported");
  });

  it("when launchctl itself cannot be run, the answer is UNKNOWN — not 'no worker'", async () => {
    const { workerChecks } = await import(`../lib/watch.js?t=platform-nolaunchctl`);
    const checks = workerChecks(repo, {
      platform: "darwin",
      launchctl: () => ({ ok: false, unavailable: true, status: 1, stdout: "", stderr: "" }),
    });
    const shift = checks.find((c) => c.name === "Worker on shift");

    assert.equal(shift.ok, false);
    assert.match(shift.detail, /UNKNOWN/, "we did not learn there is no worker — we learned nothing");
    assert.match(shift.detail, /intention, not a worker/);
    assert.match(shift.fix, /launchctl print/);
  });

  it("CONTROL a working launchctl on darwin still produces the real verdict", async () => {
    // Rule 4: if UNKNOWN swallowed every case, the check would never say anything.
    const { workerChecks } = await import(`../lib/watch.js?t=platform-darwin`);
    const checks = workerChecks(repo, {
      platform: "darwin",
      launchctl: () => ({ ok: false, unavailable: false, status: 113, stdout: "", stderr: "Could not find service\n" }),
    });
    const shift = checks.find((c) => c.name === "Worker on shift");

    assert.equal(shift.ok, false);
    assert.doesNotMatch(shift.detail, /UNKNOWN/);
    assert.match(shift.detail, /only runs while a terminal window is open/);
    assert.match(shift.fix, /morning watch install/);
  });
});
