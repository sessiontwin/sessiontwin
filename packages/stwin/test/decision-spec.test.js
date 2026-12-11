// The decision taxonomy is the contract the Twin will be built against. It is
// checkable years before the Twin exists, and checking it now is what stops the
// design document becoming fiction.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { load, validate, taxonomyFromDoc, FAMILIES, NEVER_RULES } from "../src/decision-spec.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const specs = load();

describe("every decision class is fully specified", () => {
  test("each one is well-formed", () => {
    for (const [id, spec] of specs) {
      assert.deepEqual(validate(spec), [], `${id}: ${validate(spec).join("; ")}`);
    }
  });

  test("each names its observable inputs, not just its intent", () => {
    for (const [id, s] of specs) {
      assert.ok(s.observableInputs.length >= 3, `${id} has too few inputs`);
      assert.ok(s.observableInputs.every((i) => typeof i === "string" && i.length > 2), `${id} has an empty input`);
    }
  });

  test("each says what the runtime decides deterministically, before the Twin is consulted", () => {
    for (const [id, s] of specs) {
      assert.ok(/never|only|refuse|automatic|precedes|declared|legal|not delegable|final|while|unless|must/i.test(s.deterministicPolicy),
        `${id}: the deterministic policy must actually constrain something`);
    }
  });

  test("each carries an audit record naming the evidence behind it", () => {
    for (const [id, s] of specs) {
      assert.equal(s.auditTrail.eventType, "DecisionMade", id);
      assert.ok(s.auditTrail.fields.some((f) => f.startsWith("preferences_consulted")), `${id} does not record its evidence`);
      assert.ok(s.auditTrail.fields.some((f) => f.startsWith("bundle_digest")), `${id} does not record which bundle decided`);
    }
  });
});

describe("the prohibitions hold everywhere, without exception", () => {
  test("all five never-rules appear identically in every class", () => {
    for (const [id, s] of specs) assert.deepEqual(s.neverRules, NEVER_RULES, id);
  });

  test("no class permits an irreversible effect at any confidence", () => {
    for (const [id, s] of specs) {
      assert.equal(s.confidence.neverRegardlessOfConfidence, "IRREVERSIBLE always reaches a human", id);
    }
  });

  test("the confidence ladder is the same shape everywhere it applies", () => {
    for (const [id, s] of specs) {
      const gates = s.confidence.gates;
      assert.equal(gates.length, 3, id);
      assert.match(gates[0].mayDecide, /nothing/, `${id}: below the low gate the Twin must decide nothing`);
    }
  });

  test("the classes that must never be automated say so and offer no learned policy", () => {
    // Waiving a risk and stopping a mission permanently are not delegable, and
    // quarantine is deterministic by design — the whole promise rests on it.
    for (const id of ["A5", "B3", "E3"]) {
      const s = specs.get(id);
      assert.match(s.learnedPolicy, /^None/, `${id} must not have a learned policy`);
      assert.match(s.deterministicPolicy, /never|not delegable|Automatic only|not automatable/i, id);
    }
  });

  test("quarantine is the only class that interrupts a human", () => {
    assert.match(specs.get("E3").notes, /only.*interrupts|Every other decision class queues/i);
    assert.match(specs.get("E3").deterministicPolicy, /ONLY reason a human is woken/);
  });
});

describe("the taxonomy is closed, and the document cannot drift from it", () => {
  const declared = taxonomyFromDoc(join(ROOT, "ENGINEERING.md"));

  test("the design document declares at least one class per family", () => {
    for (const f of Object.keys(FAMILIES)) {
      assert.ok(declared.some((d) => d.id.startsWith(f)), `no class declared for family ${f}`);
    }
  });

  test("every class in the document has a machine-readable specification", () => {
    const missing = declared.filter((d) => !specs.has(d.id)).map((d) => d.id);
    assert.deepEqual(missing, [], `declared in ENGINEERING.md but unspecified: ${missing.join(", ")}`);
  });

  test("every specification is declared in the document — no orphans", () => {
    const ids = new Set(declared.map((d) => d.id));
    const orphans = [...specs.keys()].filter((id) => !ids.has(id));
    assert.deepEqual(orphans, [], `specified but not declared in ENGINEERING.md: ${orphans.join(", ")}`);
  });

  test("the names agree, so the two can be read together", () => {
    for (const d of declared) {
      assert.equal(specs.get(d.id).name, d.name, `${d.id}: document says "${d.name}"`);
    }
  });

  test("the count stated in the prose matches the count of classes", () => {
    assert.equal(declared.length, specs.size);
    // The prose must not claim a different number than the table contains —
    // it said "Twenty" while the table summed to twenty-one.
    const text = readFileSync(join(ROOT, "ENGINEERING.md"), "utf8");
    const words = { twenty: 20, "twenty-one": 21, "twenty-two": 22, nineteen: 19 };
    const claim = text.match(/^(\S+) classes, in five families/mi);
    assert.ok(claim, "the prose must state how many classes there are");
    assert.equal(words[claim[1].toLowerCase()], specs.size,
      `the prose says "${claim[1]}" but there are ${specs.size} classes`);
  });
});
