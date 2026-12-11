/**
 * Company Brain Edge — order + record only (wired into advance persist).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "functions/_shared/company-brain-edge.ts");
const brain = await import(pathToFileURL(SRC).href);

function assertHonestRecord(out) {
  assert.ok(Array.isArray(out.order));
  assert.equal(typeof out.decision, "string");
  assert.equal(typeof out.why, "string");
  assert.ok(Array.isArray(out.citations));
  assert.equal("status" in out, false, "Brain record must not emit a status field");
  assert.notEqual(out.decision, "PASS");
  assert.notEqual(out.decision, "completed");
  assert.ok(
    brain.BRAIN_DECISION_VALUES.includes(out.decision),
    `decision must be a BRAIN_DECISIONS value, got ${out.decision}`,
  );
  const blob = JSON.stringify(out);
  assert.equal(blob.includes('"status":"completed"'), false);
  assert.equal(/\bPASS\b/.test(blob), false);
}

describe("company-brain-edge (order + record only)", () => {
  it("no objectives → honest skip / empty order", () => {
    for (const input of [
      {},
      { objectives: [], missions: [] },
      { objectives: null, missions: null },
      { objectives: [{ id: "done", status: "achieved" }], missions: [] },
      { objectives: [{ id: "done-db", status: "completed" }], missions: [] },
      { objectives: [{ id: "x", status: "failed" }, { id: "y", status: "cancelled" }] },
    ]) {
      const out = brain.tickCompanyBrainEdge(input);
      assert.deepEqual(out.order, []);
      assert.equal(out.decision, brain.BRAIN_DECISIONS.NO_ACTION);
      assert.match(out.why, /honest skip/i);
      assert.match(out.why, /no open objectives/i);
      assertHonestRecord(out);
    }
  });

  it("DB status completed is terminal — not ordered as open", () => {
    const out = brain.tickCompanyBrainEdge({
      objectives: [
        { id: "closed", status: "completed" },
        { id: "live", status: "executing" },
      ],
      missions: [],
    });
    assert.deepEqual(out.order, ["live"]);
    assert.equal(out.order.includes("closed"), false);
    assertHonestRecord(out);
  });

  it("one open objective + no machine_queue mission → order includes that id", () => {
    const out = brain.tickCompanyBrainEdge({
      objectives: [{ id: "obj-1", status: "planning", statement: "Ship the tax rounding fix" }],
      missions: [{ id: "m-other", kind: "cli", status: "running" }],
    });
    assert.ok(out.order.includes("obj-1"));
    assert.equal(out.decision, brain.BRAIN_DECISIONS.PROCEED);
    assert.match(out.why, /does not create a mission/i);
    assert.ok(out.citations.includes("objective:obj-1"));
    assertHonestRecord(out);
  });

  it("never emits status completed/PASS", () => {
    const cases = [
      { objectives: [], missions: [] },
      { objectives: [{ id: "obj-1", status: "planning" }], missions: [] },
      {
        objectives: [{ id: "obj-1", status: "executing" }],
        missions: [{ id: "m-1", kind: "machine_queue", status: "completed" }],
      },
      {
        objectives: [{ id: "done", status: "achieved" }],
        missions: [{ id: "m-done", kind: "machine_queue", status: "completed" }],
      },
    ];
    for (const input of cases) {
      assertHonestRecord(brain.tickCompanyBrainEdge(input));
    }

    const src = readFileSync(SRC, "utf8");
    assert.doesNotMatch(src, /decision:\s*["']PASS["']/);
    assert.doesNotMatch(src, /status:\s*["']completed["']/);
    assert.match(src, /cannot create a mission/);
    assert.doesNotMatch(src, /\bfetch\s*\(/);
  });

  it("deliberation row records order and never mints founder options", () => {
    const row = brain.brainDeliberationRow("ws-1", {
      order: ["obj-live", "obj-next"],
      decision: "proceed",
      why: "Open objective(s) ordered. The Brain records the order only — it does not create a mission.",
      citations: ["objective:obj-live"],
    });
    assert.equal(row.workspace_id, "ws-1");
    assert.equal(row.objective_id, "obj-live");
    assert.deepEqual(row.order_ids, ["obj-live", "obj-next"]);
    assert.deepEqual(row.options, []);
    assert.equal(row.schema, brain.COMPANY_BRAIN_SCHEMA);
    assert.equal("status" in row, false);
    assert.equal("mission_id" in row, false);
    assert.notEqual(row.decision, "PASS");
  });

  it("cites only in-flight or recent failed missions for open objectives", () => {
    const out = brain.tickCompanyBrainEdge({
      objectives: [{ id: "live", status: "executing" }],
      missions: [
        { id: "old-other", kind: "machine_queue", status: "failed", objective_id: "other" },
        { id: "done", kind: "machine_queue", status: "completed", objective_id: "live" },
        { id: "fail-1", kind: "machine_queue", status: "failed", objective_id: "live" },
        { id: "cli", kind: "cli", status: "running", objective_id: "live" },
      ],
    });
    assert.deepEqual(out.order, ["live"]);
    assert.ok(out.citations.includes("objective:live"));
    assert.ok(out.citations.includes("mission:fail-1"));
    assert.equal(out.citations.includes("mission:old-other"), false);
    assert.equal(out.citations.includes("mission:done"), false);
    assert.equal(out.citations.includes("mission:cli"), false);
    assert.equal(out.decision, brain.BRAIN_DECISIONS.PROCEED);
    assertHonestRecord(out);
  });

  it("all open objectives exhausted → records founder_judgment, does not close", () => {
    const out = brain.tickCompanyBrainEdge({
      objectives: [
        { id: "a", status: "executing" },
        { id: "b", status: "executing" },
      ],
      missions: [
        { id: "a1", kind: "machine_queue", status: "failed", objective_id: "a" },
        { id: "a2", kind: "machine_queue", status: "failed", objective_id: "a" },
        { id: "b1", kind: "machine_queue", status: "failed", objective_id: "b" },
        { id: "b2", kind: "machine_queue", status: "refused", objective_id: "b" },
      ],
    });
    assert.deepEqual(out.order, ["a", "b"]);
    assert.equal(out.decision, brain.BRAIN_DECISIONS.FOUNDER_JUDGMENT);
    assert.match(out.why, /exhausted safe retries/i);
    assert.match(out.why, /does not create a mission/i);
    assert.equal("status" in out, false);
    const row = brain.brainDeliberationRow("ws-1", out);
    assert.deepEqual(row.options, []);
    assertHonestRecord(out);
  });

  it("empty order still writes a silent no-action row", () => {
    const row = brain.brainDeliberationRow("ws-1", {
      order: [],
      decision: brain.BRAIN_DECISIONS.NO_ACTION,
      why: "Honest skip — no open objectives, so the order is empty.",
      citations: [],
    });
    assert.equal(row.objective_id, null);
    assert.deepEqual(row.order_ids, []);
    assert.deepEqual(row.options, []);
    assert.equal(row.decision, brain.BRAIN_DECISIONS.NO_ACTION);
  });
});
