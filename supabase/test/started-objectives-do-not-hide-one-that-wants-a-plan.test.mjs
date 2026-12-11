/**
 * OBJECTIVES THAT ALREADY STARTED DO NOT HIDE ONE THAT WANTS A PLAN.
 *
 * `objectives_to_plan` read the 10 OLDEST unplanned open objectives and only
 * THEN dropped every one that already has a mission. `advance` cold-starts
 * every unplanned objective, so ten older started ones filled the window and
 * a newer objective with no mission was never offered: the Mac logged "no
 * objective needs a plan" for as long as those ten stayed open. Measured on
 * the real handler (audit F201): 9 older -> the new one offered; 10 older ->
 * `objectives: []`.
 *
 * The fix pages through the unplanned objectives, oldest first, until three
 * eligible ones are found or the rows run out, and a scan that stopped at its
 * page budget before running out says so (`truncated: true`) instead of
 * answering an empty list as the whole company.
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
const { resetSupabaseFake, seedWorkspace, seedObjective, seedMission } = fake;
const { hashCliToken } = await import(BASE + "supabase/functions/_shared/cli-token.ts");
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
const CLI = "stwin_objectives_to_plan_0001";
const ago = (ms) => new Date(Date.now() - ms).toISOString();
async function scenario(nOld) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: await hashCliToken(CLI) });
  for (let i = 0; i < nOld; i++) {
    const o = seedObjective(ws.id, { statement: "Older " + i, status: "executing", created_at: ago((1000 - i) * 3600_000) });
    seedMission(ws.id, { objective_id: o.id, status: "failed" });
  }
  const fresh = seedObjective(ws.id, { statement: "Ship the invoice export", status: "open", created_at: ago(60_000) });
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + CLI },
    body: JSON.stringify({ action: "objectives_to_plan", workspace_id: ws.id }),
  }));
  let body = null; try { body = JSON.parse(await res.text()); } catch {}
  return {
    status: res.status,
    returned: (body?.objectives || []).map((o) => o.statement),
    fresh_offered: (body?.objectives || []).some((o) => o.id === fresh.id),
    truncated: body?.truncated ?? null,
  };
}
const R = {};
R.control_9 = await scenario(9);
R.older_10 = await scenario(10);
R.older_60 = await scenario(60);
R.older_400 = await scenario(400);
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "objectives-to-plan-"));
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
    for (const k of ["control_9", "older_10", "older_60", "older_400"]) {
      assert.ok(R && R[k], `${k} did not run`);
      assert.equal(R[k].status, 200, k);
    }
  });
});

describe("control: under the old window the new objective was offered", () => {
  it("9 older started objectives: it is offered, and nothing claims a cut", () => {
    assert.deepEqual(R.control_9.returned, ["Ship the invoice export"]);
    assert.notEqual(R.control_9.truncated, true);
  });
});

describe("older objectives that already have a mission do not hide it", () => {
  it("10 older: the new objective is offered", () => {
    assert.equal(R.older_10.fresh_offered, true, JSON.stringify(R.older_10));
  });
  it("60 older: the new objective is offered", () => {
    assert.equal(R.older_60.fresh_offered, true, JSON.stringify(R.older_60));
  });
});

describe("a scan that stopped before the rows ran out says so", () => {
  it("400 older: an empty answer carries truncated: true, never a bare []", () => {
    if (!R.older_400.fresh_offered) assert.equal(R.older_400.truncated, true, JSON.stringify(R.older_400));
  });
});
