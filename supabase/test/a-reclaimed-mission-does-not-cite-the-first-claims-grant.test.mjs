/**
 * A RE-CLAIMED MISSION'S VERDICT MAY NOT CITE THE FIRST CLAIM'S GRANT.
 *
 * Audit F249. `skillsGrantedFromSteps` takes "the LAST cloud-written grant",
 * because a mission can be re-claimed and the claim that produced the graded
 * run is the most recent one. That rule only holds if EVERY claim leaves a
 * grant step. Two claims did not:
 *
 *   1. claim 2's `employee_skills` read failed (a statement timeout).
 *      `readEmployeeGrant` answered `granted: null`, the worker was handed no
 *      skills, and `recordEmployeeGrant` wrote NO step — so verify cited
 *      claim 1's list, stamped `cloud_recorded`, as what claim 2 carried.
 *   2. claim 2's grant step write itself failed. Same stale citation.
 *
 * The honest value in both is UNKNOWN (null), and the evidence record must not
 * name `skills_granted` as recorded by the company from its own rows.
 *
 * Driven through the REAL `bindEmployeeGrant` for both claims and the REAL
 * `verdictEvidenceColumns`; only the database is an in-memory fake.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const grant = await import(pathToFileURL(join(ROOT, "functions/_shared/employee-grant.ts")).href);
const ev = await import(pathToFileURL(join(ROOT, "functions/_shared/verdict-evidence-write.ts")).href);

const WS = "11111111-1111-4111-8111-111111111111";
const M = "22222222-2222-4222-8222-222222222222";
const E = "33333333-3333-4333-8333-333333333333";
const SA = "44444444-4444-4444-8444-444444444444";
const SB = "55555555-5555-4555-8555-555555555555";

/** PostgREST-shaped, in memory, with one-shot fault injection per table+op. */
function fakeSr() {
  const db = {
    agents: [{ id: E, workspace_id: WS, display_name: "Dana", role_title: "Engineer", department_id: "engineering" }],
    skills: [
      { id: SA, slug: "release-notes", title: "Release notes", trigger: "t", body: "Write release notes.", status: "active", version: 3 },
      { id: SB, slug: "db-migrations", title: "DB migrations", trigger: "t", body: "Guard migrations.", status: "active", version: 1 },
    ],
    employee_skills: [{ workspace_id: WS, agent_id: E, skill_id: SA }, { workspace_id: WS, agent_id: E, skill_id: SB }],
    mission_steps: [{ mission_id: M, workspace_id: WS, seq: 1, kind: "plan", title: "claimed", payload: { source: "cli" } }],
    skill_carries: [],
  };
  const faults = [];
  function query(table) {
    const st = { op: "select", filters: [], order: null, limit: null, rows: null, single: false };
    const run = () => {
      const f = faults.findIndex((x) => x.table === table && x.op === st.op);
      if (f >= 0) return { data: null, error: faults.splice(f, 1)[0].error };
      db[table] ||= [];
      if (st.op === "insert" || st.op === "upsert") {
        for (const r of Array.isArray(st.rows) ? st.rows : [st.rows]) db[table].push({ ...r });
        return { data: null, error: null };
      }
      let out = db[table].filter((r) => st.filters.every(([k, v]) => r[k] === v));
      if (st.order) {
        const [k, asc] = st.order;
        out = out.slice().sort((a, b) => (a[k] > b[k] ? 1 : a[k] < b[k] ? -1 : 0) * (asc ? 1 : -1));
      }
      if (st.limit != null) out = out.slice(0, st.limit);
      if (table === "employee_skills") out = out.map((r) => ({ skills: db.skills.find((s) => s.id === r.skill_id) }));
      return { data: st.single ? (out[0] || null) : out, error: null };
    };
    const b = {
      select() { return b; },
      eq(k, v) { st.filters.push([k, v]); return b; },
      order(k, o) { st.order = [k, o?.ascending !== false]; return b; },
      limit(n) { st.limit = n; return b; },
      maybeSingle() { st.single = true; return Promise.resolve(run()); },
      insert(rows) { st.op = "insert"; st.rows = rows; return b; },
      upsert(rows) { st.op = "upsert"; st.rows = rows; return b; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    return b;
  }
  return { db, from: (t) => query(t), failNext: (table, op, error) => faults.push({ table, op, error }) };
}

function workerSteps(sr, n) {
  for (let i = 0; i < n; i += 1) {
    const seq = Math.max(...sr.db.mission_steps.map((s) => s.seq)) + 1;
    sr.db.mission_steps.push({ mission_id: M, workspace_id: WS, seq, kind: "note", title: `work ${seq}`, payload: { source: "cli" } });
  }
}

const stepsOf = (sr) => sr.db.mission_steps.filter((s) => s.mission_id === M).sort((a, b) => a.seq - b.seq);
const TIMEOUT = { code: "57014", message: "canceling statement due to statement timeout" };

describe("a re-claimed mission's verdict cites the graded claim's grant, or UNKNOWN", () => {
  it("claim 2's grant read failed: skills_granted is UNKNOWN, not claim 1's list", async () => {
    const sr = fakeSr();
    const c1 = await grant.bindEmployeeGrant(sr, { workspaceId: WS, missionId: M, agentId: E, repo: null, claimCount: 1 });
    assert.equal(c1.recorded.step, true, "HARNESS: claim 1 recorded its grant");
    workerSteps(sr, 3);
    sr.failNext("employee_skills", "select", TIMEOUT);
    const c2 = await grant.bindEmployeeGrant(sr, { workspaceId: WS, missionId: M, agentId: E, repo: null, claimCount: 2 });
    assert.equal(c2.granted, null, "HARNESS: claim 2's grant is UNKNOWN");
    workerSteps(sr, 3);

    // Even read with no claim count at all, the newest cloud step is claim 2's.
    const out = ev.verdictEvidenceColumns({ body: {}, steps: stepsOf(sr) });
    assert.equal(out.columns.skills_granted, undefined,
      `claim 2's attempt was cited as carrying ${JSON.stringify(out.columns.skills_granted)}`);
    assert.deepEqual(out.record.cloud_recorded, []);
  });

  it("claim 2's grant step write failed: the claim count still refuses claim 1's list", async () => {
    const sr = fakeSr();
    await grant.bindEmployeeGrant(sr, { workspaceId: WS, missionId: M, agentId: E, repo: null, claimCount: 1 });
    workerSteps(sr, 3);
    sr.failNext("mission_steps", "insert", { code: "23505", message: "duplicate key value" });
    const c2 = await grant.bindEmployeeGrant(sr, { workspaceId: WS, missionId: M, agentId: E, repo: null, claimCount: 2 });
    assert.equal(c2.recorded.step, false, "HARNESS: claim 2's grant step did not land");
    workerSteps(sr, 3);

    const out = ev.verdictEvidenceColumns({ body: {}, steps: stepsOf(sr) }, { claimCount: 2 });
    assert.equal(out.columns.skills_granted, undefined,
      `claim 2's attempt was cited as carrying ${JSON.stringify(out.columns.skills_granted)}`);
  });

  it("control: the claim that produced the run still has its grant cited", async () => {
    const sr = fakeSr();
    await grant.bindEmployeeGrant(sr, { workspaceId: WS, missionId: M, agentId: E, repo: null, claimCount: 1 });
    workerSteps(sr, 3);
    await grant.bindEmployeeGrant(sr, { workspaceId: WS, missionId: M, agentId: E, repo: null, claimCount: 2 });
    workerSteps(sr, 3);
    const out = ev.verdictEvidenceColumns({ body: {}, steps: stepsOf(sr) }, { claimCount: 2 });
    assert.deepEqual(out.columns.skills_granted, [
      { slug: "release-notes", version: "3" },
      { slug: "db-migrations", version: "1" },
    ]);
    assert.deepEqual(out.record.cloud_recorded, ["skills_granted"]);
  });

  it("the claim count travels: report stamps it at claim and start, verify reads it back", () => {
    const report = readFileSync(join(ROOT, "functions/report/index.ts"), "utf8");
    const verify = readFileSync(join(ROOT, "functions/verify/index.ts"), "utf8");
    assert.match(report, /claimCount: claimed\.claim_count/, "the claim path must stamp its claim count");
    assert.match(report, /claimCount: mission\.claim_count/, "the start path must stamp its claim count");
    assert.match(verify, /\.select\("id, status, workspace_id, executor, agent_id, kind, claim_count"\)/);
    assert.match(verify, /verdictEvidenceColumns\(\{ body, steps \}, \{ claimCount: mission\.claim_count \}\)/);
  });
});
