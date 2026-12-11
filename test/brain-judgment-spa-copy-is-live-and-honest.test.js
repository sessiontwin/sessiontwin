/**
 * `src/lib/brain-judgment.js` is imported by `src/pages/OS.runtime.jsx` —
 * this is the copy the live SPA actually runs (`import { resolveHireFirstWork }
 * from "../lib/brain-judgment.js"`). `test/brain-judgment.test.js` grades
 * `base44/shared/brain-judgment.js` instead — a same-named trap, not a stand-in:
 * that file has no importer in `src/`, and this one has no test. A regression
 * in the SPA copy would ship silently.
 *
 * This is the SPA copy's own coverage — not a drift check (no
 * `a-client-copy-of-brain-judgment-must-not-quietly-drift` guard exists, so
 * the two files are free to diverge; nothing here asserts they match).
 *
 * Focus: §38 honesty properties `resolveHireFirstWork` and
 * `brainOptionsForObjective` promise in their own docstrings, exercised
 * against nulls, undefined, and malformed shapes — the exact "caller is
 * offline / API answered nothing" case `resolveHireFirstWork` exists to
 * handle (its whole job is deciding what to do when `connectionHealth` did
 * not load).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  brainOptionsForObjective,
  resolveHireFirstWork,
} from "../src/lib/brain-judgment.js";

describe("resolveHireFirstWork — never claims a machine is ready when connection health is unknown", () => {
  it("connectionHealth === null (never loaded) routes to Connections, not a queued mission", () => {
    const out = resolveHireFirstWork({
      executorUri: "cli://claude-code",
      cloudDispatched: false,
      connectionHealth: null,
    });
    assert.equal(out.action, "connections");
    assert.equal(out.reason, "cli_unlinked");
  });

  it("a connectionHealth payload missing its workspace key is treated the same as unlinked", () => {
    const out = resolveHireFirstWork({
      executorUri: "cli://claude-code",
      connectionHealth: {},
    });
    assert.equal(out.action, "connections");
  });

  it("linked but the worker is offline still refuses to enqueue", () => {
    const out = resolveHireFirstWork({
      executorUri: "cli://claude-code",
      connectionHealth: { workspace: { cli_linked: true, worker_online: false } },
    });
    assert.equal(out.action, "connections");
    assert.equal(out.reason, "worker_offline");
  });

  it("linked AND online enqueues — the one path that actually queues machine work", () => {
    const out = resolveHireFirstWork({
      executorUri: "cli://claude-code",
      connectionHealth: { workspace: { cli_linked: true, worker_online: true } },
    });
    assert.equal(out.action, "enqueue");
    assert.equal(out.reason, "worker_online");
  });

  it("a cloud-dispatched hire with a non-cli executor needs no machine at all", () => {
    const out = resolveHireFirstWork({
      executorUri: "cloud://sessiontwin",
      cloudDispatched: true,
      connectionHealth: null,
    });
    assert.equal(out.action, "none");
    assert.equal(out.reason, "cloud_dispatched");
  });

  it("no args at all — every field defaulted — does not throw", () => {
    assert.doesNotThrow(() => resolveHireFirstWork());
    assert.equal(resolveHireFirstWork().action, "connections");
  });

  it("a garbage connectionHealth shape (string, number, array) does not throw", () => {
    for (const connectionHealth of ["x", 42, [], true]) {
      assert.doesNotThrow(() => resolveHireFirstWork({ connectionHealth }));
      assert.equal(resolveHireFirstWork({ connectionHealth }).action, "connections");
    }
  });
});

describe("brainOptionsForObjective — never invents an option the ledger did not carry", () => {
  it("no objectiveId returns nothing", () => {
    assert.deepEqual(brainOptionsForObjective(null, [{ objective_id: "o1" }]), []);
    assert.deepEqual(brainOptionsForObjective(undefined, []), []);
  });

  it("no deliberations, or a non-array deliberations, returns nothing rather than throwing", () => {
    assert.deepEqual(brainOptionsForObjective("o1"), []);
    for (const deliberations of [null, undefined, "x", 42, {}]) {
      assert.doesNotThrow(() => brainOptionsForObjective("o1", deliberations));
      assert.deepEqual(brainOptionsForObjective("o1", deliberations), []);
    }
  });

  it("only a founder_judgment_required row with real options counts", () => {
    const rows = [
      { objective_id: "o1", decision: "auto", options: [{ option: "A" }] },
      { objective_id: "o2", decision: "founder_judgment_required", options: [{ option: "B" }] },
      { objective_id: "o1", decision: "founder_judgment_required", options: [] },
    ];
    assert.deepEqual(brainOptionsForObjective("o1", rows), []);
  });

  it("picks the latest deliberation and drops blank option text", () => {
    const rows = [
      {
        objective_id: "o1",
        decision: "founder_judgment_required",
        created_date: "2026-01-01T00:00:00Z",
        options: [{ option: "old" }],
      },
      {
        objective_id: "o1",
        decision: "founder_judgment_required",
        created_date: "2026-06-01T00:00:00Z",
        options: [{ option: "  " }, { option: "Ship it", why: "least risky" }],
      },
    ];
    const out = brainOptionsForObjective("o1", rows);
    assert.equal(out.length, 1);
    assert.equal(out[0].label, "Ship it");
    assert.equal(out[0].why, "least risky");
    assert.equal(out[0].target, "Ship it");
  });
});
