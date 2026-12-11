import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { promptFor, runtimeCodeContext } from "../base44/shared/worker-prompt.js";

describe("worker-prompt", () => {
  const mission = { goal: "Fix auth timeout", attempts: 0 };
  const contract = {
    checks: [{ id: "ok", description: "tests pass", kind: "shell" }],
    budget: { max_attempts: 4 },
  };

  it("runtimeCodeContext reads latest snapshot step", () => {
    const ctx = {
      digest: "abc123",
      lines: ["- login() — src/auth.js:L10  [3 links]"],
      shown: 1,
    };
    const steps = [
      { payload: {} },
      { payload: { runtime_snapshot: { code_context: ctx } } },
    ];
    assert.deepEqual(runtimeCodeContext(steps), ctx);
  });

  it("runtimeCodeContext reads mid-run GraphIndexed payload", () => {
    const ctx = {
      digest: "midrun01",
      lines: ["- token_meter() — src/meter.py:L10  [2 links]"],
      shown: 1,
    };
    const steps = [{ payload: { code_context: ctx, graph_digest: "midrun01" } }];
    assert.deepEqual(runtimeCodeContext(steps), ctx);
  });

  it("runtimeCodeContext reads hire_dispatch CODE CONTEXT note", () => {
    const ctx = {
      digest: "hire-standing",
      lines: ["- Primary mission — Own auth"],
      shown: 1,
    };
    const steps = [{
      kind: "note",
      title: "CODE CONTEXT · hire-standing",
      payload: { code_context: ctx, source: "hire_dispatch" },
    }];
    assert.deepEqual(runtimeCodeContext(steps), ctx);
    const prompt = promptFor(mission, {
      checks: [{ id: "owned", description: "own", kind: "output_matches", spec: { expect: true } }],
      budget: { max_attempts: 3 },
    }, null, null, runtimeCodeContext(steps));
    assert.match(prompt, /STANDING CONTEXT/);
    assert.match(prompt, /Own auth/);
    assert.match(prompt, /json block keyed by check id/);
    assert.doesNotMatch(prompt, /Put the final source/);
  });

  it("contractIsOutputOnly gates code-free delivery", async () => {
    const { contractIsOutputOnly } = await import("../base44/shared/worker-prompt.js");
    assert.equal(contractIsOutputOnly({
      checks: [{ kind: "output_matches" }, { kind: "output_matches" }],
    }), true);
    assert.equal(contractIsOutputOnly({
      checks: [{ kind: "output_matches" }, { kind: "shell" }],
    }), false);
    assert.equal(contractIsOutputOnly({
      checks: [{ kind: "output_matches" }],
    }, { repo: "acme/app" }), false);
  });

  it("promptFor injects CODE CONTEXT before contract bar", () => {
    const ctx = {
      digest: "deadbeef1234",
      lines: ["- token_meter() — src/meter.py:L10  [2 links]"],
      shown: 1,
    };
    const p = promptFor(mission, contract, null, null, ctx);
    assert.match(p, /MISSION: Fix auth timeout/);
    assert.match(p, /CODE CONTEXT/);
    assert.match(p, /deadbeef1234/);
    assert.match(p, /token_meter\(\)/);
    assert.match(p, /The contract is frozen/);
  });

  it("promptFor omits graph block when no context", () => {
    const p = promptFor(mission, contract, null, null, null);
    assert.doesNotMatch(p, /CODE CONTEXT/);
  });
});
