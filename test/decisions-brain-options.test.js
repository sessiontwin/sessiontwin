/**
 * Decisions / Needs You — options from rows, not theater.
 *
 * THE-COMPANY.md §17 (one Judgment queue) · §38 (no fiction).
 *
 * Mutation: hardcode three fake decisions, invent bottlenecks, mint 18
 * department cards, treat silent defer as a decision, or replace the empty
 * state with fake urgency → this file goes red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { brainOptionsForObjective as base44Options } from "../base44/shared/brain-judgment.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

const EDGE_SRC = join(ROOT, "supabase/functions/_shared/brain-judgment-edge.ts");

const edge = await import(pathToFileURL(EDGE_SRC).href);
const VIEW = read("src/components/os/views/DecisionsView.jsx");
const EDGE = read("supabase/functions/_shared/brain-judgment-edge.ts");

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

const viewCode = stripComments(VIEW);
const edgeCode = stripComments(EDGE);

const FAKE_THREE_TITLES = [
  "Pick a bottleneck",
  "Approve the campaign",
  "Hire a growth lead",
];

describe("brain-judgment-edge is importable", () => {
  it("exports the Base44 port and the ride helper", () => {
    assert.equal(typeof edge.brainOptionsForObjective, "function");
    assert.equal(typeof edge.optionsFromApprovalRow, "function");
    assert.equal(typeof edge.rideBrainOptionsOnItems, "function");
    assert.equal(typeof edge.resolveHireFirstWork, "function");
    assert.equal(edge.FOUNDER_JUDGMENT_REQUIRED, "founder_judgment_required");
  });
});

describe("options come from deliberation / approval rows", () => {
  it("returns empty when no founder_judgment_required options exist", () => {
    assert.deepEqual(edge.brainOptionsForObjective("o1", []), []);
    assert.deepEqual(edge.brainOptionsForObjective("o1", [{
      objective_id: "o1",
      decision: "proceed",
      options: [{ option: "invented bottleneck" }],
    }]), []);
    assert.deepEqual(edge.brainOptionsForObjective("", [{
      objective_id: "o1",
      decision: "founder_judgment_required",
      options: [{ option: "no id" }],
    }]), []);
  });

  it("takes the latest founder_judgment_required options — including created_at", () => {
    const opts = edge.brainOptionsForObjective("o1", [
      {
        objective_id: "o1",
        decision: "founder_judgment_required",
        created_date: "2026-08-01T00:00:00.000Z",
        options: [{ option: "Old candidate" }],
      },
      {
        objective_id: "o1",
        decision: "founder_judgment_required",
        created_at: "2026-08-10T00:00:00.000Z",
        options: [
          { option: 'Address "no_execution_capacity" — no machine is linked', why: "rows" },
        ],
      },
    ]);
    assert.equal(opts.length, 1);
    assert.match(opts[0].target, /no_execution_capacity/);
    assert.equal(opts[0].why, "rows");
  });

  it("matches the Base44 helper on the same deliberation rows", () => {
    const rows = [{
      objective_id: "o1",
      decision: "founder_judgment_required",
      created_date: "2026-08-11T00:00:00.000Z",
      options: [{ option: "Hire someone who can do the work", why: "cited" }],
    }];
    assert.deepEqual(
      edge.brainOptionsForObjective("o1", rows),
      base44Options("o1", rows),
    );
  });

  it("approval options are the row — never invented approve/deny", () => {
    assert.deepEqual(edge.optionsFromApprovalRow({}), []);
    assert.deepEqual(edge.optionsFromApprovalRow({ options: [] }), []);
    assert.deepEqual(edge.optionsFromApprovalRow(null), []);
    assert.deepEqual(edge.optionsFromApprovalRow({ options: ["ship", "wait"] }), ["ship", "wait"]);
    assert.notDeepEqual(edge.optionsFromApprovalRow({}), ["approve", "deny"]);
  });
});

describe("silent defer is not a decision", () => {
  it("proceed / no_action / wait / insufficient_evidence / defer mint no options", () => {
    for (const decision of edge.SILENT_DEFER_DECISIONS) {
      assert.equal(edge.isSilentDeferDecision(decision), true);
      assert.deepEqual(edge.brainOptionsForObjective("o1", [{
        objective_id: "o1",
        decision,
        options: [{ option: "Should stay silent" }],
      }]), []);
    }
  });

  it("founder_judgment_required is the only decision that yields options", () => {
    assert.equal(edge.isFounderJudgmentDecision("founder_judgment_required"), true);
    assert.equal(edge.isFounderJudgmentDecision("proceed"), false);
  });
});

describe("rideBrainOptionsOnItems never mints cards", () => {
  const deliberation = {
    objective_id: "o1",
    decision: "founder_judgment_required",
    created_date: "2026-08-11T00:00:00.000Z",
    options: [{ option: "Name a target" }],
  };

  it("empty judgment stays empty even when deliberations exist", () => {
    assert.deepEqual(edge.rideBrainOptionsOnItems([], [deliberation]), []);
    assert.deepEqual(edge.rideBrainOptionsOnItems(null, [deliberation]), []);
  });

  it("does not invent an item for an objective that is not already on the queue", () => {
    const items = edge.rideBrainOptionsOnItems(
      [{ id: "approval:a1", kind: "approval", approval_id: "a1" }],
      [deliberation],
    );
    assert.equal(items.length, 1);
    assert.equal(items[0].brain_options, undefined);
  });

  it("rides options onto an existing objective card only", () => {
    const items = edge.rideBrainOptionsOnItems(
      [{ id: "objective:o1", kind: "objective", objective_id: "o1" }],
      [deliberation],
    );
    assert.equal(items.length, 1);
    assert.equal(items[0].brain_options.length, 1);
    assert.equal(items[0].pattern, "brain_direction");
    assert.equal(items[0].cta, "pick_target");
  });

  it("eighteen department-shaped deliberations do not become eighteen cards", () => {
    const depts = Array.from({ length: 18 }, (_, i) => ({
      objective_id: `dept-${i}`,
      decision: "founder_judgment_required",
      options: [{ option: `Staff department ${i}` }],
    }));
    assert.equal(edge.rideBrainOptionsOnItems([], depts).length, 0);
    assert.equal(edge.rideBrainOptionsOnItems(
      [{ id: "objective:o1", kind: "objective", objective_id: "o1" }],
      depts,
    ).length, 1);
  });
});

describe("DecisionsView — honest empty, no theater", () => {
  it("empty Needs You says Nothing needs you — not fake urgency", () => {
    assert.match(VIEW, /Nothing needs you/);
    assert.doesNotMatch(viewCode, /Inbox clear/);
    assert.doesNotMatch(viewCode, /The company is handling the rest/);
    assert.doesNotMatch(viewCode, /3 decision/);
    assert.doesNotMatch(viewCode, /Needs You · 3/);
  });

  it("missing judgment is Unknown, not an all-clear", () => {
    assert.match(VIEW, /needsYouCount/);
    assert.match(VIEW, /UNKNOWN/);
    assert.match(VIEW, /queueUnknown/);
  });

  it("renders judgment.items and brain_options from the item — not a canned list", () => {
    assert.match(VIEW, /itemsFromJudgment|judgment\?\.items/);
    assert.match(VIEW, /brain_options/);
    assert.match(VIEW, /optionsOnItem|d\.options/);
    assert.doesNotMatch(viewCode, /decisionOptions/);
  });

  it("fails if three fake decisions are hardcoded", () => {
    assert.doesNotMatch(
      viewCode,
      /FALLBACK_DECISIONS|DEMO_DECISIONS|SAMPLE_DECISIONS|FAKE_DECISIONS|MOCK_DECISIONS/,
    );
    assert.doesNotMatch(
      viewCode,
      /\[\s*\{[^}\n]*title:[^}\n]*\}[\s\S]{0,400}\{\s*[^}\n]*title:[^}\n]*\}[\s\S]{0,400}\{\s*[^}\n]*title:/,
    );
    for (const title of FAKE_THREE_TITLES) {
      assert.doesNotMatch(viewCode, new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }
  });

  it("does not mint 18 department cards", () => {
    assert.doesNotMatch(viewCode, /DEPARTMENT_IDENTITY/);
    assert.doesNotMatch(viewCode, /departments\.map/);
    assert.doesNotMatch(viewCode, /for\s*\(\s*let\s+i\s*=\s*0;\s*i\s*<\s*18/);
  });
});

describe("edge module does not invent bottlenecks", () => {
  it("does not call identifyBottleneck or hardcode three candidates", () => {
    assert.doesNotMatch(edgeCode, /identifyBottleneck/);
    assert.doesNotMatch(edgeCode, /no_execution_capacity/);
    assert.doesNotMatch(edgeCode, /not_staffed/);
    assert.doesNotMatch(
      edgeCode,
      /\[\s*\{[^}\n]*option:[^}\n]*\}[\s\S]{0,400}\{\s*[^}\n]*option:[^}\n]*\}[\s\S]{0,400}\{\s*[^}\n]*option:/,
    );
  });
});
