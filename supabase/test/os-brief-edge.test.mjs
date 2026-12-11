/**
 * N2 — Edge OS brief snapshot fields (unwired). Honesty: UNKNOWN / Not staffed / no PASS without a verdict.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const edge = await import(
  pathToFileURL(join(ROOT, "functions/_shared/os-brief-edge.ts")).href
);

const {
  buildOsBriefSnapshot,
  hiredEmployees,
  gradeMission,
  verifiedLine,
  NOT_STAFFED,
  UNVERIFIED,
  HEADCOUNT_SOURCE,
} = edge;

describe("buildOsBriefSnapshot — hired headcount", () => {
  it("unstaffed team: headcount 0 only when hiredEmployees is empty and source is named", () => {
    const snap = buildOsBriefSnapshot({ agents: [], missions: [] });
    assert.equal(hiredEmployees(snap.team).length, 0);
    assert.equal(snap.headcount, 0);
    assert.equal(snap.headcount_source, HEADCOUNT_SOURCE);
    assert.equal(snap.headcount_source, "hiredEmployees");
  });

  it("missing agents: omit headcount — never default 0", () => {
    const snap = buildOsBriefSnapshot({});
    assert.equal("headcount" in snap, false);
    assert.notEqual(snap.headcount, 0);
    assert.equal(snap.team, undefined);
  });

  it("executor-looking cards without hired:true are not headcount", () => {
    const snap = buildOsBriefSnapshot({
      agents: [{
        id: "ghost",
        display_name: "Ghost from a mission",
        status: "archived",
        hire_phase: "failed",
        department_id: "engineering",
      }],
    });
    assert.equal(hiredEmployees(snap.team).length, 0);
    assert.equal(snap.headcount, 0);
    assert.equal(snap.headcount_source, HEADCOUNT_SOURCE);
  });

  it("a hired Agent row counts once, with source", () => {
    const snap = buildOsBriefSnapshot({
      agents: [{
        id: "a1",
        display_name: "Ada",
        status: "active",
        hire_phase: "ready",
        department_id: "engineering",
      }],
    });
    assert.equal(snap.headcount, 1);
    assert.equal(snap.headcount_source, HEADCOUNT_SOURCE);
    assert.equal(hiredEmployees(snap.team).length, 1);
    assert.equal(hiredEmployees(snap.team)[0].agent_id, "a1");
  });
});

describe("buildOsBriefSnapshot — PASS / verified", () => {
  it("missing verdict → no PASS string (completed is the worker's report)", () => {
    const snap = buildOsBriefSnapshot({
      missions: [{ id: "m1", goal: "Ship auth", status: "completed" }],
    });
    const blob = JSON.stringify(snap);
    assert.equal(blob.includes("PASS"), false);
    const card = snap.mission_cards[0];
    assert.equal(card.verdict_label, UNVERIFIED);
    assert.equal(card.verdict_source, null);
    assert.equal(card.verified, null);
    assert.equal(card.verified_line, null);
    assert.equal(verifiedLine(card), null);
  });

  it("empty verdicts array still does not print PASS", () => {
    const snap = buildOsBriefSnapshot({
      missions: [{ id: "m1", status: "completed" }],
      verdicts: [],
    });
    assert.equal(JSON.stringify(snap).includes("PASS"), false);
  });

  it("PASS only when a Verdict row passed and is named as source", () => {
    /* Restated, not weakened (audit v2 F4, 2026-10-20): `verified: true` now
     * needs a PASS some credential other than the worker's vouches for, so the
     * control carries `attestation: "distinct_credential"`. A PASS without it
     * is worker-attested — supabase/test/a-pass-the-worker-graded-itself-is-not-verified.test.mjs. */
    const snap = buildOsBriefSnapshot({
      missions: [{ id: "m1", status: "completed" }],
      verdicts: [{ id: "v1", mission_id: "m1", passed: true, attempt: 1, attestation: "distinct_credential" }],
    });
    const card = snap.mission_cards[0];
    assert.equal(card.verdict_label, "PASS");
    assert.equal(card.verdict_source, "verdict");
    assert.equal(card.verified, true);
    assert.equal(card.verified_line, "PASS");
  });

  it("unbound passing verdict is not PASS", () => {
    const grade = gradeMission(
      { id: "m1", status: "completed" },
      { passed: true, unbound: true },
    );
    assert.equal(grade.verdict_label, UNVERIFIED);
    assert.notEqual(grade.verdict_label, "PASS");
    assert.equal(grade.verified, false);
    /* Restated, not weakened. This asserted `verdict_source: null` and
     * `verifiedLine(grade): null` — the shape of NOBODY HAVING LOOKED, which is
     * not what an unbound verdict is: a verifier ran and a row exists, and only
     * the chain behind it is missing. Grading that as silence is how the same
     * row came to print FAIL on the other branch (see
     * test/an-unbound-verdict-is-not-a-failed-mission.test.js). The intent this
     * test was written for — an unbound verdict is not PASS — is asserted above
     * and is untouched; the two lines below say the source is named and the
     * line is not a grade word. */
    assert.equal(grade.verdict_source, "verdict");
    assert.notEqual(verifiedLine(grade), "PASS");
    assert.notEqual(verifiedLine(grade), "FAIL");
  });

  it("PASS verdict on a failed/cancelled mission is not walk-away verified", () => {
    for (const status of ["failed", "cancelled"]) {
      const snap = buildOsBriefSnapshot({
        missions: [{ id: "m1", status }],
        verdicts: [{ id: "v1", mission_id: "m1", passed: true, attempt: 1 }],
      });
      const card = snap.mission_cards[0];
      assert.equal(card.verdict_label, "PASS", status);
      assert.equal(card.verdict_source, "verdict", status);
      assert.equal(card.verified, false, status);
      assert.equal(card.verified_line, "PASS · failed", status);
      assert.notEqual(card.verified_line, "PASS", status);
    }
    const live = gradeMission(
      { id: "1af99a8e-1d77-4b6a-95bf-398f0b377b0e", status: "failed" },
      { passed: true, unbound: false },
    );
    assert.equal(live.verified, false);
    assert.equal(verifiedLine(live), "PASS · failed");
  });
});

