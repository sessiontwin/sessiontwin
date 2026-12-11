/**
 * A STALE DEDUPE KEY IS TAKEN OVER, AND THE NEW MISSION KEEPS ITS RUN.
 *
 * `advance` reserves a run (`reserve_mission_run`) before it enqueues an
 * objective's mission. When the mission's idempotency key is already held by
 * an older row, the branch reads that row:
 *
 *   · unreadable           → skip, the key is left intact
 *   · status `running`     → skip, the live mission keeps its key
 *   · anything else        → the old row's key is cleared and the NEW mission
 *                            is inserted under it
 *
 * The defect (audit, swarm batch 2): the reservation was handed back on ENTRY
 * to that branch, before the three-way split. The two skips needed it handed
 * back; the third did not — it falls through and inserts a mission, so the
 * run was released and the mission ran uncounted. A free company's cap was
 * bypassed once per stale key, and every later failure on that path
 * (insert refused, objective closed mid-tick) released the same run a second
 * time.
 *
 * Measured on the REAL handler under Deno with `Deno.serve` intercepted,
 * against `test/harness/supabase-plane/supabase-fake.js` — the same fixture as
 * scenario 2 of `a-failed-read-may-not-drive-a-destructive-write.test.mjs`
 * (which is not edited), with the key-holding row COMPLETED instead of
 * running. Every assertion is on rows the handler wrote.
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
const kit = await import(BASE + "test/harness/supabase-plane/workspace-probe-kit.mjs");
const { resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, seedMission, dump } = fake;
const handler = await kit.loadWorkspaceHandler("stale-dedupe-key");
const call = kit.workspaceCaller(handler);
const OWNER = "founder@example.com";
const MIN = 60 * 1000;

async function scenario(holderStatus) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", runs_used: 0 });
  seedRepository(ws.id, "acme/billing");
  const agent = seedAgent(ws.id, {
    display_name: "Ada", status: "active", repo: "acme/billing", executor_uri: "cli://claude-code",
  });
  seedObjective(ws.id, {
    id: "obj-1", status: "executing", statement: "Ship the billing fix", owner_agent_id: agent.id,
  });
  /* One machine_queue attempt that failed: the tick computes attempt 2,
   * key obj-retry:obj-1:2. */
  seedMission(ws.id, {
    id: "m-failed", objective_id: "obj-1", kind: "machine_queue", status: "failed",
    goal: "Advance objective: Ship the billing fix", summary: "the run did not finish",
    leased_at: null, created_at: new Date(Date.now() - 240 * MIN).toISOString(),
  });
  /* The row already holding that key — fleet_queue, so the objective's own
   * machine_queue read does not see it and the tick reaches the dedupe branch. */
  seedMission(ws.id, {
    id: "m-holder", objective_id: "obj-1", kind: "fleet_queue", status: holderStatus,
    goal: "Ship the billing fix", dedupe_key: "obj-retry:obj-1:2",
    leased_at: null, created_at: new Date(Date.now() - 60 * MIN).toISOString(),
  });
  const res = await call({ action: "advance", workspace_id: ws.id }, OWNER);
  const missions = dump("missions");
  const holder = missions.find((m) => m.id === "m-holder") || {};
  const fresh = missions.filter((m) => m.id !== "m-holder" && m.id !== "m-failed");
  return {
    status: res.status,
    enqueued: (res.body.advanced || res.body.enqueued || []).length,
    skipped: (res.body.skipped || []).map((s) => s.why),
    blocked: (res.body.blocked || []).map((b) => b.why),
    holderKey: holder.dedupe_key === undefined ? null : holder.dedupe_key,
    newMissions: fresh.map((m) => ({ status: m.status, dedupe_key: m.dedupe_key, kind: m.kind })),
    runsUsed: Number((dump("workspaces")[0] || {}).runs_used || 0),
  };
}

const R = { completed: await scenario("completed"), running: await scenario("running") };
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "stale-dedupe-key-"));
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

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
  });
  it("both scenarios answered 200", () => {
    assert.equal(R?.completed?.status, 200, JSON.stringify(R?.completed));
    assert.equal(R?.running?.status, 200, JSON.stringify(R?.running));
  });
});

describe("a key held by a finished mission is taken over, and the run stays spent", () => {
  it("the new mission was enqueued under the key (the fixture reached the branch)", () => {
    assert.equal(
      R.completed.newMissions.length, 1,
      "no new mission — the fixture never reached the take-over path: " + JSON.stringify(R.completed),
    );
    assert.equal(R.completed.newMissions[0].dedupe_key, "obj-retry:obj-1:2");
    assert.equal(R.completed.newMissions[0].status, "running");
    assert.equal(R.completed.holderKey, null, "the finished row still holds the key");
  });

  it("runs_used counts the mission that is now queued", () => {
    assert.equal(
      R.completed.runsUsed, 1,
      "a mission was enqueued and its reserved run was handed back — the run cap does not "
      + "count it: " + JSON.stringify(R.completed),
    );
  });
});

describe("CONTROL — a key held by a RUNNING mission still hands its reservation back", () => {
  it("skips, enqueues nothing, and spends nothing", () => {
    assert.match(R.running.skipped.join(" | "), /already running/i, JSON.stringify(R.running));
    assert.equal(R.running.newMissions.length, 0);
    assert.equal(R.running.holderKey, "obj-retry:obj-1:2");
    assert.equal(R.running.runsUsed, 0, "a skipped objective kept a reserved run");
  });
});
