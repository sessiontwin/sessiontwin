/**
 * Stuck machine workers surface in Needs you (judgment queue).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildJudgmentQueue } from "../base44/shared/os-brief.js";

test("failed machine_queue mission appears as stuck_worker in judgment", () => {
  const queue = buildJudgmentQueue({
    missions: [{
      id: "mq1",
      goal: "Fix tax rounding",
      status: "failed",
      source: "cli",
      kind: "machine_queue",
      executor: "cli://claude-code",
      created_date: new Date().toISOString(),
    }],
    approvals: [],
    stepsByMission: { mq1: [{ title: "claimed", seq: 1 }] },
  });
  assert.equal(queue.count, 1);
  assert.equal(queue.primary.kind, "stuck_worker");
  assert.equal(queue.citations.stuck_workers, 1);
});

test("unclaimed machine_queue older than 30m appears as stuck_worker", () => {
  const queue = buildJudgmentQueue({
    missions: [{
      id: "mq2",
      goal: "Waiting for watch",
      status: "running",
      source: "cli",
      kind: "machine_queue",
      executor: "cli://claude-code",
      /* "Unclaimed" is a statement about a mission a machine COULD claim. The
       * funnel writes no queue row without a repo, and a row that has none is
       * not late — it is invisible to every worker forever, which is the
       * separate finding pinned in
       * `a-mission-nobody-can-claim-does-not-say-ready.test.js`. */
      repo: "acme/billing",
      lease_holder: null,
      created_date: new Date(Date.now() - 45 * 60 * 1000).toISOString(),
    }],
    approvals: [],
    stepsByMission: {},
  });
  assert.ok(queue.items.some((i) => i.kind === "stuck_worker" && i.mission_id === "mq2"));
});

test("Cursor-pinned mission with only Claude online escalates as tool_unavailable", () => {
  const queue = buildJudgmentQueue({
    missions: [{
      id: "mq-cursor",
      goal: "UI polish",
      status: "running",
      source: "cli",
      kind: "machine_queue",
      executor: "cli://cursor",
      repo: "acme/app",
      lease_holder: null,
      created_date: new Date().toISOString(),
    }],
    approvals: [],
    stepsByMission: {},
    environments: [{
      id: "env-a",
      tools: ["cli://claude-code"],
      last_seen_at: new Date().toISOString(),
    }],
  });
  const item = queue.items.find((i) => i.mission_id === "mq-cursor");
  assert.ok(item);
  assert.equal(item.kind, "stuck_worker");
  assert.equal(item.evidence.stuck_reason, "tool_unavailable");
  // The stable token above is what Super Agent recovery reads and it is
  // unchanged. The title is what the founder reads, and it used to be
  // "Tool not connected — cli://cursor is not on an online worker": a URI
  // scheme as the headline of a decision the user is asked to act on. Assert the
  // rule rather than the sentence — it names the tool, and never in machine
  // form. That survives the next rewording; the literal did not.
  assert.match(item.title, /Cursor/, "the headline must name the tool");
  assert.doesNotMatch(item.title, /cli:\/\//, "never a URI scheme on the happy path");
});

test("tool_unavailable does not fire when no worker is online (connection owns that)", () => {
  const queue = buildJudgmentQueue({
    missions: [{
      id: "mq-offline",
      goal: "UI polish",
      status: "running",
      source: "cli",
      kind: "machine_queue",
      executor: "cli://cursor",
      repo: "acme/app",
      lease_holder: null,
      created_date: new Date().toISOString(),
    }],
    approvals: [],
    stepsByMission: {},
    environments: [{
      id: "env-old",
      tools: ["cli://claude-code"],
      last_seen_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    }],
  });
  assert.equal(queue.items.some((i) => i.mission_id === "mq-offline"), false);
});

test("matching Cursor ad on online worker is not tool_unavailable", () => {
  const queue = buildJudgmentQueue({
    missions: [{
      id: "mq-ok",
      goal: "UI polish",
      status: "running",
      source: "cli",
      kind: "machine_queue",
      executor: "cli://cursor",
      repo: "acme/app",
      lease_holder: null,
      created_date: new Date().toISOString(),
    }],
    approvals: [],
    stepsByMission: {},
    environments: [{
      id: "env-b",
      tools: ["cli://claude-code", "cli://cursor"],
      last_seen_at: new Date().toISOString(),
    }],
  });
  assert.equal(queue.items.some((i) => i.mission_id === "mq-ok"), false);
});
