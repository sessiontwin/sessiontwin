/**
 * Edge OS brief — memory[] honesty (THE-COMPANY.md §22 / §38).
 *
 * Missing approvals → omit memory (never a silent []).
 * Loaded empty approvals → memory [] is a fact, with truncation flags named.
 * Do not invent organizational memory.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const edge = await import(
  pathToFileURL(join(ROOT, "functions/_shared/os-brief-edge.ts")).href
);

const {
  buildOsBriefSnapshot,
  organizationMemory,
  memoryWindowTruncated,
  memoryTruncationFlags,
  MEMORY_PRECEDENT_CAP,
  MEMORY_OUTCOME_CAP,
  MEMORY_ROW_CAP,
} = edge;

function humanApproval(i, extras = {}) {
  return {
    id: `ap${i}`,
    answered: true,
    answered_by: "human",
    answered_by_email: "founder@example.com",
    answered_at: `2026-08-13T12:${String(i).padStart(2, "0")}:00.000Z`,
    question: `Approve change ${i}?`,
    answer: "approve",
    mission_id: `m${i}`,
    ...extras,
  };
}

describe("os brief omits memory when the collection was not loaded", () => {
  it("no approvals key → no memory, no memory_loaded: 0", () => {
    const snap = buildOsBriefSnapshot({});
    assert.equal("memory" in snap, false);
    assert.equal(snap.memory, undefined);
    assert.notEqual(snap.memory, []);

    const agentsOnly = buildOsBriefSnapshot({ agents: [] });
    assert.equal("memory" in agentsOnly, false);
    assert.equal(agentsOnly.data_limits?.memory_loaded, undefined);
    assert.notEqual(agentsOnly.data_limits?.memory_loaded, 0);
    assert.equal("memory_truncated" in (agentsOnly.data_limits || {}), false);
  });

  it("organizationMemory is not called into an invented row list", () => {
    const rows = organizationMemory([], []);
    assert.deepEqual(rows, []);
    assert.equal(rows.length, 0);
    assert.equal(JSON.stringify(rows).includes("Your company remembers"), false);
  });
});

describe("os brief loaded empty memory is a fact, with flags", () => {
  it("approvals: [] → memory [] + memory_loaded 0 + not truncated", () => {
    const snap = buildOsBriefSnapshot({ approvals: [] });
    assert.equal("memory" in snap, true);
    assert.ok(Array.isArray(snap.memory));
    assert.equal(snap.memory.length, 0);
    assert.equal(snap.data_limits.memory_loaded, 0);
    assert.equal(snap.data_limits.memory_cap, MEMORY_ROW_CAP);
    assert.equal(snap.data_limits.memory_truncated, false);
  });

  it("one answered approval becomes a real row — not a fixture title", () => {
    const snap = buildOsBriefSnapshot({
      approvals: [humanApproval(1, { question: "Approve staging deploy?" })],
    });
    assert.ok(snap.memory.length >= 1);
    const precedent = snap.memory.find((m) => m.citations?.some?.((c) => c.id === "ap1"));
    assert.ok(precedent, "precedent row from the approval must exist");
    assert.equal(precedent.title, "Approve staging deploy?");
    assert.equal(precedent.provenance.source_id, "ap1");
    assert.equal(snap.data_limits.memory_truncated, false);
    assert.equal(snap.data_limits.memory_loaded, snap.memory.length);
  });
});

describe("os brief memory truncation flags", () => {
  it("precedent window overflow → memory_truncated", () => {
    const approvals = Array.from({ length: MEMORY_PRECEDENT_CAP + 1 }, (_, i) => humanApproval(i));
    assert.equal(memoryWindowTruncated(approvals, []), true);
    const snap = buildOsBriefSnapshot({ approvals });
    assert.equal(snap.data_limits.memory_truncated, true);
    assert.ok(snap.memory.length <= MEMORY_ROW_CAP);
    const precedents = snap.memory.filter((m) => m.type === "Precedent");
    assert.equal(precedents.length, MEMORY_PRECEDENT_CAP);
  });

  it("approvals hit loader cap → memory_truncated even if few answered", () => {
    const approvals = Array.from({ length: 40 }, (_, i) => ({
      id: `open${i}`,
      answered: false,
      question: `Pending ${i}?`,
    }));
    const snap = buildOsBriefSnapshot({ approvals });
    assert.equal(snap.memory.length, 0);
    assert.equal(snap.data_limits.approvals_truncated, true);
    assert.equal(snap.data_limits.memory_truncated, true);
    assert.equal(snap.data_limits.memory_loaded, 0);
  });

  it("under cap and under window → not truncated", () => {
    const snap = buildOsBriefSnapshot({
      approvals: [humanApproval(1)],
      caps: { approvals: 40 },
    });
    assert.equal(snap.data_limits.approvals_truncated, false);
    assert.equal(snap.data_limits.memory_truncated, false);
  });

  it("memoryTruncationFlags names loaded / cap / truncated", () => {
    const flags = memoryTruncationFlags({
      memory: [{ title: "Approve staging?" }],
      approvalsTruncated: false,
      windowTruncated: true,
    });
    assert.equal(flags.memory_loaded, 1);
    assert.equal(flags.memory_cap, MEMORY_ROW_CAP);
    assert.equal(flags.memory_truncated, true);
  });
});

/* The live close path (workspace advance → observeObjectiveClose) writes
 * `outcome_evidence` as an OBJECT `{ verdict_ids, approval_id, closed_by,
 * closed_at }`. Until 2026-08-21 organizationMemory demanded an `evidence`
 * ARRAY no writer ever wrote, so an achieved objective could never become
 * memory. These tests pin the branch to the shape the plane actually writes. */
