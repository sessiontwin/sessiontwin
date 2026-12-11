/**
 * MISSION DETAIL READS ITS OWN QUESTIONS — criterion 18, the plane half.
 *
 * `MissionDetailView` has printed `detail.approvals` since it was written, and
 * `mission_detail` here never selected the table, so on the plane that list was
 * empty one hundred per cent of the time — the same shape as the steps read
 * that was missing until 2026-08-16 (see the comment above `STEP_LIMIT`).
 * The page now prints a count of answered questions from this read, so the
 * read has to exist, has to be the mission's own, and has to say when it failed
 * or was cut — in the `<thing>_loaded` / `<thing>_error` / `<thing>_truncated`
 * vocabulary the steps and verdicts reads beside it already use.
 *
 * EXECUTED. The real `workspace/index.ts` runs under Deno against
 * `test/harness/supabase-plane/supabase-fake.js` with `Deno.serve`
 * intercepted, exactly as the probes in that directory do. The probe is
 * generated into a temp directory rather than added to the harness, and it is
 * pointed at the harness's own `deno.json` so the supabase-js import resolves
 * to the same fake. `deno` absent is NOT_MEASURED, asserted loudly — never a
 * quiet pass.
 *
 * WHAT WOULD MAKE THIS STOP BEING A CHECK, and the input that holds each:
 *   · another company's row naming this mission id     → tenancy (workspace_id)
 *   · an objective-scoped row in the same company       → mission_id scope
 *   · another mission's row in the same company         → mission_id scope
 *   · a failed SELECT                                   → null + loaded:false, never []
 *   · more rows than the cap                            → truncated:true
 *   · an answer with no answerer                        → answered_by carried, not defaulted
 * Proven red against the handler before the read existed, and again with the
 * read removed after it did (recorded in the lane report).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { missionQuestions, questionsAnsweredText } from "../../src/lib/mission-interventions.js";
import { NOT_MEASURED } from "../../src/lib/honest-display.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HARNESS = join(ROOT, "test", "harness", "supabase-plane");
const HANDLER = pathToFileURL(join(ROOT, "supabase", "functions", "workspace", "index.ts")).href;
const FAKE = pathToFileURL(join(HARNESS, "supabase-fake.js")).href;
const NO_DENO = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";

const PROBE = `
import { createClient, resetSupabaseFake, seedWorkspace, seedMission, seedObjective, seedApproval } from ${JSON.stringify(FAKE)};
globalThis.fetch = (...a) => { throw new Error("questions probe: unexpected real fetch " + a[0]); };
let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(${JSON.stringify(HANDLER)} + "?v=mission-detail-questions");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const client = createClient();
const realFrom = client.from;
let failing = null;
client.from = (name) => {
  const b = realFrom(name);
  if (failing !== name) return b;
  const fault = { data: null, error: { code: "XX000", message: "probe: " + name + " is unreadable" } };
  b.then = (ok, ko) => Promise.resolve(fault).then(ok, ko);
  b.maybeSingle = async () => fault;
  return b;
};

const OWNER = "founder@example.com";
const OTHER = "other@example.com";
const call = async (ws, missionId) => {
  const realLog = console.log, realErr = console.error;
  console.log = () => {}; console.error = () => {};
  try {
    const res = await handler(new Request("http://fn/workspace", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + OWNER },
      body: JSON.stringify({ action: "mission_detail", workspace_id: ws.id, mission_id: missionId }),
    }));
    return { status: res.status, body: await res.json() };
  } finally { console.log = realLog; console.error = realErr; }
};
const shape = (r) => ({
  status: r.status,
  mission_id: r.body?.mission?.id ?? null,
  has_key: Object.prototype.hasOwnProperty.call(r.body ?? {}, "approvals"),
  approvals: Array.isArray(r.body?.approvals)
    ? r.body.approvals.map((a) => ({ id: a.id, mission_id: a.mission_id, answered: a.answered, answered_by: a.answered_by ?? null }))
    : (Object.prototype.hasOwnProperty.call(r.body ?? {}, "approvals") ? r.body.approvals : "ABSENT"),
  approvals_loaded: r.body?.approvals_loaded ?? "ABSENT",
  approvals_error: r.body?.approvals_error ?? null,
  approvals_truncated: r.body?.approvals_truncated ?? "ABSENT",
  steps_loaded: r.body?.steps_loaded ?? null,
  leaked_db_words: JSON.stringify(r.body ?? {}).includes("is unreadable"),
});

function seedCompany() {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const other = seedWorkspace({ owner_email: OTHER, member_emails: [OTHER], plan: "founder" });
  const m = seedMission(ws.id, { status: "completed" });
  const m2 = seedMission(ws.id, { status: "completed" });
  const obj = seedObjective(ws.id);
  return { ws, other, m, m2, obj };
}

const out = {};

{ // measured: the mission's own seven questions, and nothing else
  const { ws, other, m, m2, obj } = seedCompany();
  const mine = [
    seedApproval(ws.id, { mission_id: m.id, answered: true, answered_by: "human" }),
    seedApproval(ws.id, { mission_id: m.id, answered: true, answered_by: "human" }),
    seedApproval(ws.id, { mission_id: m.id, answered: true, answered_by: "twin" }),
    seedApproval(ws.id, { mission_id: m.id, answered: true, answered_by: "policy" }),
    seedApproval(ws.id, { mission_id: m.id, answered: true, answered_by: null }),
    seedApproval(ws.id, { mission_id: m.id, answered: false }),
    seedApproval(ws.id, { mission_id: m.id, answered: false }),
  ];
  seedApproval(ws.id, { mission_id: null, objective_id: obj.id, answered: true, answered_by: "human" });
  seedApproval(ws.id, { mission_id: m2.id, answered: true, answered_by: "human" });
  seedApproval(other.id, { mission_id: m.id, answered: true, answered_by: "human" });
  out.measured = { ...shape(await call(ws, m.id)), mine: mine.map((a) => a.id).sort(), mission: m.id };
}

{ // the approvals SELECT fails
  const { ws, m } = seedCompany();
  seedApproval(ws.id, { mission_id: m.id, answered: true, answered_by: "human" });
  failing = "approvals";
  out.failed = shape(await call(ws, m.id));
  failing = null;
}

{ // empty, measured
  const { ws, m } = seedCompany();
  out.empty = shape(await call(ws, m.id));
}

{ // more questions than the cap
  const { ws, m } = seedCompany();
  for (let i = 0; i < 205; i++) {
    seedApproval(ws.id, { mission_id: m.id, answered: true, answered_by: "human",
      created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString() });
  }
  const r = shape(await call(ws, m.id));
  out.cut = { ...r, approvals: Array.isArray(r.approvals) ? r.approvals.length : r.approvals };
}

console.log(JSON.stringify(out));
`;

function runProbe() {
  const dir = mkdtempSync(join(tmpdir(), "mission-questions-probe-"));
  try {
    const file = join(dir, "probe.mjs");
    writeFileSync(file, PROBE);
    const stdout = execFileSync("deno", ["run", "-A", "--no-lock", "--config", join(HARNESS, "deno.json"), file], {
      cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
    });
    return { denoAvailable: true, R: JSON.parse(stdout.trim().split("\n").pop()) };
  } catch (err) {
    if (err?.code === "ENOENT") return { denoAvailable: false, R: null };
    throw err;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const { denoAvailable, R } = runProbe();

describe("mission_detail reads the mission's own questions, executed", () => {
  it("returns exactly this mission's questions in this company — no objective, no neighbour, no other tenant", () => {
    assert.ok(denoAvailable, NO_DENO);
    const r = R.measured;
    assert.equal(r.status, 200);
    assert.equal(r.has_key, true, "mission_detail does not return `approvals` — the page's list is empty by construction");
    assert.equal(r.approvals_loaded, true);
    assert.equal(r.approvals_truncated, false);
    assert.ok(Array.isArray(r.approvals), `approvals: ${JSON.stringify(r.approvals)}`);
    assert.deepEqual(r.approvals.map((a) => a.id).sort(), r.mine, "only the mission's own rows, from its own company");
    assert.ok(r.approvals.every((a) => a.mission_id === r.mission));
  });

  it("carries answered_by verbatim — a missing answerer stays null", () => {
    assert.ok(denoAvailable, NO_DENO);
    const by = R.measured.approvals.filter((a) => a.answered === true).map((a) => a.answered_by).sort();
    assert.deepEqual(by, ["human", "human", "policy", "twin", null].sort());
  });

  it("a failed SELECT is null and loaded:false — never [] — and the page still loads", () => {
    assert.ok(denoAvailable, NO_DENO);
    const r = R.failed;
    assert.equal(r.status, 200, "a failed questions read must not take the mission page down");
    assert.equal(r.approvals, null, "a failed read must not become an empty list");
    assert.equal(r.approvals_loaded, false);
    assert.ok(r.approvals_error, "the failure is named");
    assert.equal(r.leaked_db_words, false, "the database's words go to the log, not the body");
    assert.equal(r.steps_loaded, true, "the other reads are unaffected");
  });

  it("an empty queue is a measured empty list", () => {
    assert.ok(denoAvailable, NO_DENO);
    assert.deepEqual([R.empty.approvals, R.empty.approvals_loaded, R.empty.approvals_truncated], [[], true, false]);
  });

  it("more questions than the cap: the read is cut and SAYS so", () => {
    assert.ok(denoAvailable, NO_DENO);
    assert.equal(R.cut.approvals_loaded, true);
    assert.equal(R.cut.approvals_truncated, true);
    assert.ok(R.cut.approvals < 205 && R.cut.approvals > 0, `returned ${R.cut.approvals}`);
  });
});

describe("the page's rule over the plane's real payload", () => {
  it("measured: 5 answered (2 person, 1 Twin, 1 policy, 1 Unknown), 2 open", () => {
    assert.ok(denoAvailable, NO_DENO);
    const q = missionQuestions(R.measured, R.measured.mission);
    assert.deepEqual([q.answered, q.open], [5, 2]);
    assert.deepEqual(q.by, { human: 2, twin: 1, policy: 1, unknown: 1 });
  });

  it("failed: Not measured, never 0", () => {
    assert.ok(denoAvailable, NO_DENO);
    assert.equal(questionsAnsweredText(missionQuestions(R.failed, "any")), NOT_MEASURED);
  });

  it("cut: at least", () => {
    assert.ok(denoAvailable, NO_DENO);
    /* `approvals` was reduced to a length above; rebuild rows the rule can read. */
    const rows = Array.from({ length: R.cut.approvals }, () => ({ mission_id: "m", answered: true, answered_by: "human" }));
    assert.match(questionsAnsweredText(missionQuestions({ ...R.cut, approvals: rows }, "m")), /^at least /);
  });
});

describe("the read, by source, inside its own action block", () => {
  const src = readFileSync(join(ROOT, "supabase", "functions", "workspace", "index.ts"), "utf8");
  const at = src.indexOf('action === "mission_detail"');
  const block = src.slice(at, src.indexOf("if (action ===", at + 30));

  it("is scoped by mission_id AND workspace_id, and keeps its error", () => {
    assert.ok(at > 0);
    assert.match(block, /readRows\(sr\s*\.from\("approvals"\)[\s\S]{0,200}\.eq\("mission_id", missionId\)\s*\.eq\("workspace_id", workspaceId\)/);
    assert.doesNotMatch(block, /const \{ data[^}]*\} = await sr\s*\.from\("approvals"\)/, "a discarded error is the defect class");
  });
});
