/**
 * A MACHINE SETTLES ONLY THE QUESTION ITS OWN BRIDGE RAISED.
 *
 * `settle_approval` refused a card unless `raised_by` was null or
 * "decision_bridge" — and no writer ever stored "decision_bridge":
 * `create_approval` inserted no `raised_by` at all, for every principal. So
 * the guard came down to "raised_by is null", and a CLI token could settle a
 * question the FOUNDER raised themselves (or one a service token raised) and
 * record it as answered by the Twin. Measured on the real handler (audit
 * F238): owner-raised card, CLI `settle_approval` -> 200 answered_by "twin".
 *
 * The fix: `create_approval` records who raised the card — "decision_bridge"
 * for the linked CLI token (morning's decision bridge is its only caller),
 * "founder" for a browser session, "service" for a service token — and
 * `settle_approval` requires "decision_bridge" exactly, so a null no longer
 * passes.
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
const { hashServiceToken } = await import(BASE + "supabase/functions/_shared/service-token.ts");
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
const CLI = "stwin_settle_probe_0001";
const SVC = "stsa_settle_probe_0001";
const sr = createClient();
const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + bearer },
    body: JSON.stringify(body),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  return { status: res.status, body: j };
};
async function scenario(raiser) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: await hashCliToken(CLI) });
  await sr.from("service_tokens").insert({
    workspace_id: ws.id, token_hash: await hashServiceToken(SVC),
    scopes: ["mission:answer", "mission:enqueue", "workspace:read"], expires_at: null,
  });
  const m = seedMission(ws.id, {});
  let approvalId;
  let create = null;
  if (raiser === "legacy_null") {
    approvalId = seedApproval(ws.id, { mission_id: m.id, raised_by: null, question: "Legacy card" }).id;
  } else {
    const bearer = raiser === "cli" ? CLI : raiser === "service" ? SVC : OWNER;
    create = await call({ action: "create_approval", workspace_id: ws.id, mission_id: m.id, kind: "judgment", question: "Ship on Friday?" }, bearer);
    approvalId = create.body?.approval_id ?? create.body?.approval?.id ?? null;
  }
  /* The fake applies no column defaults; the migration (20260813020000) does:
   * answered boolean not null default false, pattern / raised_by null. */
  for (const a of dump("approvals")) {
    if (a.answered === undefined) {
      await sr.from("approvals").update({ answered: false, pattern: a.pattern ?? null, raised_by: a.raised_by ?? null }).eq("id", a.id);
    }
  }
  const settle = await call({ action: "settle_approval", workspace_id: ws.id, approval_id: approvalId, mission_id: m.id, choice: "approve", author: "twin" }, CLI);
  const row = dump("approvals").find((a) => a.id === approvalId) || {};
  return {
    create_status: create ? create.status : null,
    raised_by: row.raised_by ?? null,
    settle_status: settle.status,
    settle_reason: settle.body?.reason ?? null,
    answered: row.answered === true,
    answered_by: row.answered_by ?? null,
  };
}
const R = {};
for (const k of ["cli", "owner", "service", "legacy_null"]) R[k] = await scenario(k);
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "settle-own-question-"));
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
  it("every scenario reported", () => {
    for (const k of ["cli", "owner", "service", "legacy_null"]) assert.ok(R && R[k], `${k} did not run`);
    for (const k of ["cli", "owner", "service"]) assert.equal(R[k].create_status, 200, k);
  });
});

describe("control: the card the bridge raised is the bridge's to settle", () => {
  it("a CLI-raised card records decision_bridge and settles as twin", () => {
    assert.equal(R.cli.raised_by, "decision_bridge");
    assert.equal(R.cli.settle_status, 200);
    assert.equal(R.cli.answered_by, "twin");
  });
});

describe("a question the bridge did not raise is refused to the machine", () => {
  for (const k of ["owner", "service", "legacy_null"]) {
    it(`${k}: 403 not_a_worker_question, and the card stays open`, () => {
      assert.equal(R[k].settle_status, 403, JSON.stringify(R[k]));
      assert.equal(R[k].settle_reason, "not_a_worker_question");
      assert.equal(R[k].answered, false);
    });
  }
  it("create_approval records who raised the card", () => {
    assert.equal(R.owner.raised_by, "founder");
    assert.equal(R.service.raised_by, "service");
  });
});
