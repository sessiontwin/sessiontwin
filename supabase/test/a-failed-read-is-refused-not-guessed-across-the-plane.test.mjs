/**
 * A FAILED READ IS REFUSED, NOT GUESSED — ACROSS THE PLANE.
 *
 * `a-discarded-read-error-cannot-become-an-empty-company.test.mjs` counts the
 * reads that drop their `error` and holds a ceiling. On 2026-09-27 that count
 * was 68 across eleven files; on 2026-09-28 (C4, continued) it is 12, all in
 * `workspace/index.ts` and each named there. A count that falls proves a
 * pattern stopped being typed. It does not prove the new branch FIRES. So:
 *
 *   EXECUTED — the shared modules that Node can import are run here against a
 *   stub client whose read answers `{ data: null, error: {...} }`, and each
 *   assertion is one the old code fails. Mutation-proved on 2026-09-28: each
 *   `describe` below was run against the pre-change module and went red.
 *
 *   BY SOURCE — the edge handlers build a live client at module scope and
 *   cannot be imported into Node; each converted site is asserted beside the
 *   read it answers for. Weaker than execution, and said so.
 *
 * THE ONE THAT WAS A DOOR LEFT OPEN. `canAdmitSignup` asks "does any workspace
 * exist?" when no signup admin is configured, and a `[]` answer admits the
 * caller as the plane's FIRST founder. A dropped error answered `[]`. Whoever
 * asked while `workspaces` was unreadable was admitted.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const mod = (p) => import(pathToFileURL(join(ROOT, "functions", p)).href);
const src = (p) => readFileSync(join(ROOT, "functions", p), "utf8");

const gate = await mod("_shared/signup-gate.ts");
const grant = await mod("_shared/employee-grant.ts");
const chat = await mod("_shared/employee-chat.ts");
const packLoad = await mod("_shared/context-pack-load.ts");
const fold = await mod("_shared/twin-fold.ts");

const FAULT = { message: "connection reset by peer", code: "08006" };

/**
 * A stub client. `tables[name]` is either rows (a successful read) or a
 * function `(q) => ({ data, error })`. Every insert/update/delete is recorded
 * in `writes` — the point of several tests below is that it stays EMPTY.
 */
function stub(tables, writes = []) {
  return {
    from(table) {
      const q = { table, op: "select", filters: [] };
      const api = {
        select() { return api; },
        eq(k, v) { q.filters.push(["eq", k, v]); return api; },
        neq(k, v) { q.filters.push(["neq", k, v]); return api; },
        in(k, v) { q.filters.push(["in", k, v]); return api; },
        is(k, v) { q.filters.push(["is", k, v]); return api; },
        contains(k, v) { q.filters.push(["contains", k, v]); return api; },
        like(k, v) { q.filters.push(["like", k, v]); return api; },
        order() { return api; },
        limit() { return api; },
        insert(row) { q.op = "insert"; writes.push({ table, op: "insert", row }); return api; },
        update(row) { q.op = "update"; writes.push({ table, op: "update", row }); return api; },
        delete() { q.op = "delete"; writes.push({ table, op: "delete" }); return api; },
        maybeSingle() { return answer(true); },
        then(res, rej) { return answer(false).then(res, rej); },
      };
      function answer(single) {
        const fx = tables[table];
        if (typeof fx === "function") return Promise.resolve(fx(q, single));
        const rows = Array.isArray(fx) ? fx : [];
        return Promise.resolve({ data: single ? (rows[0] ?? null) : rows, error: null });
      }
      return api;
    },
  };
}
const fails = () => ({ data: null, error: FAULT });

