/**
 * brain-judgment has two copies: base44/shared/brain-judgment.js (read by the
 * frozen base44 plane: os-brief, deferred-cli-first-work, workspace/entry.js)
 * and src/lib/brain-judgment.js (the one the SPA runs: OS.runtime.jsx,
 * Formation.jsx). This file used to grade only the base44 copy, so a defect in
 * the copy the founder actually runs left it green (debt S7). The behaviours
 * both copies promise are now run against both. What only the SPA copy does
 * (non-array deliberations, `serverFirstWork`, `hireFirstWorkStart`) is graded
 * in test/brain-judgment-spa-copy-is-live-and-honest.test.js and
 * supabase/test/a-hire-queues-its-first-work-once.test.mjs.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as B44 from "../base44/shared/brain-judgment.js";
import * as SPA from "../src/lib/brain-judgment.js";
import { buildJudgmentQueue } from "../base44/shared/os-brief.js";

const COPIES = [
  ["base44/shared/brain-judgment.js", B44],
  ["src/lib/brain-judgment.js", SPA],
];

for (const [copy, { brainOptionsForObjective }] of COPIES) describe(`brainOptionsForObjective (${copy})`, () => {
  it("returns empty when no deliberation carries options", () => {
    assert.deepEqual(brainOptionsForObjective("o1", []), []);
    assert.deepEqual(brainOptionsForObjective("o1", [{
      objective_id: "o1",
      decision: "proceed",
      options: [{ option: "should not appear" }],
    }]), []);
  });

  it("takes the latest founder_judgment_required options", () => {
    const opts = brainOptionsForObjective("o1", [
      {
        objective_id: "o1",
        decision: "founder_judgment_required",
        created_date: "2026-08-01T00:00:00.000Z",
        options: [{ option: "Old candidate" }],
      },
      {
        objective_id: "o1",
        decision: "founder_judgment_required",
        created_date: "2026-08-10T00:00:00.000Z",
        options: [
          { option: 'Address "no_execution_capacity" — no machine is linked', why: "rows" },
        ],
      },
    ]);
    assert.equal(opts.length, 1);
    assert.match(opts[0].target, /no_execution_capacity/);
    assert.equal(opts[0].why, "rows");
  });
});

describe("buildJudgmentQueue + brain options", () => {
  it("rides Brain options on the existing no_target Needs You card", () => {
    const q = buildJudgmentQueue({
      missions: [],
      approvals: [],
      objectives: [{
        id: "o1",
        status: "blocked",
        blocked_reason: "no_target",
        statement: "Grow the company",
      }],
      plans: [],
      deliberations: [{
        objective_id: "o1",
        decision: "founder_judgment_required",
        created_date: "2026-08-11T00:00:00.000Z",
        options: [
          { option: 'Address "not_staffed" — nobody is hired who could do the work' },
        ],
      }],
    });
    const item = q.items.find((i) => i.objective_id === "o1");
    assert.ok(item);
    assert.equal(item.pattern, "brain_direction");
    assert.equal(item.cta, "pick_target");
    assert.equal(item.brain_options.length, 1);
    assert.match(item.brain_options[0].label, /not_staffed/);
  });

  it("does not invent Brain cards when the Super Agent has not blocked", () => {
    const q = buildJudgmentQueue({
      missions: [],
      approvals: [],
      objectives: [{
        id: "o1",
        status: "planning",
        statement: "Grow",
      }],
      deliberations: [{
        objective_id: "o1",
        decision: "founder_judgment_required",
        options: [{ option: "Should stay off the queue" }],
      }],
    });
    assert.equal(q.items.length, 0);
  });
});

for (const [copy, { resolveHireFirstWork }] of COPIES) describe(`resolveHireFirstWork (${copy})`, () => {
  it("enqueues only when the worker is online", () => {
    assert.equal(resolveHireFirstWork({
      executorUri: "cli://claude-code",
      connectionHealth: { workspace: { cli_linked: true, worker_online: true } },
    }).action, "enqueue");

    assert.equal(resolveHireFirstWork({
      executorUri: "cli://claude-code",
      connectionHealth: { workspace: { cli_linked: true, worker_online: false } },
    }).action, "connections");

    assert.equal(resolveHireFirstWork({
      executorUri: "cli://claude-code",
      connectionHealth: { workspace: { cli_linked: false, worker_online: false } },
    }).reason, "cli_unlinked");

    assert.equal(resolveHireFirstWork({
      executorUri: "agent://worker",
      cloudDispatched: true,
      connectionHealth: { workspace: { cli_linked: true, worker_online: true } },
    }).action, "none");
  });
});
