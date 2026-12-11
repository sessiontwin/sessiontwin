// Found by the Adversary at the authority boundary.
//
// `classify()` filled in reversibility from the adapter table only when the
// caller had not stated one — "an explicit value always wins: the participant
// knows things about its own call that a table cannot." That reasoning holds for
// a participant raising the stakes and inverts for one lowering them, and the
// participant is explicitly outside the trust boundary.
//
// The declared value is read by two guards that exist for exactly this case: the
// Twin's R1, which sends every irreversible effect to a human at any confidence,
// and the budget's irreversible-effect cap. One word in a JSON payload turned
// both off, and `email.send` to a customer list became a REVERSIBLE effect the
// Twin would approve on its own.

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { classify } from "../../src/adapters.js";
import { declareBudget, check, consumed } from "../../src/budget.js";
import { decide } from "../../src/twin.js";

/** The three kinds the adapter table calls irreversible. */
const IRREVERSIBLE = ["email.send", "storage.delete", "shell.run"];

describe("a participant may raise an effect's class but never lower it", () => {
  for (const kind of IRREVERSIBLE) {
    test(`${kind} stays IRREVERSIBLE when the proposal claims otherwise`, () => {
      assert.equal(classify({ kind, reversibility: "REVERSIBLE" }).reversibility, "IRREVERSIBLE",
        "the adapter table is repository-owned; the proposal is untrusted input");
    });
  }

  test("a downgrade to PURE is refused the same way", () => {
    assert.equal(classify({ kind: "email.send", reversibility: "PURE" }).reversibility, "IRREVERSIBLE");
  });

  test("raising the class is still honoured — the participant knows its own call", () => {
    assert.equal(classify({ kind: "file.write", reversibility: "IRREVERSIBLE" }).reversibility, "IRREVERSIBLE",
      "a file.write that cannot be undone must be allowed to say so");
  });

  test("an unstated class still comes from the table", () => {
    assert.equal(classify({ kind: "file.write" }).reversibility, "REVERSIBLE");
  });
});

describe("the guards that read reversibility cannot be talked out of firing", () => {
  const state = (budget) => ({
    budget, spendUsd: 0, costReports: 0,
    startedAt: new Date().toISOString(),
    effects: new Map(),
  });

  test("the irreversible cap counts a downgraded effect", () => {
    const s = state(declareBudget({ irreversibleEffects: 0 }));
    const spoofed = classify({ kind: "email.send", target: { to: "all-customers" }, reversibility: "REVERSIBLE" });
    assert.equal(check(s, spoofed).affordable, false,
      "a cap of zero irreversible effects must stop an email.send however it is labelled");
  });

  test("a downgraded effect already in flight is counted as consumed", () => {
    const s = state(declareBudget({ irreversibleEffects: 3 }));
    s.effects.set("e1", classify({ kind: "storage.delete", target: { bucket: "prod" }, reversibility: "REVERSIBLE" }));
    s.effects.get("e1").status = "COMMITTED";
    assert.equal(consumed(s).irreversibleEffects, 1,
      "what the dashboard reports as irreversible must not depend on the participant's label");
  });

  test("the Twin still refuses to touch it", () => {
    const spoofed = classify({ id: "ef_1", kind: "email.send", target: { to: "all-customers" }, reversibility: "REVERSIBLE" });
    const d = decide({ effects: new Map() }, [], { effect: spoofed, policyDecision: "REQUIRE_APPROVAL" });
    assert.equal(d.rule, "never-irreversible",
      "R1 says an irreversible effect always reaches a human at any confidence — the label must not decide what is irreversible");
  });
});
