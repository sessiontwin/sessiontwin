/**
 * Policy.evaluate() boundaries that could be moved with the suite green.
 * QA-06 (audit 2026-11-13, evidence/t2 policy-25, -11, -17, -30, -10).
 *
 *   :247  nothing matched and the bundle names no `defaults.unclassified`:
 *         the decision is REQUIRE_APPROVAL. "Unknown is not the same as safe."
 *         A fallback of ALLOW would let every effect the author never thought
 *         of through, with a clean ledger line.
 *   :153  `gte` includes its bound (a cap of 10 applies AT 10).
 *   :162  `atMost` includes its bound.
 *   :130  a glob is anchored at the END (`src/*.js` does not cover
 *         `src/a.js.exe`).
 *   :145  `exists: true` is not satisfied by null.
 *
 * Every case drives `new Policy(bundle).evaluate(effect)` — the constructor
 * every production path goes through — and asserts the `decision` field. Each
 * case's bundle is built so the healthy and the mutated engine land on
 * DIFFERENT decisions, and a control in each group proves the matching rule can
 * fire at all (so "did not match" is not "the rule was never read").
 *
 * The distinguishing observable: `evaluate(effect).decision`.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Policy } from "../src/policy.js";

describe("an effect no rule names", () => {
  const bundle = { rules: [{ id: "reads-are-fine", decision: "ALLOW", when: { kind: { eq: "fs.read" } } }] };

  it("control: an effect a rule names gets that rule's decision", () => {
    const r = new Policy(bundle).evaluate({ kind: "fs.read" });
    assert.equal(r.decision, "ALLOW");
    assert.equal(r.rule, "reads-are-fine");
  });

  it("with no defaults.unclassified, an unmatched effect REQUIRES APPROVAL — it is not allowed", () => {
    assert.equal(bundle.defaults, undefined);
    const r = new Policy(bundle).evaluate({ kind: "net.http", url: "https://example.invalid/" });
    assert.equal(r.rule, "defaults.unclassified", "harness failure: some rule matched, the fallback was not reached");
    assert.equal(r.decision, "REQUIRE_APPROVAL", "an effect no rule names was decided as if it were safe");
  });

  it("with an empty rule list, an effect REQUIRES APPROVAL", () => {
    const r = new Policy({ rules: [] }).evaluate({ kind: "shell.run", command: "rm -rf /" });
    assert.equal(r.decision, "REQUIRE_APPROVAL");
  });

  it("an explicit defaults.unclassified is honoured (DENY stays DENY)", () => {
    const r = new Policy({ ...bundle, defaults: { unclassified: "DENY" } }).evaluate({ kind: "net.http" });
    assert.equal(r.decision, "DENY");
  });
});

describe("matcher boundaries", () => {
  it("gte includes its bound: a cap of 10 applies to exactly 10", () => {
    const p = new Policy({
      rules: [{ id: "spend-cap", decision: "DENY", when: { "cost.usd": { gte: 10 } } }],
      defaults: { unclassified: "ALLOW" },
    });
    assert.equal(p.evaluate({ cost: { usd: 9.99 } }).decision, "ALLOW", "control: below the cap is not capped");
    assert.equal(p.evaluate({ cost: { usd: 10 } }).decision, "DENY", "the cap did not apply at its own bound");
  });

  it("atMost includes its bound: REVERSIBLE is at most REVERSIBLE", () => {
    const p = new Policy({
      rules: [{ id: "reversible-ok", decision: "ALLOW", when: { reversibility: { atMost: "REVERSIBLE" } } }],
      defaults: { unclassified: "DENY" },
    });
    assert.equal(p.evaluate({ reversibility: "PURE" }).decision, "ALLOW", "control: below the bound matches");
    assert.equal(p.evaluate({ reversibility: "REVERSIBLE" }).decision, "ALLOW", "the bound itself did not match");
    assert.equal(p.evaluate({ reversibility: "COMPENSABLE" }).decision, "DENY");
  });

  it("a glob is anchored at the end: src/*.js does not cover src/a.js.exe", () => {
    const p = new Policy({
      rules: [{ id: "edit-js", decision: "ALLOW", when: { path: { glob: "src/*.js" } } }],
      defaults: { unclassified: "DENY" },
    });
    assert.equal(p.evaluate({ path: "src/a.js" }).decision, "ALLOW", "control: the glob matches what it names");
    assert.equal(p.evaluate({ path: "src/a.js.exe" }).decision, "DENY", "a glob matched past its end");
    assert.equal(p.evaluate({ path: "src/a.json" }).decision, "DENY");
  });

  it("exists: true is not satisfied by null", () => {
    const p = new Policy({
      rules: [{ id: "has-approval", decision: "ALLOW", when: { approval: { exists: true } } }],
      defaults: { unclassified: "DENY" },
    });
    assert.equal(p.evaluate({ approval: "ticket-1" }).decision, "ALLOW", "control: a present value exists");
    assert.equal(p.evaluate({ approval: null }).decision, "DENY", "null was counted as present");
    assert.equal(p.evaluate({}).decision, "DENY");
  });
});
