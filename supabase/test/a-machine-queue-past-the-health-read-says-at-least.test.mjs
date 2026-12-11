/**
 * A MACHINE QUEUE LONGER THAN ONE READ IS NOT COUNTED AS THE READ.
 *
 * `connection_health` counted waiting machine missions from ONE read: every
 * `running` mission of ANY kind, unordered, `.limit(200)`, with no bit saying
 * the read was cut. Measured on the real handler (audit F246):
 *
 *   · 201 queued machine missions, Mac offline ->
 *       "Worker offline while 200 machine mission(s) wait", queue_waiting 200
 *   · 200 older running missions of another kind, then one queued machine
 *     mission -> queue_waiting 0 and no blocker at all
 *   · an online worker, 201 missions it can take, then one on a repo nobody
 *     watches -> unclaimable_waiting 0, "no worker can claim them" never raised
 *
 * The fix reads only machine_queue rows, oldest first, cap + 1, and a cut read
 * says so: `queue_truncated: true`, "at least N" in the blocker, and an
 * unclaimable count it could not see all of is unknown (null), never 0.
 *
 * Drives the REAL `workspace` handler under Deno with `Deno.serve`
 * intercepted, against `test/harness/supabase-plane/supabase-fake.js`.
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
const { resetSupabaseFake, seedWorkspace, seedRepository, seedMission, createClient } = fake;
globalThis.fetch = (...a) => { throw new Error("unexpected fetch " + a[0]); };
const realServe = Deno.serve;
let handler = null;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(BASE + "supabase/functions/workspace/index.ts");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
console.error = () => {};
const OWNER = "founder@example.com";
const T0 = Date.parse("2026-09-01T00:00:00.000Z");
const at = (i) => new Date(T0 + i * 60_000).toISOString();
const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + OWNER },
    body: JSON.stringify(body),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  return { status: res.status, body: j };
};
async function scenario({ waiting = 0, otherKindOlder = 0, unwatchedNewest = 0, online = false }) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: "x".repeat(64) });
  seedRepository(ws.id, "acme/billing");
  if (online) {
    await createClient().from("environments").insert({
      workspace_id: ws.id, label: "mac", tools: ["claude-code"],
      last_seen_at: new Date().toISOString(), machine_fingerprint: "mac.local:acme/billing",
    });
  }
  let i = 0;
  for (let k = 0; k < otherKindOlder; k++) seedMission(ws.id, { kind: "fleet_queue", created_at: at(i++) });
  for (let k = 0; k < waiting; k++) seedMission(ws.id, { created_at: at(i++) });
  for (let k = 0; k < unwatchedNewest; k++) seedMission(ws.id, { repo: "acme/unwatched", created_at: at(i++) });
  const h = await call({ action: "connection_health" });
  const w = h.body?.workspace || {};
  return {
    status: h.status,
    queue_waiting: w.queue_waiting ?? null,
    queue_truncated: w.queue_truncated ?? null,
    unclaimable_waiting: w.unclaimable_waiting ?? null,
    work_claimable: w.work_claimable ?? null,
    blocking: (w.blocking_failures || []).map((b) => ({ id: b.id, message: b.message })),
  };
}
const R = {};
R.control_200 = await scenario({ waiting: 200 });
R.over_250 = await scenario({ waiting: 250 });
R.other_kind_first = await scenario({ waiting: 1, otherKindOlder: 200 });
R.unwatched_past_cap = await scenario({ waiting: 201, unwatchedNewest: 1, online: true });
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "machine-queue-at-least-"));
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
  it("every scenario reported, over a 200", () => {
    for (const k of ["control_200", "over_250", "other_kind_first", "unwatched_past_cap"]) {
      assert.ok(R && R[k], `${k} did not run`);
      assert.equal(R[k].status, 200, k);
    }
  });
});

describe("control: a queue the read holds is counted exactly", () => {
  it("200 waiting, Mac offline: 200, with no 'at least'", () => {
    assert.equal(R.control_200.queue_waiting, 200);
    assert.notEqual(R.control_200.queue_truncated, true);
    const b = R.control_200.blocking.find((x) => x.id === "worker_offline_with_work");
    assert.ok(b, JSON.stringify(R.control_200.blocking));
    assert.match(b.message, /^Worker offline while 200 machine mission\(s\) wait/);
  });
});

describe("a queue longer than the read says 'at least'", () => {
  it("250 waiting: the read says it was cut", () => {
    assert.equal(R.over_250.queue_truncated, true);
  });
  it("the offline blocker never prints the loaded rows as the whole queue", () => {
    const b = R.over_250.blocking.find((x) => x.id === "worker_offline_with_work");
    assert.ok(b, JSON.stringify(R.over_250.blocking));
    assert.match(b.message, /^Worker offline while at least \d+ machine mission\(s\) wait/);
  });
});

describe("running missions of another kind do not use up the window", () => {
  it("one queued machine mission behind 200 older fleet rows is counted", () => {
    assert.equal(R.other_kind_first.queue_waiting, 1);
    assert.ok(R.other_kind_first.blocking.some((x) => x.id === "worker_offline_with_work"),
      JSON.stringify(R.other_kind_first.blocking));
  });
});

describe("an unclaimable count the read could not see all of is unknown, not zero", () => {
  it("unclaimable_waiting is never 0 when a mission past the cut may be unclaimable", () => {
    assert.equal(R.unwatched_past_cap.queue_truncated, true);
    assert.notEqual(R.unwatched_past_cap.unclaimable_waiting, 0);
  });
  it("work_claimable is not asserted true over an unseen tail", () => {
    assert.notEqual(R.unwatched_past_cap.work_claimable, true);
  });
});