describe("executed: the signup gate refuses to guess", () => {
  it("THE OPEN DOOR: an unreadable `workspaces` is not 'no workspace exists yet'", async () => {
    // No admins configured (Node has no Deno.env, so envGet answers undefined),
    // invite-only on by default: exactly the arm that reaches the bootstrap read.
    const sr = stub({ workspaces: fails, signup_invites: [] });
    await assert.rejects(
      () => gate.canAdmitSignup(sr, "stranger@example.com"),
      (e) => e instanceof gate.SignupGateReadFailed && e.fault.code === "08006",
      "a failed read admitted this email as first_workspace_bootstrap",
    );
  });

  it("and the honest empty plane still bootstraps its first founder", async () => {
    const admit = await gate.canAdmitSignup(stub({ workspaces: [], signup_invites: [] }), "first@example.com");
    assert.deepEqual(admit, { ok: true, reason: "first_workspace_bootstrap" });
  });

  it("an unreadable invite list is not 'no open invite' — and mints no duplicate", async () => {
    const writes = [];
    const sr = stub({ signup_invites: (q) => (q.op === "select" ? fails() : { data: { id: "dup" }, error: null }) }, writes);
    await assert.rejects(() => gate.grantSignupInvite(sr, "a@example.com", "owner@example.com"),
      (e) => e instanceof gate.SignupGateReadFailed);
    assert.deepEqual(writes, [], "a failed read drove an insert");
  });

  it("an unreadable revoke list is not 'revoked: 0'", async () => {
    const writes = [];
    const sr = stub({ signup_invites: fails }, writes);
    await assert.rejects(() => gate.revokeSignupInvite(sr, "a@example.com", { admin: true }),
      (e) => e instanceof gate.SignupGateReadFailed);
    assert.deepEqual(writes, []);
  });

  it("the ensure door answers the failure by name, 503, and still gates on a real refusal", () => {
    const ws = src("workspace/index.ts");
    const at = ws.indexOf("let admit;\n      try {\n        admit = await canAdmitSignup(sr, email);");
    assert.ok(at > 0, "HARNESS: ensure's gate call moved");
    const arm = ws.slice(at, at + 700);
    assert.match(arm, /if \(!\(e instanceof SignupGateReadFailed\)\) throw e;/);
    assert.match(arm, /reason: "signup_gate_read_failed"[\s\S]{0,200}\}\), 503\);/);
    assert.match(arm, /return json\(inviteRequiredBlocked\(admit\.reason\), 403\);/);
  });
});

describe("executed: the employee grant does not measure what it could not read", () => {
  const agentRow = { id: "agent-1", workspace_id: "ws-1", display_name: "Maya", role_title: "Engineer", department_id: "dept-eng" };
  const skillRows = [{ skills: { id: "s1", slug: "ship", title: "Ship", trigger: "t", body: "b", status: "active", version: 1 } }];

  it("an unreadable agents row is UNKNOWN (granted: null), not a grant recorded as measured", async () => {
    const sr = stub({ agents: fails, employee_skills: skillRows });
    const out = await grant.readEmployeeGrant(sr, { workspaceId: "ws-1", missionId: "m-1", agentId: "agent-1", repo: null });
    assert.equal(out.employee, null);
    assert.equal(out.granted, null, "the skills were recorded as carried by an employee nobody could read");
    assert.deepEqual(out.carries, []);
  });

  it("and a readable one still travels with its grant", async () => {
    const sr = stub({ agents: [agentRow], employee_skills: skillRows });
    const out = await grant.readEmployeeGrant(sr, { workspaceId: "ws-1", missionId: "m-1", agentId: "agent-1", repo: null });
    assert.ok(out.employee);
    assert.ok(Array.isArray(out.granted) && out.granted.length === 1);
  });

  it("an unreadable step seq writes no step (it would land on top of seq 1) and says so", async () => {
    const writes = [];
    const sr = stub({ mission_steps: (q) => (q.op === "select" ? fails() : { data: null, error: null }), skill_carries: [] }, writes);
    const rec = await grant.recordEmployeeGrant(sr, {
      workspaceId: "ws-1", missionId: "m-1", hasEmployee: true, granted: [{ slug: "ship", version: 1 }], carries: [],
    });
    assert.deepEqual(writes.filter((w) => w.table === "mission_steps"), [], "a failed seq read drove an insert at seq 1");
    assert.equal(rec.step, false);
    /* CHANGED by the rework of audit F116: this pinned the database's own
     * sentence in `errors`, which report copies into the worker's response.
     * The failure is still named — by table and a fixed word — and the
     * sentence goes to the function log. */
    assert.deepEqual(rec.errors, ["mission_steps: seq_read_failed"]);
    assert.ok(!rec.errors.join(" ").includes(FAULT.message), rec.errors.join("; "));
  });
});

