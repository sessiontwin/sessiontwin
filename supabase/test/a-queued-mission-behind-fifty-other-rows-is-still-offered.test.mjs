/**
 * A QUEUED MISSION BEHIND FIFTY OTHER ROWS IS STILL OFFERED TO ITS WORKER.
 *
 * `report pending` read every `running` CLI row of ANY kind, newest first,
 * `.limit(50)`, with no bit saying the read was cut. Local `stwin` runs (kind
 * null, `running` until closed or reaped), other repositories' queued work and
 * missions leased elsewhere all filled that window. Once 50 newer rows existed,
 * an older machine_queue mission for this worker's own repo was never read, and
 * the reply was `count: 0, repo_mismatched_count: 0, unclaimable_here_count: 0`
 * — the empty-queue reply, byte for byte. Measured on the real handler (hunt
 * `pending-window-hides-older-queued-mission`, 2026-10-01):
 *
 *   · 1 queued, 0 fillers               -> count 1
 *   · + 50 newer local runs (kind null) -> count 0, every other count 0
 *   · + 50 newer other-repo queued rows -> count 0, repo_mismatched_count 50
 *                                          (morning: "nothing to claim here")
 *   · + 49 newer local runs             -> count 1
 *
 * morning watch answers that reply `{ ok: true, empty: true }`: the worker sits
 * idle, doctor stays green, and the mission waits for the 60-minute stall card.
 * `connection_health` had already been fixed for the same window
 * (a-machine-queue-past-the-health-read-says-at-least.test.mjs); `pending`
 * never was, and the queue pick in `claim` (oldest first) had the same window.
 *
 * Drives the REAL `report` handler under Deno with `Deno.serve` intercepted,
 * against `test/harness/supabase-plane/supabase-fake.js`.
 * `denoAvailable: false` means nothing ran: NOT_MEASURED, never a quiet pass.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const BASE = pathToFileURL(REPO_ROOT + "/").href;
const CONFIG = join(REPO_ROOT, "test", "harness", "supabase-plane", "deno.json");

const PROBE = `
const BASE = ${JSON.stringify(BASE)};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const { resetSupabaseFake, seedWorkspace, seedMission, dump } = fake;
const { hashCliToken } = await import(BASE + "supabase/functions/_shared/cli-token.ts");
globalThis.fetch = (...a) => { throw new Error("unexpected fetch " + a[0]); };
const realServe = Deno.serve;
let handler = null;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(BASE + "supabase/functions/report/index.ts");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
console.error = () => {};
const CLI = "stwin_probe_pending_window";
const NOW = Date.now();
const minutesAgo = (m) => new Date(NOW - m * 60_000).toISOString();
const call = async (body) => {
  const res = await handler(new Request("http://fn/report", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + CLI },
    body: JSON.stringify(body),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  return { status: res.status, body: j };
};
const TARGET = "aaaaaaaa-0000-4000-8000-000000000001";
const WORKER = { machine_id: "mac-1", repo: "acme/billing", tools: ["cli://claude-code"] };

/* One queued machine_queue mission for acme/billing, plus N filler rows.
 * fillerAge(k) says how old the k-th filler is: newer than the target for
 * pending (newest first), older than it for the claim queue pick (oldest
 * first) — each door's window is crowded from the end it reads. */
async function seed({ targetAge, fillers = 0, filler, fillerAge }) {
  resetSupabaseFake();
  const ws = seedWorkspace({ name: "Window Co", owner_email: "founder@example.com",
    member_emails: ["founder@example.com"], plan: "founder" });
  ws.cli_token_hash = await hashCliToken(CLI);
  seedMission(ws.id, { id: TARGET, created_at: minutesAgo(targetAge) });
  for (let k = 0; k < fillers; k++) seedMission(ws.id, { ...filler(k), created_at: minutesAgo(fillerAge(k)) });
  return ws;
}
const LOCAL_RUN = () => ({ kind: null, executor: null, summary: "local stwin run" });
const OTHER_REPO = () => ({ repo: "acme/other" });
const LEASED_HERE = (k) => ({ lease_holder: "holder-" + k, leased_at: new Date(NOW).toISOString(), claim_count: 1 });

async function pending(spec) {
  await seed(spec);
  const r = await call({ action: "pending", ...WORKER, fleet: true, scan: true });
  const b = r.body || {};
  return {
    status: r.status,
    count: b.count ?? null,
    listed: (b.missions || []).some((m) => m.mission_id === TARGET),
    repo_mismatched_count: b.repo_mismatched_count ?? null,
    unclaimable_here_count: b.unclaimable_here_count ?? null,
    queue_truncated: b.queue_truncated ?? null,
  };
}
async function claimNext(spec) {
  await seed(spec);
  const r = await call({ action: "claim", ...WORKER, fleet: true, scan: true });
  const b = r.body || {};
  const target = dump("missions").find((m) => m.id === TARGET) || {};
  return {
    status: r.status,
    ok: b.ok ?? null,
    empty: b.empty ?? null,
    mission_id: b.mission_id ?? null,
    queue_truncated: b.queue_truncated ?? null,
    target_leased: Boolean(target.lease_holder),
  };
}
const newer = (k) => 119 - k * 0.5;   // all newer than a target 120 minutes old
const older = (k) => 200 + k;         // all older than a target 120 minutes old

