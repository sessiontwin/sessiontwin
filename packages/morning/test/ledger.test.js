/**
 * Unit tests for morning ledger → SessionTwin step mapping.
 * Run: node --test test/ledger.test.js
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mapEventToStep, eventsToSteps, inferOutcome } from "../lib/ledger.js";

describe("mapEventToStep", () => {
  it("maps VerificationVerdict pass", () => {
    const s = mapEventToStep({ type: "VerificationVerdict", data: { passed: true, detail: "ok" } });
    assert.equal(s.kind, "verify");
    assert.match(s.title, /passed/i);
  });

  it("maps EffectProposed — the title names what the effect acts on", () => {
    // The real event shape (`stwin/src/effects.js`): `kind` + `target`. This
    // fixture used to be `{ tool: "Edit", args: { path: "a.js" } }` — two
    // fields no EffectProposed has ever carried — and asserted the title read
    // "Edit". The assertion kept is the same one: the title names the work.
    const s = mapEventToStep({ type: "EffectProposed", data: { id: "ef_1", kind: "file.write", target: { path: "a.js" } } });
    assert.equal(s.kind, "command");
    assert.match(s.title, /file\.write/);
    assert.match(s.title, /a\.js/);
  });

  it("never silently discards unknown types", () => {
    const s = mapEventToStep({ type: "WeirdNewEvent", data: { x: 1 } });
    assert.equal(s.kind, "note");
    assert.equal(s.local_event, "WeirdNewEvent");
  });

  it("skips noisy lease events", () => {
    assert.equal(mapEventToStep({ type: "LeaseAcquired", data: {} }), null);
  });

  it("maps GraphIndexed with digest payload", () => {
    const s = mapEventToStep({ type: "GraphIndexed", data: { digest: "abc123", nodeCount: 42, buildMs: 611 } });
    assert.equal(s.kind, "note");
    assert.match(s.title, /abc123/);
    assert.equal(s.payload.graph_digest, "abc123");
    assert.equal(s.payload.node_count, 42);
  });

  it("maps GraphIndexed code_context lines into cloud step payload", () => {
    const s = mapEventToStep({
      type: "GraphIndexed",
      data: {
        digest: "deadbeef",
        nodeCount: 3,
        buildMs: 10,
        code_context: { digest: "deadbeef", lines: ["- token_meter() — src/m.py:L1  [1 links]"], shown: 1 },
      },
    });
    assert.match(s.detail, /token_meter/);
    assert.equal(s.payload.code_context.shown, 1);
  });

  it("maps BudgetConsumed with token totals", () => {
    const s = mapEventToStep({
      type: "BudgetConsumed",
      data: { usd: 1.5, tokens: { input: 1000, output: 200 }, note: "participant-claude measured" },
    });
    assert.match(s.title, /\$1\.5/);
    assert.match(s.title, /1200 tokens/);
    assert.equal(s.payload.tokens.output, 200);
  });
});

describe("inferOutcome", () => {
  it("completes on MissionCompleted", () => {
    const o = inferOutcome([{ type: "MissionCompleted", data: {} }]);
    assert.equal(o.passed, true);
    assert.equal(o.status, "completed");
  });

  it("refused on MissionQuarantined", () => {
    const o = inferOutcome([{ type: "MissionQuarantined", data: { question: "Deploy blocked?" } }]);
    assert.equal(o.passed, false);
    assert.equal(o.status, "refused");
    assert.equal(o.refused, true);
    assert.match(o.summary, /Deploy blocked/);
  });

  it("fails when participant dies", () => {
    const o = inferOutcome([{ type: "ParticipantDied", data: { reason: "oom" } }]);
    assert.equal(o.passed, false);
  });
});

describe("eventsToSteps", () => {
  it("respects fromIndex", () => {
    const events = [
      { type: "MissionCreated", data: { goal: "x" } },
      { type: "SupervisorDecision", data: { decision: "continue" } },
    ];
    assert.equal(eventsToSteps(events, 0).length, 2);
    assert.equal(eventsToSteps(events, 1).length, 1);
  });
});
