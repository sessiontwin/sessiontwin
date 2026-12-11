/**
 * A dropped socket after a claimed fleet has run is PENDING, not a crash.
 *
 * `cloudPost` rethrows every transport error that is not a timeout
 * (ECONNRESET, "fetch failed"). `runMission` wraps its post-run sync and
 * records `pending_error`; `runClaimedFleet` called `pushSteps` and `close`
 * bare. One dropped socket after every stream had run threw out of it, no
 * pending state was saved, and `watchOnceLocked`'s catch released the lease as
 * "run crashed" — the finished fleet went back to the queue to run again, and
 * its evidence was never posted.
 *
 * The observable is the throw and the saved state, for both post-run calls.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { runClaimedFleet, fleetStreamsPath } from "../lib/fleet-claim.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, cleanupTempDirs } from "./helpers/overnight.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

let cloud;
const prevHome = process.env.HOME;
before(async () => { cloud = await startFakeCloud(); });
after(async () => { process.env.HOME = prevHome; await cloud.close(); cleanupTempDirs(); });

const dropped = async () => { throw new TypeError("fetch failed"); };

async function runWith(label, { pushSteps, close }) {
  const machine = newFixtureMachine(`fleet-drop-${label}`);
  process.env.HOME = machine.home;
  saveCloudConfig({ workspace_id: "ws-fleet", api_base: cloud.apiBase, token: cloud.token });
  const token = `morning:fleet:${label}`;
  const m = cloud.addMission({ id: `m-fleet-${label}`, goal: "split", executor: "cli://claude-code", doneWhen: "node-test" });
  m.lease_holder = token;
  m.leased_at = new Date().toISOString();
  let ran = 0;
  const saved = [];
  let out = null;
  let thrown = null;
  try {
    out = await runClaimedFleet({
      repo: machine.repo,
      claimed: {
        mission_id: m.id, claim_token: token, goal: m.goal, done_when: "node-test",
        executor: "cli://claude-code", fleet: true,
        streams: [
          { id: "alpha", goal: "a", path_prefix: "src/alpha", done_when: "node-test" },
          { id: "beta", goal: "b", path_prefix: "src/beta", done_when: "node-test" },
        ],
      },
      executorUri: "cli://claude-code",
      failover: "claude-code",
      canRead: () => ({ verdict: "ok", user: null, reason: null }),
      writeStreams: (repo, id) => fleetStreamsPath(repo, id),
      archiveLedger: () => ({ archived: false }),
      runFleetFn: async () => { ran += 1; return { ok: true, phase: "COMPLETE", exit: 0, report: "  2/2 streams verified · 0 quarantined · 0 failed\n" }; },
      readEvents: () => (ran ? [{ type: "MissionCreated", data: { goal: "split" } }, { type: "MissionPhaseChanged", data: { phase: "COMPLETED" } }] : []),
      snapshotFn: () => ({ passed: true, status: "completed", summary: "ok" }),
      saveState: (_repo, s) => saved.push(s),
      pushSteps,
      close,
    });
  } catch (e) { thrown = e; }
  assert.equal(ran, 1, "harness — the streams must really have run");
  return { out, thrown, saved };
}

describe("a dropped socket after a claimed fleet ran", () => {
  it("on the step push: recorded as pending, never thrown past the finished fleet", { timeout: 60_000 }, async () => {
    const { out, thrown, saved } = await runWith("steps", { pushSteps: dropped, close: async () => ({ ok: true, status: "completed" }) });
    assert.equal(thrown, null,
      `runClaimedFleet threw "${thrown?.message}" after the fleet ran — watch.js releases the lease ("run crashed"),`
      + ` and ${saved.length} pending states were saved`);
    assert.equal(out.phase, "cloud");
    assert.equal(out.ok, false);
    const last = saved.at(-1);
    assert.equal(last?.closed, false);
    assert.equal(last?.pending_phase, "steps");
    assert.match(String(last?.pending_error), /fetch failed/);
  });

  it("on the close: recorded as pending, never thrown past the finished fleet", { timeout: 60_000 }, async () => {
    const { out, thrown, saved } = await runWith("close", { pushSteps: async () => ({ ok: true }), close: dropped });
    assert.equal(thrown, null,
      `runClaimedFleet threw "${thrown?.message}" after the fleet ran — watch.js releases the lease ("run crashed"),`
      + ` and ${saved.length} pending states were saved`);
    assert.equal(out.cloud?.ok, false, "the caller must see the close did not land");
    const last = saved.at(-1);
    assert.equal(last?.closed, false);
    assert.equal(last?.pending_phase, "close");
    assert.match(String(last?.pending_error), /fetch failed/);
  });
});
