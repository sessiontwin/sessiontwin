/**
 * A QUEUED SCAN WITH THE MAC OFFLINE IS WORK WAITING — AT THE HANDLER.
 *
 * Audit F95 taught `buildSupabaseWorkspaceHealth`
 * (`_shared/connection-health-edge.ts`) to count every kind a linked machine
 * claims — `claim_mission_first` leases machine_queue, fleet_queue and
 * scan_queue alike — and `queue-honesty-edge.test.mjs` proves the builder
 * does. But the `connection_health` handler only ever HANDED it
 * `.eq("kind", "machine_queue")` rows, so the scan an owner queued by pressing
 * "Scan now" never reached the counter. With their Mac offline the door answered
 * no blocker at all — "Operational" over a scan that cannot start.
 *
 * The builder test is a unit test of a function the handler starved; this one
 * drives the REAL `workspace` handler under Deno with `Deno.serve`
 * intercepted, against `test/harness/supabase-plane/supabase-fake.js`, and
 * reads the blockers it answered. `denoAvailable: false` means nothing ran:
 * NOT_MEASURED, never a quiet pass.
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
const { resetSupabaseFake, seedWorkspace, seedRepository, seedMission, seedTenantRow } = fake;
const handler = await kit.loadWorkspaceHandler("health-every-kind");
const call = kit.workspaceCaller(handler);
const OWNER = "founder@example.com";

async function scenario(kind) {
  resetSupabaseFake();
  const ws = seedWorkspace({
    owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: "x".repeat(64),
  });
  seedRepository(ws.id, "acme/billing");
  /* Their Mac, last heard from an hour ago: offline. */
  seedTenantRow("environments", ws.id, {
    label: "mac", tools: ["claude-code"], archived_at: null,
    last_seen_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    machine_fingerprint: "mac.local:acme/billing",
  });
  if (kind) {
    seedMission(ws.id, { kind, status: "running", repo: "acme/billing", lease_holder: null, leased_at: null });
  }
  const h = await call({ action: "connection_health" }, OWNER);
  const w = h.body?.workspace || {};
  return {
    status: h.status,
    worker_online: w.worker_online ?? null,
    queue_waiting: w.queue_waiting ?? null,
    blocking: (w.blocking_failures || []).map((b) => ({ id: b.id, message: b.message })),
  };
}

const R = {
  scan: await scenario("scan_queue"),
  machine: await scenario("machine_queue"),
  empty: await scenario(null),
};
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "health-every-kind-"));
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
  for (const k of ["scan", "machine", "empty"]) {
    it(`${k}: connection_health answered 200 with the Mac offline`, () => {
      assert.equal(R?.[k]?.status, 200, JSON.stringify(R?.[k]));
      assert.equal(R[k].worker_online, false, "the fixture's Mac is meant to be offline");
    });
  }
});

describe("a queued scan with the Mac offline blocks the door", () => {
  it("worker_offline_with_work is raised over one waiting scan_queue mission", () => {
    assert.ok(
      R.scan.blocking.some((b) => b.id === "worker_offline_with_work"),
      "the handler never handed the scan to the counter — the door reads Operational over "
      + "work that cannot start: " + JSON.stringify(R.scan),
    );
    assert.equal(R.scan.queue_waiting, 1);
  });
});

describe("CONTROLS", () => {
  it("a queued machine_queue mission blocks the same way (the fixture is offline)", () => {
    assert.ok(R.machine.blocking.some((b) => b.id === "worker_offline_with_work"), JSON.stringify(R.machine));
  });
  it("an empty queue raises no offline-with-work blocker", () => {
    assert.ok(!R.empty.blocking.some((b) => b.id === "worker_offline_with_work"), JSON.stringify(R.empty));
    assert.equal(R.empty.queue_waiting, 0);
  });
});