const R = {};
R.pending_control = await pending({ targetAge: 120 });
R.pending_50_local_runs = await pending({ targetAge: 120, fillers: 50, filler: LOCAL_RUN, fillerAge: newer });
R.pending_50_other_repo = await pending({ targetAge: 120, fillers: 50, filler: OTHER_REPO, fillerAge: newer });
R.pending_60_leased_here = await pending({ targetAge: 120, fillers: 60, filler: LEASED_HERE, fillerAge: newer });
R.claim_control = await claimNext({ targetAge: 120 });
R.claim_50_local_runs = await claimNext({ targetAge: 120, fillers: 50, filler: LOCAL_RUN, fillerAge: older });
R.claim_50_other_repo = await claimNext({ targetAge: 120, fillers: 50, filler: OTHER_REPO, fillerAge: older });
R.claim_60_leased_here = await claimNext({ targetAge: 120, fillers: 60, filler: LEASED_HERE, fillerAge: older });
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "pending-window-"));
writeFileSync(join(dir, "probe.mjs"), PROBE);
let denoAvailable = true;
let R = null;
try {
  const out = execFileSync(
    "deno",
    ["run", "-A", "--quiet", "--no-lock", "--config", CONFIG, join(dir, "probe.mjs")],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 170_000, stdio: ["ignore", "pipe", "pipe"] },
  );
  R = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message)) && !err?.stderr) denoAvailable = false;
  else throw new Error(`${err?.message}\n--- probe stderr ---\n${err?.stderr || ""}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const show = (k) => `${k}: ${JSON.stringify(R?.[k])}`;

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
  });
  it("every scenario reported, over a 200", () => {
    for (const k of [
      "pending_control", "pending_50_local_runs", "pending_50_other_repo", "pending_60_leased_here",
      "claim_control", "claim_50_local_runs", "claim_50_other_repo", "claim_60_leased_here",
    ]) {
      assert.ok(R && R[k], `${k} did not run`);
      assert.equal(R[k].status, 200, show(k));
    }
  });
});

describe("control: with nothing else running, the mission is offered and claimed", () => {
  it("pending lists it, and says nothing was cut", () => {
    assert.equal(R.pending_control.count, 1, show("pending_control"));
    assert.equal(R.pending_control.listed, true, show("pending_control"));
    assert.notEqual(R.pending_control.queue_truncated, true, show("pending_control"));
  });
  it("the claim queue pick leases it", () => {
    assert.equal(R.claim_control.mission_id, "aaaaaaaa-0000-4000-8000-000000000001", show("claim_control"));
    assert.equal(R.claim_control.target_leased, true, show("claim_control"));
  });
});

describe("pending: rows this worker could never claim do not use up its window", () => {
  it("50 newer local runs (kind null) do not hide the queued mission", () => {
    assert.equal(R.pending_50_local_runs.listed, true, show("pending_50_local_runs"));
    assert.equal(R.pending_50_local_runs.count, 1, show("pending_50_local_runs"));
  });
  it("50 newer missions for another repository do not hide it either", () => {
    assert.equal(R.pending_50_other_repo.listed, true, show("pending_50_other_repo"));
    assert.equal(R.pending_50_other_repo.count, 1, show("pending_50_other_repo"));
  });
  it("the other repository's work is still named, not dropped", () => {
    assert.ok(R.pending_50_other_repo.repo_mismatched_count > 0, show("pending_50_other_repo"));
  });
});

describe("pending: a window this repo's own rows overflow says so, never 'empty'", () => {
  it("60 newer missions leased elsewhere on this repo: the reply carries queue_truncated", () => {
    const r = R.pending_60_leased_here;
    assert.equal(r.queue_truncated, true,
      `a read that cut the queue answered as if it held all of it — ${show("pending_60_leased_here")}`);
  });
});

describe("claim queue pick: older rows of another kind or repo do not hide the mission", () => {
  it("50 older local runs do not stop the queued mission being claimed", () => {
    // A successful claim carries no `empty` field at all; an idle one says true.
    assert.notEqual(R.claim_50_local_runs.empty, true, show("claim_50_local_runs"));
    assert.equal(R.claim_50_local_runs.mission_id, "aaaaaaaa-0000-4000-8000-000000000001", show("claim_50_local_runs"));
    assert.equal(R.claim_50_local_runs.target_leased, true, show("claim_50_local_runs"));
  });
  it("50 older missions for another repository do not stop it either", () => {
    assert.equal(R.claim_50_other_repo.mission_id, "aaaaaaaa-0000-4000-8000-000000000001", show("claim_50_other_repo"));
    assert.equal(R.claim_50_other_repo.target_leased, true, show("claim_50_other_repo"));
  });
  it("60 older missions leased elsewhere on this repo: not answered 'empty', and says it was cut", () => {
    const r = R.claim_60_leased_here;
    assert.notEqual(r.empty, true, `a cut window answered as an empty queue — ${show("claim_60_leased_here")}`);
    assert.equal(r.queue_truncated, true, show("claim_60_leased_here"));
  });
});
