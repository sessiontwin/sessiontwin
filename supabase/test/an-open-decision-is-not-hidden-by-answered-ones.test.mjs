/**
 * AN OPEN DECISION MAY NOT BE HIDDEN BEHIND THE ANSWERED ONES.
 *
 * `os` / `brief` / `founder_query` built Needs You from ONE approvals read:
 * the 40 newest rows of any state (`OS_BRIEF_CAPS.approvals`), and only then
 * `judgmentFromApprovals` dropped the answered ones. Answered rows are never
 * deleted, and the Twin / policy settle worker questions all day, so once 40
 * answered approvals were newer than an open one, the open one never reached
 * Judgment. Measured on the real handler: one open "Ship to production?"
 * three days old plus 40 newer answered rows ->
 *
 *     founder_query "what needs you?" -> "Nothing in Judgment needs you right now."
 *     os judgment.count -> 0, headline -> "Company is linked on Supabase"
 *
 * while the decision sat open in the database and the mission behind it
 * waited. The fix reads the open approvals on their own (answered = false,
 * cap + 1), so Judgment is built from every open row up to the cap, and a cut
 * open read is said out loud ("At least N") instead of being counted as all.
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
const { dump, resetSupabaseFake, seedWorkspace, seedApproval } = fake;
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
const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + OWNER },
    body: JSON.stringify(body),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  return { status: res.status, body: j };
};
async function scenario({ openOld = 1, answeredNewer = 0, openNewer = 0 }) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const old = new Date(Date.now() - 3 * 86400e3).toISOString();
  for (let i = 0; i < openOld; i++) {
    seedApproval(ws.id, { kind: "judgment", question: i ? "Old open " + i : "Ship to production?", created_at: old, updated_at: old });
  }
  for (let i = 0; i < answeredNewer; i++) {
    const t = new Date(Date.now() - (answeredNewer - i) * 60e3).toISOString();
    seedApproval(ws.id, { kind: "judgment", question: "answered " + i, answered: true, answer: "approve", answered_by: "twin", answered_at: t, created_at: t, updated_at: t });
  }
  for (let i = 0; i < openNewer; i++) {
    const t = new Date(Date.now() - (openNewer - i) * 30e3).toISOString();
    seedApproval(ws.id, { kind: "judgment", question: "open " + i, created_at: t, updated_at: t });
  }
  const q = await call({ action: "founder_query", query: "what needs you?" });
  const os = await call({ action: "os" });
  const j = os.body?.judgment ?? null;
  return {
    open_in_db: dump("approvals").filter((a) => !a.answered).length,
    fq_status: q.status,
    fq_answer: q.body?.answer ?? null,
    os_status: os.status,
    judgment_count: j?.count ?? null,
    judgment_truncated: j?.truncated ?? null,
    questions: (j?.items || []).map((x) => x.title ?? null),
    headline: os.body?.brief?.headline?.primary ?? null,
    memory_present: Array.isArray(os.body?.memory),
  };
}
const R = {};
R.control_39 = await scenario({ answeredNewer: 39 });
R.hidden_40 = await scenario({ answeredNewer: 40 });
R.open_over_cap = await scenario({ openOld: 0, openNewer: 41 });
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "open-decision-not-hidden-"));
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
    for (const k of ["control_39", "hidden_40", "open_over_cap"]) {
      assert.ok(R && R[k], `${k} did not run`);
      assert.equal(R[k].fq_status, 200, k);
      assert.equal(R[k].os_status, 200, k);
    }
  });
});

describe("control: under the cap the open decision was always visible", () => {
  /* Rule 11: the fixture must show the decision when nothing hides it, or the
   * red below would prove only a broken seed. */
  it("39 newer answered rows: it needs them", () => {
    assert.equal(R.control_39.judgment_count, 1);
    assert.deepEqual(R.control_39.questions, ["Ship to production?"]);
  });
});

describe("40 newer answered approvals do not hide an open decision", () => {
  it("the decision is still open in the database", () => {
    assert.equal(R.hidden_40.open_in_db, 1);
  });
  it("founder_query does not answer that nothing needs them", () => {
    assert.notEqual(R.hidden_40.fq_answer, "Nothing in Judgment needs you right now.");
    assert.equal(R.hidden_40.fq_answer, "1 decision need you.");
  });
  it("os Needs You carries it and the headline counts it", () => {
    assert.equal(R.hidden_40.judgment_count, 1);
    assert.deepEqual(R.hidden_40.questions, ["Ship to production?"]);
    assert.equal(R.hidden_40.headline, "1 decision need you");
  });
  it("memory still loads from the answered rows", () => {
    assert.equal(R.hidden_40.memory_present, true);
  });
});

describe("more open decisions than one read holds are not counted as all of them", () => {
  it("the open read says it was cut", () => {
    assert.equal(R.open_over_cap.open_in_db, 41);
    assert.equal(R.open_over_cap.judgment_truncated, true);
  });
  it("founder_query says 'at least', never a bare count of the loaded rows", () => {
    assert.match(String(R.open_over_cap.fq_answer), /^At least 40 decisions need you/);
  });
  it("the headline says 'at least' too", () => {
    assert.match(String(R.open_over_cap.headline), /^At least 40 decisions need you/);
  });
  it("under the cap nothing claims a cut", () => {
    assert.notEqual(R.hidden_40.judgment_truncated, true);
  });
});
