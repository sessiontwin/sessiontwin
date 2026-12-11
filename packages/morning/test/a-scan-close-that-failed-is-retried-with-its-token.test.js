/**
 * A scan whose close failed is retried with its own token and its own close —
 * or given up — never re-closed tokenless every watch cycle (audit F72).
 *
 * `persistClose` replaced the whole claim state, so a close that failed on the
 * wire dropped `claim_token`. `flushPendingCloud` (top of every 15 s watch
 * cycle) then ran `syncToCloud` for it with no token: it pushed this repo's
 * local ledger — evidence of some other mission — posted a close graded by
 * `stwin report`, earned a 403 (`lost`), and nothing marked it abandoned, so it
 * repeated forever. And a close answered `{ok:false}` without a throw was
 * recorded with `closed_at`/`status` and no `pending_error`.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { flushPendingCloud, loadCloudState } from "../lib/run.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { runClaimedScan } from "../lib/scan-claim.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, cleanupTempDirs } from "./helpers/overnight.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

let cloud;
const prevHome = process.env.HOME;
before(async () => { cloud = await startFakeCloud(); });
after(async () => { process.env.HOME = prevHome; await cloud.close(); cleanupTempDirs(); });

async function scanWhoseCloseFailed(label, close) {
  const machine = newFixtureMachine(`scan-close-${label}`);
  process.env.HOME = machine.home;
  saveCloudConfig({ workspace_id: "ws-scan", api_base: cloud.apiBase, token: cloud.token });
  const token = `morning:scan:${label}`;
  const m = cloud.addMission({ id: `m-scan-${label}`, goal: "repo scan", executor: "cli://scan" });
  m.lease_holder = token;
  m.leased_at = new Date().toISOString();
  const out = await runClaimedScan({
    repo: machine.repo,
    claimed: { mission_id: m.id, claim_token: token, goal: "repo scan" },
    readGraph: async () => null,
    pushSteps: async () => ({ ok: true }),
    uploadMap: async () => ({ ok: true }),
    close,
  });
  return { machine, m, token, out };
}

describe("a scan whose close failed", () => {
  it("keeps its claim token, and the retry re-sends the scan's own close with it", { timeout: 60_000 }, async () => {
    const { machine, m, token, out } = await scanWhoseCloseFailed("throw", async () => { throw new Error("fetch failed"); });
    assert.equal(out.ok, false);
    const st = loadCloudState(machine.repo);
    assert.equal(st.closed, false);
    assert.equal(st.pending_phase, "close");
    assert.equal(st.claim_token, token, "the failed scan close dropped the claim token it needs to retry");

    const stepsBefore = cloud.calls("steps").length;
    const bodies = [];
    cloud.onAction("close", (body) => { if (body.mission_id === m.id) bodies.push(body); return null; });
    const r1 = await flushPendingCloud(machine.repo);
    const r2 = await flushPendingCloud(machine.repo);
    cloud.clearChaos();
    const closes = cloud.calls("close").filter((c) => c.mission_id === m.id);
    assert.ok(closes.every((c) => c.claim_token === token),
      `tokenless closes sent: ${closes.filter((c) => !c.claim_token).length}`);
    assert.equal(closes.length, 1, "exactly one retried close, then nothing pending");
    assert.match(String(bodies[0]?.summary), /Company map v1 uploaded/, "the retry must be the scan's own close, not a stwin report");
    assert.equal(cloud.calls("steps").length, stepsBefore, "a scan retry must not push this repo's ledger as its evidence");
    assert.equal(r1.ok, true, r1.error);
    assert.equal(r2.reason, "nothing pending");
    assert.equal(m.status, "completed");
    assert.equal(loadCloudState(machine.repo).closed, true);
  });

  it("a close answered {ok:false} without a throw is pending, not closed", { timeout: 60_000 }, async () => {
    const { machine } = await scanWhoseCloseFailed("refused", async () => ({ ok: false, status: 503 }));
    const st = loadCloudState(machine.repo);
    assert.equal(st.closed, false);
    assert.equal(st.closed_at, undefined, "a close that did not land was recorded with closed_at");
    assert.match(String(st.pending_error), /scan close failed/);
    assert.equal(st.pending_phase, "close");
  });

  it("a retry the plane refuses for good is abandoned, not re-sent every cycle", { timeout: 60_000 }, async () => {
    const { machine, m } = await scanWhoseCloseFailed("lost", async () => { throw new Error("fetch failed"); });
    m.lease_holder = "morning:someone-else"; // the lease went to another machine
    const r1 = await flushPendingCloud(machine.repo);
    const r2 = await flushPendingCloud(machine.repo);
    const r3 = await flushPendingCloud(machine.repo);
    const closes = cloud.calls("close").filter((c) => c.mission_id === m.id);
    assert.equal(r1.ok, false);
    assert.equal(r1.lost, true);
    assert.equal(closes.length, 1, `${closes.length} closes for one refused scan — it loops every watch cycle`);
    assert.equal(r2.skipped, true);
    assert.equal(r3.skipped, true);
    assert.equal(loadCloudState(machine.repo).abandoned, true);
  });
});
