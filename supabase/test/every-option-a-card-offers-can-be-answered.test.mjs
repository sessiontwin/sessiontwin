/**
 * EVERY OPTION A CARD OFFERS CAN BE ANSWERED.
 *
 * `create_approval` stored options untrimmed, blanks and duplicates kept, while
 * `answer` trims what the user sends before comparing it exactly. Measured on the
 * real handlers (audit F239): options ['   ', ' approve '] -> 200, the card in
 * Needs You; answering ' approve ' -> 400 "answer must be one of:    ,  approve ";
 * answering '   ' -> 400 "approval_id and answer are both required". Nobody
 * could ever answer it, and nothing dismisses an approval.
 *
 * The fix normalises on both sides: `create_approval` trims each option, drops
 * empty ones, de-duplicates, and refuses 400 when nothing is left; and
 * `validateApprovalAnswer` compares against the trimmed, non-empty options, so
 * a padded card already in the table can be answered too.
 *
 * Drives the REAL `workspace` and `answer` handlers under Deno with
 * `Deno.serve` intercepted, against
 * `test/harness/supabase-plane/supabase-fake.js`. `denoAvailable: false`
 * means nothing ran: NOT_MEASURED, never a quiet pass.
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
const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "answer"]) {
  const cap = [];
  Deno.serve = (h) => { cap.push(h); return { finished: Promise.resolve() }; };
  await import(BASE + "supabase/functions/" + name + "/index.ts");
  Deno.serve = realServe;
  H.set(name, cap[0]);
}
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
console.error = () => {};
const OWNER = "founder@example.com";
const CLI = "stwin_card_options_probe_0001";
const sr = createClient();
async function dbDefaults() {
  for (const a of dump("approvals")) {
    if (a.answered === undefined) await sr.from("approvals").update({ answered: false, pattern: a.pattern ?? null }).eq("id", a.id);
  }
}
const call = async (fn, body, bearer) => {
  const res = await H.get(fn)(new Request("http://fn/" + fn, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + bearer },
    body: JSON.stringify(body),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  await dbDefaults();
  return { status: res.status, body: j || {} };
};
async function company() {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: await hashCliToken(CLI) });
  return { ws, m: seedMission(ws.id, {}) };
}
async function created(options, answer) {
  const { ws, m } = await company();
  const c = await call("workspace", { action: "create_approval", workspace_id: ws.id, mission_id: m.id, kind: "judgment", question: "Which vendor?", options }, CLI);
  const row = dump("approvals")[0] || null;
  const a = row && answer != null ? await call("answer", { approval_id: row.id, answer, workspace_id: ws.id }, OWNER) : null;
  return { create: c.status, create_reason: c.body?.reason ?? null, stored: row ? row.options : null, answer: a ? a.status : null, answer_error: a?.body?.error ?? null };
}
const R = {};
R.padded = await created(["   ", " approve "], " approve ");
R.duplicates = await created(["approve", "approve ", "deny"], "deny");
R.all_blank = await created(["   ", ""], null);
{
  const { ws, m } = await company();
  const legacy = seedApproval(ws.id, { mission_id: m.id, options: ["   ", " approve "], question: "Legacy padded card" });
  const a = await call("answer", { approval_id: legacy.id, answer: "approve", workspace_id: ws.id }, OWNER);
  R.legacy = { answer: a.status, answer_error: a.body?.error ?? null };
}
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "card-options-"));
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
    for (const k of ["padded", "duplicates", "all_blank", "legacy"]) assert.ok(R && R[k], `${k} did not run`);
  });
});

describe("create_approval stores only options that can be answered", () => {
  it("padded and blank options: stored trimmed, blanks dropped, and their answer lands", () => {
    assert.equal(R.padded.create, 200);
    assert.deepEqual(R.padded.stored, ["approve"]);
    assert.equal(R.padded.answer, 200, String(R.padded.answer_error));
  });
  it("duplicates after trimming are stored once", () => {
    assert.deepEqual(R.duplicates.stored, ["approve", "deny"]);
    assert.equal(R.duplicates.answer, 200, String(R.duplicates.answer_error));
  });
  it("options that are all blank are refused, and no card is raised", () => {
    assert.equal(R.all_blank.create, 400);
    assert.equal(R.all_blank.stored, null);
  });
});

describe("a padded card already in the table can still be answered", () => {
  it("answer compares against the trimmed options", () => {
    assert.equal(R.legacy.answer, 200, String(R.legacy.answer_error));
  });
});