describe("executed: employee chat answers 503, not 'not in this workspace'", () => {
  it("an unreadable agents row is agent_read_failed, never the 404", async () => {
    const out = await chat.resolveWorkspaceAgent(stub({ agents: fails }), "ws-1", "agent-1");
    assert.equal(out.ok, false);
    assert.equal(out.status, 503);
    assert.equal(out.reason, "agent_read_failed");
    assert.doesNotMatch(out.error, /not found/);
  });

  it("the honest 404 survives beside it", async () => {
    const out = await chat.resolveWorkspaceAgent(stub({ agents: [] }), "ws-1", "agent-1");
    assert.equal(out.status, 404);
  });

  for (const [field, table, reason] of [
    ["mission_id", "missions", "mission_read_failed"],
    ["objective_id", "objectives", "objective_read_failed"],
    ["approval_id", "approvals", "approval_read_failed"],
  ]) {
    it(`an unreadable ${table} row behind an effect is ${reason}`, async () => {
      const out = await chat.verifyChatEffect(stub({ [table]: fails }), "ws-1", "agent-1", { [field]: "x-1" });
      assert.equal(out.ok, false);
      assert.equal(out.status, 503);
      assert.equal(out.reason, reason);
    });
  }

  it("the workspace door passes the reason through", () => {
    const ws = src("workspace/index.ts");
    assert.match(ws, /if \(!listed\.ok\) return json\(\{ error: listed\.error, \.\.\.\("reason" in listed && listed\.reason \? \{ reason: listed\.reason \} : \{\}\) \}/);
  });
});

describe("executed: a context pack is not compiled over a hop it could not read", () => {
  const SNAP = { seq: 3, digest: "b".repeat(64), state: fold.foldCompany({ missions: [], verdicts: [], objectives: [] }) };
  const base = () => ({ twin_snapshots: [SNAP], objectives: [{ id: "o1", department_id: "dept-eng" }], agents: [], approvals: [], policies: [], founder_rulings: [] });
  const mission = { id: "m4", goal: "g", objective_id: "o1", agent_id: "a1", repo: null };

  for (const table of ["objectives", "agents", "approvals"]) {
    it(`an unreadable ${table} hop is load_failed — not a pack for the wrong department, or a why_now of null`, async () => {
      const t = base();
      if (table === "agents") t.objectives = [{ id: "o1", department_id: null }]; // so the agent hop is reached
      t[table] = fails;
      const out = await packLoad.loadContextPack(stub(t), { workspaceId: "w1", mission });
      assert.equal(out.context_pack_status, "load_failed");
      assert.equal(out.context_pack, null);
    });
  }

  it("and with every hop readable the pack still compiles", async () => {
    const out = await packLoad.loadContextPack(stub(base()), { workspaceId: "w1", mission });
    assert.equal(out.context_pack_status, "compiled");
  });
});

/**
 * By source. Each `[file, code]` pair: the code is emitted in that handler,
 * and the read whose error it answers sits within 900 characters before it.
 */
describe("by source: the edge handlers refuse by name, beside the read", () => {
  /** True when SOME `reason: "<code>"` in the text has the read within the window before it. */
  const near = (text, code, pattern, window = 900) => {
    for (let at = text.indexOf(`reason: "${code}"`); at >= 0; at = text.indexOf(`reason: "${code}"`, at + 1)) {
      if (pattern.test(text.slice(Math.max(0, at - window), at))) return true;
    }
    return false;
  };
  const REPORT = src("report/index.ts");

  it("report: a failed mission read is mission_read_failed, 503 — never 'CLI mission not found'", () => {
    assert.ok(near(REPORT, "mission_read_failed", /function missionReadRefusal/));
    assert.match(REPORT, /\}, 503\);\n\}/);
    // Every by-id lookup and the queue read go through it.
    assert.equal((REPORT.match(/if \((?:missionErr|byIdErr|queueErr)\) return missionReadRefusal\(/g) || []).length, 6);
  });

  it("report: a failed heartbeat is lease_check_failed — never 'claim lease lost'", () => {
    assert.ok(near(REPORT, "lease_check_failed", /function leaseCheckRefusal/));
    assert.equal((REPORT.match(/if \(hbErr\) return leaseCheckRefusal\(hbErr/g) || []).length, 3);
    assert.doesNotMatch(REPORT, /const \{ data: hb \} = await/, "a heartbeat whose error is dropped reads as a lost lease");
  });

  it("report: a failed seq read writes no steps (steps_read_failed) and no citation or note", () => {
    assert.ok(near(REPORT, "steps_read_failed", /const \{ data: last, error: lastErr \} = await sr\s*\n\s*\.from\("mission_steps"\)/));
    assert.match(REPORT, /if \(lastErr\) \{\n\s*headRecorded = false;/);
    assert.match(REPORT, /if \(lastErr\) \{\n\s*timelineNoteError = /);
  });

  it("report: a failed repository read is repository_read_failed, and the run is handed back first", () => {
    assert.match(REPORT, /if \(regErr\) \{\n\s*await sr\.rpc\("release_mission_run"[\s\S]{0,300}reason: "repository_read_failed"/);
    assert.ok(near(REPORT, "repository_read_failed", /const \{ data: repoRow, error: repoErr \} = await sr\.from\("repositories"\)/));
  });

  it("report + verify: a degraded plane is not 'signed out'", () => {
    for (const f of ["report/index.ts", "verify/index.ts"]) {
      const s = src(f);
      const degraded = s.indexOf('if (auth.mode === "none" && auth.status) return json({ error: auth.error, reason: auth.reason }, auth.status);');
      const unauth = s.indexOf('if (auth.mode === "none") {');
      assert.ok(degraded > 0 && degraded < unauth, `${f} answers every auth failure 401`);
    }
    assert.match(src("_shared/auth.ts"), /if \(wsErr\) \{[\s\S]{0,300}status: 503,\s*\n\s*reason: "workspace_read_failed"/);
  });

  it("verify: a conflict whose row cannot be re-read is verdict_read_failed, not 'verdict write failed'", () => {
    assert.ok(near(src("verify/index.ts"), "verdict_read_failed", /error: existingErr \} = await sr\s*\n\s*\.from\("verdicts"\)/));
  });

  it("workspace: a refused social claim is post_claim_write_failed, not 'another tick has it'", () => {
    const ws = src("workspace/index.ts");
    assert.ok(near(ws, "post_claim_write_failed", /const \{ data: claimed, error: claimErr \} = await sr\.from\("social_post"\)/));
    assert.match(ws, /reason: "already_claimed_by_another_tick"/, "the real lost-race answer survives");
  });

  it("workspace: the reads that drove writes are branched on before the write", () => {
    const ws = src("workspace/index.ts");
    assert.match(ws, /for \(const sk of existingSkillsErr \? \[\] : planned\.plan\.skills\)/);
    assert.match(ws, /if \(existingErr\) continue;\n\s*if \(!existing\) \{\n\s*await sr\.from\("connections"\)\.insert/);
    assert.match(ws, /if \(priorScansErr\) \{\n\s*await sr\.rpc\("release_mission_run"/);
    assert.match(ws, /if \(dedupeRead\.error\) \{\n\s*await sr\.rpc\("release_mission_run"/);
    assert.match(ws, /if \(existingErr\) \{\n\s*await sr\.rpc\("release_mission_run"[\s\S]{0,300}could not read whether this objective's mission is already queued/);
  });

  it("billing: an unreadable workspace is 503 workspace_read_failed, not 404", () => {
    assert.ok(near(src("billing/index.ts"), "workspace_read_failed", /const \{ data: ws, error: wsErr \} = await sr\.from\("workspaces"\)/));
  });

  it("answer: an unreadable history withholds the Twin report instead of folding []", () => {
    const a = src("answer/index.ts");
    /* Audit F245: the fold now takes the newest answers plus the row just
     * written, and whether the read was cut; an unreadable history is still null. */
    assert.match(a, /const twin = historyErr \? null : twinAfterAnswer\(updated, \[\.\.\.recent, updated\], \{ historyCut \}\);/);
    assert.match(a, /twin_read_error: twinReadError/);
  });
});