describe("buildOsBriefSnapshot — departments", () => {
  it("empty departments: Not staffed, not fake activity", () => {
    const snap = buildOsBriefSnapshot({ agents: [], missions: [] });
    const depts = snap.departments.departments;
    assert.ok(depts.length > 0);
    for (const d of depts) {
      assert.equal(d.staffed, false);
      assert.equal(d.headline, NOT_STAFFED);
      assert.equal(d.agents.length, 0);
      assert.equal(d.health, null);
      assert.doesNotMatch(d.headline, /in flight|working|Ready to staff|activity/i);
    }
    const blob = JSON.stringify(snap.departments);
    assert.doesNotMatch(blob, /Ready to staff/);
    assert.doesNotMatch(blob, /in flight/);
  });

  it("hired employee staffs only their department", () => {
    const snap = buildOsBriefSnapshot({
      agents: [{
        id: "a1",
        display_name: "Ada",
        status: "active",
        department_id: "engineering",
      }],
      missions: [],
    });
    const eng = snap.departments.departments.find((d) => d.id === "engineering");
    const marketing = snap.departments.departments.find((d) => d.id === "marketing");
    assert.equal(eng.staffed, true);
    assert.equal(eng.agents.length, 1);
    assert.equal(marketing.staffed, false);
    assert.equal(marketing.headline, NOT_STAFFED);
  });
});

describe("buildOsBriefSnapshot — memory, policies, truncation", () => {
  it("memory is omitted when approvals were not loaded", () => {
    const snap = buildOsBriefSnapshot({ agents: [] });
    assert.equal("memory" in snap, false);
  });

  it("answered approval becomes a memory row with provenance (or UNKNOWN fields as null)", () => {
    const snap = buildOsBriefSnapshot({
      approvals: [{
        id: "ap1",
        answered: true,
        answered_by: "human",
        answered_by_email: "founder@example.com",
        answered_at: "2026-08-13T12:00:00.000Z",
        question: "Approve staging deploy?",
        answer: "approve",
        mission_id: "m1",
      }],
    });
    assert.ok(Array.isArray(snap.memory));
    assert.ok(snap.memory.length >= 1);
    const row = snap.memory.find((m) => m.citations?.some?.((c) => c.id === "ap1"))
      || snap.memory[0];
    assert.equal(row.provenance.source_type, "approval");
    assert.equal(row.provenance.source_id, "ap1");
    assert.equal(row.provenance.formed_at_source, "Approval.answered_at");
    assert.equal(row.provenance.decided_by, "founder@example.com");
  });

  it("policies map rows; missing policies key is omitted not []", () => {
    assert.equal("policies" in buildOsBriefSnapshot({}), false);
    const snap = buildOsBriefSnapshot({
      policies: [{
        id: "p1",
        kind: "require_target",
        params: {},
        status: "active",
      }],
    });
    assert.equal(snap.policies.length, 1);
    assert.match(snap.policies[0].description, /Refuse to start/);
  });

  it("truncation flags: hit cap → truncated; under cap → not; missing collection omitted", () => {
    const under = buildOsBriefSnapshot({
      missions: [{ id: "m1" }],
      caps: { missions: 80 },
    });
    assert.equal(under.data_limits.missions_loaded, 1);
    assert.equal(under.data_limits.missions_cap, 80);
    assert.equal(under.data_limits.missions_truncated, false);
    assert.equal("agents_loaded" in under.data_limits, false);
    assert.notEqual(under.data_limits.agents_loaded, 0);

    const hit = buildOsBriefSnapshot({
      missions: Array.from({ length: 80 }, (_, i) => ({ id: `m${i}` })),
    });
    assert.equal(hit.data_limits.missions_truncated, true);

    const probed = buildOsBriefSnapshot({
      missions: Array.from({ length: 80 }, (_, i) => ({ id: `m${i}` })),
      probes: { missions: 81 },
    });
    assert.equal(probed.data_limits.missions_truncated, true);
  });
});

describe("N2 wired into os/brief", () => {
  it("workspace os/brief imports buildOsBriefSnapshot", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /os-brief-edge/);
    assert.match(src, /buildOsBriefSnapshot/);
    assert.doesNotMatch(src, /data_limits: \{ missions_cap: 80 \}/);
  });

  it("action brief carries mission_cards so Morning Brief can cite a Verdict", () => {
    const src = read("functions/workspace/index.ts");
    const briefBlock = src.slice(src.indexOf("const brief = {"), src.indexOf("if (action === \"founder_query\")"));
    assert.match(briefBlock, /snap\.mission_cards/);
    assert.match(briefBlock, /mission_cards: snap\.mission_cards/);
  });
});
