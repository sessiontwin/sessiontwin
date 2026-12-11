/**
 * Super Agent observe — retry once, escalate, never achieve.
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

describe("observeObjectiveAdvance", () => {
  it("no missions → cold-start enqueue", () => {
    assert.deepEqual(obs.observeObjectiveAdvance([]), { action: "enqueue", reason: "cold_start" });
    assert.deepEqual(obs.observeObjectiveAdvance(null), { action: "enqueue", reason: "cold_start" });
  });

  it("in-flight running or verifying → skip", () => {
    const run = obs.observeObjectiveAdvance([{ id: "m1", status: "running" }]);
    assert.equal(run.action, "skip");
    assert.match(run.why, /active machine_queue/);
    const ver = obs.observeObjectiveAdvance([{ id: "m1", status: "verifying" }]);
    assert.equal(ver.action, "skip");
  });

  it("completed is the worker report — skip, never achieve", () => {
    const done = obs.observeObjectiveAdvance([{ id: "m1", status: "completed" }]);
    assert.equal(done.action, "skip");
    assert.match(done.why, /not achieved/);
    assert.match(done.why, /Verdict/);
  });

  it("one failed mission that never started → escalate, do not burn the retry", () => {
    const spend = obs.observeObjectiveAdvance([{
      id: "m-spend",
      status: "failed",
      summary: "D1 · ABANDONED · You've hit your org's monthly spend limit",
    }]);
    assert.equal(spend.action, "escalate");
    assert.equal(spend.reason, obs.PARTICIPANT_CANNOT_START);
    assert.match(spend.question, /only a Verdict can/i);

    const futile = obs.observeObjectiveAdvance([{
      id: "m-futile",
      status: "failed",
      summary: "claude-code exited 1 without recording any work, 2 times running",
    }]);
    assert.equal(futile.action, "escalate");
    assert.equal(futile.reason, obs.PARTICIPANT_CANNOT_START);

    const again = obs.observeObjectiveAdvance(
      [{ id: "m-spend", status: "failed", summary: "monthly spend limit" }],
      { openEscalations: [{ id: "ap1", answered: false, pattern: spend.pattern }] },
    );
    assert.equal(again.action, "skip");
    assert.match(again.why, /already exists/);
  });

  it("one failed mission → one retry", () => {
    const out = obs.observeObjectiveAdvance([{ id: "m-fail", status: "failed" }]);
    assert.deepEqual(out, { action: "enqueue", reason: "retry", attempt: 2 });
    assert.equal(
      obs.advanceDedupeKey("obj-1", out),
      "obj-retry:obj-1:2",
    );
  });

  it("two failures → escalate judgment, idempotent by pattern", () => {
    const out = obs.observeObjectiveAdvance([
      { id: "m1", status: "failed" },
      { id: "m2", status: "refused" },
    ]);
    assert.equal(out.action, "escalate");
    assert.equal(out.reason, obs.RECOVERY_EXHAUSTED);
    assert.equal(out.kind, "judgment");
    assert.equal(out.mission_id, "m2");
    assert.equal(out.pattern, obs.escalationPattern(obs.RECOVERY_EXHAUSTED));
    assert.match(out.question, /only a Verdict can/i);

    const again = obs.observeObjectiveAdvance(
      [{ id: "m1", status: "failed" }, { id: "m2", status: "failed" }],
      { openEscalations: [{ id: "ap1", answered: false, pattern: out.pattern }] },
    );
    assert.equal(again.action, "skip");
    assert.match(again.why, /already exists/);
  });

  it("mixed failed+completed does not retry forever", () => {
    const out = obs.observeObjectiveAdvance([
      { id: "m1", status: "failed" },
      { id: "m2", status: "completed" },
    ]);
    assert.equal(out.action, "skip");
    assert.match(out.why, /not achieved/);
  });

  it("grades the latest mission, not the oldest", () => {
    const out = obs.observeObjectiveAdvance([
      { id: "m1", status: "completed" },
      { id: "m2", status: "failed" },
    ]);
    assert.equal(out.action, "skip");
    assert.match(out.why, /status=failed/);
  });

  it("inheritAdvanceFields copies the last non-empty done_when and goal", () => {
    assert.deepEqual(obs.inheritAdvanceFields([]), { done_when: null, goal: null });
    assert.deepEqual(obs.inheritAdvanceFields(null), { done_when: null, goal: null });
    assert.deepEqual(
      obs.inheritAdvanceFields([
        { done_when: "proof-note", goal: "first" },
        { done_when: "", goal: "" },
      ]),
      { done_when: "proof-note", goal: "first" },
    );
    assert.deepEqual(
      obs.inheritAdvanceFields([
        { done_when: "npm-test", goal: "old" },
        { done_when: "proof-note", goal: "D1 loop 1: Write supabase-participant-ok" },
      ]),
      {
        done_when: "proof-note",
        goal: "D1 loop 1: Write supabase-participant-ok",
      },
    );
  });

  it("source never invents PASS or achieved", () => {
    const src = readFileSync(SRC, "utf8");
    assert.doesNotMatch(src, /status:\s*["']achieved["']/);
    assert.doesNotMatch(src, /decision:\s*["']PASS["']/);
    assert.match(src, /Never achieve/);
  });
});
