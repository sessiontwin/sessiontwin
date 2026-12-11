import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compileReportSnapshot } from "../src/report-snapshot.js";
import { fold } from "../src/state.js";
import { scratch } from "./helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(ROOT, "test", "fixtures", "demo-events.jsonl");

function readEvents(path) {
  return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

test("compileReportSnapshot is deterministic for demo ledger", () => {
  const events = readEvents(FIXTURE);
  const repo = join(ROOT, "demo", "repo");
  const a = compileReportSnapshot(events, { repo });
  const b = compileReportSnapshot(events, { repo });
  assert.equal(a.schema, "stwin.report.v1");
  assert.equal(a.goal, b.goal);
  assert.equal(a.phase, b.phase);
  assert.equal(a.effects_count, b.effects_count);
  assert.ok(a.summary.length > 0);
});

test("verified flag false when COMPLETED with no verdicts", () => {
  const snap = compileReportSnapshot([
    { type: "MissionCreated", payload: { id: "m1", goal: "x" } },
    { type: "MissionPhaseChanged", payload: { to: "COMPLETED" } },
  ]);
  assert.equal(snap.phase, "COMPLETED");
  assert.equal(snap.verified, false);
  assert.equal(snap.passed, false);
});

test("verified flag matches phase and verdicts", () => {
  const events = readEvents(FIXTURE);
  const snap = compileReportSnapshot(events);
  if (snap.phase === "COMPLETED") {
    assert.equal(typeof snap.verified, "boolean");
  }
});

test("GraphIndexed surfaces in runtime_snapshot graph field", () => {
  const snap = compileReportSnapshot([
    { type: "MissionCreated", payload: { id: "m1", goal: "fix meter", contract: {}, policy: {}, budget: { usd: 1, wallClockMs: 1, irreversibleEffects: 1, blastRadius: { repos: ["."], envs: [] }, tokens: 1 } } },
    { type: "GraphIndexed", payload: { digest: "abc123def456", nodeCount: 99, buildMs: 611 } },
  ]);
  assert.deepEqual(snap.graph, { digest: "abc123def456", node_count: 99, build_ms: 611 });
});

test("code_context and graph_token_savings_estimate when graph matches goal", () => {
  const repo = scratch("stwin-report-graph-");
  mkdirSync(join(repo, "graphify-out"), { recursive: true });
  writeFileSync(join(repo, "graphify-out", "graph.json"), JSON.stringify({
    nodes: [
      { id: "a", label: "token_meter()", source_file: "src/meter.py", source_location: "L10" },
      { id: "b", label: "meter_helper()", source_file: "src/meter.py", source_location: "L40" },
    ],
    links: [{ source: "a", target: "b" }],
    directed: true,
  }));
  const snap = compileReportSnapshot([
    { type: "MissionCreated", payload: { id: "m1", goal: "fix the token meter", contract: {}, policy: {}, budget: { usd: 1, wallClockMs: 1, irreversibleEffects: 1, blastRadius: { repos: ["."], envs: [] }, tokens: 1 } } },
  ], { repo });
  assert.ok(snap.code_context?.lines?.length >= 1);
  assert.match(snap.code_context.lines.join("\n"), /token_meter/);
  assert.equal(snap.graph_token_savings_estimate, snap.code_context.shown * 2500);
});

test("fold keeps SupervisorDecision abandon reasons", () => {
  const s = fold([
    { type: "SupervisorDecision", payload: { action: "abandon", reason: "monthly spend limit" }, ts: "2026-08-14T00:00:00Z" },
  ]);
  assert.equal(s.supervisorDecisions.length, 1);
  assert.equal(s.supervisorDecisions[0].action, "abandon");
  assert.equal(s.supervisorDecisions[0].reason, "monthly spend limit");
});

test("ABANDONED summary cites the last abandon reason", () => {
  const snap = compileReportSnapshot([
    { type: "MissionCreated", payload: { id: "m1", goal: "D1 proof", contract: {}, policy: {}, budget: {} } },
    { type: "SupervisorDecision", payload: { action: "launch", reason: "attempt 1" } },
    { type: "SupervisorDecision", payload: { action: "abandon", reason: "claude-code exited 1 without recording any work, 2 times running" } },
    { type: "MissionPhaseChanged", payload: { from: "EXECUTING", to: "ABANDONED" } },
  ]);
  assert.equal(snap.phase, "ABANDONED");
  assert.match(snap.summary, /without recording any work/);
  assert.equal(snap.verified, false);
});

/* human_inputs counts the decisions a human RESOLVED, not records a participant
 * WROTE. The distinguishing observable is the number itself, in two arms:
 * broken, arm (a) reads 0 and arm (b) reads 3; fixed, 2 and 0. */
test("human_inputs counts human resolutions, and nothing a participant can write", () => {
  const created = { type: "MissionCreated", payload: { id: "m1", goal: "x" } };
  const queued = (n) => ({ type: "DecisionQueued", actor: "runtime",
    payload: { id: `d${n}`, effectId: `e${n}`, question: `q${n}`, byDefault: "deny" } });

  // (a) a human answers two queued decisions with `stwin decide`.
  const answered = compileReportSnapshot([
    created,
    queued(1), { type: "DecisionResolved", actor: "human", payload: { id: "d1", choice: "approve", author: "human" } },
    queued(2), { type: "DecisionResolved", actor: "human", payload: { id: "d2", choice: "deny", author: "human" } },
    // Resolutions that are not a human's do not count.
    queued(3), { type: "DecisionResolved", actor: "runtime", payload: { id: "d3", choice: "deny", author: "default" } },
    queued(4), { type: "DecisionResolved", actor: "twin", payload: { id: "d4", choice: "approve", author: "twin" } },
  ]);
  assert.equal(answered.human_inputs, 2, "two human answers were not counted as two human inputs");
  assert.match(answered.summary, /human inputs: 2/);

  // (b) nobody answers anything; the participant records three decisions that
  // claim a human made them.
  const forged = compileReportSnapshot([
    created,
    ...[1, 2, 3].map((n) => ({ type: "DecisionRecorded", actor: "claude-code",
      payload: { choice: `x${n}`, author: "human" } })),
  ]);
  assert.equal(forged.human_inputs, 0, "a participant's claim of human authorship was counted as a human input");
  assert.match(forged.summary, /human inputs: 0/);
});
