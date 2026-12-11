/**
 * Eng ops snapshot — must never invent founder metrics; queue/stuck from missions only.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { buildOpsSnapshot } from "../base44/shared/ops-snapshot.js";

describe("ops-snapshot", () => {
  const now = Date.parse("2026-08-09T18:00:00.000Z");

  it("counts unclaimed machine_queue as queue_depth", () => {
    const snap = buildOpsSnapshot({
      nowMs: now,
      missions: [
        {
          id: "m1",
          source: "cli",
          kind: "machine_queue",
          status: "running",
          goal: "fix tax",
          lease_holder: null,
        },
        {
          id: "m2",
          source: "cli",
          kind: "machine_queue",
          status: "running",
          goal: "working",
          lease_holder: "claimdig:abc",
          leased_at: new Date(now - 60_000).toISOString(),
        },
      ],
    });
    assert.equal(snap.audience, "engineering");
    assert.equal(snap.queue_depth, 1);
    assert.equal(snap.stuck_count, 0);
    assert.equal(snap.running_count, 2);
    assert.equal(snap.queue[0].mission_id, "m1");
  });

  it("CHAOS: expired lease is stuck, not queue", () => {
    const snap = buildOpsSnapshot({
      nowMs: now,
      claimTtlMs: 15 * 60 * 1000,
      missions: [
        {
          id: "m-stuck",
          source: "cli",
          kind: "machine_queue",
          status: "running",
          lease_holder: "claimdig:dead",
          leased_at: new Date(now - 60 * 60 * 1000).toISOString(),
          goal: "abandoned mid-flight",
        },
      ],
    });
    assert.equal(snap.stuck_count, 1);
    assert.equal(snap.queue_depth, 0);
    assert.equal(snap.stuck[0].kind, "lease_expired");
    assert.match(snap.stuck[0].lease_holder_digest, /^claimdig:/);
  });

  it("never exposes raw morning: claim tokens in stuck digest field", () => {
    const snap = buildOpsSnapshot({
      nowMs: now,
      claimTtlMs: 1000,
      missions: [
        {
          id: "m-legacy",
          source: "cli",
          kind: "machine_queue",
          status: "running",
          lease_holder: "morning:host:SECRET",
          leased_at: new Date(now - 10_000).toISOString(),
        },
      ],
    });
    assert.equal(snap.stuck[0].lease_holder_digest, "[redacted]");
  });

  it("aggregates verify pass/fail and worker online", () => {
    const snap = buildOpsSnapshot({
      nowMs: now,
      verdicts: [
        { passed: true },
        { passed: false },
        { passed: false },
      ],
      approvals: [{ answered: false }, { answered: true }],
      environments: [
        { id: "e1", label: "Mac", last_seen_at: new Date(now - 30_000).toISOString(), tools: ["cli://claude-code"] },
        { id: "e2", label: "Dead", last_seen_at: new Date(now - 3600_000).toISOString(), tools: [] },
      ],
      missions: [{ id: "done", status: "completed" }, { id: "fail", status: "failed" }],
    });
    assert.equal(snap.verify.pass, 1);
    assert.equal(snap.verify.fail, 2);
    assert.equal(snap.approvals_open, 1);
    assert.equal(snap.terminal.completed, 1);
    assert.equal(snap.terminal.failed, 1);
    assert.equal(snap.workers.total, 2);
    assert.ok(snap.workers.online >= 1);
  });

  it("schema marks engineering audience (not founder Brief)", () => {
    const snap = buildOpsSnapshot({});
    assert.equal(snap.schema, "sessiontwin.ops_snapshot.v1");
    assert.equal(snap.audience, "engineering");
    assert.ok(!("headline" in snap));
    assert.ok(!("judgment" in snap));
  });
});
