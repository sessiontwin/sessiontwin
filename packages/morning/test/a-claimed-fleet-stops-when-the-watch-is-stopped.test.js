/**
 * A CLAIMED FLEET STOPS WHEN THE WATCH IS STOPPED (2026-11-13).
 *
 * `bin/morning.js` handles SIGTERM/SIGINT by aborting the watch's controller,
 * and `watchOnceLocked` hands that `signal` to `runMission`, which forwards it
 * to `stwin run`. The fleet arm got no `signal` at all, and `runClaimedFleet`
 * had no parameter for one: the only signal `stwin fleet run` ever saw was the
 * lease-loss controller. So `launchctl bootout`, `systemctl stop`, `morning
 * watch uninstall` or a logout stopped nothing — the fleet ran on, launchd /
 * systemd SIGKILLed the worker 60 s later (ExitTimeOut / TimeoutStopSec), the
 * `out.aborted` release in watch.js was never reached, and the claim sat
 * Working until its TTL with streams killed mid-write.
 *
 * The observable is what the stream launcher receives, what comes back, and
 * whether anything was pushed or closed for a fleet that was cut off. The
 * wiring half reads the one call site, as the other fleet suites do.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runClaimedFleet } from "../lib/fleet-claim.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WATCH_SRC = readFileSync(join(ROOT, "lib", "watch.js"), "utf8");

function deps({ launches, pushes, closes }) {
  return {
    repo: "/repo",
    claimed: {
      mission_id: "m-fleet-stop",
      claim_token: null, // no heartbeat: the only abort source is the operator's
      goal: "split the migration",
      done_when: "node-test",
      executor: "cli://claude-code",
      fleet: true,
      streams: [
        { id: "alpha", goal: "a", path_prefix: "src/alpha", done_when: "node-test" },
        { id: "beta", goal: "b", path_prefix: "src/beta", done_when: "node-test" },
      ],
    },
    executorUri: "cli://claude-code",
    canRead: () => ({ verdict: "ok", user: null, reason: null }),
    archiveLedger: () => ({ archived: false }),
    writeStreams: () => "/repo/.stwin/fleet-claim/m-fleet-stop.streams.json",
    /* Stands in for `stwin fleet run`: honours whatever signal it is handed,
     * otherwise runs for 5 s and reports a clean fleet. */
    runFleetFn: ({ signal }) => new Promise((resolve) => {
      launches.push(signal);
      const t = setTimeout(
        () => resolve({ ok: true, phase: "COMPLETE", exit: 0, report: "  2/2 streams verified · 0 quarantined · 0 failed\n" }),
        5_000,
      );
      signal?.addEventListener("abort", () => {
        clearTimeout(t);
        resolve({ ok: false, phase: "FAILED", exit: 130, report: "" });
      }, { once: true });
    }),
    readEvents: () => [],
    snapshotFn: () => null,
    pushSteps: async (...a) => { pushes.push(a); return { ok: true }; },
    close: async (...a) => { closes.push(a); return { ok: true, status: "completed" }; },
    saveState: () => {},
  };
}

describe("a claimed fleet stops when the watch is stopped", () => {
  it("the operator's abort reaches the streams, and the fleet returns `aborted` without closing", { timeout: 10_000 }, async () => {
    const launches = [];
    const pushes = [];
    const closes = [];
    const stop = new AbortController();
    const t0 = Date.now();
    setTimeout(() => stop.abort(), 100);
    const out = await runClaimedFleet({ ...deps({ launches, pushes, closes }), signal: stop.signal });
    const took = Date.now() - t0;

    assert.equal(launches.length, 1, "harness — the fleet must really have launched");
    assert.equal(launches[0]?.aborted, true, "`stwin fleet run` never saw the watch's stop");
    assert.ok(took < 3_000, `runClaimedFleet ran on for ${took}ms after the stop — the supervisor SIGKILLs at 60 s`);
    assert.equal(out.aborted, true, "watch.js releases the claim only on `aborted`");
    assert.equal(out.phase, "abort");
    assert.equal(out.ok, false);
    assert.equal(out.mission_id, "m-fleet-stop");
    assert.equal(closes.length, 0, "a fleet cut off mid-flight was closed with a verdict");
    assert.equal(pushes.length, 0);
  });

  it("a watch already stopped launches nothing", async () => {
    const launches = [];
    const stop = new AbortController();
    stop.abort();
    const out = await runClaimedFleet({ ...deps({ launches, pushes: [], closes: [] }), signal: stop.signal });
    assert.equal(launches.length, 0, "a fleet was launched after the watch was told to stop");
    assert.equal(out.aborted, true);
  });

  it("control: with no stop, the same fleet runs to its close", { timeout: 10_000 }, async () => {
    const launches = [];
    const closes = [];
    const d = deps({ launches, pushes: [], closes });
    d.runFleetFn = async ({ signal }) => {
      launches.push(signal);
      return { ok: true, phase: "COMPLETE", exit: 0, report: "  2/2 streams verified · 0 quarantined · 0 failed\n" };
    };
    const out = await runClaimedFleet({ ...d, signal: new AbortController().signal });
    assert.equal(out.aborted, undefined);
    assert.equal(out.phase, "COMPLETE");
    assert.equal(closes.length, 1);
  });

  it("WIRED: watchOnceLocked hands its stop signal to the fleet arm, as it does to runMission", () => {
    const fleetArm = WATCH_SRC.indexOf("await runClaimedFleet({");
    const singleArm = WATCH_SRC.indexOf("await runMission({");
    assert.ok(fleetArm > 0 && singleArm > fleetArm, "the dispatch in watchOnceLocked moved — revisit this test");
    const call = WATCH_SRC.slice(fleetArm, WATCH_SRC.indexOf("})", fleetArm));
    assert.match(call, /^\s*signal,?\s*$/m, "runClaimedFleet is called without the watch's `signal`");
  });
});