function achievedObjective(extras = {}) {
  return {
    id: "o1",
    status: "achieved",
    statement: "Close the loop live",
    outcome_summary: "2 linked missions carry passing verdicts",
    outcome_evidence: {
      verdict_ids: ["v1", "v2"],
      approval_id: null,
      /* What a close on an independently verified PASS records (audit v2 F4,
       * `closeAttestationEvidence`). Without it the row is "Outcome achieved",
       * never "Outcome verified" — supabase/test/a-pass-the-worker-graded-
       * itself-is-not-verified.test.mjs pins that half. */
      attestation: "distinct_credential",
      closed_by: "advance-observe",
      closed_at: "2026-08-21T10:00:00.000Z",
    },
    updated_at: "2026-08-21T11:00:00.000Z",
    ...extras,
  };
}

describe("outcome memory fires from the shape the plane writes", () => {
  it("achieved + outcome_evidence.verdict_ids → an Outcome verified row citing the verdicts", () => {
    const rows = organizationMemory([], [achievedObjective()]);
    assert.equal(rows.length, 1);
    const m = rows[0];
    assert.equal(m.type, "Outcome verified");
    assert.match(m.title, /"Close the loop live" was achieved/);
    assert.equal(m.description, "2 linked missions carry passing verdicts");
    assert.deepEqual(m.citations, [
      { type: "verdict", id: "v1", mission_id: null },
      { type: "verdict", id: "v2", mission_id: null },
    ]);
    /* The stat counts the verdict rows cited — not "missions", which this
     * payload does not carry per verdict. */
    assert.equal(m.stat, "2 verdicts on file");
    assert.equal(m.provenance.source_type, "verdict");
    assert.equal(m.provenance.source_id, "v1");
  });

  it("the same row rides buildOsBriefSnapshot end to end", () => {
    const snap = buildOsBriefSnapshot({ approvals: [], objectives: [achievedObjective()] });
    const outcome = snap.memory.find((m) => m.type === "Outcome verified");
    assert.ok(outcome, "the achieved objective must reach memory");
    assert.equal(outcome.citations[0].id, "v1");
    assert.equal(snap.data_limits.memory_truncated, false);
  });

  it("achieved WITHOUT verdict_ids yields NO memory — never a softer claim", () => {
    for (const outcome_evidence of [
      undefined,
      null,
      {},
      { verdict_ids: [] },
      { verdict_ids: ["", "  ", null] },
      { verdict_ids: "v1" },
      ["v1"],
    ]) {
      const rows = organizationMemory([], [achievedObjective({ outcome_evidence })]);
      assert.deepEqual(rows, [], `outcome_evidence ${JSON.stringify(outcome_evidence)} must not become memory`);
    }
  });

  it("a non-achieved status with verdict_ids is not an outcome", () => {
    for (const status of ["open", "planning", "executing", "blocked", "failed", "cancelled", "completed"]) {
      assert.deepEqual(organizationMemory([], [achievedObjective({ status })]), []);
    }
  });

  it("the retired evidence-array shape no longer manufactures a row (no writer ever wrote that column)", () => {
    const rows = organizationMemory([], [achievedObjective({
      outcome_evidence: undefined,
      evidence: [{ type: "verdict", id: "v9" }],
    })]);
    assert.deepEqual(rows, []);
  });
});

describe("outcome memory provenance carries source + time, or says Unknown", () => {
  it("formed_at is outcome_evidence.closed_at, named as such", () => {
    const m = organizationMemory([], [achievedObjective()])[0];
    assert.equal(m.provenance.formed_at, "2026-08-21T10:00:00.000Z");
    assert.equal(m.provenance.formed_at_source, "Objective.outcome_evidence.closed_at");
  });

  it("missing closed_at falls back to updated_at, named as such", () => {
    const m = organizationMemory([], [
      achievedObjective({ outcome_evidence: { verdict_ids: ["v1"] } }),
    ])[0];
    assert.equal(m.provenance.formed_at, "2026-08-21T11:00:00.000Z");
    assert.equal(m.provenance.formed_at_source, "Objective.updated_at");
  });

  it("no time at all is Unknown — the pair nulls, no clock is invented", () => {
    const m = organizationMemory([], [
      achievedObjective({ outcome_evidence: { verdict_ids: ["v1"] }, updated_at: undefined }),
    ])[0];
    assert.equal(m.provenance.formed_at, null);
    assert.equal(m.provenance.formed_at_source, null);
    assert.equal(m.provenance.source_id, "v1");
  });

  it("outcome window overflow → memory_truncated, capped at MEMORY_OUTCOME_CAP", () => {
    const many = Array.from({ length: MEMORY_OUTCOME_CAP + 1 }, (_, i) => achievedObjective({ id: `o${i}` }));
    assert.equal(memoryWindowTruncated([], many), true);
    const snap = buildOsBriefSnapshot({ approvals: [], objectives: many });
    assert.equal(snap.data_limits.memory_truncated, true);
    assert.equal(snap.memory.filter((m) => m.type === "Outcome verified").length, MEMORY_OUTCOME_CAP);
  });

  it("objectives loaded but approvals NOT loaded → memory stays omitted", () => {
    const snap = buildOsBriefSnapshot({ objectives: [achievedObjective()] });
    assert.equal("memory" in snap, false);
  });
});
