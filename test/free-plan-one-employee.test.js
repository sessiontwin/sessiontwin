/**
 * NOW.md: free office = 1 employee + 3 started runs.
 * Founder / Pro stay unlimited. Archived rows do not consume the seat.
 *
 * Mutation: drop canHireAgent, or let free hire a second live Agent.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { canHireAgent, FREE_AGENTS, freeAgentCapReason } from "../base44/shared/billing.js";

const hireSrc = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../base44/shared/hire-agent.js"),
  "utf8",
);

describe("free plan is one employee", () => {
  it("founder and pro are unlimited", () => {
    const one = [{ id: "a1", status: "active", hire_phase: "ready" }];
    assert.equal(canHireAgent({ plan: "founder" }, one).ok, true);
    assert.equal(canHireAgent({ plan: "pro" }, one).ok, true);
    assert.equal(canHireAgent({ plan: "pro" }, [one[0], { id: "a2" }]).ok, true);
  });

  it("free refuses a second live employee", () => {
    const gate = canHireAgent({ plan: "free" }, [{ id: "a1", status: "active" }]);
    assert.equal(gate.ok, false);
    assert.equal(gate.reason, "free_agent_cap");
    assert.match(gate.error, /1 employee/);
    assert.equal(FREE_AGENTS, 1);
    assert.match(freeAgentCapReason(), /1 employee/);
  });

  it("free allows a hire when the only row is archived", () => {
    const gate = canHireAgent({ plan: "free" }, [{ id: "a1", status: "archived" }]);
    assert.equal(gate.ok, true);
  });

  it("free allows the first employee", () => {
    assert.equal(canHireAgent({ plan: "free" }, []).ok, true);
  });

  it("unset plan is not silently treated as free", () => {
    assert.equal(canHireAgent({}, [{ id: "a1" }]).ok, true);
    assert.equal(canHireAgent({ plan: "" }, [{ id: "a1" }]).ok, true);
  });

  it("hire transaction carries the same free-plan refuse (no billing import)", () => {
    assert.match(hireSrc, /free_agent_cap/);
    assert.match(hireSrc, /plan \|\| ""\) === "free"/);
    assert.doesNotMatch(hireSrc, /from "\.\/billing\.js"/);
  });
});
