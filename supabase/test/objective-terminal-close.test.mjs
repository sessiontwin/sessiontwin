/**
 * U4 — no objective could ever reach a terminal state on the live plane.
 *
 * Measured 2026-08-21: grep -rn 'from("objectives")' across supabase/functions
 * showed the ONLY status update wrote "executing" (workspace advance). A
 * mission with an independent PASS Verdict never closed the objective that
 * spawned it; observeObjectiveAdvance skipped it forever. Nothing finished.
 *
 * These tests pin the fix and FAIL against the pre-fix sources (mutation
 * proof: observeObjectiveClose did not exist, advance never read verdicts,
 * and the schema did not admit 'achieved'):
 *   · observeObjectiveClose closes ONLY from evidence — a verdicts row for
 *     "achieved", a founder-denied recovery escalation for "failed".
 *   · the advance block wires the decision to the objectives row with the
 *     evidence recorded (outcome_evidence / outcome_summary).
 *   · the migration makes 'achieved' legal without stranding any old status.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "functions/_shared/super-agent-observe-edge.ts");
const obs = await import(pathToFileURL(SRC).href);
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const PASS_VERDICT = { id: "v1", mission_id: "m1", passed: true };
const DENIED = {
  id: "ap-deny",
  pattern: obs.escalationPattern(obs.RECOVERY_EXHAUSTED),
  answer: "deny",
  // Theirs: only answered_by "human" closes an objective failed (audit F65).
  answered_by: "human",
  answered_at: "2026-08-21T10:00:00Z",
};

describe("observeObjectiveClose — evidence or nothing", () => {
  it("exists — before 2026-08-21 no code path could end an objective", () => {
    assert.equal(typeof obs.observeObjectiveClose, "function");
  });

  it("PASS Verdict on this objective's mission → achieved, verdict ids recorded", () => {
    const out = obs.observeObjectiveClose(
      [{ id: "m1", status: "completed" }],
      [PASS_VERDICT],
    );
    assert.equal(out.action, "close");
    assert.equal(out.to, "achieved");
    assert.deepEqual(out.verdict_ids, ["v1"]);
    assert.equal(out.approval_id, null);
    assert.match(out.why, /PASS Verdict/);
  });

  it("PASS Verdict but a mission still in flight → no close", () => {
    const out = obs.observeObjectiveClose(
      [{ id: "m1", status: "completed" }, { id: "m2", status: "running" }],
      [PASS_VERDICT],
    );
    assert.equal(out.action, "none");
    assert.match(out.why, /in flight/);
    const verifying = obs.observeObjectiveClose(
      [{ id: "m1", status: "completed" }, { id: "m2", status: "verifying" }],
      [PASS_VERDICT],
    );
    assert.equal(verifying.action, "none");
  });

  it("worker completed with NO verdict → stays open (worker report is not evidence)", () => {
    const out = obs.observeObjectiveClose([{ id: "m1", status: "completed" }], []);
    assert.equal(out.action, "none");
  });

  it("passed must be strictly true — string/number/false are not a PASS", () => {
    for (const passed of ["true", 1, false, null, undefined]) {
      const out = obs.observeObjectiveClose(
        [{ id: "m1", status: "completed" }],
        [{ id: "v1", mission_id: "m1", passed }],
      );
      assert.equal(out.action, "none", `passed=${String(passed)} must not close`);
    }
  });

  it("a verdict keyed to some OTHER objective's mission proves nothing here", () => {
    const out = obs.observeObjectiveClose(
      [{ id: "m1", status: "completed" }],
      [{ id: "v9", mission_id: "m-foreign", passed: true }],
    );
    assert.equal(out.action, "none");
  });

  it("all failed + founder DENIED the recovery escalation → failed, approval id recorded", () => {
    const out = obs.observeObjectiveClose(
      [{ id: "m1", status: "failed" }, { id: "m2", status: "refused" }],
      [],
      { answeredEscalations: [DENIED] },
    );
    assert.equal(out.action, "close");
    assert.equal(out.to, "failed");
    assert.deepEqual(out.verdict_ids, []);
    assert.equal(out.approval_id, "ap-deny");
    assert.match(out.why, /denied/);
  });

  it("all failed but NO answered escalation → stays open (no auto-fail on a guess)", () => {
    const out = obs.observeObjectiveClose(
      [{ id: "m1", status: "failed" }, { id: "m2", status: "failed" }],
      [],
    );
    assert.equal(out.action, "none");
    assert.match(out.why, /founder/);
  });

  it("approve keeps it open; latest answer wins in both directions", () => {
    const approve = { ...DENIED, id: "ap-ok", answer: "approve" };
    const approved = obs.observeObjectiveClose(
      [{ id: "m1", status: "failed" }, { id: "m2", status: "failed" }],
      [],
      { answeredEscalations: [approve] },
    );
    assert.equal(approved.action, "none");

    // deny then approve — the founder changed their mind: stays open.
    const denyThenApprove = obs.observeObjectiveClose(
      [{ id: "m1", status: "failed" }, { id: "m2", status: "failed" }],
      [],
      {
        answeredEscalations: [
          { ...DENIED, answered_at: "2026-08-21T09:00:00Z" },
          { ...approve, answered_at: "2026-08-21T11:00:00Z" },
        ],
      },
    );
    assert.equal(denyThenApprove.action, "none");

    // approve then deny — the founder said stop: fail closed.
    const approveThenDeny = obs.observeObjectiveClose(
      [{ id: "m1", status: "failed" }, { id: "m2", status: "failed" }],
      [],
      {
        answeredEscalations: [
          { ...approve, answered_at: "2026-08-21T09:00:00Z" },
          { ...DENIED, answered_at: "2026-08-21T11:00:00Z" },
        ],
      },
    );
    assert.equal(approveThenDeny.action, "close");
    assert.equal(approveThenDeny.to, "failed");
  });

  it("a denied NON-super-agent approval (e.g. policy hold) cannot fail an objective", () => {
    const out = obs.observeObjectiveClose(
      [{ id: "m1", status: "failed" }, { id: "m2", status: "failed" }],
      [],
      { answeredEscalations: [{ ...DENIED, pattern: "policy:p1" }] },
    );
    assert.equal(out.action, "none");
  });

  it("a PASS Verdict outranks a denial — verified success is not thrown away", () => {
    const out = obs.observeObjectiveClose(
      [{ id: "m1", status: "completed" }, { id: "m2", status: "failed" }],
      [PASS_VERDICT],
      { answeredEscalations: [DENIED] },
    );
    assert.equal(out.action, "close");
    assert.equal(out.to, "achieved");
  });

  it("no missions → nothing to grade (empty objectives are never auto-closed)", () => {
    assert.equal(obs.observeObjectiveClose([], []).action, "none");
    assert.equal(obs.observeObjectiveClose(null, null).action, "none");
  });

  it("unrecognized mission status is UNKNOWN — refuse to grade", () => {
    const out = obs.observeObjectiveClose(
      [{ id: "m1", status: "queued" }],
      [],
      { answeredEscalations: [DENIED] },
    );
    assert.equal(out.action, "none");
    assert.match(out.why, /unrecognized/);
  });
});

describe("advance wiring — the decision reaches the objectives row", () => {
  const src = read("functions/workspace/index.ts");

  it("advance reads verdicts for the objective's missions before deciding", () => {
    assert.match(src, /observeObjectiveClose/);
    assert.match(src, /select\("id, mission_id, passed"\)/);
    assert.match(src, /\.in\("mission_id", linkedIds\)/);
  });

  it("a verdicts read error refuses to grade — UNKNOWN is not FAIL", () => {
    assert.match(src, /verdictReadErr \? null :/);
    /* Restated, not weakened: the guard now also refuses a truncated MISSION
     * window, because "achieved" requires that nothing is still running and a
     * running mission can be one of the rows a full window could not see. The
     * assertion this test is named for — a null verdict read does not grade —
     * is what is checked, in whatever guard the close sits behind. */
    assert.match(src, /if \(verdictRowsForClose && /);
    assert.match(src, /const closeDecision = observeObjectiveClose\(/);
  });

  it("the close writes the decision's status with the evidence on the row", () => {
    assert.match(src, /status: closeDecision\.to/);
    assert.match(src, /outcome_summary: closeDecision\.why/);
    assert.match(src, /outcome_evidence/);
    assert.match(src, /verdict_ids: closeDecision\.verdict_ids/);
    assert.match(src, /approval_id: closeDecision\.approval_id/);
    // Guarded CAS: only an open-status row may be closed, workspace-scoped.
    assert.match(
      src,
      /status: closeDecision\.to[\s\S]{0,600}\.eq\("workspace_id", workspaceId\)[\s\S]{0,80}\.in\("status", OPEN\)/,
    );
  });

  it("no literal terminal status is ever written — evidence picks the word", () => {
    assert.doesNotMatch(src, /status:\s*["']achieved["']/);
    assert.doesNotMatch(src, /status:\s*["']completed["']/);
  });

  it("advance loads the founder's ANSWERED escalations, not only open ones", () => {
    assert.match(src, /answeredApprovals/);
    assert.match(
      src,
      /answeredApprovals[\s\S]{0,400}eq\("answered", true\)/,
    );
  });

  it("a schema refusal lands in blocked and names the migration", () => {
    assert.match(src, /20260821090000_objective_terminal_close\.sql/);
    assert.match(src, /missing: "terminal close"/);
  });
});

describe("migration — the schema can finally say 'achieved'", () => {
  const sql = read("migrations/20260821090000_objective_terminal_close.sql");

  it("admits 'achieved' and keeps every previously legal status", () => {
    assert.match(sql, /'achieved'/);
    for (const s of ["open", "planning", "executing", "blocked", "completed", "failed", "cancelled"]) {
      assert.match(sql, new RegExp(`'${s}'`), `status '${s}' must stay legal`);
    }
  });

  it("adds the evidence columns the close writes", () => {
    assert.match(sql, /outcome_summary text/);
    assert.match(sql, /outcome_evidence jsonb/);
    assert.match(sql, /add column if not exists/);
  });
});
