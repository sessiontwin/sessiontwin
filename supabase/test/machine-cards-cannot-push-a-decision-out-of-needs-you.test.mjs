/**
 * MACHINE CARDS CANNOT PUSH A REAL OPEN DECISION OUT OF NEEDS YOU.
 *
 * `create_approval` had no count cap, and Needs You was built from ONE read of
 * the 40 newest OPEN approvals of every kind. Operational cards never show in
 * Needs You, but they filled that read. Measured on the real handler (audit
 * F237): one open escalation plus 40 operational cards from the CLI token ->
 * os judgment.count 0, while the escalation sat unanswered in the table.
 *
 * The fix, two halves:
 *   · the Needs You read asks only for the kinds Needs You shows
 *     (payment, judgment) before its limit, so operational rows cannot use it up;
 *   · a machine credential may hold at most CREATE_APPROVAL_OPEN_CAP open cards
 *     it raised itself; past that `create_approval` answers 429, so a burst of
 *     founder-blocking cards cannot fill the read either.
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
const { resetSupabaseFake, seedWorkspace, seedMission, seedApproval, dump, createClient } = fake;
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
const CLI = "stwin_card_flood_probe_0001";
const sr = createClient();
/* The fake applies no column defaults; the migration (20260813020000) does:
 * answered boolean not null default false. */
async function dbDefaults() {
  for (const a of dump("approvals")) {
    if (a.answered === undefined) await sr.from("approvals").update({ answered: false, pattern: a.pattern ?? null }).eq("id", a.id);
  }
}
const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + bearer },
    body: JSON.stringify(body),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  await dbDefaults();
  return { status: res.status, body: j || {} };
};
const ESCALATION = "Recovery exhausted on acme/billing — stop or retry?";
async function scenario(n, kind) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: await hashCliToken(CLI) });
  const m = seedMission(ws.id, {});
  const old = new Date(Date.now() - 86400e3).toISOString();
  seedApproval(ws.id, { kind: "judgment", question: ESCALATION, raised_by: "super-agent", pattern: "recovery_exhausted", created_at: old, updated_at: old });
  const statuses = [];
  const refusals = new Set();
  for (let i = 0; i < n; i++) {
    const r = await call({ action: "create_approval", workspace_id: ws.id, mission_id: m.id, kind, question: "noise " + i }, CLI);
    statuses.push(r.status);
    if (r.status === 429) refusals.add(String(r.body?.reason ?? ""));
  }
  const os = await call({ action: "os", workspace_id: ws.id }, OWNER);
  const j = os.body?.judgment ?? null;
  return {
    os_status: os.status,
    created_200: statuses.filter((s) => s === 200).length,
    created_429: statuses.filter((s) => s === 429).length,
    refusal_reasons: [...refusals],
    open_in_db: dump("approvals").filter((a) => a.answered === false).length,
    judgment_count: j?.count ?? null,
    escalation_in_needs_you: (j?.items || []).some((x) => String(x.title ?? x.question ?? "").includes("Recovery exhausted")),
  };
}
const R = {};
R.operational_40 = await scenario(40, "operational");
R.judgment_45 = await scenario(45, "judgment");
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "card-flood-"));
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
    for (const k of ["operational_40", "judgment_45"]) {
      assert.ok(R && R[k], `${k} did not run`);
      assert.equal(R[k].os_status, 200, k);
    }
  });
});

describe("operational cards do not use up the Needs You read", () => {
  it("40 operational CLI cards: the open escalation still needs them", () => {
    assert.equal(R.operational_40.judgment_count, 1, JSON.stringify(R.operational_40));
    assert.equal(R.operational_40.escalation_in_needs_you, true);
  });
});

describe("a machine credential cannot flood Needs You with its own cards", () => {
  it("past its open-card cap, create_approval refuses with 429", () => {
    assert.ok(R.judgment_45.created_429 > 0, JSON.stringify(R.judgment_45));
    assert.ok(R.judgment_45.created_200 < 40, JSON.stringify(R.judgment_45));
    assert.deepEqual(R.judgment_45.refusal_reasons, ["open_card_cap"], JSON.stringify(R.judgment_45));
  });
  it("the open escalation is still in Needs You", () => {
    assert.equal(R.judgment_45.escalation_in_needs_you, true, JSON.stringify(R.judgment_45));
    assert.equal(R.judgment_45.judgment_count, R.judgment_45.created_200 + 1);
  });
});
